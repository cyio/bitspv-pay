import { useState, useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { PrivateKey, PublicKey, Transaction, Script } from '@bsv/sdk';
import { PaymailClient } from '@bsv/paymail/client';
import QRCode from 'qrcode';
import { useStorage } from './useStorage';
import { getUTXOs, getBalance } from '../utils/api';
import { isWeChat } from '../utils';
import { encryptData, decryptData } from '../utils/webauthn';
import { usePinManager } from './usePinManager';
import { getTxExplorerUrl } from '../utils/apiProviderHealth';
import { processRefund } from '../utils/transaction';
import { isValidAddress, isValidPaymail } from '../utils/bsv';
import { useLog, LOG_TYPES } from '../contexts/LogContext';

// 地址二维码在收款弹窗里按 240 CSS px 展示，dpr=2 就是 480 物理像素。
// 默认 256 被放大后会发虚，扫码器更难读。
const ADDRESS_QR_OPTIONS = { width: 512, margin: 1, errorCorrectionLevel: 'M' };

export function useWallet() {
  const { t } = useTranslation();
  const { addLog } = useLog();
  const storage = useStorage();
  const {
    promptForPin,
    showInfo,
    ensurePrivateKeyLoaded,
    autoBackupPrivateKeyToFile,
    generateEncryptedBackupData,
  } = usePinManager();

  const [pubKey, setPubKey] = useState(null);
  const [address, setAddress] = useState('');
  const [qrcode, setQrcode] = useState('');
  const [walletName, setWalletName] = useState(storage.getWalletName() || '');
  const [utxos, setUtxos] = useState([]);
  const [walletBalanceState, setWalletBalanceState] = useState({
    confirmed: 0,
    unconfirmed: 0,
    total: 0,
  });
  const [isBalanceLoading, setIsBalanceLoading] = useState(false);
  const [balanceError, setBalanceError] = useState('');
  const [transferStatus, setTransferStatus] = useState(null);
  // transferMessage 既可能是纯文本，也可能是带区块浏览器链接的对象（见 sendTransaction 成功分支）。
  const [transferMessage, setTransferMessage] = useState(
    /** @type {string | {text: string, linkUrl?: string, linkText?: string}} */ ('')
  );
  const [isWatchOnly, setIsWatchOnly] = useState(storage.getIsWatchOnly());

  const isWalletUiVisible = useMemo(() => !!address, [address]);

  const refreshBalance = useCallback(
    async currentAddress => {
      const addr = currentAddress || address;
      if (!addr) return;
      setIsBalanceLoading(true);
      // balance 与 utxos 都只依赖地址、打同一个 provider，并行发：最坏等待从两者之和
      // 变成较大者。错误隔离保持不变：UTXO 失败不影响余额刷新（allSettled 分别处理）。
      // Callers (payment flow, air-gap sender) need the actual spendable outputs.
      const [balanceOutcome, utxoOutcome] = await Promise.allSettled([
        getBalance(addr),
        getUTXOs(addr),
      ]);

      let currentUtxos = [];
      if (utxoOutcome.status === 'fulfilled') {
        currentUtxos = utxoOutcome.value;
        setUtxos(currentUtxos);
      } else {
        const utxoError = utxoOutcome.reason;
        const utxoErrorMsg = `refresh UTXOs: ${utxoError?.message || utxoError}`;
        console.error(utxoErrorMsg, utxoError);
        addLog(utxoErrorMsg, LOG_TYPES.ERROR);
      }

      try {
        if (balanceOutcome.status === 'rejected') throw balanceOutcome.reason;
        const result = balanceOutcome.value;
        setWalletBalanceState(result);
        // 抓到余额就把上一次的错误清掉，否则恢复网络后界面还停留在「读不到余额」。
        setBalanceError('');
        addLog(
          `Balance refreshed: ${result.total / 100000000} BSV (confirmed: ${result.confirmed}, unconfirmed: ${result.unconfirmed})`,
          LOG_TYPES.SUCCESS
        );
        return { ...result, utxos: currentUtxos };
      } catch (error) {
        const errorMsg = `refresh balance: ${error?.message || error}`;
        console.error(errorMsg, error);
        addLog(errorMsg, LOG_TYPES.ERROR);
        // 静默回退成 0 会让人以为钱包空了。把失败状态交给 UI 显示。
        setBalanceError(error?.message || t('bsvPayment.balanceUnavailable'));
        return null;
      } finally {
        setIsBalanceLoading(false);
      }
    },
    [address, addLog, t]
  );

  /**
   * 用 PIN 解开 localStorage 里的加密私钥，并把 pub-key / wallet-address 缓存重建回来。
   *
   * 存在的理由：加密私钥是唯一的事实源，公钥/地址只是它的缓存。老版本一旦丢了缓存
   * （换浏览器、清过 storage、手动删过 key），页面就只打印一行 warn 然后返回一个
   * 没有地址的「成功」，UI 便永远停在 Loading wallet...，而钱包其实完全可恢复。
   * 这里只在需要时提示一次 PIN，成功后把缓存写回去。
   */
  const unlockStoredWallet = useCallback(async () => {
    const { ciphertext, iv, salt } = storage.getEncryptedWifData();
    if (!ciphertext || !iv || !salt) {
      return {
        error: 'wallet-unrecoverable',
        message: t('bsvPayment.statusMessages.errors.encryptedDataMissing'),
      };
    }

    try {
      const validatePassword = async ({ pin }) => {
        const decryptedWif = await decryptData(ciphertext, iv, salt, pin);
        if (!decryptedWif) {
          return { ok: false, error: t('bsvPayment.pinModal.wrongPassword') };
        }
        let privKey;
        try {
          privKey = PrivateKey.fromWif(decryptedWif);
        } catch {
          return { ok: false, error: t('bsvPayment.statusMessages.errors.decryptionFailedGeneric') };
        }
        // 校验器只负责证明密码正确；缓存写回放到 resolve 之后，避免输错一次就落盘。
        return { ok: true, data: { privKey } };
      };

      const { pin, privKey } = await promptForPin('unlock', {
        walletAddress: storage.getWalletAddress() || '',
        validate: validatePassword,
      });
      if (!pin) {
        return {
          error: 'wallet-needs-recovery',
          message: t('bsvPayment.statusMessages.errors.walletRecoveryCancelled'),
        };
      }

      const recoveredPubKey = privKey.toPublicKey();
      const recoveredAddress = recoveredPubKey.toAddress().toString();

      storage.setPublicKey(recoveredPubKey.toDER('hex'));
      storage.setWalletAddress(recoveredAddress);

      return { error: 0, privKey, pubKey: recoveredPubKey, address: recoveredAddress };
    } catch (error) {
      if (error && error.cancelled) {
        return {
          error: 'wallet-needs-recovery',
          message: t('bsvPayment.statusMessages.errors.walletRecoveryCancelled'),
        };
      }
      console.error('unlockStoredWallet failed:', error);
      return {
        error: 'wallet-needs-recovery',
        message: error.message || t('bsvPayment.statusMessages.errors.decryptionFailedGeneric'),
      };
    }
  }, [storage, promptForPin, t]);

  const createWallet = useCallback(
    async (options = {}) => {
      console.log('begin createWallet');

      try {
        const { ciphertext: encryptedWif } = storage.getEncryptedWifData();
        const oldPlaintextWif = localStorage.getItem('priv-key');
        const pubKeyDerHexFromStorage = localStorage.getItem('pub-key');
        const addressFromStorage = localStorage.getItem('wallet-address');

        let tempPrivKey;
        let currentWif;
        let newWalletName = storage.getWalletName() || '';
        // 已知的钱包地址：缓存命中或从加密私钥恢复出来的地址。
        let resolvedAddress = null;

        // ── Watch-only 分支：只有地址，无私钥 ──
        if (!encryptedWif && !oldPlaintextWif && storage.getIsWatchOnly() && addressFromStorage) {
          console.log('Watch-only wallet loaded from storage.');
          setAddress(addressFromStorage);
          setIsWatchOnly(true);
          setWalletName(storage.getWalletName() || '');
          setQrcode(await QRCode.toDataURL(addressFromStorage, ADDRESS_QR_OPTIONS));
          await refreshBalance(addressFromStorage);
          return { error: 0, address: addressFromStorage, watchOnly: true };
        }

        if (encryptedWif) {
          console.log('Encrypted WIF found. Wallet uses PIN.');

          let cachedPubKey = null;
          if (pubKeyDerHexFromStorage && addressFromStorage) {
            try {
              const potentialPubKey = PublicKey.fromString(pubKeyDerHexFromStorage);
              if (
                potentialPubKey instanceof PublicKey &&
                potentialPubKey.toAddress().toString() === addressFromStorage
              ) {
                cachedPubKey = potentialPubKey;
              } else {
                console.warn(
                  'Encrypted WIF exists, but public key/address cache is invalid. Clearing cache.'
                );
              }
            } catch (e) {
              console.warn('Error loading PublicKey from storage, clearing cache.', e);
            }
          } else {
            console.warn('Encrypted WIF exists, but no cached public key or address.');
          }

          if (cachedPubKey) {
            setPubKey(cachedPubKey);
            setAddress(addressFromStorage);
            resolvedAddress = addressFromStorage;
            console.log('[wallet] publicKey', cachedPubKey.toDER('hex'));
            addLog(`Public key: ${cachedPubKey.toDER('hex')}`, LOG_TYPES.INFO);
          } else {
            // 私钥还在，丢的只是缓存 → 用 PIN 解锁一次恢复，而不是留下一个打不开的钱包。
            storage.removePublicKey();
            storage.removeWalletAddress();
            const recovery = await unlockStoredWallet();
            if (recovery.error) return recovery;
            setPubKey(recovery.pubKey);
            setAddress(recovery.address);
            resolvedAddress = recovery.address;
            console.log('[wallet] publicKey (recovered)', recovery.pubKey.toDER('hex'));
            addLog(`Address cache rebuilt from encrypted key: ${recovery.address}`, LOG_TYPES.INFO);
          }

          setWalletName(storage.getWalletName() || '');
        } else if (oldPlaintextWif) {
          console.log('Old plaintext WIF found. Starting migration to PIN protection.');
          await showInfo(
            t('bsvPayment.pinModal.migrationTitle'),
            t('bsvPayment.pinModal.migrationMessage')
          );

          // 明文 WIF 迁移：地址可以直接派生，密码框就能带上它。
          let migrationAddress = '';
          try {
            migrationAddress = PrivateKey.fromWif(oldPlaintextWif)
              .toPublicKey()
              .toAddress()
              .toString();
          } catch (addressError) {
            console.warn('Could not derive address before migration prompt:', addressError);
          }

          const { pin: walletPin, walletName: fetchedWalletName } = await promptForPin('set', {
            walletAddress: migrationAddress,
          });
          if (!walletPin) {
            return {
              error: 'migration-cancelled',
              message: t('bsvPayment.pinModal.migrationCancelled'),
            };
          }
          newWalletName = fetchedWalletName;

          try {
            const encryptionResult = await encryptData(oldPlaintextWif, walletPin);
            storage.setEncryptedWifData(
              encryptionResult.ciphertext,
              encryptionResult.iv,
              encryptionResult.salt
            );
            storage.setWalletName(newWalletName);

            tempPrivKey = PrivateKey.fromWif(oldPlaintextWif);
            currentWif = oldPlaintextWif;

            localStorage.removeItem('priv-key');
            storage.setIsPinSetupDone(true);
            console.log('Migration to PIN successful. Old plaintext WIF removed.');
          } catch (encError) {
            console.error('Error encrypting old WIF during migration:', encError);
            return {
              error: 'encryption-failed',
              message: t('bsvPayment.statusMessages.errors.encryptionFailed'),
            };
          }
        } else {
          // 没有钱包不是错误，也不该在这里弹一个关不掉的模态：
          // 交给页面渲染空态，创建 / 导入 / 观察地址由用户主动发起。
          console.log('No existing wallet found.');
          return { error: 'no-wallet' };
        }

        let currentAddress = resolvedAddress;
        if (tempPrivKey) {
          const newPubKey = tempPrivKey.toPublicKey();
          const newAddress = newPubKey.toAddress().toString();
          setPubKey(newPubKey);
          setAddress(newAddress);
          setWalletName(newWalletName);
          storage.setPublicKey(newPubKey.toDER('hex'));
          storage.setWalletAddress(newAddress);
          currentAddress = newAddress;
          console.log('[wallet] publicKey', newPubKey.toDER('hex'));
          addLog(`Public key: ${newPubKey.toDER('hex')}`, LOG_TYPES.INFO);
        }

        if (currentAddress) {
          setQrcode(await QRCode.toDataURL(currentAddress, ADDRESS_QR_OPTIONS));
          await refreshBalance(currentAddress);
        } else {
          console.log('Wallet is PIN protected, QR code will be shown after unlock.');
        }

        return {
          error: 0,
          address: currentAddress,
          message: 'Wallet created/loaded successfully.',
          walletName: newWalletName || storage.getWalletName(),
        };
      } catch (error) {
        if (error && error.cancelled) {
          // If the rejection came from the promptForPin rejection (which might be due to onImport trigger)
          console.log('Create wallet cancelled (possibly for import).');
          // If we threw { importRequested: true } it would be caught in the inner try/catch block if we had one wrapping promptForPin.
          // However, I put the try/catch around promptForPin specifically.
          // So here we likely just see standard errors.
          return { error: 'setup-cancelled' };
        }
        console.error('Failed to create wallet:', error);
        return {
          error: 'wallet-creation-failed',
          message: t('bsvPayment.statusMessages.walletCreateFailed'),
        };
      }
    },
    [
      storage,
      autoBackupPrivateKeyToFile,
      showInfo,
      promptForPin,
      t,
      refreshBalance,
      addLog,
      unlockStoredWallet,
    ]
  );

  /**
   * 空态卡「创建新钱包」：生成密钥 → 设密码 → 落盘 → 展示。
   * 与 createWallet（启动时读取已有状态）分开：「还没有钱包」是一个正常状态，
   * 不该在初始化里弹一个关不掉的模态。
   */
  const createNewWallet = useCallback(async () => {
    const generatedPrivKey = PrivateKey.fromRandom();
    const generatedAddress = generatedPrivKey.toPublicKey().toAddress().toString();

    let pinResult;
    try {
      pinResult = await promptForPin('set', { walletAddress: generatedAddress });
    } catch (error) {
      console.log('Wallet creation cancelled at password step.');
      return { error: 'setup-cancelled' };
    }
    const walletPin = pinResult?.pin;
    const newWalletName = pinResult?.walletName || storage.getWalletName() || '';
    if (!walletPin) {
      return { error: 'setup-cancelled' };
    }

    try {
      const encryptionResult = await encryptData(generatedPrivKey.toWif(), walletPin);
      storage.setEncryptedWifData(
        encryptionResult.ciphertext,
        encryptionResult.iv,
        encryptionResult.salt
      );
      storage.setWalletName(newWalletName);
      storage.setIsPinSetupDone(true);
      autoBackupPrivateKeyToFile(
        generatedPrivKey.toWif(),
        generatedAddress,
        walletPin,
        newWalletName
      );
    } catch (error) {
      console.error('Error encrypting new WIF:', error);
      return {
        error: 'encryption-failed',
        message: t('bsvPayment.statusMessages.errors.encryptionFailed'),
      };
    }

    const newPubKey = generatedPrivKey.toPublicKey();
    setPubKey(newPubKey);
    setAddress(generatedAddress);
    setWalletName(newWalletName);
    setIsWatchOnly(false);
    storage.setPublicKey(newPubKey.toDER('hex'));
    storage.setWalletAddress(generatedAddress);
    setQrcode(await QRCode.toDataURL(generatedAddress, ADDRESS_QR_OPTIONS));
    await refreshBalance(generatedAddress);
    addLog(`Public key: ${newPubKey.toDER('hex')}`, LOG_TYPES.INFO);

    return { error: 0, address: generatedAddress, walletName: newWalletName };
  }, [storage, promptForPin, encryptData, autoBackupPrivateKeyToFile, t, refreshBalance, addLog]);

  /**
   * 空态卡「添加观察地址」：只有地址，无私钥。
   */
  const createWatchOnly = useCallback(async () => {
    let watchAddress;
    try {
      const result = await promptForPin('watch-address');
      watchAddress = result?.pin;
    } catch (error) {
      return { error: 'setup-cancelled' };
    }
    if (!watchAddress) {
      return { error: 'setup-cancelled' };
    }

    storage.setWalletAddress(watchAddress);
    storage.setIsWatchOnly(true);
    setAddress(watchAddress);
    setIsWatchOnly(true);
    setWalletName(storage.getWalletName() || '');
    setQrcode(await QRCode.toDataURL(watchAddress, ADDRESS_QR_OPTIONS));
    await refreshBalance(watchAddress);

    return { error: 0, address: watchAddress, watchOnly: true };
  }, [storage, promptForPin, refreshBalance]);

  const getWifForBackup = useCallback(async () => {
    // 调用方多传了 address（实现只用第一个参数）；用 JSDoc 可变参数签名标注，不改运行时。
    const result = await /** @type {(pubKey: any, address?: any) => Promise<any>} */ (
      ensurePrivateKeyLoaded
    )(pubKey, address);
    if (result && result.loadedPrivKey && result.pin) {
      return await generateEncryptedBackupData(
        result.loadedPrivKey.toWif(),
        address,
        result.pin,
        walletName
      );
    }
    return null;
  }, [ensurePrivateKeyLoaded, pubKey, address, walletName, generateEncryptedBackupData, t]);

  /**
   * 换密码只换信封：私钥和地址都不变。
   * 旧密码必填——没有服务端，也没有恢复码，忘了就解不开。
   * 它挡不住「私钥已经泄漏」：那种情况只能把资金扫到新地址。
   */
  const changeWalletPassword = useCallback(async () => {
    if (!address) {
      return { error: 'no-address' };
    }

    let loaded;
    try {
      loaded = await ensurePrivateKeyLoaded(pubKey);
    } catch (error) {
      return { error: 'unlock-failed', message: error.message };
    }
    if (!loaded || loaded.error) {
      return loaded || { error: 'unlock-cancelled' };
    }

    let newPin = null;
    try {
      const result = await promptForPin('change-password', { walletAddress: address });
      newPin = result.pin;
    } catch (error) {
      return { error: 'change-cancelled' };
    }
    if (!newPin) {
      return { error: 'change-cancelled' };
    }

    try {
      // encryptData 每次都生成新的 salt / IV，重加密顺手换盐。
      const encrypted = await encryptData(loaded.loadedPrivKey.toWif(), newPin);
      storage.setEncryptedWifData(encrypted.ciphertext, encrypted.iv, encrypted.salt);
      // 旧 QR 是用旧密码加密的，标记为未备份，逼用户重新导出一次。
      storage.setBackupStatus(address, false);
      addLog(
        'Wallet password changed. Re-export the backup QR: the old one still needs the old password.',
        LOG_TYPES.SUCCESS
      );
      await showInfo(
        t('bsvPayment.pinModal.changeSuccessTitle'),
        t('bsvPayment.pinModal.changeSuccessMessage')
      );
      return { error: 0 };
    } catch (error) {
      console.error('changeWalletPassword failed:', error);
      await showInfo(
        t('bsvPayment.statusMessages.errorTitle'),
        t('bsvPayment.statusMessages.errors.encryptionFailed')
      );
      return { error: 'encryption-failed' };
    }
  }, [address, pubKey, ensurePrivateKeyLoaded, promptForPin, storage, showInfo, t, addLog]);

  const calculateMaxSpendable = useCallback(
    async (target = null) => {
      if (!address) return { maxAmount: 0, message: 'Address not available' };
      try {
        let currentUtxos = utxos;
        if (currentUtxos.length === 0) {
          currentUtxos = await getUTXOs(address);
          setUtxos(currentUtxos);
        }

        const currentBalance = currentUtxos.reduce((sum, utxo) => sum + Number(utxo.satoshis), 0);
        addLog(
          `Calculating Max Spendable for ${address}. Total: ${currentBalance} sats`,
          LOG_TYPES.INFO
        );

        if (currentBalance <= 0) {
          return {
            maxAmount: 0,
            message: t('bsvPayment.transfer.errors.zeroBalance'),
          };
        }

        // If target is Paymail, we need to resolve it to know the output count
        let outputCount = 1;
        let resolvedOutputs = null;

        if (target && isValidPaymail(target)) {
          try {
            addLog(`Pre-resolving Paymail for fee estimation: ${target}`, LOG_TYPES.INFO);
            const client = new PaymailClient();
            // Use a dummy amount for resolution to get the structure
            const p2p = await client.getP2pPaymentDestination(target, currentBalance);
            if (p2p && p2p.outputs) {
              outputCount = p2p.outputs.length;
              resolvedOutputs = p2p.outputs;
              addLog(`Paymail resolved to ${outputCount} outputs.`, LOG_TYPES.INFO);
            }
          } catch (e) {
            console.warn('Paymail pre-resolution failed, falling back to 1 output:', e);
          }
        }

        const dryRun = async satoshis => {
          let testRequest;
          if (resolvedOutputs) {
            // Mimic the Paymail structure
            testRequest = resolvedOutputs.map((o, idx) => ({
              script: o.script,
              satoshis: idx === resolvedOutputs.length - 1 ? satoshis : o.satoshis,
            }));
          } else {
            // 标准 P2PKH 输出，脚本尺寸与本钱包地址完全相同，费用精确相等。
            testRequest = [{ address: target || address, satoshis }];
          }

          return processRefund(currentUtxos, testRequest, {
            dryRun: true,
            t,
            pubKey,
            address,
            setStatus: () => {},
            setStatusMessage: () => {},
            addLog,
          });
        };

        const round1 = await dryRun(currentBalance);
        const fee1 =
          round1.error === 'insufficient-funds'
            ? round1.requiredFee
            : round1.error === 0
              ? round1.requiredFee
              : null;

        if (fee1 === null) {
          return {
            maxAmount: 0,
            message: `${t('bsvPayment.statusMessages.feeCalculationFailed')}: ${round1.message || round1.error}`,
          };
        }

        const maxAmount = currentBalance - fee1;

        // Round 2: Re-calculate with actual max
        const round2 = await dryRun(maxAmount > 0 ? maxAmount : 0);
        const fee2 =
          round2.error === 'insufficient-funds'
            ? round2.requiredFee
            : round2.error === 0
              ? round2.requiredFee
              : fee1;

        const finalMax = currentBalance - fee2;
        return {
          maxAmount: finalMax > 0 ? finalMax : 0,
          message:
            finalMax <= 0 ? t('bsvPayment.statusMessages.balanceStatus.insufficientForFee') : '',
        };
      } catch (error) {
        console.error('Error calculating max spendable:', error);
        return {
          maxAmount: 0,
          message: `${t('bsvPayment.statusMessages.feeCalculationFailed')}: ${error.message}`,
        };
      }
    },
    [address, t, pubKey, utxos]
  );

  const clearTransferStatus = useCallback(() => {
    setTransferStatus(null);
    setTransferMessage('');
  }, []);

  const estimateTransfer = useCallback(
    async (target, amount) => {
      if (!address) return { error: 'no-address', message: 'Address not available' };
      if (!target || !amount || amount <= 0) {
        return { error: 'invalid-input', message: t('bsvPayment.transfer.errors.invalidAmount') };
      }

      try {
        let currentUtxos = utxos;
        if (currentUtxos.length === 0) {
          currentUtxos = await getUTXOs(address);
          setUtxos(currentUtxos);
        }

        let paymentTargetObject = {};
        if (isValidPaymail(target)) {
          paymentTargetObject.paymail = target;
        } else if (isValidAddress(target)) {
          paymentTargetObject.address = target;
        } else {
          return { error: 'invalid-target', message: t('bsvPayment.statusMessages.errors.invalidTargetAddress') };
        }

        const request = [{ ...paymentTargetObject, satoshis: amount }];
        const result = await processRefund(currentUtxos, request, {
          dryRun: true,
          t,
          pubKey,
          address,
          setStatus: () => {},
          setStatusMessage: () => {},
          addLog,
        });

        if (result && result.error === 0) {
          return {
            error: 0,
            fee: result.fee ?? result.requiredFee ?? 0,
            total: result.total ?? amount + (result.fee ?? result.requiredFee ?? 0),
            satsOut: result.satsOut ?? amount,
          };
        }

        return {
          error: result?.error || 'estimate-failed',
          message: result?.message || t('bsvPayment.statusMessages.feeCalculationFailed'),
        };
      } catch (error) {
        console.error('estimateTransfer failed:', error);
        return {
          error: 'estimate-failed',
          message: `${t('bsvPayment.statusMessages.feeCalculationFailed')}: ${error.message}`,
        };
      }
    },
    [address, utxos, t, pubKey, addLog]
  );

  const sendTransaction = useCallback(
    async (target, amount) => {
      const paymentTargetObject = {};
      if (isValidPaymail(target)) {
        paymentTargetObject.paymail = target;
      } else if (isValidAddress(target)) {
        paymentTargetObject.address = target;
      } else {
        const errorMessage = t('bsvPayment.statusMessages.errors.invalidReceivedTarget');
        setTransferStatus('error');
        setTransferMessage(errorMessage);
        throw new Error(errorMessage);
      }

      /** @type {Array<{ address?: string, paymail?: string, satoshis: number }>} */
      const transferRequest = [{ ...paymentTargetObject, satoshis: amount }];
      console.log(`[DEBUG] sendTransaction initiated:`, { target, amount, transferRequest });

      try {
        setTransferStatus('preparing');
        setTransferMessage(t('bsvPayment.transfer.preparing'));

        // Use cached UTXOs if available to speed up transaction preparation
        let currentUtxos = utxos;
        if (currentUtxos.length === 0) {
          currentUtxos = await getUTXOs(address);
          setUtxos(currentUtxos);
        }

        // Parallelize user PIN input and fetching UTXOs (if not already cached)
        const [keyResult] = await Promise.all([
          /** @type {(pubKey: any, address?: any) => Promise<any>} */ (
            ensurePrivateKeyLoaded
          )(pubKey, address),
        ]);

        if (!keyResult || !keyResult.loadedPrivKey) {
          if (keyResult && keyResult.error === 'unlock-cancelled') {
            const error = /** @type {Error & {cancelled?: boolean, code?: any}} */ (
              new Error(keyResult.message || 'Operation cancelled by user.')
            );
            error.cancelled = true;
            throw error;
          }
          throw new Error('Failed to load private key. Is PIN correct?');
        }

        const result = await processRefund(currentUtxos, transferRequest, {
          privateKey: keyResult.loadedPrivKey,
          dryRun: false,
          t,
          pubKey,
          address,
          setStatus: setTransferStatus,
          setStatusMessage: setTransferMessage,
          addLog,
        });

        if (result?.error === 0) {
          // processRefund 返回各分支的联合类型，断言到成功形状以读取 txid / 广播状态。
          const success = /** @type {{txid: string, broadcastStatus?: 'pending' | 'seen' | 'mined'}} */ (result);

          let text = t('bsvPayment.statusMessages.transactionSent');
          if (success.broadcastStatus) {
            text = `${text} · ${t(`bsvPayment.broadcastStatus.${success.broadcastStatus}`)}`;
          }
          const successMessage = {
            text,
            linkUrl: getTxExplorerUrl(success.txid),
            linkText: t('bsvPayment.viewOnExplorer'),
          };
          setTransferMessage(successMessage);
          return { success: true, txid: success.txid };
        } else {
          const error = /** @type {Error & {cancelled?: boolean, code?: any}} */ (
            new Error(result.message || 'Transaction failed')
          );
          error.code = result.error;
          throw error;
        }
      } catch (error) {
        if (!error.cancelled) {
          console.error('sendTransaction error:', error);
          setTransferStatus('error');
          setTransferMessage(error.message || t('bsvPayment.transfer.errors.transferFailed'));

          // 自愈：发送尝试结束后 UTXO 现实可能已经改变（含「广播响应失败但交易已上链」的窗口）。
          // 静默重拉，避免下一次发送复用已花费的币构造出双花尝试。
          // 用户取消（PIN 弹窗取消）时交易从未构建，跳过。
          getUTXOs(address)
            .then(fresh => setUtxos(fresh))
            .catch(() => {});
        } else {
          // If user cancelled, clear the status to reset the button state
          clearTransferStatus();
        }
        throw error;
      }
    },
    [address, pubKey, t, ensurePrivateKeyLoaded, refreshBalance, clearTransferStatus, utxos, addLog]
  );

  const handleDeleteWallet = useCallback(
    (isReload = true) => {
      const addressToDelete = address;
      storage.clearWalletData(addressToDelete);
      setPubKey(null);
      setAddress('');
      setQrcode('');
      setWalletName('');
      setIsWatchOnly(false);
      setUtxos([]);
      if (isReload) window.location.reload();
    },
    [address, storage, t]
  );

  const handleImportData = useCallback(
    async dataToImport => {
      console.log('handleImportData called with:', dataToImport);
      let importDataType = null;
      let importDataContent = null;

      if (typeof dataToImport === 'string') {
        try {
          const parsed = JSON.parse(dataToImport);
          if (parsed && parsed.encryptedWif && parsed.iv && parsed.salt) {
            importDataType = 'encrypted';
            importDataContent = parsed;
          } else {
            throw new Error('Not encrypted JSON format');
          }
        } catch (e) {
          if (isValidAddress(dataToImport) || isValidPaymail(dataToImport)) {
            // This case is not a WIF or JSON, so it's likely an address/paymail.
            // We can't import a wallet from just an address/paymail.
            // Let it fall through to the wifError block.
          }
          try {
            PrivateKey.fromWif(dataToImport);
            importDataType = 'plain';
            importDataContent = { wif: dataToImport };
          } catch (wifError) {
            console.error('Invalid string import data format:', dataToImport);
            await showInfo(
              t('bsvPayment.statusMessages.errorTitle'),
              t('bsvPayment.statusMessages.errors.invalidImportData')
            );
            return { error: 'invalid-import-data' };
          }
        }
      } else {
        console.error('useWallet: Unexpected import data type or value:', dataToImport);
        await showInfo(
          t('bsvPayment.statusMessages.errorTitle'),
          t('bsvPayment.statusMessages.errors.invalidImportData')
        );
        return { error: 'unexpected-data-type' };
      }

      // ── 阶段一：只做验证，绝不碰现有钱包 ──
      // 老实现一进 try 就先 handleDeleteWallet(false)，于是「输错 PIN」「输到一半取消」
      // 「备份里的地址对不上」这些常见失败，都会把一个原本能用的钱包先删掉再返回错误。
      // 现在所有验证结果先落在内存里，全部通过后才写 localStorage。
      /** @type {null | { encryptedWif: string, iv: string, salt: string, walletName: string,
       *   privKey: any }} */
      let staged = null;

      try {
        if (importDataType === 'plain') {
          const importedWif = importDataContent.wif;
          console.log('Importing plain WIF.');

          // 先派生地址，密码框才能带上它。WIF 无效时留空，后续照常报错。
          let importedAddress = '';
          try {
            importedAddress = PrivateKey.fromWif(importedWif).toPublicKey().toAddress().toString();
          } catch (addressError) {
            console.warn('Could not derive address before import prompt:', addressError);
          }

          const { pin, walletName: newWalletName } = await promptForPin('set', {
            walletAddress: importedAddress,
          }).catch(() => ({ pin: null }));
          if (!pin) {
            await showInfo(
              t('bsvPayment.pinModal.importCancelledTitle'),
              t('bsvPayment.pinModal.importCancelledMessage')
            );
            return { error: 'import-cancelled' };
          }

          const encryptionResult = await encryptData(importedWif, pin);
          staged = {
            encryptedWif: encryptionResult.ciphertext,
            iv: encryptionResult.iv,
            salt: encryptionResult.salt,
            walletName: newWalletName || '',
            privKey: PrivateKey.fromWif(importedWif),
          };
        } else if (importDataType === 'encrypted') {
          console.log('Importing encrypted data.');
          const {
            encryptedWif,
            iv,
            salt,
            address: importedAddressFromData,
            walletName: dataWalletName,
          } = importDataContent;

          // 加密备份导入同样走弹窗内校验：密码错就地提示，不用重选文件/重粘文本。
          const validatePassword = async ({ pin }) => {
            const wif = await decryptData(encryptedWif, iv, salt, pin);
            if (!wif) {
              return { ok: false, error: t('bsvPayment.pinModal.wrongPassword') };
            }
            return { ok: true, data: { importedWif: wif } };
          };

          const { pin, importedWif } = await promptForPin('unlock', {
            walletAddress: importedAddressFromData || '',
            validate: validatePassword,
          }).catch(() => ({ pin: null }));
          if (!pin) {
            await showInfo(
              t('bsvPayment.pinModal.unlockCancelledTitle'),
              t('bsvPayment.pinModal.unlockCancelledMessage')
            );
            return { error: 'unlock-cancelled' };
          }

          const decryptedPrivKey = PrivateKey.fromWif(importedWif);
          const derivedAddress = decryptedPrivKey.toPublicKey().toAddress().toString();

          if (importedAddressFromData && derivedAddress !== importedAddressFromData) {
            await showInfo(
              t('bsvPayment.statusMessages.errors.addressMismatchTitle'),
              t('bsvPayment.statusMessages.errors.addressMismatch')
            );
            return { error: 'address-mismatch' };
          }

          staged = {
            // 保留备份文件里的原始密文：它已经是用这个 PIN 加密好的，重新加密只会
            // 引入一次不必要的失败点。
            encryptedWif,
            iv,
            salt,
            walletName: dataWalletName || '',
            privKey: decryptedPrivKey,
          };
        }
      } catch (error) {
        console.error('useWallet: Error validating imported data:', error);
        await showInfo(t('bsvPayment.statusMessages.errors.wifImportFailed'), error.message);
        return { error: 'import-processing-failed' };
      }

      if (!staged) {
        return { error: 'invalid-import-data' };
      }

      // ── 阶段二：一次性写入。走到这里所有验证都已通过 ──
      try {
        const finalPubKey = staged.privKey.toPublicKey();
        const finalAddress = finalPubKey.toAddress().toString();
        const previousAddress = address;

        storage.setEncryptedWifData(staged.encryptedWif, staged.iv, staged.salt);
        storage.setWalletName(staged.walletName);
        storage.setIsPinSetupDone(true);
        storage.setPublicKey(finalPubKey.toDER('hex'));
        storage.setWalletAddress(finalAddress);
        storage.setBackupStatus(finalAddress, true);

        // 覆盖旧钱包后要清掉的残留：观察模式标记、旧版明文私钥、旧地址的备份标记。
        storage.removeIsWatchOnly();
        storage.removeOldPlaintextWif();
        if (previousAddress && previousAddress !== finalAddress) {
          storage.removeBackupStatus(previousAddress);
        }

        console.log('Wallet imported, encrypted with PIN, and pubKey/address cached.');

        window.location.reload();
        return { error: 0, message: 'Wallet imported successfully.' };
      } catch (error) {
        console.error('useWallet: Error committing imported data:', error);
        await showInfo(t('bsvPayment.statusMessages.errors.wifImportFailed'), error.message);
        return { error: 'import-processing-failed' };
      }
    },
    [address, promptForPin, showInfo, storage, t]
  );

  return {
    pubKey,
    address,
    walletName,
    qrcode,
    isWalletUiVisible,
    isWatchOnly,
    balance: walletBalanceState.total,
    walletBalance: walletBalanceState,
    isBalanceLoading,
    balanceError,
    createWallet,
    createNewWallet,
    createWatchOnly,
    getWifForBackup,
    changeWalletPassword,
    handleDeleteWallet,
    handleImportData,
    ensurePrivateKeyLoaded,
    refreshBalance,
    calculateMaxSpendable,
    estimateTransfer,
    sendTransaction,
    transferStatus,
    transferMessage,
    clearTransferStatus,
    utxos,
  };
}
