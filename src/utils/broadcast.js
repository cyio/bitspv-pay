/**
 * 广播层：SDK 主通道 → 上链存在性护栏 → 兜底通道。
 *
 * 这一层只做一件事：把一笔已签名的交易送到网络，并如实告诉调用方结果。
 * 它不构建交易、不签名、不发通知；所有外部依赖（广播、查链、兜底）由调用方注入，
 * 这样 test/broadcast.test.js 才能把每一条失败路径都跑一遍。
 *
 * 不变量（改动这里前先读 test/broadcast.test.js）：
 *  1. 广播是否成功不以「上游响应能解析」为准——txid 由调用方在本地算出；
 *  2. 主通道报错/超时 ≠ 交易没上链，必须先查链上是否存在；
 *  3. 只有「查不到」才走兜底；兜底重播同一份签名字节，与主通道同 txid，天然幂等；
 *  4. 任何时候都不能把一笔已上链的交易判成失败（历史 P0：解析回归导致重复付费）。
 */

/** 广播等待上限：超时只是停止等待，不 abort 底层请求（请求可能稍后才被 ARC / WoC 接受）。 */
export const BROADCAST_TIMEOUT_MS = 15000;

/**
 * 只给等待设上限，超时后不再等结果。
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @returns {Promise<T>}
 */
export const withTimeout = (promise, ms) => {
    return new Promise((resolve, reject) => {
        // Both handlers stay attached to `promise`, so a late rejection after the
        // timeout never surfaces as an unhandled rejection.
        const timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);
        promise.then(
            value => {
                clearTimeout(timer);
                resolve(value);
            },
            error => {
                clearTimeout(timer);
                reject(error);
            }
        );
    });
};

// ARC 广播成功响应的 message 形如 "RECEIVED …" / "SEEN_ON_NETWORK …" / "MINED …"，状态就在第一个词。
const ARC_PENDING_STATUSES = new Set(['RECEIVED', 'SENT_TO_NETWORK', 'ANNOUNCED_TO_NETWORK', 'ACCEPTED_BY_NETWORK', 'PENDING_RETRY', 'UNKNOWN']);
const ARC_SEEN_STATUSES = new Set(['SEEN_ON_NETWORK', 'SEEN_MULTIPLE_NODES', 'STORED', 'SUCCESS']);
const ARC_MINED_STATUSES = new Set(['MINED', 'IMMUTABLE']);

/**
 * 从 ARC 广播结果 message 的第一个词解析状态，归一成 pending / seen / mined 三档。
 * 大小写不敏感；message 为空、非字符串或不在名单里时返回 undefined。
 * @param {unknown} message
 * @returns {'pending' | 'seen' | 'mined' | undefined}
 */
export const parseArcBroadcastStatus = (message) => {
    if (typeof message !== 'string') return undefined;
    const firstWord = message.trim().split(/\s+/)[0];
    if (!firstWord) return undefined;
    const status = firstWord.toUpperCase();
    if (ARC_PENDING_STATUSES.has(status)) return 'pending';
    if (ARC_SEEN_STATUSES.has(status)) return 'seen';
    if (ARC_MINED_STATUSES.has(status)) return 'mined';
    return undefined;
};

// 兜底通道重复提交同一笔交易时，节点会用这些措辞告诉我们"它已经在内存池里了"。
// 这不是失败，正是我们要的结果——和"double spend"/"conflict" 必须区分开。
const ALREADY_ACCEPTED_PATTERNS = [
    /already in the mempool/i,
    /already in mempool/i,
    /txn-already-known/i,
    /txn-already-in-mempool/i,
];

/**
 * 兜底通道的报错是否是"这笔交易已经被接受过了"。
 * @param {unknown} error
 * @returns {boolean}
 */
export const isAlreadyAcceptedError = (error) => {
    const message = String(error instanceof Error ? error.message : (error ?? ''));
    return ALREADY_ACCEPTED_PATTERNS.some(pattern => pattern.test(message));
};

/**
 * 三层广播。
 *
 * @param {Object}   params
 * @param {string}   params.txid                本地算出的 txid（不依赖任何响应）
 * @param {string}   params.txHex               已签名的裸交易 hex，兜底通道原样重播
 * @param {() => Promise<any>} params.broadcast 主通道（SDK 默认 broadcaster）
 * @param {(txid: string) => Promise<boolean>} params.isOnChain 上链存在性查询
 * @param {(txHex: string) => Promise<unknown>} params.fallbackBroadcast 兜底通道
 * @param {number}   [params.timeoutMs]
 * @param {(message: string, error: unknown) => void} [params.onGuardHit] 护栏命中时的告警出口
 * @returns {Promise<{txid: string, broadcastStatus?: 'pending' | 'seen' | 'mined'}>}
 */
export const broadcastWithGuard = async ({
    txid,
    txHex,
    broadcast,
    isOnChain,
    fallbackBroadcast,
    timeoutMs = BROADCAST_TIMEOUT_MS,
    onGuardHit = (message, error) => console.warn(message, error),
}) => {
    /** @type {'pending' | 'seen' | 'mined' | undefined} */
    let broadcastStatus;

    try {
        const result = await withTimeout(broadcast(), timeoutMs);
        broadcastStatus = parseArcBroadcastStatus(result?.message);
        // 只有 status === 'success' 才算主通道成功；其它形状按失败走护栏。
        if (result?.status !== 'success') {
            throw new Error(`Unexpected broadcast result: ${JSON.stringify(result)?.slice(0, 200)}`);
        }
    } catch (primaryError) {
        // 主通道抛错/超时 ≠ 交易没上链（历史事故：解析 bug 曾把成功广播误判失败）。
        // 护栏查询自己也可能失败——查不到就当"不确定"，继续走兜底，而不是直接判失败。
        let onChain = false;
        try {
            onChain = await isOnChain(txid);
        } catch {
            onChain = false;
        }

        if (onChain) {
            onGuardHit('Primary broadcast reported failure but the transaction is on-chain:', primaryError);
        } else {
            try {
                await fallbackBroadcast(txHex);
            } catch (fallbackError) {
                // 兜底也报"已在内存池"说明交易已被接受，只是我们发现得晚。
                if (!isAlreadyAcceptedError(fallbackError)) throw fallbackError;
                onGuardHit('Fallback broadcast reported an already-accepted transaction:', fallbackError);
            }
        }
    }

    return { txid, ...(broadcastStatus ? { broadcastStatus } : {}) };
};
