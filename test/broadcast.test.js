import { describe, expect, it, vi } from 'vitest';
import {
  broadcastWithGuard,
  isAlreadyAcceptedError,
  parseArcBroadcastStatus,
  withTimeout,
} from '../src/utils/broadcast.js';

/**
 * 广播层是钱包的 P0 面：历史上 ARC 响应解析回归曾让「已上链」的交易被判成失败，
 * 用户重试 → 重复付费。这些用例把当时的每条失败路径固定下来，改广播层必须先让它们绿。
 */

const TXID = '11'.repeat(32);
const TX_HEX = '01000000000000000000';

/** @param {Record<string, any>} [overrides] */
const makeDeps = (overrides = {}) => ({
  txid: TXID,
  txHex: TX_HEX,
  broadcast: vi.fn(async () => ({ status: 'success', txid: TXID, message: 'SEEN_ON_NETWORK 200' })),
  isOnChain: vi.fn(async () => false),
  fallbackBroadcast: vi.fn(async () => ({ ok: true })),
  onGuardHit: vi.fn(),
  ...overrides,
});

describe('parseArcBroadcastStatus', () => {
  it('maps the leading ARC word to the three UI states', () => {
    expect(parseArcBroadcastStatus('RECEIVED 200')).toBe('pending');
    expect(parseArcBroadcastStatus('SEEN_ON_NETWORK')).toBe('seen');
    expect(parseArcBroadcastStatus('MINED in block 800000')).toBe('mined');
  });

  it('returns undefined instead of guessing', () => {
    expect(parseArcBroadcastStatus(undefined)).toBeUndefined();
    expect(parseArcBroadcastStatus('')).toBeUndefined();
    expect(parseArcBroadcastStatus('SOMETHING_NEW')).toBeUndefined();
  });
});

describe('withTimeout', () => {
  it('rejects when the wait exceeds the budget', async () => {
    await expect(withTimeout(new Promise(() => {}), 5)).rejects.toThrow('Timed out after 5ms');
  });

  it('does not surface a late rejection after the timeout', async () => {
    const unhandled = [];
    const onUnhandled = reason => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      let rejectLate = () => {};
      const primary = new Promise((_, reject) => {
        rejectLate = reject;
      });
      const result = broadcastWithGuard(makeDeps({ broadcast: () => primary, timeoutMs: 5 }));
      await expect(result).resolves.toEqual({ txid: TXID });
      rejectLate(new Error('late failure from the primary channel'));
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('broadcastWithGuard', () => {
  it('returns the locally computed txid and the parsed status on primary success', async () => {
    const deps = makeDeps();

    await expect(broadcastWithGuard(deps)).resolves.toEqual({ txid: TXID, broadcastStatus: 'seen' });
    expect(deps.isOnChain).not.toHaveBeenCalled();
    expect(deps.fallbackBroadcast).not.toHaveBeenCalled();
  });

  it('still succeeds when the response carries no recognizable status word', async () => {
    const deps = makeDeps({
      broadcast: vi.fn(async () => ({ status: 'success', txid: TXID, message: '' })),
    });

    await expect(broadcastWithGuard(deps)).resolves.toEqual({ txid: TXID });
  });

  it('treats an on-chain transaction as success when the primary channel reports failure', async () => {
    const deps = makeDeps({
      broadcast: vi.fn(async () => ({ status: 'error', code: 'ERR_INVALID_RESPONSE' })),
      isOnChain: vi.fn(async () => true),
    });

    await expect(broadcastWithGuard(deps)).resolves.toEqual({ txid: TXID });
    expect(deps.isOnChain).toHaveBeenCalledWith(TXID);
    expect(deps.fallbackBroadcast).not.toHaveBeenCalled();
    expect(deps.onGuardHit).toHaveBeenCalledTimes(1);
  });

  it('falls back to the second channel when the transaction is not on-chain', async () => {
    const deps = makeDeps({ broadcast: vi.fn(async () => ({ status: 'error', code: '500' })) });

    await expect(broadcastWithGuard(deps)).resolves.toEqual({ txid: TXID });
    expect(deps.fallbackBroadcast).toHaveBeenCalledWith(TX_HEX);
    expect(deps.onGuardHit).not.toHaveBeenCalled();
  });

  it('falls back when the primary channel times out', async () => {
    const deps = makeDeps({ broadcast: () => new Promise(() => {}), timeoutMs: 5 });

    await expect(broadcastWithGuard(deps)).resolves.toEqual({ txid: TXID });
    expect(deps.fallbackBroadcast).toHaveBeenCalledWith(TX_HEX);
  });

  it('still falls back when the existence check itself fails', async () => {
    const deps = makeDeps({
      broadcast: vi.fn(async () => {
        throw new Error('network down');
      }),
      isOnChain: vi.fn(async () => {
        throw new Error('provider unavailable');
      }),
    });

    await expect(broadcastWithGuard(deps)).resolves.toEqual({ txid: TXID });
    expect(deps.fallbackBroadcast).toHaveBeenCalledWith(TX_HEX);
  });

  it('counts "already in the mempool" from the fallback as success', async () => {
    const deps = makeDeps({
      broadcast: vi.fn(async () => ({ status: 'error', code: '500' })),
      fallbackBroadcast: vi.fn(async () => {
        throw new Error('Failed to broadcast transaction: 400 Bad Request txn-already-in-mempool');
      }),
    });

    await expect(broadcastWithGuard(deps)).resolves.toEqual({ txid: TXID });
    expect(deps.onGuardHit).toHaveBeenCalledTimes(1);
  });

  it('surfaces a real fallback failure instead of pretending it worked', async () => {
    const deps = makeDeps({
      broadcast: vi.fn(async () => ({ status: 'error', code: '500' })),
      fallbackBroadcast: vi.fn(async () => {
        throw new Error('Failed to broadcast transaction: 400 Bad Request txn-mempool-conflict');
      }),
    });

    await expect(broadcastWithGuard(deps)).rejects.toThrow('txn-mempool-conflict');
  });
});

describe('isAlreadyAcceptedError', () => {
  it('recognizes the duplicate-submit wordings', () => {
    expect(isAlreadyAcceptedError(new Error('Transaction already in the mempool'))).toBe(true);
    expect(isAlreadyAcceptedError('error: txn-already-known')).toBe(true);
    expect(isAlreadyAcceptedError(new Error('txn-already-in-mempool'))).toBe(true);
  });

  it('does not swallow double-spend or unrelated errors', () => {
    expect(isAlreadyAcceptedError(new Error('txn-mempool-conflict'))).toBe(false);
    expect(isAlreadyAcceptedError(new Error('400 Bad Request'))).toBe(false);
    expect(isAlreadyAcceptedError(undefined)).toBe(false);
  });
});
