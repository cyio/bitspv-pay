// Constants
import { Transaction } from '@bsv/sdk';
import { updateProviderHealth, getRecommendedProvider } from './apiProviderHealth';

const WOC_API_BASE = import.meta.env.PROD ? 'https://api.whatsonchain.com' : '/whatsonchain';
const BANANABLOCKS_API_BASE = 'https://bananablocks.com/api/v1';
const BANANABLOCKS_WOC_API_BASE = `${BANANABLOCKS_API_BASE}/bsv/main`;

const WHATS_ON_CHAIN_API = `${WOC_API_BASE}/v1/bsv/main/tx/raw`;
const BITAILS_BROADCAST_API = 'https://api.bitails.io/tx/broadcast';
const BITAILS_DOWNLOAD_TX_API = 'https://api.bitails.io/download/tx';
const WHATS_ON_CHAIN_TX_API = `${WOC_API_BASE}/v1/bsv/main/tx`;
const WHATS_ON_CHAIN_TX_BATCH_API = `${WOC_API_BASE}/v1/bsv/main/tx/hash`;
const BITAILS_TX_OUTPUTS_API = 'https://api.bitails.io/tx';
const WHATS_ON_CHAIN_ADDRESS_BALANCE_API = `${WOC_API_BASE}/v1/bsv`;
const BITAILS_ADDRESS_BALANCE_API = 'https://api.bitails.io/address';
const TAAL_API_BASE = import.meta.env.PROD ? 'https://api.taal.com/v1' : '/api-taal';
const ARC_API_BASE = import.meta.env.PROD ? 'https://arc.taal.com/v1' : '/api-arc';
const BEEF_NETWORK_API = 'https://beef.xn--nda.network';
const WHATS_ON_CHAIN_MINER_FEES_API = `${WOC_API_BASE}/v1/bsv/main/miner/fees`;
const WHATS_ON_CHAIN_ADDRESS_HISTORY_API =
  `${WOC_API_BASE}/v1/bsv/main/addresses/history/all`;
const WHATS_ON_CHAIN_EXCHANGE_RATE_API = `${WOC_API_BASE}/v1/bsv/main/exchangerate`;


const EXCHANGE_RATE_CACHE_KEY = 'exchange_rate_cache_v1';
const EXCHANGE_RATE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 分钟后视为过期，后台重新拉取
const EXCHANGE_RATE_TIMEOUT_MS = 6000;

/**
 * 读取缓存的汇率。数据损坏或 localStorage 不可用时按「无缓存」处理。
 * @returns {{ rate: number, ts: number } | null}
 */
function getCachedExchangeRate() {
  try {
    const cached = JSON.parse(localStorage.getItem(EXCHANGE_RATE_CACHE_KEY) || 'null');
    const rate = Number(cached?.rate);
    if (!Number.isFinite(rate) || rate <= 0) return null;
    return { rate, ts: Number(cached?.ts) || 0 };
  } catch {
    return null;
  }
}

/**
 * @param {{ rate: number, ts: number } | null} [cached]
 * @returns {boolean}
 */
function isExchangeRateCacheFresh(cached = getCachedExchangeRate()) {
  return !!cached && Date.now() - cached.ts < EXCHANGE_RATE_CACHE_TTL_MS;
}

function cacheExchangeRate(rate) {
  try {
    localStorage.setItem(EXCHANGE_RATE_CACHE_KEY, JSON.stringify({ rate, ts: Date.now() }));
  } catch {
    // 隐私模式 / 配额满：缓存失败不影响本次返回值。
  }
}

/**
 * 从一个来源拉汇率，带超时；返回的数据保证 rate 是正数。
 * @param {string} url
 * @param {string} source - 仅用于错误信息
 */
async function fetchExchangeRate(url, source) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EXCHANGE_RATE_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(
        `Failed to fetch exchange rate from ${source}: ${response.status} ${response.statusText}`
      );
    }
    const data = await response.json();
    const rate = Number.parseFloat(data?.rate);
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error(`Invalid exchange rate from ${source}: ${JSON.stringify(data)}`);
    }
    return { ...data, rate };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches the current BSV exchange rate: BananaBlocks first, WhatsOnChain as
 * fallback. Successful results are cached in localStorage.
 * @returns {Promise<Object>} The exchange rate data (rate is a number).
 */
async function getExchangeRate() {
  try {
    const data = await fetchExchangeRate(`${BANANABLOCKS_API_BASE}/exchangerate`, 'bananablocks');
    cacheExchangeRate(data.rate);
    return data;
  } catch (primaryError) {
    console.warn('BananaBlocks exchange rate failed, falling back to WhatsOnChain:', primaryError);
    const data = await fetchExchangeRate(WHATS_ON_CHAIN_EXCHANGE_RATE_API, 'whatsonchain');
    cacheExchangeRate(data.rate);
    return data;
  }
}

