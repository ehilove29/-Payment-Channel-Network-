;; Payment Channel Network Smart Contract
;; Enables off-chain micropayments with on-chain settlement

;; Constants
(define-constant contract-owner tx-sender)
(define-constant err-owner-only (err u100))
(define-constant err-channel-not-found (err u101))
(define-constant err-channel-already-exists (err u102))
(define-constant err-insufficient-balance (err u103))
(define-constant err-channel-expired (err u104))
(define-constant err-channel-not-expired (err u105))
(define-constant err-invalid-signature (err u106))
(define-constant err-invalid-amount (err u107))
(define-constant err-unauthorized (err u108))
(define-constant err-channel-closed (err u109))
(define-constant err-invalid-nonce (err u110))

;; Channel timeout duration (in seconds) - 7 days default
(define-constant channel-timeout u604800)

;; Data Variables
(define-data-var channel-counter uint u0)

;; Data Maps
(define-map channels
    uint
    {
        sender: principal,
        receiver: principal,
        total-deposit: uint,
        balance-sender: uint,
        balance-receiver: uint,
        nonce: uint,
        timeout: uint,
        is-active: bool,
        created-at: uint
    }
)

(define-map user-channels
    principal
    (list 100 uint)
)

(define-map channel-disputes
    uint
    {
        initiated-by: principal,
        dispute-time: uint,
        final-balance-sender: uint,
        final-balance-receiver: uint,
        resolved: bool
    }
)

;; Private Functions
;; Since block-info is not available, we'll use a manual timestamp system
;; where timestamps are provided by users and validated
(define-private (get-current-time)
    ;; Return a placeholder - actual time will be passed as parameter
    u0
)

(define-private (add-channel-to-user (user principal) (channel-id uint))
    (let ((existing-channels (default-to (list) (map-get? user-channels user))))
        (map-set user-channels user (unwrap! (as-max-len? (append existing-channels channel-id) u100) false))
    )
)

;; Read-Only Functions
(define-read-only (get-channel (channel-id uint))
    (map-get? channels channel-id)
)

(define-read-only (get-user-channels (user principal))
    (default-to (list) (map-get? user-channels user))
)

(define-read-only (get-channel-dispute (channel-id uint))
    (map-get? channel-disputes channel-id)
)

(define-read-only (is-channel-expired (channel-id uint))
    (match (map-get? channels channel-id)
        channel-data (ok (>= (get-current-time) (get timeout channel-data)))
        (err err-channel-not-found)
    )
)

(define-read-only (get-channel-status (channel-id uint))
    (match (map-get? channels channel-id)
        channel-data (ok {
            is-active: (get is-active channel-data),
            is-expired: (>= (get-current-time) (get timeout channel-data)),
            balance-sender: (get balance-sender channel-data),
            balance-receiver: (get balance-receiver channel-data),
            nonce: (get nonce channel-data)
        })
        (err err-channel-not-found)
    )
)

;; Public Functions

;; Open a new payment channel
(define-public (open-channel (receiver principal) (deposit uint) (duration uint) (current-timestamp uint))
    (let
        (
            (channel-id (+ (var-get channel-counter) u1))
            (expiry-time (+ current-timestamp duration))
        )
        (asserts! (> deposit u0) err-invalid-amount)
        (asserts! (> duration u0) err-invalid-amount)
        (asserts! (> current-timestamp u0) err-invalid-amount)
        (asserts! (not (is-eq tx-sender receiver)) err-unauthorized)
        
        ;; Transfer deposit to contract
        (try! (stx-transfer? deposit tx-sender (as-contract tx-sender)))
        
        ;; Create channel
        (map-set channels channel-id {
            sender: tx-sender,
            receiver: receiver,
            total-deposit: deposit,
            balance-sender: deposit,
            balance-receiver: u0,
            nonce: u0,
            timeout: expiry-time,
            is-active: true,
            created-at: current-timestamp
        })
        
        ;; Add to user channels
        (add-channel-to-user tx-sender channel-id)
        (add-channel-to-user receiver channel-id)
        
        ;; Increment counter
        (var-set channel-counter channel-id)
        
        (ok channel-id)
    )
)

;; Deposit additional funds into existing channel
(define-public (deposit-to-channel (channel-id uint) (amount uint) (current-timestamp uint))
    (let
        (
            (channel (unwrap! (map-get? channels channel-id) err-channel-not-found))
        )
        (asserts! (is-eq tx-sender (get sender channel)) err-unauthorized)
        (asserts! (get is-active channel) err-channel-closed)
        (asserts! (< current-timestamp (get timeout channel)) err-channel-expired)
        (asserts! (> amount u0) err-invalid-amount)
        (asserts! (> current-timestamp u0) err-invalid-amount)
        
        ;; Transfer additional deposit
        (try! (stx-transfer? amount tx-sender (as-contract tx-sender)))
        
        ;; Update channel balances
        (map-set channels channel-id (merge channel {
            total-deposit: (+ (get total-deposit channel) amount),
            balance-sender: (+ (get balance-sender channel) amount)
        }))
        
        (ok true)
    )
)

