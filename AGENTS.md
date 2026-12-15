# AGENTS.md — BitSPV Pay

> 这份只写**本仓**的事。

非托管 BSV 钱包，**单地址极简**：浏览器即用的轻量热钱包 + 同一把钥匙的单文件离线签名。找零回原地址，不做地址轮换。React + Vite + Tailwind 3 + Radix，纯前端，无后端。

```bash
pnpm dev            # 本地
pnpm lint           # oxlint（零配置，warning 不阻断）
pnpm check          # lint + typecheck + test + build（组合门禁）
pnpm test           # vitest（广播层 / UTXO 过滤 / BRC-100 错误路径）
pnpm build          # 构建（本仓多为 JS，暂不做 typecheck）
pnpm ship           # 预览发布，跑完发 Telegram 通知
pnpm ship:prod      # 生产发布 → pay.bitspv.com
pnpm build:offline  # 单文件离线版
```

## 先读

`README.md` · `RELEASE.md`

## 硬约束

1. **`VITE_` 变量对访客是公开的。** 构建时会被字面量替换进 JS，`VITE_AUTH_TOKEN`、`VITE_TAAL_API_KEY` 都能从线上 bundle 里读出来。把它们当"可轮换、有限额"的凭据管，不要当秘密；泄漏了就换，不要试图藏。
2. **env 只在 `.env.local`。** 模板是 `.env.example`（Vite 从不加载这个名字）。本仓曾跟踪过 `.env`，已退役并加进 `.gitignore`——不要重新提交 `.env`。
3. **本仓是 PUBLIC 的。** 任何写进仓库的东西都假定公开。
4. **不要顺手把视觉迁到 `@bitspv/tokens`。** 本仓有一套完整的 shadcn 变量体系（`--background` / `--foreground` / `--primary` / `--accent` …，340 处 `var()`），换 token 等于重画主题，需要单独决策。状态见 workspace 的 `docs/shared-infra.md`。
5. `build:offline` 出的是单文件离线版，改 CSP、资源路径、字体加载时要同时验它，否则线上正常、离线白屏。**离线产物必须可复现**：`__BUILD_TIME__` 取 `SOURCE_DATE_EPOCH` 或 commit 时间，不要退回 `new Date()`，否则同一 commit 每次构建哈希都不同，用户手上的 SHA256 就失去意义（见 `RELEASE.md` §Reproducible Builds）。
6. **改 `index.html` 里的内联 `<script>` 必须同步重算 CSP 的 `sha256-…`**（`script-src` 里那个哈希就是它的白名单）。改了内容不换哈希，浏览器会静默拦掉这个脚本，表现为「中文用户看到英文标题」。重算方法：对 `<script>` 标签内的原文做 SHA-256，再 base64（`node -e` 见下），构建产物里哈希应保持一致。
7. **对外语料英语优先。** README、代码注释、测试标题、commit message 用英语；`AGENTS.md` 与 `docs/` 这层面向开发 agent 与维护者，保持中文。

## 广播层不变量（P0 防线）

广播是唯一能直接烧掉用户资金的地方：**把"没成功"判错，用户就会重试并付第二次费**。已经踩过一次——`@bsv/sdk` 2.8.x 把 ARC 的 `"competingTxs": null` 判成非法响应，交易其实已经上链，钱包却报失败。

分层实现只有一处：`src/utils/broadcast.js` 的 `broadcastWithGuard`，两个入口 `processRefund` / `broadcastSignedTx` 都必须走它，不要各写一套。不变量：

1. txid 在本地算（`tx.id('hex')`），不读广播响应里的 txid；
2. 主通道（SDK 默认 ARC）报错或超时 ≠ 交易没上链，先查链上存在性；
3. 只有「查不到」才走兜底（WoC 直连）；兜底重播同一份 hex、同一个 txid，天然幂等；
4. 兜底报 `already in the mempool` / `txn-already-known` = 已接受，不是失败；`txn-mempool-conflict` 才是真失败；
5. 广播成功之后，记账、Paymail 通知、状态文案的任何失败都不能把结果改判成失败。

改动这块必须让 `test/broadcast.test.js` 绿——它按失败路径逐条钉住了上面的不变量（成功、护栏命中、兜底、超时、迟到 reject、兜底也报错）。**升 `@bsv/sdk` 必须跑 `test/sdk-broadcast-contract.test.js`**：它用假 HTTP 客户端驱动 SDK 的 ARC broadcaster，锁住我们依赖的 `status` / `txid` / `message` 三个字段（`competingTxs: null` 那条就是当年的 P0）。这个文件红了，先看上游响应形状变了什么，不要放宽断言。

`pnpm check` 已包含 `vitest run`，不要在发布流程里把它摘掉。

架构与事故背景见 `docs/security.md` §广播可靠性。

## 密钥生成与随机数：升级契约（防 RNG/nonce 退化）

私钥和签名 nonce 是这个钱包唯一不可替换的资产：地址一旦生成就永久绑定用户资金，签名 nonce 一旦复用私钥即泄漏。`@bsv/sdk` 4.2.0 已审计验证：`fromRandom()` 熵源是 `crypto.getRandomValues`（CSPRNG，无弱回退，fail-closed），ECDSA nonce 走 RFC 6979 确定性推导（签名时不消耗运行时随机性）。

**升 `@bsv/sdk` 必须同时跑两份契约测试**：`test/sdk-broadcast-contract.test.js`（广播响应形状）+ `test/sdk-crypto-contract.test.js`（密钥路径）。后者钉住：

1. secp256k1 全链路黄金向量（x=1 + "bitspv-audit-rfc6979" 的 r/s，2026-12-14 经独立纯 Python RFC 6979 实现逐字节交叉验证）；
2. 同 key 同消息签名逐字节一致、不同消息 r 必不同（无 nonce 复用）；
3. `fromRandom()` 一次调用恰好一次 32 字节 `crypto.getRandomValues`（熵通道不被 polyfill 调包），结果全部 isValid、非零、互异。

**这份文件红了 = 上游改了密码学行为**：先审上游 `primitives/{Random,DRBG,ECDSA,PrivateKey,Polynomial}` 的 diff，不要放宽断言。上游测试只在 git 仓库（npm 包不带测试，升级时不会自动跑），顺带核对三个上游文件未被放松：`DRBG.test.ts`（RFC 6979 A.2.5 KAT 段）、`ECDSA.test.ts`（TOB-22 消息长度硬化）、`Random.additional.test.ts`（fail-closed 分支）。`DRBG.vectors.ts` 的 NIST 向量段是装饰性的（从不比对 expected 字段），别被它安慰到。

## 已知

- 钱包逻辑只走 `src/hooks`（`useWallet` / `usePinManager` / `useStorage`）与 `src/utils`，不要在页面里绕过它们直接读写 localStorage。
- 这是 React，和主站（Vue）不共享组件——视觉一致靠 token，不靠组件。
- **第三方付款请求入口已永久下线，不要加回来**（`postMessage` / `callbackUrl` 那套）。原因不是"暂时关掉"：纯前端无法证明「谁付了多少、付给谁、只付这一次」，回传的 `payment_success` 只能证明「那个窗口说了这句话」。要做可信结果必须有服务端订单 + 上链核验。