/**
 * Broadcasts a BSV transaction to the network using WhatsOnChain API
 * @param {string} txHex - The raw transaction hex string to broadcast
 * @returns {Promise<Response>} The response from the broadcast API
 * @throws {Error} If the broadcast fails or if txHex is invalid
 */
async function broadcastTransaction(txHex) {
  if (!txHex || typeof txHex !== 'string') {
    throw new Error('Invalid transaction hex: must be a non-empty string');
  }

  try {
    const response = await fetch(`${BANANABLOCKS_API_BASE}/tx/broadcast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawtx: txHex }),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(
        `Failed to broadcast transaction: ${response.status} ${response.statusText} ` + errorData
      );
    }

    return response.json();
  } catch (error) {
    if (error.message.includes('Failed to broadcast')) {
      throw error;
    }
    throw new Error(`Error broadcasting transaction: ${error.message}`);
  }
}

/**
 * Broadcasts a BSV transaction to the network using the Bitails API.
 * @param {string} txHex - The raw transaction hex string to broadcast.
 * @returns {Promise<Response>} The response from the broadcast API.
 * @throws {Error} If the broadcast fails or if txHex is invalid.
 */
async function broadcastTransactionWithBitails(txHex) {
  if (!txHex || typeof txHex !== 'string') {
    throw new Error('Invalid transaction hex: must be a non-empty string');
  }

  try {
    const response = await fetch(BITAILS_BROADCAST_API, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ raw: txHex }),
    });
    const result = await response.json();
    // Check for unknown errors
    if (result.error && result.error.code !== 0 && result.error.code !== -27) {
      throw new Error(`Bitails API returned an error: ${JSON.stringify(result.error)}`);
    }
    if (!response.ok) {
      throw new Error(
        `Failed to broadcast transaction: ${response.status} ${response.statusText} ` +
          JSON.stringify(result)
      );
    }

    return result;
  } catch (error) {
    if (error.message.includes('Failed to broadcast transaction')) {
      throw error;
    }
    throw new Error(`Error broadcasting transaction: ${error.message}`);
  }
}

/**
 * 直接向 WhatsOnChain 提交裸交易 hex 广播。
 *
 * 这是浏览器端唯一可靠的广播路径：SDK 的默认 broadcaster 是 ARC(GorillaPool)，
 * 其响应固定带 `"competingTxs": null`，SDK 的响应校验会因此报错（交易实际已上链）；
 * BananaBlocks 的广播路由对浏览器外域 Origin 一律 403，Bitails 同理。
 *
 * @param {string} txHex - 原始交易十六进制字符串
 * @returns {Promise<{ok: true}>} 2xx 即视为广播被接受
 * @throws {Error} txHex 非法或 API 返回非 2xx 时抛出（含状态码与截断后的响应正文）
 */
async function broadcastRawTransaction(txHex) {
  if (!txHex || typeof txHex !== 'string') {
    throw new Error('Invalid transaction hex: must be a non-empty string');
  }

  const response = await fetch(WHATS_ON_CHAIN_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ txhex: txHex }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const detail = body.length > 300 ? `${body.slice(0, 300)}…` : body;
    throw new Error(
      `Failed to broadcast transaction: ${response.status} ${response.statusText} ${detail}`.trim()
    );
  }

  return { ok: true };
}

/**
 * 获取原始交易的十六进制字符串，支持多个来源，任一成功即返回。
 * @param {string} txid - 交易 ID
 * @returns {Promise<string>} 原始交易的十六进制字符串
 * @throws {Error} 如果所有来源都失败
 */
const getSourceTransaction = async txid => {
  const provider = getRecommendedProvider();
  if (!provider) {
    throw new Error(`No healthy service provider available for source transaction check for txid: ${txid}`);
  }

  const sourceApiEndpoints = {
    bananablocks: {
      url: `${BANANABLOCKS_API_BASE}/tx/${txid}/hex`,
      transform: data => data,
    },
    whatsOnChain: {
      url: `${WHATS_ON_CHAIN_TX_API}/${txid}/hex`,
      transform: data => data,
    },
    bitails: {
      url: `${BITAILS_DOWNLOAD_TX_API}/${txid}/hex`,
      transform: data => data,
    },
  };

  const currentSourceApi = sourceApiEndpoints[provider.name] || Object.values(sourceApiEndpoints)[0];

  const startTime = Date.now();
  try {
    const response = await fetch(currentSourceApi.url);
    const endTime = Date.now();
    const latency = endTime - startTime;

    if (!response.ok) {
      const errorData = await response.text().catch(() => ({}));
      console.warn(`API ${provider.name} (${currentSourceApi.url}) failed: ${response.status} ${response.statusText}. Data: ${errorData}. Updating health.`);
      updateProviderHealth(provider.name, false, latency);
      throw new Error(`Failed to fetch source transaction from ${provider.name}: ${response.status} ${response.statusText}`);
    }

    const data = await response.text();
    const txHex = currentSourceApi.transform(data);
    
    if (typeof txHex !== 'string' || !txHex) {
      throw new Error('Received unexpected data format or empty data from API');
    }

    updateProviderHealth(provider.name, true, latency);
    return txHex;

  } catch (error) {
    const endTime = Date.now();
    const latency = endTime - startTime;
    console.error(`Error fetching source transaction from ${provider.name} (${sourceApiEndpoints[provider.name]?.url || 'N/A'}):`, error);
    updateProviderHealth(provider.name, false, latency);
    throw new Error(`Failed to fetch source transaction: ${error.message}`);
  }
};

const getOpReturnFromBittails = async txid => {
  try {
    const response = await fetch(`${BITAILS_TX_OUTPUTS_API}/${txid}/outputs/0/10`);
    if (response.status !== 200) {
      throw new Error(response.status + ' ' + response.statusText);
    }
    const res = await response.json();
    const target = res.find(i => i.satoshis === 0);
    return target.script;
  } catch (error) {
    console.error('Error fetching source transaction:', error);
    throw error;
  }
};

const getOpReturnFromWhatsOnChain = async txid => {
  try {
    const response = await fetch(`${WHATS_ON_CHAIN_TX_API}/${txid}`);
    if (!response.ok) {
      throw new Error(`WhatsOnChain API error: ${response.status}`);
    }
    const tx = await response.json();
    const opReturns = tx.vout.filter(
      output => output.value === 0 && output.scriptPubKey?.type === 'nulldata'
    );
    return '00' + opReturns[0].scriptPubKey.hex;
  } catch (error) {
    console.error('WhatsOnChain API error:', error);
    throw error;
  }
};

async function getBalance(address, network = 'main') {
  const provider = getRecommendedProvider();
  if (!provider) {
    throw new Error(`No healthy service provider available for balance check for address: ${address}`);
  }

  const apiEndpoints = {
    bananablocks: {
      url: `${BANANABLOCKS_API_BASE}/address/${address}/balance`,
      transform: data => ({ confirmed: data.balance, unconfirmed: 0 }),
    },
    whatsOnChain: {
      url: `${WHATS_ON_CHAIN_ADDRESS_BALANCE_API}/${network}/address/${address}/balance`,
      transform: data => ({ confirmed: data.confirmed, unconfirmed: data.unconfirmed }),
    },
    bitails: {
      url: `${BITAILS_ADDRESS_BALANCE_API}/${address}/balance`,
      transform: data => ({ confirmed: data.confirmed, unconfirmed: data.unconfirmed }),
    },
  };

  const currentApi = apiEndpoints[provider.name] || Object.values(apiEndpoints)[0];

  const startTime = Date.now();
  try {
    const response = await fetch(currentApi.url);
    const endTime = Date.now();
    const latency = endTime - startTime;

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorDetail = errorData ? (typeof errorData === 'object' ? JSON.stringify(errorData) : errorData) : '';
      console.warn(`API ${provider.name} (${currentApi.url}) failed: ${response.status} ${response.statusText}. Data: ${errorDetail}. Updating health.`);
      updateProviderHealth(provider.name, false, latency);
      throw new Error(`Failed to fetch balance from ${provider.name} [${response.status}] ${currentApi.url}: ${response.statusText} ${errorDetail}`);
    }

    const data = await response.json();
    const result = currentApi.transform(data);

    if (typeof result !== 'object' || result === null || typeof result.confirmed !== 'number' || typeof result.unconfirmed !== 'number') {
        throw new Error('Received unexpected data format from API');
    }

    updateProviderHealth(provider.name, true, latency);
    const total = result.confirmed + result.unconfirmed;
    return { ...result, total };

  } catch (error) {
    const endTime = Date.now();
    const latency = endTime - startTime;
    const url = currentApi?.url || 'N/A';
    console.error(`Error fetching balance from ${provider.name} (${url}):`, error);
    updateProviderHealth(provider.name, false, latency);
    if (error.message.includes(url)) {
      throw error;
    }
    throw new Error(`Failed to fetch balance (${url}): ${error.message}`);
  }
}

const getOpReturn = async txid => {
  try {
    return await getOpReturnFromBittails(txid);
  } catch {
    console.warn('Falling back to WhatsOnChain API');
    return await getOpReturnFromWhatsOnChain(txid);
  }
};

const getOpReturnFromTaal = async txid => {
  try {
    const response = await fetch(`${TAAL_API_BASE}/tx/${txid}`, {
      headers: {
        Authorization: `Bearer ${import.meta.env.VITE_TAAL_API_KEY}`,
      },
    });
    if (!response.ok) {
      throw new Error(`TAAL API error: ${response.status}`);
    }
    const tx = await response.json();
    const opReturns = tx.outputs.filter(
      output => output.satoshis === 0 && output.script.startsWith('006a')
    );
    return opReturns;
  } catch (error) {
    console.error('TAAL API error:', error);
    throw error;
  }
};

const getOpReturnFromGorillaPool = async txid => {
  try {
    const response = await fetch(`https://api.gorillapool.io/v1/transaction/${txid}`);
    if (!response.ok) {
      throw new Error(`GorillaPool API error: ${response.status}`);
    }
    const tx = await response.json();
    const opReturns = tx.outputs.filter(
      output => output.value === 0 && output.script.startsWith('006a')
    );
    return opReturns;
  } catch (error) {
    console.error('GorillaPool API error:', error);
    throw error;
  }
};

const getSourceTransaction3 = async txid => {
  try {
    const response = await fetch(`${TAAL_API_BASE}/tx/${txid}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${import.meta.env.VITE_AUTH_TOKEN}`,
      },
    });
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    const data = await response.json();
    const txHex = data.hex;
    return txHex;
  } catch (error) {
    console.error('Error fetching source transaction from Taal:', error);
    throw error;
  }
};

