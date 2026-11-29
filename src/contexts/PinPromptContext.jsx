import { createContext, useContext } from 'react';

/**
 * @typedef {Object} PinPromptContextValue
 * @property {(...args: any[]) => Promise<any>} promptForPin
 * @property {(...args: any[]) => Promise<any>} showInfo
 * @property {() => void} [clearPinError]
 */

// 默认函数用可变参数签名声明：实际 provider 里的实现接收 (mode, options)
// / (title, message, confirmButtonText)，这里只补类型，不改运行时。
export const PinPromptContext = createContext(
  /** @type {PinPromptContextValue} */ ({
    promptForPin: () => Promise.reject(new Error('PinPromptContext not initialized')),
    showInfo: () => Promise.reject(new Error('PinPromptContext not initialized')),
  })
);

/** @returns {PinPromptContextValue} */
export const usePinPrompt = () => useContext(PinPromptContext);
