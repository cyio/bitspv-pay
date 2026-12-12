import { describe, expect, it } from 'vitest';
import { classifyPaymentError } from '../src/utils/brc100Wallet.js';

/**
 * `classifyPaymentError` must survive wallets that reject with plain objects
 * instead of `Error` instances. BSV Desktop's substrate throws
 * `{ status, code, message, name }` for `WERR_INSUFFICIENT_FUNDS`; before this
 * was handled, `String(error)` produced `"[object Object]"`, every message
 * regex missed, and low balance was reported as WALLET_UNAVAILABLE.
 */

const INSUFFICIENT_FUNDS_MESSAGE =
  'Storage method createAction failed: Insufficient funds. (78472225 more satoshis are needed to complete this transaction)';

describe('classifyPaymentError', () => {
  it('classifies an Error carrying the wallet code as funds', () => {
    const error = new Error(INSUFFICIENT_FUNDS_MESSAGE);
    error.code = 'WERR_INSUFFICIENT_FUNDS';

    expect(classifyPaymentError(error)).toEqual({
      errorCode: 'WALLET_FUNDS',
      localeKey: 'bsvPayment.recharge.errors.funds',
    });
  });

  it('classifies a plain-object rejection from the substrate as funds (regression)', () => {    const error = {
      status: 400,
      code: 'WERR_INSUFFICIENT_FUNDS',
      message: INSUFFICIENT_FUNDS_MESSAGE,
      name: 'WERR_INSUFFICIENT_FUNDS',
    };

    expect(classifyPaymentError(error)).toEqual({
      errorCode: 'WALLET_FUNDS',
      localeKey: 'bsvPayment.recharge.errors.funds',
    });
  });

  it('trusts the wallet code even without a message', () => {
    expect(classifyPaymentError({ code: 'WERR_INSUFFICIENT_FUNDS' })).toEqual({
      errorCode: 'WALLET_FUNDS',
      localeKey: 'bsvPayment.recharge.errors.funds',
    });
  });

  it('classifies a user rejection from an Error', () => {
    expect(classifyPaymentError(new Error('Request rejected by user'))).toEqual({
      errorCode: 'WALLET_REJECTED',
      localeKey: 'bsvPayment.recharge.errors.rejected',
    });
  });

  it('classifies a user rejection from a plain object message', () => {
    expect(classifyPaymentError({ message: 'The request was denied' })).toEqual({
      errorCode: 'WALLET_REJECTED',
      localeKey: 'bsvPayment.recharge.errors.rejected',
    });
  });

  it('classifies a denied authorization from the wallet code (Error instance)', () => {
    const error = new Error('Permission denied.');
    error.code = 'ERR_PERMISSION_DENIED';

    expect(classifyPaymentError(error)).toEqual({
      errorCode: 'WALLET_REJECTED',
      localeKey: 'bsvPayment.recharge.errors.rejected',
    });
  });

  it('classifies a denied authorization from a code-only plain object', () => {
    expect(
      classifyPaymentError({ code: 'ERR_PERMISSION_DENIED', message: '', name: 'Error' })
    ).toEqual({
      errorCode: 'WALLET_REJECTED',
      localeKey: 'bsvPayment.recharge.errors.rejected',
    });
  });

  it('classifies an IP originator error', () => {
    expect(classifyPaymentError(new Error('IP address originators are not permitted'))).toEqual({
      errorCode: 'WALLET_IP_ORIGIN',
      localeKey: 'bsvPayment.recharge.errors.ipOrigin',
    });
  });

  it('falls back to unavailable for an object with no message', () => {
    expect(classifyPaymentError({})).toEqual({
      errorCode: 'WALLET_UNAVAILABLE',
      localeKey: 'bsvPayment.recharge.errors.unavailable',
    });
  });

  it('classifies a missing wallet', () => {
    expect(classifyPaymentError(new Error('no wallet available'))).toEqual({
      errorCode: 'WALLET_NOT_FOUND',
      localeKey: 'bsvPayment.recharge.errors.walletNotFound',
    });
  });
});