const getTransactionStatus = async txid => {
  try {
    const response = await fetch(`${ARC_API_BASE}/tx/${txid}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${import.meta.env.VITE_AUTH_TOKEN}`,
      },
    });
    if (!response.ok) {
      let errorBody = '';
      try {
        errorBody = await response.text();
      } catch (parseError) {}
      throw new Error(`HTTP error! status: ${response.status} ${response.statusText}. Body: ${errorBody}`);
    }
    const data = await response.json();
    return data;
  } catch (error) {
    console.error('Error fetching transaction status from Taal ARC:', error);
    return null;
  }
};

const getSourceTransaction2 = async txid => {
  try {
    const response = await fetch(`${BEEF_NETWORK_API}/${txid}`);
    const json = await response.json();
    return json.beef;
  } catch (error) {
    console.error('Error fetching source transaction:', error);
    throw error;
  }
};

const getSourceAddressFromTx = async txid => {
  try {
    const response = await fetch(`${WHATS_ON_CHAIN_TX_API}/hash/${txid}`);
    if (!response.ok) {
      throw new Error('Failed to fetch transaction details');
    }
    const txData = await response.json();
    return txData;
  } catch (error) {
    console.error('Error getting source address:', error);
    throw error;
  }
};

/**
 * Fetches transaction details in batch.
 * @param {Array<string>} txids - Array of transaction IDs.
 * @returns {Promise<Array>} Array of transaction details.
 * @throws {Error} If the request fails.
 */
