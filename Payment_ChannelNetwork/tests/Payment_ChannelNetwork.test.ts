import { describe, expect, it, beforeEach } from 'vitest';
import { Cl } from '@stacks/transactions';

const accounts = simnet.getAccounts();
const deployer = accounts.get('deployer')!;
const sender = accounts.get('wallet_1')!;
const receiver = accounts.get('wallet_2')!;

describe('Payment Channel Network', () => {
  const contractName = 'Payment_ChannelNetwork';
  
  beforeEach(() => {
    simnet.setEpoch('3.0');
  });

  describe('Channel Opening', () => {
    it('should open a new payment channel successfully', () => {
      const deposit = 1000000; // 1 STX
      const duration = 604800; // 7 days
      const timestamp = 1700000000;

      const { result } = simnet.callPublicFn(
        contractName,
        'open-channel',
        [
          Cl.principal(receiver),
          Cl.uint(deposit),
          Cl.uint(duration),
          Cl.uint(timestamp)
        ],
        sender
      );

      expect(result).toBeOk(Cl.uint(1)); // First channel ID
    });

    it('should fail when deposit is zero', () => {
      const { result } = simnet.callPublicFn(
        contractName,
        'open-channel',
        [
          Cl.principal(receiver),
          Cl.uint(0),
          Cl.uint(604800),
          Cl.uint(1700000000)
        ],
        sender
      );

      expect(result).toBeErr(Cl.uint(107)); // err-invalid-amount
    });

    it('should fail when sender equals receiver', () => {
      const { result } = simnet.callPublicFn(
        contractName,
        'open-channel',
        [
          Cl.principal(sender),
          Cl.uint(1000000),
          Cl.uint(604800),
          Cl.uint(1700000000)
        ],
        sender
      );

      expect(result).toBeErr(Cl.uint(108)); // err-unauthorized
    });
  });

  describe('Channel Queries', () => {
    it('should retrieve channel information', () => {
      // Open channel first
      simnet.callPublicFn(
        contractName,
        'open-channel',
        [
          Cl.principal(receiver),
          Cl.uint(1000000),
          Cl.uint(604800),
          Cl.uint(1700000000)
        ],
        sender
      );

      const { result } = simnet.callReadOnlyFn(
        contractName,
        'get-channel',
        [Cl.uint(1)],
        sender
      );

      expect(result).toBeSome(
        Cl.tuple({
          sender: Cl.principal(sender),
          receiver: Cl.principal(receiver),
          'total-deposit': Cl.uint(1000000),
          'balance-sender': Cl.uint(1000000),
          'balance-receiver': Cl.uint(0),
          nonce: Cl.uint(0),
          timeout: Cl.uint(1700604800),
          'is-active': Cl.bool(true),
          'created-at': Cl.uint(1700000000)
        })
      );
    });

    it('should check if channel is expired', () => {
      simnet.callPublicFn(
        contractName,
        'open-channel',
        [
          Cl.principal(receiver),
          Cl.uint(1000000),
          Cl.uint(604800),
          Cl.uint(1700000000)
        ],
        sender
      );

      // Check before expiry
      const resultBefore = simnet.callReadOnlyFn(
        contractName,
        'is-channel-expired',
        [Cl.uint(1), Cl.uint(1700300000)],
        sender
      );
      expect(resultBefore.result).toBeOk(Cl.bool(false));

      // Check after expiry
      const resultAfter = simnet.callReadOnlyFn(
        contractName,
        'is-channel-expired',
        [Cl.uint(1), Cl.uint(1700700000)],
        sender
      );
      expect(resultAfter.result).toBeOk(Cl.bool(true));
    });
  });

  describe('Deposit to Channel', () => {
    it('should allow sender to add funds', () => {
      // Open channel
      simnet.callPublicFn(
        contractName,
        'open-channel',
        [
          Cl.principal(receiver),
          Cl.uint(1000000),
          Cl.uint(604800),
          Cl.uint(1700000000)
        ],
        sender
      );

      // Add more funds
      const { result } = simnet.callPublicFn(
        contractName,
        'deposit-to-channel',
        [
          Cl.uint(1),
          Cl.uint(500000),
          Cl.uint(1700100000)
        ],
        sender
      );

      expect(result).toBeOk(Cl.bool(true));

      // Verify updated balance
      const channel = simnet.callReadOnlyFn(
        contractName,
        'get-channel',
        [Cl.uint(1)],
        sender
      );

      expect(channel.result).toBeSome(
        Cl.tuple({
          sender: Cl.principal(sender),
          receiver: Cl.principal(receiver),
          'total-deposit': Cl.uint(1500000),
          'balance-sender': Cl.uint(1500000),
          'balance-receiver': Cl.uint(0),
          nonce: Cl.uint(0),
          timeout: Cl.uint(1700604800),
          'is-active': Cl.bool(true),
          'created-at': Cl.uint(1700000000)
        })
      );
    });

    it('should fail when channel is expired', () => {
      simnet.callPublicFn(
        contractName,
        'open-channel',
        [
          Cl.principal(receiver),
          Cl.uint(1000000),
          Cl.uint(604800),
          Cl.uint(1700000000)
        ],
        sender
      );

      const { result } = simnet.callPublicFn(
        contractName,
        'deposit-to-channel',
        [
          Cl.uint(1),
          Cl.uint(500000),
          Cl.uint(1800000000) // After timeout
        ],
        sender
      );

      expect(result).toBeErr(Cl.uint(104)); // err-channel-expired
    });
  });

  describe('Cooperative Close', () => {
    it('should close channel with agreed balances', () => {
      // Open channel
      simnet.callPublicFn(
        contractName,
        'open-channel',
        [
          Cl.principal(receiver),
          Cl.uint(1000000),
          Cl.uint(604800),
          Cl.uint(1700000000)
        ],
        sender
      );

      // Cooperative close
      const { result } = simnet.callPublicFn(
        contractName,
        'cooperative-close',
        [
          Cl.uint(1),
          Cl.uint(600000),  // Sender gets 0.6 STX
          Cl.uint(400000),  // Receiver gets 0.4 STX
          Cl.uint(5)        // Final nonce
        ],
        sender
      );

      expect(result).toBeOk(Cl.bool(true));

      // Verify channel is closed
      const channel = simnet.callReadOnlyFn(
        contractName,
        'get-channel',
        [Cl.uint(1)],
        sender
      );

      const channelData = channel.result as any;
      expect(channelData.value.data['is-active']).toStrictEqual(Cl.bool(false));
    });

    it('should fail if balances do not match deposit', () => {
      simnet.callPublicFn(
        contractName,
        'open-channel',
        [
          Cl.principal(receiver),
          Cl.uint(1000000),
          Cl.uint(604800),
          Cl.uint(1700000000)
        ],
        sender
      );

      const { result } = simnet.callPublicFn(
        contractName,
        'cooperative-close',
        [
          Cl.uint(1),
          Cl.uint(700000),
          Cl.uint(400000), // Total = 1100000 (wrong)
          Cl.uint(5)
        ],
        sender
      );

      expect(result).toBeErr(Cl.uint(107)); // err-invalid-amount
    });
  });

  describe('Dispute Resolution', () => {
    it('should initiate and finalize dispute', () => {
      // Open channel
      simnet.callPublicFn(
        contractName,
        'open-channel',
        [
          Cl.principal(receiver),
          Cl.uint(1000000),
          Cl.uint(604800),
          Cl.uint(1700000000)
        ],
        sender
      );

      // Initiate dispute
      const initiateResult = simnet.callPublicFn(
        contractName,
        'initiate-dispute',
        [
          Cl.uint(1),
          Cl.uint(700000),
          Cl.uint(300000),
          Cl.uint(3),
          Cl.uint(1700100000)
        ],
        sender
      );

      expect(initiateResult.result).toBeOk(Cl.bool(true));

      // Finalize after 24 hours
      const finalizeResult = simnet.callPublicFn(
        contractName,
        'finalize-dispute',
        [
          Cl.uint(1),
          Cl.uint(1700186401) // 24 hours + 1 second later
        ],
        sender
      );

      expect(finalizeResult.result).toBeOk(Cl.bool(true));
    });

    it('should fail to finalize before challenge period', () => {
      simnet.callPublicFn(
        contractName,
        'open-channel',
        [
          Cl.principal(receiver),
          Cl.uint(1000000),
          Cl.uint(604800),
          Cl.uint(1700000000)
        ],
        sender
      );

      simnet.callPublicFn(
        contractName,
        'initiate-dispute',
        [
          Cl.uint(1),
          Cl.uint(700000),
          Cl.uint(300000),
          Cl.uint(3),
          Cl.uint(1700100000)
        ],
        sender
      );

      // Try to finalize too early
      const { result } = simnet.callPublicFn(
        contractName,
        'finalize-dispute',
        [
          Cl.uint(1),
          Cl.uint(1700150000) // Only 14 hours later
        ],
        sender
      );

      expect(result).toBeErr(Cl.uint(105)); // err-channel-not-expired
    });
  });

  describe('Force Close', () => {
    it('should force close expired channel', () => {
      simnet.callPublicFn(
        contractName,
        'open-channel',
        [
          Cl.principal(receiver),
          Cl.uint(1000000),
          Cl.uint(604800),
          Cl.uint(1700000000)
        ],
        sender
      );

      // Force close after timeout
      const { result } = simnet.callPublicFn(
        contractName,
        'force-close-expired',
        [
          Cl.uint(1),
          Cl.uint(1700700000) // After timeout
        ],
        sender
      );

      expect(result).toBeOk(Cl.bool(true));
    });

    it('should fail to force close before expiry', () => {
      simnet.callPublicFn(
        contractName,
        'open-channel',
        [
          Cl.principal(receiver),
          Cl.uint(1000000),
          Cl.uint(604800),
          Cl.uint(1700000000)
        ],
        sender
      );

      const { result } = simnet.callPublicFn(
        contractName,
        'force-close-expired',
        [
          Cl.uint(1),
          Cl.uint(1700100000) // Before timeout
        ],
        sender
      );

      expect(result).toBeErr(Cl.uint(105)); // err-channel-not-expired
    });
  });

  describe('Extend Timeout', () => {
    it('should extend channel timeout', () => {
      simnet.callPublicFn(
        contractName,
        'open-channel',
        [
          Cl.principal(receiver),
          Cl.uint(1000000),
          Cl.uint(604800),
          Cl.uint(1700000000)
        ],
        sender
      );

      const { result } = simnet.callPublicFn(
        contractName,
        'extend-timeout',
        [
          Cl.uint(1),
          Cl.uint(86400) // Add 1 day
        ],
        sender
      );

      expect(result).toBeOk(Cl.bool(true));

      // Verify new timeout
      const channel = simnet.callReadOnlyFn(
        contractName,
        'get-channel',
        [Cl.uint(1)],
        sender
      );

      const channelData = channel.result as any;
      expect(channelData.value.data.timeout).toStrictEqual(
        Cl.uint(1700691200) // Original + 1 day
      );
    });
  });
});