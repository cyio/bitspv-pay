import { describe, expect, it } from 'vitest';
import { PrivateKey } from '@bsv/sdk';

/**
 * Upgrade contract tests for the @bsv/sdk key path (key generation / ECDSA signing).
 *
 * Pairs with `test/sdk-broadcast-contract.test.js`: one pins the broadcast
 * response shape, the other pins cryptographic behavior. Both must be green
 * on any @bsv/sdk upgrade.
 *
 * If this file goes red, upstream changed cryptographic behavior (even to
 * another legitimate RFC 6979 variant): review the upstream diff of
 * `primitives/{Random,DRBG,ECDSA,PrivateKey,Polynomial}` first — do not
 * loosen the assertions.
 *
 * The golden vector was cross-verified byte-for-byte on 2026-12-14 against
 * an independent pure-Python RFC 6979 (SHA-256, low-S) implementation.
 */

// Cross-verified constants — do not recompute or modify.
const GOLDEN_KEY_HEX = '0000000000000000000000000000000000000000000000000000000000000001';
const GOLDEN_MSG = 'bitspv-audit-rfc6979';
const GOLDEN_R = '5a37e28f22d503b68dbad06a29c3536e0280d72b3ca52538ef1937d006ac54bb';
const GOLDEN_S = '0cf9f529e36f2ae6b877414ad1d0d7ccbe494161ff481ceaa5d86c4507571f87';

/** @param {BigNumber} n */
const hex64 = n => n.toString(16).padStart(64, '0');

describe('RFC 6979 deterministic-signature golden vector', () => {
  it('x=1 signs a fixed message to a known r/s (full path: utf8 → sha256 → RFC 6979 + low-S)', () => {
    const key = new PrivateKey(GOLDEN_KEY_HEX, 16);
    // PrivateKey.sign defaults to forceLowS = true and sha256-hashes the utf8
    // message first; this exact call path is the verified one.
    const sig = key.sign(GOLDEN_MSG);

    // GOLDEN_S has a leading zero nibble; toString(16) does not pad,
    // so padStart(64, '0') is required.
    expect(hex64(sig.r)).toBe(GOLDEN_R);
    expect(hex64(sig.s)).toBe(GOLDEN_S);
  });

  it('signing the same key and message is fully deterministic (byte-identical)', () => {
    const key = new PrivateKey(GOLDEN_KEY_HEX, 16);
    const a = key.sign(GOLDEN_MSG);
    const b = key.sign(GOLDEN_MSG);

    expect(hex64(a.r)).toBe(hex64(b.r));
    expect(hex64(a.s)).toBe(hex64(b.s));
  });

  it('a different message yields a different nonce (r must differ — no nonce reuse)', () => {
    const key = new PrivateKey(GOLDEN_KEY_HEX, 16);
    const other = key.sign(`${GOLDEN_MSG}-2`);

    expect(hex64(other.r)).not.toBe(GOLDEN_R);
  });
});

describe('fromRandom entropy channel', () => {
  it('one fromRandom call samples exactly 32 bytes from crypto.getRandomValues', () => {
    // Meaning: one key generation = exactly one 32-byte CSPRNG sample. Turns
    // red if a future bundle swaps the entropy source via a polyfill/shim,
    // or if upstream changes the sampling width.
    const real = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
    const calls = [];
    globalThis.crypto.getRandomValues = arr => {
      calls.push(arr.length);
      return real(arr);
    };
    try {
      PrivateKey.fromRandom();
    } finally {
      globalThis.crypto.getRandomValues = real;
    }

    expect(calls).toEqual([32]);
  });

  it('generated keys are all valid, non-zero, and distinct', () => {
    const wifs = new Set();
    for (let i = 0; i < 10; i++) {
      const key = PrivateKey.fromRandom();
      expect(key.isValid()).toBe(true);
      expect(key.isZero()).toBe(false);
      wifs.add(key.toWif());
    }
    expect(wifs.size).toBe(10);
  });
});