async function fetchTransactionDetailsBatch(txids) {
  if (!Array.isArray(txids) || txids.length === 0) {
    return [];
  }

  const provider = getRecommendedProvider();

  const txDetailEndpoints = {
    bananablocks: {
      url: txid => `${BANANABLOCKS_API_BASE}/tx/${txid}`,
      transform: tx => ({
        txid: tx.txid,
        time: tx.block_time,
        blockheight: tx.block_height,
        vin: (tx.inputs || []).map(inp => ({
          scriptSig: { hex: inp.script_sig || '' },
          value: (inp.value || 0) / 1e8,
          address: inp.address || null,
        })),
        vout: (tx.outputs || []).map(out => ({
          value: (out.value || 0) / 1e8,
          scriptPubKey: {
            asm: '',
            addresses: out.address ? [out.address] : [],
            hex: out.script_pubkey || '',
          },
        })),
      }),
    },
    whatsOnChain: {
      url: txid => `${WHATS_ON_CHAIN_TX_BATCH_API}/${txid}`,
      transform: tx => tx,
    },
    bitails: {
      url: txid => `https://api.bitails.io/tx/${txid}`,
      transform: tx => ({
        txid: tx.txid,
        time: tx.blocktime,
        blockheight: tx.blockheight,
        vin: (tx.inputs || []).map(inp => ({
          scriptSig: { hex: inp.scriptSig || '' },
          value: (inp.source?.satoshis || 0) / 1e8,
        })),
        vout: (tx.outputs || []).map(out => ({
          value: (out.satoshis || 0) / 1e8,
          scriptPubKey: {
            asm: '',
            addresses: out.address ? [out.address] : [],
            hex: out.script || '',
          },
        })),
      }),
    },
  };

  const endpoint = txDetailEndpoints[provider?.name] || txDetailEndpoints.whatsOnChain;

  try {
    const results = await Promise.all(
      txids.map(async (txid) => {
        const response = await fetch(endpoint.url(txid));
        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          console.warn(
            `Failed to fetch transaction details for ${txid}: ${response.status} ${response.statusText} ` +
              JSON.stringify(errorData)
          );
          return null;
        }
        const data = await response.json();
        return endpoint.transform(data);
      })
    );
    return results.filter(result => result !== null);
  } catch (error) {
    console.error('Error fetching transaction details in batch:', error);
    if (error && typeof error === 'object' && error.provider) throw error;
    throw Object.assign(
      new Error(`Failed to fetch transaction details (${endpoint.url(txids[0])}): ${error?.message || error}`),
      {
        provider: provider?.name || 'whatsOnChain',
        url: endpoint.url(txids[0]),
        reason: error?.message || String(error),
      }
    );
  }
}

