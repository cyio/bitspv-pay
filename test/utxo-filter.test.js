import { describe, expect, it } from 'vitest';

/**
 * `dropSpentOutpoints` is the piece of the phantom-UTXO fix that is pure logic.
 *
 * BananaBlocks' `/utxos` does not deduct mempool spends: an output already spent
 * by our own unconfirmed broadcast stays in the list (and usually sorts first),
 * so every send picked it up and the node rejected the whole transaction with
 * `txn-mempool-conflict`. We remember our own broadcast txids and drop their
 * inputs from the UTXO list; this function is that drop.
 */

// `src/utils/api.js` reaches localStorage at import time (apiProviderHealth reads
// the preferred provider), and the node test environment has none. Stub it before
// the dynamic import so the module graph can load.
const localStore = new Map();
globalThis.localStorage = {
  getItem: key => (localStore.has(key) ? localStore.get(key) : null),
  setItem: (key, value) => {
    localStore.set(key, String(value));
  },
  removeItem: key => {
    localStore.delete(key);
  },
  clear: () => localStore.clear(),
};

const { dropSpentOutpoints } = await import('../src/utils/api.js');

const PHANTOM = { txid: '36842d27aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', vout: 0, satoshis: 1000 };
const SECOND = { txid: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', vout: 1, satoshis: 2000 };
const THIRD = { txid: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', vout: 2, satoshis: 3000 };

const utxos = () => [PHANTOM, SECOND, THIRD];

describe('dropSpentOutpoints', () => {
  it('drops the spent outpoint and keeps the rest in order', () => {
    const result = dropSpentOutpoints(utxos(), new Set([`${PHANTOM.txid}:${PHANTOM.vout}`]));

    expect(result).toEqual([SECOND, THIRD]);
  });

  it('returns the list unchanged when nothing is spent', () => {
    expect(dropSpentOutpoints(utxos(), new Set())).toEqual(utxos());
  });

  it('returns an empty array for an empty UTXO list', () => {
    expect(dropSpentOutpoints([], new Set([`${PHANTOM.txid}:${PHANTOM.vout}`]))).toEqual([]);
  });

  it('does not drop other outputs of the same or other transactions', () => {
    // Same txid, different vout: only `txid:vout` identifies an outpoint.
    const sameTxOtherVout = new Set([`${PHANTOM.txid}:5`]);
    expect(dropSpentOutpoints(utxos(), sameTxOtherVout)).toEqual(utxos());

    const unknownTx = new Set(['ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff:0']);
    expect(dropSpentOutpoints(utxos(), unknownTx)).toEqual(utxos());
  });

  it('does not mutate the array passed in', () => {
    const input = utxos();
    const snapshot = utxos();

    dropSpentOutpoints(input, new Set([`${PHANTOM.txid}:${PHANTOM.vout}`]));
    dropSpentOutpoints(input, new Set());

    expect(input).toEqual(snapshot);
    expect(input).toHaveLength(3);
  });
});
