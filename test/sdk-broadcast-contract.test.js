import { describe, expect, it } from 'vitest';
import { ARC, Transaction, defaultBroadcaster } from '@bsv/sdk';
import { parseArcBroadcastStatus } from '../src/utils/broadcast.js';

/**
 * @bsv/sdk 广播响应形状的契约测试。
 *
 * 这个文件存在的唯一理由：2026-12 的 P0 是 SDK 2.8.x 把 ARC 的
 * `"competingTxs": null` 判成非法响应——交易其实已上链，钱包却报失败。
 * SDK 4.2.0 修了这个问题，本仓又精确 pin 住版本，但**升级 SDK 时这条回归可能再回来**。
 * 升版本时先跑这个文件：它直接驱动 SDK 的 ARC broadcaster（HTTP 客户端是假的），
 * 断言我们依赖的字段（status / txid / message）在真实响应形状下仍然存在。
 */

const ARC_URL = 'https://arc.gorillapool.io';

const baseTx = () => {
  const tx = new Transaction();
  tx.version = 1;
  return tx;
};

/** @param {{ ok?: boolean, status?: number, data?: any }} response */
const arcReturning = ({ ok = true, status = 200, data }) =>
  new ARC(ARC_URL, {
    deploymentId: 'pay-contract-tests',
    httpClient: {
      request: async () => ({ ok, status, data }),
    },
  });

const successBody = txid => ({
  txid,
  txStatus: 'SEEN_ON_NETWORK',
  extraInfo: '',
  // ARC 在没有竞争交易时返回 null；这就是历史上被解析器判成非法的那个字段。
  competingTxs: null,
});

describe('default broadcaster', () => {
  it('still points at ARC (GorillaPool)', () => {
    expect(defaultBroadcaster().URL).toBe(ARC_URL);
  });
});

describe('ARC success shape', () => {
  it('accepts competingTxs: null and keeps the status word in message', async () => {
    const tx = baseTx();
    const arc = arcReturning({ data: successBody(tx.id('hex')) });

    const result = await tx.broadcast(arc);

    expect(result.status).toBe('success');
    expect(result.txid).toBe(tx.id('hex'));
    expect(parseArcBroadcastStatus(result.message)).toBe('seen');
  });

  it('reports RECEIVED as pending, not as a failure', async () => {
    const tx = baseTx();
    const arc = arcReturning({
      data: { txid: tx.id('hex'), txStatus: 'RECEIVED', extraInfo: '', competingTxs: null },
    });

    const result = await tx.broadcast(arc);

    expect(result.status).toBe('success');
    expect(parseArcBroadcastStatus(result.message)).toBe('pending');
  });
});

describe('ARC failure shapes', () => {
  it('returns status: error for a rejected transaction (so the guard layer runs)', async () => {
    const tx = baseTx();
    const arc = arcReturning({
      data: { txid: tx.id('hex'), txStatus: 'DOUBLE_SPEND_ATTEMPTED', extraInfo: 'conflict' },
    });

    const result = await tx.broadcast(arc);

    expect(result.status).toBe('error');
    expect(result.code).toBe('DOUBLE_SPEND_ATTEMPTED');
  });

  it('returns status: error for an HTTP failure', async () => {
    const tx = baseTx();
    const arc = arcReturning({ ok: false, status: 500, data: { detail: 'internal error' } });

    const result = await tx.broadcast(arc);

    expect(result.status).toBe('error');
  });

  it('rejects a response that acknowledges a different txid', async () => {
    const tx = baseTx();
    const arc = arcReturning({ data: successBody('22'.repeat(32)) });

    const result = await tx.broadcast(arc);

    expect(result.status).toBe('error');
  });
});