// ─── 本钱包广播过的交易：用一手事实纠偏 provider 的 UTXO 视图 ────────────────
//
// provider 的 UTXO 列表不扣减内存池花费（BananaBlocks 尤其明显）：一笔已广播、未确认交易
// 花掉的输出，在被挖出之前仍会出现在 `/utxos` 里，而且常常排在最前面。发送按列表顺序选币
// 就会带上这枚幻影币，整笔交易被节点判 `txn-mempool-conflict` 拒绝（实测：幻影币
// 36842d27:0 排第一位，每笔发送全被拒，WoC 的视图却是对的）。
//
// 与其等 provider 纠偏（可能要几小时），不如用自己的一手知识过滤：本钱包广播成功过哪笔
// 交易、这笔交易花了哪些输入，都是本地算得出来的确定事实。

const RECENT_BROADCAST_TXIDS_KEY = 'recent-broadcast-txids';
const RECENT_BROADCAST_TXIDS_LIMIT = 20;
const RECENT_BROADCAST_TXIDS_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

// per-session 的 source tx hex 缓存：getUTXOs 是余额刷新热路径，每个 remembered txid
// 取到 hex 后零开销。与 transaction.js 里的同名缓存刻意分开——那边 import 本模块，
// 反向 import 会形成循环依赖。
// 失败/暂不可见（刚广播的交易，provider 还没索引到）只缓存 60s：永久记住失败会让过滤
// 对这笔交易整个会话失明，而重试代价很小（每个 txid 每分钟最多一次真实请求）。
const SOURCE_TX_FAILURE_RETRY_MS = 60 * 1000;
/** @type {Map<string, { hex: string|null, at: number }>} */
const sourceTxCache = new Map();

/**
 * 读取本钱包最近广播成功的 txid（新的在前），顺带裁掉超过 14 天的记录。
 * localStorage 不可用或内容损坏时返回空数组——过滤是增强项，不是主流程。
 * @returns {Array<{ txid: string, at: number }>}
 */