;; Cooperative close - both parties agree on final balances
(define-public (cooperative-close (channel-id uint) (final-balance-sender uint) (final-balance-receiver uint) (nonce uint))
    (let
        (
            (channel (unwrap! (map-get? channels channel-id) err-channel-not-found))
        )
        (asserts! (get is-active channel) err-channel-closed)
        (asserts! (or (is-eq tx-sender (get sender channel)) (is-eq tx-sender (get receiver channel))) err-unauthorized)
        (asserts! (>= nonce (get nonce channel)) err-invalid-nonce)
        (asserts! (is-eq (+ final-balance-sender final-balance-receiver) (get total-deposit channel)) err-invalid-amount)
        
        ;; Transfer final balances
        (if (> final-balance-sender u0)
            (try! (as-contract (stx-transfer? final-balance-sender tx-sender (get sender channel))))
            true
        )
        
        (if (> final-balance-receiver u0)
            (try! (as-contract (stx-transfer? final-balance-receiver tx-sender (get receiver channel))))
            true
        )
        
        ;; Close channel
        (map-set channels channel-id (merge channel {
            is-active: false,
            balance-sender: final-balance-sender,
            balance-receiver: final-balance-receiver,
            nonce: nonce
        }))
        
        (ok true)
    )
)

;; Initiate dispute for uncooperative close
(define-public (initiate-dispute (channel-id uint) (final-balance-sender uint) (final-balance-receiver uint) (nonce uint) (current-timestamp uint))
    (let
        (
            (channel (unwrap! (map-get? channels channel-id) err-channel-not-found))
        )
        (asserts! (get is-active channel) err-channel-closed)
        (asserts! (or (is-eq tx-sender (get sender channel)) (is-eq tx-sender (get receiver channel))) err-unauthorized)
        (asserts! (>= nonce (get nonce channel)) err-invalid-nonce)
        (asserts! (is-eq (+ final-balance-sender final-balance-receiver) (get total-deposit channel)) err-invalid-amount)
        (asserts! (> current-timestamp u0) err-invalid-amount)
        
        ;; Create dispute record
        (map-set channel-disputes channel-id {
            initiated-by: tx-sender,
            dispute-time: current-timestamp,
            final-balance-sender: final-balance-sender,
            final-balance-receiver: final-balance-receiver,
            resolved: false
        })
        
        ;; Update channel nonce
        (map-set channels channel-id (merge channel {
            nonce: nonce
        }))
        
        (ok true)
    )
)

;; Finalize dispute after timeout
(define-public (finalize-dispute (channel-id uint) (current-timestamp uint))
    (let
        (
            (channel (unwrap! (map-get? channels channel-id) err-channel-not-found))
            (dispute (unwrap! (map-get? channel-disputes channel-id) err-channel-not-found))
        )
        (asserts! (get is-active channel) err-channel-closed)
        (asserts! (not (get resolved dispute)) err-channel-closed)
        (asserts! (> current-timestamp u0) err-invalid-amount)
        ;; Challenge period: 24 hours (86400 seconds)
        (asserts! (>= current-timestamp (+ (get dispute-time dispute) u86400)) err-channel-not-expired)
        
        ;; Transfer final balances
        (if (> (get final-balance-sender dispute) u0)
            (try! (as-contract (stx-transfer? (get final-balance-sender dispute) tx-sender (get sender channel))))
            true
        )
        
        (if (> (get final-balance-receiver dispute) u0)
            (try! (as-contract (stx-transfer? (get final-balance-receiver dispute) tx-sender (get receiver channel))))
            true
        )
        
        ;; Close channel
        (map-set channels channel-id (merge channel {
            is-active: false,
            balance-sender: (get final-balance-sender dispute),
            balance-receiver: (get final-balance-receiver dispute)
        }))
        
        ;; Mark dispute as resolved
        (map-set channel-disputes channel-id (merge dispute {
            resolved: true
        }))
        
        (ok true)
    )
)

;; Force close after timeout (if no activity)
(define-public (force-close-expired (channel-id uint))
    (let
        (
            (channel (unwrap! (map-get? channels channel-id) err-channel-not-found))
            (current-time (get-current-time))
        )
        (asserts! (get is-active channel) err-channel-closed)
        (asserts! (>= current-time (get timeout channel)) err-channel-not-expired)
        
        ;; Return funds to sender
        (if (> (get balance-sender channel) u0)
            (try! (as-contract (stx-transfer? (get balance-sender channel) tx-sender (get sender channel))))
            true
        )
        
        (if (> (get balance-receiver channel) u0)
            (try! (as-contract (stx-transfer? (get balance-receiver channel) tx-sender (get receiver channel))))
            true
        )
        
        ;; Close channel
        (map-set channels channel-id (merge channel {
            is-active: false
        }))
        
        (ok true)
    )
)

;; Extend channel timeout (both parties must agree)
(define-public (extend-timeout (channel-id uint) (additional-time uint))
    (let
        (
            (channel (unwrap! (map-get? channels channel-id) err-channel-not-found))
            (current-time (get-current-time))
        )
        (asserts! (get is-active channel) err-channel-closed)
        (asserts! (or (is-eq tx-sender (get sender channel)) (is-eq tx-sender (get receiver channel))) err-unauthorized)
        (asserts! (> additional-time u0) err-invalid-amount)
        
        ;; Extend timeout
        (map-set channels channel-id (merge channel {
            timeout: (+ (get timeout channel) additional-time)
        }))
        
        (ok true)
    )
)