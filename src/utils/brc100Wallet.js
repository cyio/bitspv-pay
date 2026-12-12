/**
 * BRC-100 wallet connection and "recharge from wallet" payment.
 *
 * Detect a wallet (browser extension, desktop app, or mobile wallet WebView),
 * authorize it, and ask it to pay a single P2PKH output. The wallet does
 * selection, signing and broadcast; pay only shows the txid, and normal deposit
 * detection picks the money up.
 */
import { WalletClient, P2PKH } from '@bsv/sdk';
import { resolveOriginator, classifyWalletError } from '@bitspv/brc100/wallet-access';

/**
 * Wallets reject an IP address as an application originator. The page can still
 * be served from `http://127.0.0.1` in ad-hoc local setups, so calls have to
 * fail with a message the classifier maps to WALLET_IP_ORIGIN instead of
 * silently constructing a client that can never work.
 */
const IP_ORIGIN_MESSAGE = 'IP address originators are not permitted';

/** @type {import('@bsv/sdk').WalletClient | null} */
let wallet = null;

function ipOriginError() {
  return new Error(IP_ORIGIN_MESSAGE);
}

/**
 * The shared BRC-100 client, created lazily.
 * Returns `null` when the page origin cannot be handed to a wallet (IP or empty
 * hostname); callers must treat that as WALLET_IP_ORIGIN.
 * @returns {import('@bsv/sdk').WalletClient | null}
 */
export function getWallet() {
  if (!wallet) {
    const originator = resolveOriginator(window.location.hostname);
    // `WalletClient('auto')` discovers whichever wallet substrate is present.
    if (!originator) return null;
    wallet = new WalletClient('auto', originator);
  }
  return wallet;
}

export function resetWallet() {
  wallet = null;
}

/**
 * @param {Promise<*>} promise
 * @param {number} ms
 * @returns {Promise<*>}
 */
function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ]);
}

/**
 * Is any BRC-100 wallet reachable? Any substrate answer counts; timeout and
 * errors mean no.
 * @param {number} [timeoutMs]
 * @returns {Promise<boolean>}
 */
export async function detectWallet(timeoutMs = 1500) {
  const client = getWallet();
  if (!client) return false;
  try {
    const res = await withTimeout(client.isAuthenticated({}), timeoutMs);
    // Reachability only: any structured answer means a wallet is there. A
    // first-contact origin always answers `{ authenticated: false }`; treating
    // that as "no wallet" would skip the whole authorization flow. Waiting for
    // the user to approve is ensureAuthenticated's job, not this probe's.
    return !!res;
  } catch {
    return false;
  }
}

/**
 * Ensure the wallet is authorized, triggering its own permission prompt when
 * needed.
 * @returns {Promise<import('@bsv/sdk').WalletClient>}
 */
export async function ensureAuthenticated() {
  const client = getWallet();
  if (!client) throw ipOriginError();
  const auth = await client.isAuthenticated({});
  if (!auth?.authenticated) {
    await client.waitForAuthentication({});
  }
  return client;
}

/** Locale key suffix per classifier code (BRC-100 errors, no funds). */
/** @type {Record<string, string>} */
const LOCALE_BY_CODE = {
  WALLET_IP_ORIGIN: 'ipOrigin',
  WALLET_NOT_FOUND: 'walletNotFound',
  WALLET_REJECTED: 'rejected',
  WALLET_PROTOCOL_DESCRIPTION_MISSING: 'generic',
  WALLET_UNAVAILABLE: 'unavailable',
};

// The classifier has no funds code; keep the balance hint so a drained wallet
// does not read as a generic transport failure.
const FUNDS_RE = /(fund|insufficient|balance)/i;

/**
 * Best-effort message text for any thrown shape.
 *
 * Wallets do not always throw `Error` instances: BSV Desktop's substrate rejects
 * with a plain object (`{ status, code, message, name }`), for which `String()`
 * yields `"[object Object]"` and every message regex silently misses.
 * @param {*} error
 * @returns {string}
 */