function getRememberedBroadcastTxids() {
  try {
    const raw = localStorage.getItem(RECENT_BROADCAST_TXIDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return parsed
      .filter(
        entry =>
          entry &&
          typeof entry.txid === 'string' &&
          entry.txid &&
          typeof entry.at === 'number' &&
          now - entry.at < RECENT_BROADCAST_TXIDS_MAX_AGE_MS
      )
      .map(entry => ({ txid: entry.txid, at: entry.at }));
  } catch (error) {
    console.warn('Failed to read remembered broadcast txids:', error);
    return [];
  }
}

/**
 * 记下一条广播成功的 txid：去重、新的在前、最多 20 条。
 * 所有失败都内部吞掉，绝不因为记账挡住一笔已经成功的发送。
 * @param {string} txid
 * @returns {void}
 */
function rememberBroadcastTxid(txid) {
  if (typeof txid !== 'string' || !txid) return;
  try {
    const entries = getRememberedBroadcastTxids().filter(entry => entry.txid !== txid);
    entries.unshift({ txid, at: Date.now() });
    localStorage.setItem(
      RECENT_BROADCAST_TXIDS_KEY,
      JSON.stringify(entries.slice(0, RECENT_BROADCAST_TXIDS_LIMIT))
    );
  } catch (error) {
    console.warn('Failed to remember broadcast txid:', error);
  }
}

/**
 * 从 UTXO 列表里剔除已知被花掉的 outpoint。纯函数，不修改入参。
 * @param {any[]} utxos
 * @param {Set<string>} spentOutpoints 形如 `txid:vout`
 * @returns {any[]} 过滤后的新数组
 */
function dropSpentOutpoints(utxos, spentOutpoints) {
  if (!Array.isArray(utxos) || utxos.length === 0) return [];
  if (!spentOutpoints || typeof spentOutpoints.has !== 'function' || spentOutpoints.size === 0) {
    return [...utxos];
  }
  return utxos.filter(utxo => !spentOutpoints.has(`${utxo?.txid}:${utxo?.vout}`));
}

/**
 * 用「本钱包广播过的交易」纠正 UTXO 列表：把这些交易的输入 outpoint 剔掉。
 *
 * 热路径约束：全部容错。任何一步失败都返回未过滤列表——余额显示永远优先于过滤精度。
 *
 * @param {any[]} utxos
 * @returns {Promise<any[]>}
 */
async function dropSelfSpentUtxos(utxos) {
  try {
    const remembered = getRememberedBroadcastTxids();
    if (remembered.length === 0) return utxos;

    const spentOutpoints = new Set();

    await Promise.all(
      remembered.map(async ({ txid }) => {
        try {
          const cached = sourceTxCache.get(txid);
          const needsFetch =
            !cached || (!cached.hex && Date.now() - cached.at >= SOURCE_TX_FAILURE_RETRY_MS);

          if (needsFetch) {
            let fetchedHex = null;
            try {
              fetchedHex = await getSourceTransaction(txid);
            } catch {
              fetchedHex = null;
            }
            sourceTxCache.set(txid, {
              hex: typeof fetchedHex === 'string' && fetchedHex ? fetchedHex : null,
              at: Date.now(),
            });
          }

          const txHex = sourceTxCache.get(txid)?.hex;
          if (!txHex) return;

          let tx;
          try {
            tx = Transaction.fromHex(txHex);
          } catch (parseError) {
            // provider 返回了不成形的 hex：跳过这笔，不影响其它 txid。
            console.warn(`Could not parse remembered transaction ${txid}:`, parseError);
            sourceTxCache.set(txid, { hex: null, at: Date.now() });
            return;
          }

          for (const input of tx.inputs) {
            if (typeof input.sourceTXID === 'string' && input.sourceTXID) {
              spentOutpoints.add(`${input.sourceTXID}:${input.sourceOutputIndex}`);
            }
          }
        } catch (error) {
          console.warn(`Failed to resolve spent outpoints for ${txid}:`, error);
        }
      })
    );

    if (spentOutpoints.size === 0) return utxos;

    const filtered = dropSpentOutpoints(utxos, spentOutpoints);
    if (filtered.length !== utxos.length) {
      console.info(
        `Dropped ${utxos.length - filtered.length} UTXO(s) already spent by locally broadcast transactions`
      );
    }
    return filtered;
  } catch (error) {
    console.warn('Local UTXO filtering failed, returning unfiltered UTXOs:', error);
    return utxos;
  }
}

const getUTXOs = async (address, network = 'main') => {
  const provider = getRecommendedProvider();
  if (!provider) {
    throw new Error(`No healthy service provider available for UTXO check for address: ${address}`);
  }

  const utxoApiEndpoints = {
    bananablocks: {
      url: `${BANANABLOCKS_API_BASE}/address/${address}/utxos`,
      transform: data =>
        data.items.map(utxo => ({
          txid: utxo.txid,
          vout: utxo.vout,
          satoshis: utxo.value,
          height: utxo.block_height,
          _provider: 'bananablocks',
        })),
    },
    whatsOnChain: {
      url: `${WHATS_ON_CHAIN_ADDRESS_BALANCE_API}/${network}/address/${address}/unspent`,
      transform: data =>
        data
          .map(utxo => ({
            txid: utxo.tx_hash,
            vout: utxo.tx_pos,
            satoshis: utxo.value,
            height: utxo.height,
            _provider: 'whatsOnChain'
          })),
    },
    bitails: {
      url: `${BITAILS_ADDRESS_BALANCE_API}/${address}/unspent`,
      transform: data =>
        data.unspent
          .map(utxo => ({
            txid: utxo.txid,
            vout: utxo.vout,
            satoshis: utxo.satoshis,
            height: utxo.block_height,
            _provider: 'bitails'
          })),
    },
  };

  const currentUtxoApi = utxoApiEndpoints[provider.name] || Object.values(utxoApiEndpoints)[0];

  const startTime = Date.now();
  try {
    const response = await fetch(currentUtxoApi.url);
    const endTime = Date.now();
    const latency = endTime - startTime;

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorDetail = errorData ? (typeof errorData === 'object' ? JSON.stringify(errorData) : errorData) : '';
      console.warn(`API ${provider.name} (${currentUtxoApi.url}) failed: ${response.status} ${response.statusText}. Data: ${errorDetail}. Updating health.`);
      updateProviderHealth(provider.name, false, latency);
      throw new Error(`Failed to fetch UTXOs from ${provider.name} [${response.status}] ${currentUtxoApi.url}: ${response.statusText} ${errorDetail}`);
    }

    const data = await response.json();
    const utxos = currentUtxoApi.transform(data);

    if (!Array.isArray(utxos)) {
      throw new Error('Received unexpected data format from API: UTXOs should be an array');
    }

    updateProviderHealth(provider.name, true, latency);
    // 剔除被本钱包已广播交易花掉、但 provider 仍列为未花费的输出（见 dropSelfSpentUtxos）。
    return await dropSelfSpentUtxos(utxos);

  } catch (error) {
    const endTime = Date.now();
    const latency = endTime - startTime;
    const url = currentUtxoApi?.url || 'N/A';
    console.error(`Error fetching UTXOs from ${provider.name} (${url}):`, error);
    updateProviderHealth(provider.name, false, latency);
    if (error.message.includes(url)) {
      throw error;
    }
    throw new Error(`Failed to fetch UTXOs (${url}): ${error.message}`);
  }
};

async function getAddressDetail(addr) {
  const api = `${WHATS_ON_CHAIN_ADDRESS_BALANCE_API}/main/address/${addr}/balance`;

  try {
    const response = await fetch(api);
    if (!response.ok) {
      throw new Error(`API request failed: ${api}`);
    }
    const result = await response.json();
    if (typeof result === 'object') {
      return result;
    }
    const confirmed = result;
    const unconfirmed = 0;
    return {
      confirmed,
      unconfirmed,
    };
  } catch (err) {
    return err.message;
  }
}

