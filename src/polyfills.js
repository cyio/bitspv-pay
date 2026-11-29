import { Buffer } from 'buffer';

// @bsv/paymail 的 Capability 在模块求值时就调用 Buffer.from(...)，浏览器没有全局
// Buffer。此模块必须在任何 paymail 相关 import 之前执行，把 buffer 挂到全局。
globalThis.Buffer ??= Buffer;