function errorText(error) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && typeof error.message === 'string') {
    return error.message;
  }
  if (typeof error === 'string') return error;
  try {
    const json = JSON.stringify(error);
    return typeof json === 'string' ? json : String(error);
  } catch {
    return String(error);
  }
}

/**
 * Wallet failure → error code + `bsvPayment.recharge.errors.*` locale key.
 * @param {*} error
 * @returns {{ errorCode: string, localeKey: string }}
 */
export function classifyPaymentError(error) {
  // The wallet's own error code is the strongest discrimination: it does not
  // depend on the transport layer's wording, and it survives plain-object
  // rejections from desktop substrates.
  const walletCode =
    typeof error?.code === 'string' && error.code !== ''
      ? error.code
      : typeof error?.name === 'string'
        ? error.name
        : '';
  if (/INSUFFICIENT/i.test(walletCode)) {
    return {
      errorCode: 'WALLET_FUNDS',
      localeKey: 'bsvPayment.recharge.errors.funds',
    };
  }
  // The user denied the authorization prompt. Match the wallet's own code before
  // falling back to message wording, which varies between wallets.
  if (/PERMISSION_DENIED|NOT_AUTHORIZED|UNAUTHORIZED/i.test(walletCode)) {
    return {
      errorCode: 'WALLET_REJECTED',
      localeKey: 'bsvPayment.recharge.errors.rejected',
    };
  }

  const text = errorText(error);
  const code = classifyWalletError(new Error(text));
  const funds = code === 'WALLET_UNAVAILABLE' && FUNDS_RE.test(text);
  const suffix = funds ? 'funds' : LOCALE_BY_CODE[code] || 'unavailable';

  return {
    errorCode: funds ? 'WALLET_FUNDS' : code,
    localeKey: `bsvPayment.recharge.errors.${suffix}`,
  };
}

const MIN_DESCRIPTION_BYTES = 5;
const MAX_DESCRIPTION_BYTES = 50;
const DEFAULT_DESCRIPTION = 'BitSPV Pay recharge';

/** @param {string} text */
function utf8Length(text) {
  return new TextEncoder().encode(text).length;
}

/**
 * BRC-100 requires a 5–50 byte description; pad short text, cut long text on a
 * character boundary so a multi-byte character is never split.
 * @param {string} [description]
 * @returns {string}
 */
function normalizeDescription(description) {
  let text = (description || '').trim() || DEFAULT_DESCRIPTION;
  if (text.length < MIN_DESCRIPTION_BYTES) text = `${text} payment`;

  let out = '';
  let bytes = 0;
  for (const char of text) {
    const size = utf8Length(char);
    if (bytes + size > MAX_DESCRIPTION_BYTES) break;
    out += char;
    bytes += size;
  }
  return out || DEFAULT_DESCRIPTION;
}

/**
 * Ask the user's BRC-100 wallet to pay `satoshis` to `address`.
 * @param {{ address: string, satoshis: number, description?: string }} params
 * @returns {Promise<{ success: boolean, txid?: string, errorCode?: string, localeKey?: string }>}
 */
export async function rechargeFromWallet({ address, satoshis, description }) {
  const client = getWallet();
  if (!client) {
    return { success: false, ...classifyPaymentError(ipOriginError()) };
  }
  if (!(await detectWallet())) {
    return {
      success: false,
      errorCode: 'WALLET_NOT_FOUND',
      localeKey: 'bsvPayment.recharge.errors.walletNotFound',
    };
  }

  try {
    const authed = await ensureAuthenticated();
    const { txid } = await authed.createAction({
      description: normalizeDescription(description),
      outputs: [
        {
          lockingScript: new P2PKH().lock(address).toHex(),
          satoshis,
          outputDescription: 'payment output',
        },
      ],
      options: { acceptDelayedBroadcast: false },
    });
    return { success: true, txid };
  } catch (err) {
    console.error('rechargeFromWallet failed (classified):', err);
    return { success: false, ...classifyPaymentError(err) };
  }
}