const fetchMinerFee = async () => {
  try {
    const response = await fetch(`${BANANABLOCKS_API_BASE}/mempool/stats`);
    const data = await response.json();
    // Use the lowest non-zero fee rate bucket, minimum 1 sat/kb
    const bucket = data.fee_rate_buckets?.find(b => b.count > 0 && b.min >= 1);
    const rate = bucket ? bucket.min : 1;
    return Math.max(rate, 1.0011);
  } catch (error) {
    console.error('Failed to fetch miner fees:', error);
    return 1.0011;
  }
};

/**
 * Fetches the full transaction history for an address from WhatsOnChain's bulk endpoint.
 * Note: WhatsOnChain has no cursor here, so this always restarts from the newest page.
 * @param {string} address - The address to query.
 * @returns {Promise<Array>} A formatted array of transaction records.
 * @throws {Error} If the request fails.
 */
async function fetchAddressTransactionsFromWoC(address) {
  const provider = { name: 'whatsOnChain' };

  const historyApiEndpoints = {
    whatsOnChain: {
      url: WHATS_ON_CHAIN_ADDRESS_HISTORY_API,
      method: 'POST',
      body: JSON.stringify({ addresses: [address] }),
      headers: { 'Content-Type': 'application/json' },
      transform: data => {
        const addressData = data[0] || {};
        const confirmed =
          addressData.confirmed.result?.map(tx => ({
            tx_hash: tx.tx_hash,
            height: tx.height,
            // 该地址在这笔交易里的净变化（sats，正=收入）。观察钱包没有公钥，
            // 只能靠它判断方向，见 utils/history.js。
            delta: typeof tx.value === 'number' ? tx.value : null,
          })) || [];
        const unconfirmed =
          addressData.unconfirmed.result?.map(tx => ({
            tx_hash: tx.tx_hash,
            height: 0, // Unconfirmed transactions have a height of 0
            delta: typeof tx.value === 'number' ? tx.value : null,
          })) || [];

        // Sort confirmed transactions by block height in descending order
        confirmed.sort((a, b) => b.height - a.height);

        // Merge transactions, with unconfirmed ones first
        return [...unconfirmed, ...confirmed];
      },
    },
  };

  const currentApi = historyApiEndpoints.whatsOnChain;
  const actualProviderName = 'whatsOnChain';

  const startTime = Date.now();
  try {
    const fetchOptions = {
      method: currentApi.method || 'GET',
      headers: currentApi.headers,
      body: currentApi.body,
    };
    const response = await fetch(currentApi.url, fetchOptions);
    const endTime = Date.now();
    const latency = endTime - startTime;

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorDetail = errorData ? (typeof errorData === 'object' ? JSON.stringify(errorData) : errorData) : '';
      console.warn(
        `API ${provider.name} (${currentApi.url}) failed: ${response.status} ${
          response.statusText
        }. Data: ${errorDetail}. Updating health.`
      );
      updateProviderHealth(provider.name, false, latency);
      throw Object.assign(
        new Error(
          `Failed to fetch address transactions from ${provider.name} [${response.status}] ${currentApi.url}: ${response.statusText} ${errorDetail}`
        ),
        {
          provider: actualProviderName,
          url: currentApi.url,
          status: response.status,
          statusText: response.statusText,
          reason: [response.statusText, errorDetail].filter(Boolean).join(' '),
        }
      );
    }

    const data = await response.json();
    const transactions = currentApi.transform(data);

    if (!Array.isArray(transactions)) {
      throw new Error('Received unexpected data format from API: Transactions should be an array');
    }

    updateProviderHealth(provider.name, true, latency);
    return transactions;
  } catch (error) {
    const endTime = Date.now();
    const latency = endTime - startTime;
    const url = currentApi?.url || 'N/A';
    console.error(
      `Error fetching address transactions from ${provider.name} (${url}):`,
      error
    );
    updateProviderHealth(provider.name, false, latency);
    if (error.message.includes(url)) {
      throw error;
    }
    throw Object.assign(new Error(`Failed to fetch address transactions (${url}): ${error.message}`), {
      provider: actualProviderName,
      url,
      reason: error.message,
    });
  }
}

/**
 * Fetches one page of an address's transaction history from BananaBlocks'
 * WhatsonChain-compatible API, newest first. The first page also merges the
 * unconfirmed history.
 *
 * Why not the native `/address/{address}/txs`? It pages oldest→newest only,
 * with no way to jump to the newest page.
 *
 * @param {string} address - The address to query.
 * @param {{ token?: string|null }} [options] - Cursor returned by the previous page.
 * @returns {Promise<{ transactions: Array, nextToken: string|null }>}
 * @throws {Error} If the request fails.
 */
