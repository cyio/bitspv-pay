import React, { useState, useCallback, useContext, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { DialogContext } from '../contexts/DialogContext';
import { PinPromptContext } from '../contexts/PinPromptContext';
import PinDialog from './PinDialog';
import Portal, { useLockBodyScroll } from './Portal';

const Button = ({ children, variant, ...props }) => {
  const baseClasses = "inline-flex items-center justify-center rounded-[var(--radius)] px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";
  const variantClasses = variant === 'outline'
    ? "border border-input bg-background text-foreground hover:bg-accent hover:text-accent-foreground"
    : "bg-primary text-primary-foreground hover:bg-primary/90";
  return <button className={`${baseClasses} ${variantClasses}`} {...props}>{children}</button>;
}

function CustomAlertDialog({ open, onOpenChange, title, message, children }) {
  const cardRef = useRef(null);
  const titleId = React.useId();
  // 父组件每次渲染都会生成新的 onOpenChange，effect 里用 ref 取最新的，
  // 避免打开期间反复重跑、把焦点重置。
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  useLockBodyScroll(open);

  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    const focusables = () =>
      Array.from(cardRef.current?.querySelectorAll('button:not([disabled]), a[href]') || []);
    const frame = requestAnimationFrame(() => focusables()[0]?.focus());

    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onOpenChangeRef.current?.(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown);
      previous?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  const handleOverlayClick = (e) => {
    if (e.target === e.currentTarget) {
      onOpenChange(false);
    }
  };

  return (
    <Portal>
      {/*
       * 显式 pointer-events-auto：Radix modal 会把 body 置 pointer-events: none，
       * 自定义浮层不补就会整层继承 none，真实点击穿透到下层弹层。
       */}
      <div
        className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-black/80 p-4 py-8 pointer-events-auto"
        onClick={handleOverlayClick}
      >
        <div
          ref={cardRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="my-auto w-full max-w-md overflow-y-auto rounded-[var(--radius)] border border-border bg-card shadow-lg max-h-[calc(100dvh-4rem)]"
        >
          <div className="p-6">
            <h2 id={titleId} className="text-lg font-semibold text-foreground">{title}</h2>
            <div className="mt-2 text-sm text-muted-foreground">{message}</div>
          </div>
          <div className="flex justify-end gap-2 bg-muted px-4 py-3 sm:px-6">
            {children}
          </div>
        </div>
      </div>
    </Portal>
  );
}


export function DialogProvider({ children }) {
  const { t } = useTranslation();
  const [dialogState, setDialogState] = useState({ isOpen: false });
  const [pinState, setPinState] = useState({ isOpen: false });
  const [pinPromise, setPinPromise] = useState(null);

  const promptForPin = useCallback((mode = 'enter', options = {}) => {
    return new Promise((resolve, reject) => {
      const {
        title = mode === 'enter' ? t('bsvPayment.pinModal.enterPinTitle') : t('bsvPayment.pinModal.createPinTitle'),
        message = mode === 'enter' ? t('bsvPayment.pinModal.enterPinMessage') : t('bsvPayment.pinModal.createPinMessage'),
        confirmButtonText = mode === 'enter' ? t('bsvPayment.pinModal.unlockButton') : t('bsvPayment.pinModal.createButton'),
        cancelButtonText = t('bsvPayment.pinModal.cancelButton'),
        showCancelButton = true,
        hideModalHeaderCloseButton = false,
        inputs = [],
      } = options;

      setPinState({
        isOpen: true,
        mode,
        title,
        message,
        confirmButtonText,
        cancelButtonText,
        showCancelButton,
        hideModalHeaderCloseButton,
        inputs,
      });
      setPinPromise({ resolve, reject });
    });
  }, [t]);

  const showInfo = useCallback((title, message, confirmButtonText = t('bsvPayment.statusMessages.confirmButton')) => {
    return new Promise((resolve) => {
      setPinState({
        isOpen: true,
        mode: 'info',
        title,
        message,
        confirmButtonText,
        onResolve: () => {
          setPinState({ isOpen: false });
          resolve();
        },
      });
    });
  }, [t]);

  const clearPinError = useCallback(() => {
    setPinState(prevState => ({ ...prevState, pinErrorMessage: '' }));
  }, []);

  const handlePinResolve = (value) => {
    if (pinPromise) {
      pinPromise.resolve(value);
    }
    setPinState({ isOpen: false });
    setPinPromise(null);
  };

  const handlePinReject = (error) => {
    if (pinPromise) {
      pinPromise.reject(error);
    }
    setPinState({ isOpen: false });
    setPinPromise(null);
  };

  const showDialog = useCallback((options) => {
    return new Promise((resolve) => {
      const {
        title,
        message: rawMessage,
        confirmText = t('bsvPayment.statusMessages.confirmButton'),
        cancelText = t('bsvPayment.statusMessages.cancelButton'),
        showCancel = true,
      } = options;
      
      const message =
        typeof rawMessage === 'string' || React.isValidElement(rawMessage)
          ? rawMessage
          : rawMessage && (
              <div>
                <p>{rawMessage.text}</p>
                {rawMessage.linkUrl && (
                  <a
                    href={rawMessage.linkUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary underline mt-2 block"
                  >
                    {rawMessage.linkText || 'View on Explorer'}
                  </a>
                )}
              </div>
            );

      setDialogState({
        isOpen: true,
        title,
        message,
        confirmText,
        cancelText,
        showCancel,
        onConfirm: () => {
          setDialogState({ isOpen: false });
          resolve(true);
        },
        onCancel: () => {
          setDialogState({ isOpen: false });
          resolve(false);
        },
      });
    });
  }, [t]);

  const dialogContextValue = {
    showDialog,
  };

  const pinPromptContextValue = {
    promptForPin,
    showInfo,
    clearPinError,
  };

  const handleOpenChange = (open) => {
    if (!open) {
      dialogState.onCancel?.();
    }
  }

  return (
    <DialogContext.Provider value={dialogContextValue}>
      <PinPromptContext.Provider value={pinPromptContextValue}>
        {children}
        <PinDialog
          pinState={pinState}
          onResolve={handlePinResolve}
          onReject={handlePinReject}
        />
        <CustomAlertDialog
          open={dialogState.isOpen}
          onOpenChange={handleOpenChange}
          title={dialogState.title}
          message={dialogState.message}
        >
          {dialogState.showCancel && <Button variant="outline" onClick={dialogState.onCancel}>{dialogState.cancelText}</Button>}
          <Button onClick={dialogState.onConfirm}>{dialogState.confirmText}</Button>
        </CustomAlertDialog>
      </PinPromptContext.Provider>
    </DialogContext.Provider>
  );
}

export const useDialog = () => useContext(DialogContext);
