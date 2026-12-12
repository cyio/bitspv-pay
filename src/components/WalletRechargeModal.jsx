import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ExternalLink } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SimpleSelect, SimpleSelectItem } from '@/components/ui/SimpleSelect';
import { formatBsvAmount, formatSatoshis, convertSatoshisToFiat } from '../utils/bsv';
import { rechargeFromWallet } from '../utils/brc100Wallet';
import { getTxExplorerUrl } from '../utils/apiProviderHealth';

/**
 * 「从 BRC-100 钱包转入」：钱从用户自己的钱包转到本钱包地址。
 *
 * 选币、签名、广播都在用户钱包里完成，本页只负责发起 createAction 并展示 txid；
 * 入账靠现有的按地址 UTXO 扫描自然发现，所以这里不做任何回调验证。
 * 离线单文件版没有可用的 origin，入口在 ReceiveModal 里就被隐藏了。
 */
export default function WalletRechargeModal({ open, onClose, address, rate, onRecharged }) {
  const { t } = useTranslation();
  const [amount, setAmount] = useState('');
  const [unit, setUnit] = useState('BSV');
  const [status, setStatus] = useState('idle'); // idle | processing | success | failed
  const [txid, setTxid] = useState('');
  const [errorKey, setErrorKey] = useState('');
  const [formError, setFormError] = useState('');

  // 每次打开都从干净状态开始：上一次的 txid / 错误不该出现在新的充值里。
  useEffect(() => {
    if (open) return;
    setAmount('');
    setStatus('idle');
    setTxid('');
    setErrorKey('');
    setFormError('');
  }, [open]);

  const amountSatoshis = useMemo(() => {
    if (amount === '') return null;
    const value = Number(amount);
    if (!Number.isFinite(value) || value < 0) return null;
    if (unit === 'BSV') return Math.round(value * 1e8);
    if (unit === 'sats') return Math.round(value);
    if (unit === 'USD') return rate ? Math.round((value / rate) * 1e8) : null;
    return null;
  }, [amount, unit, rate]);

  const isProcessing = status === 'processing';

  const handleSubmit = async event => {
    event.preventDefault();
    if (isProcessing) return;
    setFormError('');
    if (!amountSatoshis || amountSatoshis <= 0) {
      setFormError(t('bsvPayment.transfer.errors.invalidAmount'));
      return;
    }

    setStatus('processing');
    try {
      const result = await rechargeFromWallet({
        address,
        satoshis: amountSatoshis,
        description: 'BitSPV Pay recharge',
      });
      if (result?.success && result.txid) {
        setTxid(result.txid);
        setStatus('success');
        onRecharged?.();
      } else {
        setErrorKey(result?.localeKey || 'bsvPayment.recharge.errors.generic');
        setStatus('failed');
      }
    } catch (error) {
      // rechargeFromWallet 自己会分类，走到这里说明是意料之外的异常。
      console.error('rechargeFromWallet failed:', error);
      setErrorKey('bsvPayment.recharge.errors.generic');
      setStatus('failed');
    }
  };

  return (
    <Dialog
      open={open}
      // 不拦 processing：授权（等用户在钱包 app 里点「允许」）和随后确认支出
      // 都可能持续数分钟，拦住关闭会把用户锁死在弹层里。关掉只是放弃等待，
      // 不会授权任何东西；用户若稍后在钱包里确认了，成功回调照常刷新余额。
      onOpenChange={value => !value && onClose()}
    >
      <DialogContent className="max-w-sm">
        <DialogHeader className="min-w-0">
          <DialogTitle>{t('bsvPayment.recharge.title')}</DialogTitle>
          <DialogDescription>{t('bsvPayment.recharge.description')}</DialogDescription>
        </DialogHeader>

        {status === 'success' ? (
          <div className="min-w-0 space-y-4" role="status">
            <div className="flex flex-col items-center text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-full border border-[var(--seal-border)] bg-[var(--seal-soft)] text-[var(--seal-text)]">
                <Check className="h-6 w-6" />
              </div>
              <p className="mt-3 text-base font-semibold text-[var(--seal-text)]">
                {t('bsvPayment.recharge.successTitle')}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t('bsvPayment.recharge.successHint')}
              </p>
            </div>

            {txid && (
              <div className="rounded-[var(--radius)] border border-border p-3">
                <p className="text-xs text-muted-foreground">{t('transactionHistory.txid')}</p>
                <p className="mt-1 break-all font-mono text-xs">{txid}</p>
                <a
                  href={getTxExplorerUrl(txid)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-flex items-center gap-1 text-xs text-primary underline"
                >
                  {t('bsvPayment.viewOnExplorer')}
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              className="w-full rounded-[var(--radius)] bg-primary px-4 py-2.5 font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t('bsvPayment.transfer.done')}
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="min-w-0 space-y-4">
            <div>
              <label
                htmlFor="recharge-amount"
                className="mb-1 block text-sm font-medium text-foreground"
              >
                {t('bsvPayment.recharge.amountLabel')}
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="recharge-amount"
                  type="text"
                  inputMode="decimal"
                  enterKeyHint="done"
                  value={amount}
                  onChange={event => {
                    setAmount(event.target.value.replace(/[^0-9.]/g, ''));
                    setFormError('');
                  }}
                  placeholder="0"
                  autoComplete="off"
                  disabled={isProcessing}
                  className="h-11 min-w-0 flex-1 rounded-[var(--radius)] border border-input bg-transparent px-3 text-base placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:text-sm"
                />
                <SimpleSelect
                  value={unit}
                  onValueChange={setUnit}
                  className="w-[86px] shrink-0"
                  triggerClassName="h-11"
                  ariaLabel={t('bsvPayment.transfer.unitLabel')}
                >
                  <SimpleSelectItem value="BSV">BSV</SimpleSelectItem>
                  <SimpleSelectItem value="sats">sats</SimpleSelectItem>
                  {rate && <SimpleSelectItem value="USD">USD</SimpleSelectItem>}
                </SimpleSelect>
              </div>
              {/* 估算行常驻占位（min-h-4 = text-xs 单行高），避免输入 / 清空时推动下方布局。 */}
              <p className="mt-1 min-h-4 text-xs text-muted-foreground tabular-nums">
                {amountSatoshis > 0
                  ? `${formatBsvAmount(amountSatoshis)} BSV (${formatSatoshis(amountSatoshis)} sats)${
                      rate ? ` · $${convertSatoshisToFiat(amountSatoshis, rate)}` : ''
                    }`
                  : ''}
              </p>
            </div>

            {formError && (
              <p role="alert" className="break-words text-sm text-[var(--danger)]">
                {formError}
              </p>
            )}

            {status === 'failed' && errorKey && (
              <p role="alert" aria-live="polite" className="break-words text-sm text-[var(--danger)]">
                {t(errorKey)}
              </p>
            )}

            <p className="text-xs text-muted-foreground">{t('bsvPayment.transfer.irreversible')}</p>

            <button
              type="submit"
              disabled={isProcessing}
              className="w-full rounded-[var(--radius)] bg-primary px-4 py-3 font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              {isProcessing ? t('bsvPayment.recharge.processing') : t('bsvPayment.recharge.action')}
            </button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