async function fetchAddressTransactionsFromBanana(address, { token } = {}) {
  const params = new URLSearchParams({ limit: '100' });
  if (token) params.set('token', token);
  const historyUrl = `${BANANABLOCKS_WOC_API_BASE}/address/${address}/history?${params}`;
  const unconfirmedUrl = `${BANANABLOCKS_WOC_API_BASE}/address/${address}/unconfirmed/history`;

  const startTime = Date.now();
  try {
    const [historyResponse, unconfirmedResponse] = await Promise.all([
      fetch(historyUrl),
      // Unconfirmed history only belongs at the top of the list, so only ask once.
      token ? Promise.resolve(null) : fetch(unconfirmedUrl),
    ]);
    const latency = Date.now() - startTime;

    if (!historyResponse.ok) {
      const errorDetail = await historyResponse.text().catch(() => '');
      updateProviderHealth('bananablocks', false, latency);
      throw Object.assign(
        new Error(
          `Failed to fetch address transactions from bananablocks [${historyResponse.status}] ${historyUrl}: ${historyResponse.statusText} ${errorDetail}`
        ),
        {
          provider: 'bananablocks',
          url: historyUrl,
          status: historyResponse.status,
          statusText: historyResponse.statusText,
          reason: [historyResponse.statusText, errorDetail].filter(Boolean).join(' '),
        }
      );
    }

    const confirmed = await historyResponse.json();
    if (!Array.isArray(confirmed)) {
      throw new Error('Received unexpected data format from API: Transactions should be an array');
    }

    let unconfirmed = [];
    if (unconfirmedResponse) {
      if (unconfirmedResponse.ok) {
        const data = await unconfirmedResponse.json();
        // 200 with a non-empty `error` (e.g. mempool tracker warming up) is not fatal:
        // confirmed history is still usable.
        if (data.error) {
          console.warn('BananaBlocks unconfirmed history:', data.error);
        }
        unconfirmed = (data.result || []).map(tx => ({
          tx_hash: tx.tx_hash,
          height: 0,
          delta: null,
        }));
      } else {
        console.warn(
          `BananaBlocks unconfirmed history failed: ${unconfirmedResponse.status} ${unconfirmedResponse.statusText}`
        );
      }
    }

    updateProviderHealth('bananablocks', true, latency);
    return {
      transactions: [
        ...unconfirmed,
        ...confirmed.map(tx => ({ tx_hash: tx.tx_hash, height: tx.height ?? 0, delta: null })),
      ],
      nextToken:
        historyResponse.headers.get('x-has-more') === 'true'
          ? historyResponse.headers.get('x-next-cursor')
          : null,
    };
  } catch (error) {
    const latency = Date.now() - startTime;
    console.error(`Error fetching address transactions from bananablocks (${historyUrl}):`, error);
    // Only count failures we did not already record above.
    if (!error.url) {
      updateProviderHealth('bananablocks', false, latency);
    }
    if (error.url) {
      throw error;
    }
    throw Object.assign(new Error(`Failed to fetch address transactions (${historyUrl}): ${error.message}`), {
      provider: 'bananablocks',
      url: historyUrl,
      reason: error.message,
    });
  }
}

/**
 * Fetches address transaction history as pages, preferring the selected provider.
 * Returns `{ transactions, nextToken }`; pass `nextToken` back to continue.
 * WhatsOnChain has no cursor, so it only serves the first page (full history).
 *
 * @param {string} address - The address to query.
 * @param {{ token?: string|null }} [options] - Cursor returned by the previous page.
 * @returns {Promise<{ transactions: Array, nextToken: string|null }>}
 * @throws {Error} If all sources fail.
 */
async function fetchAddressTransactions(address, { token } = {}) {
  const provider = getRecommendedProvider();
  const preferWhatsOnChain = provider?.name === 'whatsOnChain';
  const sourceOrder = preferWhatsOnChain
    ? ['whatsOnChain', 'bananablocks']
    : ['bananablocks', 'whatsOnChain'];

  let lastError;
  for (const source of sourceOrder) {
    // WhatsOnChain always restarts from the newest page; it cannot continue a cursor.
    if (source === 'whatsOnChain' && token) continue;

    try {
      if (source === 'bananablocks') {
        return await fetchAddressTransactionsFromBanana(address, { token });
      }
      const transactions = await fetchAddressTransactionsFromWoC(address);
      return { transactions, nextToken: null };
    } catch (error) {
      console.warn(`Address history source ${source} failed, trying next:`, error);
      lastError = error;
    }
  }

  throw lastError || new Error(`No source available for address transaction history: ${address}`);
}


export {
  broadcastTransaction,
  broadcastTransactionWithBitails,
  broadcastRawTransaction,
  getSourceTransaction,
  getOpReturnFromBittails,
  getOpReturnFromWhatsOnChain,
  getBalance,
  getOpReturn,
  getOpReturnFromTaal,
  getOpReturnFromGorillaPool,
  getSourceTransaction3,
  getTransactionStatus,
  getSourceTransaction2,
  getSourceAddressFromTx,
  getUTXOs,
  dropSpentOutpoints,
  rememberBroadcastTxid,
  getRememberedBroadcastTxids,
  getAddressDetail,
  fetchMinerFee,
  fetchAddressTransactions,
  fetchTransactionDetailsBatch,
  getExchangeRate,
  getCachedExchangeRate,
  isExchangeRateCacheFresh,
};
