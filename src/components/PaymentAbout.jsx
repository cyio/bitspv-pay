
import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';

const PaymentAbout = ({ show, onClose }) => {
  const { t } = useTranslation();

  return (
    <Dialog open={show} onOpenChange={(open) => !open && onClose()}>
      <DialogContent mobileSheet>
        <DialogHeader className="px-5 pb-3 pt-4 sm:p-0">
          <DialogTitle>{t('paymentAbout.title')}</DialogTitle>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 sm:overflow-visible sm:p-0">
          <p className="mb-4">{t('paymentAbout.description')}</p>
          
          <div className="mb-4">
            <h3 className="font-bold mb-2">{t('paymentAbout.security.title')}</h3>
            <ul className="list-disc list-inside text-sm">
              <li>{t('paymentAbout.security.provider')}</li>
              <li>{t('paymentAbout.security.browserEnvironment')}</li>
              <li>{t('paymentAbout.security.coldWallet')}</li>
              <li>{t('paymentAbout.security.singleAddress')}</li>
            </ul>
          </div>

          <div className="mb-4">
            <h3 className="font-bold mb-2">{t('paymentAbout.usage.title')}</h3>
            <ul className="list-disc list-inside text-sm">
              <li>{t('paymentAbout.usage.disposableAmount')}</li>
              <li>{t('paymentAbout.usage.mobileRecommendation')}</li>
              <li>{t('paymentAbout.usage.coldWallet')}</li>
              <li>{t('paymentAbout.usage.desktopComparison')}</li>
            </ul>
          </div>

          <div>
            <h3 className="font-bold mb-2">{t('paymentAbout.tools')}</h3>
            <ul className="list-disc list-inside text-sm">
              <li>
                <a
                  href="https://cyio.github.io/bitspv-open/wallet-decrypt/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary underline"
                >
                  {t('paymentAbout.walletDecryptTool')}
                </a>
              </li>
              <li>
                <a
                  href="https://github.com/cyio/bitspv-pay/releases/latest"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary underline"
                >
                  {t('paymentAbout.offlineRelease')}
                </a>
              </li>
            </ul>
          </div>

        </div>
      </DialogContent>
    </Dialog>
  );
};

export default PaymentAbout;
