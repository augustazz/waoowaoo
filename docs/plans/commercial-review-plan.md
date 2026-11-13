# 商业版（commercial）本地代码 Review 与整改计划

- 审查对象：当前工作区未提交改动（`git status`），含新增 `commercial` edition、人民币分账本、微信支付 Native、兑换码、LLM 微分结算、首页故事模板与 assistant runtime 调整。
- 审查方式：只读代码审查 + 静态验证；未修改业务代码。
- 审查日期：2026-11-13
- 基线提交：`e46be39`（改动均未提交）
- 结论：金额核心逻辑与幂等设计质量较高，但**价格展示、初始化闭环、CI 覆盖和跨版本契约**存在阻断性问题，建议先完成 P1 再发布。

---

## 1. 验证基线

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 改动文件 ESLint | 按改动文件执行 | 通过 |
| 商业版类型检查 | `DEPLOYMENT_EDITION=commercial npm run typecheck` | 通过 |
| 自托管类型检查 | `DEPLOYMENT_EDITION=self-hosted npm run typecheck` | 通过 |
| 计费单测 | `npx vitest run tests/unit/billing` | 31 个用例通过 |
| 商业版集成/并发测试 | `npm run test:critical:commerce` | **未执行**（需真实 MySQL） |
| EE（cloud）类型检查 | — | **无法执行**（本仓库 `ee/` 未跟踪，仅有 `node_modules`） |

已确认自洽的部分：

- `credit → fen ×10`、`MICROFEN_PER_FEN = 1_000_000` 整数进位与欠费守恒。
- `priceCatalogLlmUsage` 不会重复乘 10（`calcTextWithCache` / `calcTextToolCalls` 已在目录价格边界换算）。
- 支付事件去重、订单不可变金额校验、grant 幂等键、兑换码“先锁码再锁账户”的锁顺序。
- 微信 API v3 签名、时间戳/随机串、AES-GCM 报文解析。
- 兑换码归一化与 SHA-256 存储，原文不落库、不写账本。

---

## 2. 风险分级与整改任务

> 编号用于跟踪；P1 = 发布阻断，P2 = 应尽快修，P3 = 健壮性/一致性。

### P1-1 商业版价格展示单位错误（fen 当 credits）

**证据**

- `src/app/[locale]/workspace/page.tsx:38-42, 505-507`：`DEFAULT_BILLING_CURRENCY = 'CREDITS'`，项目成本渲染为 `"<n> credits"`；`project.totalCost` 源自 `usage_costs.cost`。
- `src/features/project-workspace/canvas/actions/CanvasOperationConfirmationModal.tsx:25, 75`：`t('priceCredits', { cost })`。
- `messages/zh/project-workflow.json:70`：`"最高 {cost} 积分"`。
- `messages/en/assistantAgent.json:235,237`、`messages/zh/assistantAgent.json:235,237`：`"estimated {cost} credits"` / `"预计消耗 {cost} credits"`。
- `src/lib/billing/task-billing-view.ts:21-24` 的 `shouldExposeBillingCredits()` 返回 `showBilling`，商业版 `showBilling: true`，因此上述分支全部命中。

**影响**

商业版账本、冻结、报价、项目成本均为整数分；上述界面会把 ¥12.00 显示为 `1200 credits / 1200 积分`，相对旧积分体系放大 10 倍，属于价格沟通错误。

**整改方案**

- 新增 edition-aware 的金额展示函数（如 `formatLedgerAmount` / `showAmount`），与 `catalogPriceToLedgerAmount` 放在同一层，避免逐处修补。
- 将 `showCredits` 的含义改为“展示账本金额”，或让 commercial 走 `formatCny`。
- 覆盖点：workspace 项目成本、canvas 操作确认弹窗、assistant 报价预览、后续可能出现的账单回执。

**验收**

- commercial 下所有金额展示为 `¥x.xx`，且数值等于 `usage_costs.cost` / quote 原值。
- self-hosted 下展示与改动前完全一致。
- 新增至少 1 个展示层单测（commercial/self-hosted 双 case）。

---

### P1-2 全新商业库缺少一次 `migrate-money`，钱包直接不可用

**证据**

- `prisma/migrations/20261113120000_commercial_money/migration.sql:8` 无条件写入 `('commercial','LEGACY_CREDITS')`。
- `src/lib/billing/storage-unit.ts:9-14`：`unit !== 'CNY_FEN'` 即抛 `COMMERCIAL_LEDGER_MIGRATION_REQUIRED`，所有账本读写失败关闭。
- `COMMERCIAL.md`「本地配置」（约 15–45 行）只要求 `prisma migrate deploy`；`commerce:migrate-money` 仅出现在「从旧积分数据升级」章节（约 82 行）。

**影响**

按文档全新部署后，进入钱包/充值/任何扣费路径即报错；只有手工补跑转换命令才能恢复。

**整改方案（二选一）**

1. 让结构迁移区分“新库 / 存量库”：空库直接写入 `CNY_FEN`，仅当检测到存量行时写 `LEGACY_CREDITS`；或
2. 在「本地配置」中把 `commerce:migrate-money` 列为必跑步骤，并在 `.env.commercial.example`、启动自检/健康检查中提示。

**验收**

- 空库执行 `migrate deploy` 后，钱包可正常读写（或按文档一条命令即可完成）。
- 存量库升级路径与现有文档一致，且转换前写入仍然失败关闭。
- 在 `COMMERCIAL.md` 快速开始中可端到端复现。

---

### P1-3 commerce Critical 测试未接入 CI，且无法自举

**证据**

- `package.json:108` 的 `test:critical` 未包含 `test:critical:commerce`。
- `.github/workflows/verify.yml:78` 仅执行 `npm run test:critical`。
- `package.json:13` 的 `test:critical:commerce` 未设置 `BILLING_TEST_BOOTSTRAP=1`。
- `tests/setup/global-setup.ts` 仅在 `BILLING_TEST_BOOTSTRAP/SYSTEM_TEST_BOOTSTRAP/TEMPORAL_TEST_BOOTSTRAP=1` 时初始化服务。
- `tests/setup/test-services.ts:283-290` 使用 `prisma db push`，不写 `billing_storage_versions` 行。
- `tests/integration/commerce/money-migration.integration.test.ts:14` 直接 `update` 该行（全新库 P2025）；payment/redemption 用例同样依赖 `CNY_FEN` 行。
- `docs/architecture/modules/test-governance.md:61` 仅登记套件，未写测试库预置要求。

**影响**

新增的付款履约、兑换码、迁移测试从不进入 CI；即使手动运行，未预置版本的测试库也会因 `assertCommercialLedgerReady` 全面失败。

**整改方案**

- 在 commerce 测试的 `beforeAll` 中幂等 seed `billing_storage_versions`（或提供 commerce 专用 `BILLING_TEST_BOOTSTRAP=commerce`，用 `migrate deploy` + 转换准备库）。
- 将 `test:critical:commerce` 加入 `test:critical` 或 CI 独立 job。
- 在测试治理文档补充“commerce 测试库初始化”说明。

**验收**

- 干净 MySQL 容器上 `npm run test:critical:commerce` 一次通过。
- CI 日志中能看到该套件执行。
- 迁移用例可幂等重跑（不依赖外部人工状态）。

---

### P1-4 共享契约与列名破坏性重命名未同步 EE

**证据**

- `src/lib/edition/contracts/billing.ts:11,19-21`：
  - `exactRetailCredits → exactRetailAmount`
  - `uncoveredMicrocredits → uncoveredMicrofen`
  - `chargedCredits → chargedAmount`
- 共享 Prisma schema 同步改名：`prepaidMicrofen`、`totalRetailMicrofen`、`retailMicrofen`、`wallet_*` 等（`prisma/schema.prisma:392-396,481-483`）。
- `ee/` 在本仓库未跟踪（`git ls-files ee` 为空），是 cloud edition 的独立实现方。
- `scripts/edition/typecheck-available.mjs` 在 `ee/package.json` 缺失时**静默跳过** cloud typecheck。

**影响**

EE 未同步时 cloud 构建/类型检查直接失败；本仓库 CI 不会暴露该问题，存在跨仓库发布错配风险。

**整改方案**

- 与 EE 仓库配套发版，PR/变更日志列明字段映射与迁移顺序。
- 必要时在 EE 侧先加兼容层（旧字段 getter），或分两步：先新增字段、后移除旧字段。
- 在 release checklist 中把 `npm run typecheck:available-editions` + EE 仓库 typecheck 作为门禁。

**验收**

- EE 仓库在改动后 typecheck/build 通过。
- 本仓库 CI 对“cloud 被跳过”给出显式提示（而非静默），或 EE 场景由独立流水线强制覆盖。

---

### P2-1 余额不足与 provider 指引在商业版指向不可用页面

**证据**

- `src/lib/errors/projection.ts:172`：`INSUFFICIENT_BALANCE → 'recharge'`。
- `src/components/errors/UserErrorActionLink.tsx:27-33`：`recharge` 固定 `<Link href="/pricing">`。
- `src/contexts/ToastContext.tsx:112`：同样 `router.push('/pricing')`。
- `src/editions/self-hosted/pages.tsx:9`：`pricing: unavailable`；`src/editions/commercial/pages.tsx:1` 直接复用 self-hosted 页面表。
- `src/features/project-workspace/components/workspace-assistant/workspace-assistant-panel-state.ts` 新增 `open_provider_settings`，但 commercial 非 demo 的 `showApiConfig === false`（`src/editions/commercial/server.ts`），profile 会回退到 overview。

**影响**

用户在余额不足/运行时失败时点击 CTA 会进入 404 或无意义页面；商业版用户无法修复平台托管 provider。

**整改方案**

- 把 action → 路由的映射下沉到 edition（或 `DeploymentFeatures`），commercial 映射到 `/profile?section=wallet`。
- commercial 下隐藏或改写 `open_provider_settings`（仅 demo 显示）。
- 为自定义 action resolver 增加单测。

**验收**

- commercial：余额不足 CTA 落到钱包；无 provider 配置入口。
- self-hosted/cloud：行为保持原状。

---

### P2-2 过期 pending 订单导致充值 UI 死锁

**证据**

- `src/editions/commercial/ProfileBilling.tsx`：`active = order?.status === 'pending'` 时金额按钮全部禁用。
- 重置按钮条件为 `order.status !== 'pending' || order.provider === 'demo'`，真实微信订单过期后本地仍为 `pending`，**无重置入口**。
- 挂载时从 `sessionStorage['commerce.pending-order']` 恢复同一订单，刷新也无法脱困。
- `request.current.key` 仅在重置按钮内清空；复用旧 key 时 `createRechargeOrder` 因 `expiresAt <= now` 直接返回旧单（`src/lib/commerce/payments/service.ts:52`）。

**影响**

用户等待超过 15 分钟后页面停留在「付款码已到期」，无法重新下单，只能清空站点存储或等 worker 关单。

**整改方案**

- 将“已过期”纳入可重置状态（`pending && expiresAt <= now` 也显示关闭按钮）。
- 过期后轮换幂等键，或服务端在过期时把旧单置为 `closed` 并允许新 key。
- 补一个组件级测试覆盖“过期 → 重置 → 重新下单”。

**验收**

- 模拟过期订单后，用户可一键重新选择金额并成功创建新订单。
- `sessionStorage` 在 paid/closed/expired 重置后清理干净。

---

### P2-3 付款成功后余额不自动刷新；未转换账本仍可收款

**证据**

- `ProfileBilling.tsx` 轮询到 `paid` 后仅提供 `window.location.reload()`，不调用 `onRefresh()`；余额/流水保持旧值。
- `createRechargeOrder` / `createPendingRechargeOrder`（`src/lib/commerce/payments/service.ts:24-72`）未调用 `assertCommercialLedgerReady`。

**影响**

用户付款成功但界面余额未变，容易误以为未到账并重复付款；账本未转换时仍能创建可支付订单，入账阶段才失败。

**整改方案**

- 轮询检测到 `paid` 后自动触发一次 `onRefresh()`，并停止轮询、清理 pending 存储。
- 下单入口前增加账本 fence（或启动健康检查阻断收款），与 `COMMERCIAL_LEDGER_MIGRATION_REQUIRED` 一致地失败关闭。

**验收**

- 支付确认后 1 个轮询周期内余额与流水自动更新。
- 未 `CNY_FEN` 的库创建订单返回明确错误，不产生外部支付单。

---

### P2-4 同 `requestKey` 并发下单可能重复调用渠道 `create`

**证据**

- `src/lib/commerce/payments/service.ts:29-53`：`upsert(update: {})` 后无行锁，先 `provider.query` 再 `provider.create`。
- 两个并发请求可同时通过 `status === 'pending' && !codeUrl` 检查，对同一 `out_trade_no` 发起两次下单。

**影响**

可能出现渠道冲突错误（用户可见失败）、二维码被后写覆盖、或产生不必要的渠道重试。

**整改方案**

- 引入订单级锁（`SELECT ... FOR UPDATE`）或 `creating` 中间状态，保证同一订单只有一个 `create` 在飞。
- 对 `PAYMENT_PROVIDER_REJECTED` 做幂等回读，返回既有 `code_url`。

**验收**

- 同 key 10 并发下单只产生一次渠道 `create`，所有请求返回同一 `codeUrl`。

---

### P2-5 `DEPLOYMENT_REQUIRES_PLATFORM_KEYS` 变为全局启动校验

**证据**

- `src/lib/deployment/config.ts:76-79` 新增守卫，对所有 edition 生效。
- `src/instrumentation.ts` 启动时调用 `getDeploymentConfig()`，配置不满足即进程启动失败。
- 本仓库 self-hosted（`userManagedModels: true`）与 commercial（demo/normal）均可通过；EE 的 cloud manifest 不在仓库内。

**影响**

若 cloud 存在 `userManagedModels: false` 且默认 `user-key` 的组合，升级后会从“请求时报错”变为“起不来”。

**整改方案**

- 核对 EE 的 cloud manifest 组合；必要时把守卫限定在需要的 edition，或降级为启动告警。
- 在升级说明中写明该 fail-fast 行为。

**验收**

- cloud/self-hosted/commercial 三套配置均能启动。
- 若保留 fail-fast，文档与启动日志给出可操作的配置指引。

---

### P3 健壮性、可运维性与一致性

#### P3-1 迁移脚本可运维性

- `src/lib/commerce/migrate-money.ts:45`：版本行缺失时报无上下文的 `UNSUPPORTED_LEDGER_UNIT`（`db push` 建的库会命中）。
- 单事务 `timeout: 120_000`，内部逐行更新 `billingMeta` / `metadata` / 所有 `realtimeLlmSettlement.input`，大库易超时。
- `convertMetadata` 对 `cost` 等 key 按名字启发式 ×10（第 22–31 行），非积分语义的 `cost` 会被误放大。
- 第 73 行要求所有结算行都含 `exactRetailCredits`，任一行形状不符会导致整个迁移中止。

**建议**：区分“版本行缺失”和“状态未知”的错误；分批/分阶段迁移；把 metadata 转换限定为已知字段集合并在失败时输出样本 ID。

#### P3-2 恢复链路脆弱

- `src/lib/commerce/recovery.ts:30`：provider 在 `try` 之外构造，支付环境缺失会让整轮 sweep 抛错退出。
- `src/lib/commerce/payments/wechat.ts:233-234`：每次调用都 `readFileSync` 读取私钥/平台证书。
- `src/lib/commerce/payments/service.ts:137-139`：永久错误分类只覆盖 4 个 `CommerceError`；`BillingOperationError`、`providerTransactionId` 唯一键冲突（P2002）会无限重试。

**建议**：provider 构造失败时仅跳过订单恢复并告警；缓存 PEM；扩大永久错误集合或按错误类型决定 `rejected`。

#### P3-3 Webhook 事件类型过窄

- `src/lib/commerce/payments/wechat.ts:194`：`event_type` 使用 `z.literal('TRANSACTION.SUCCESS')`，退款等事件返回 400，微信将持续重推。
- `src/lib/commerce/payments/service.ts:90`：`persistVerifiedPaymentEvent` 硬编码 `provider: 'wechat'`。

**建议**：非支付成功事件记录后 ACK（或忽略未知类型），为多渠道预留 provider 字段。

#### P3-4 `src/lib/billing/ledger.ts` 代码质量

- `confirmChargeWithRecord`（约 787-788 行）缩进错位。
- `increasePendingFreezeAmountInTransaction`（938、950 行）重复调用 `assertCommercialLedgerReady(tx)`。

**建议**：格式化并去重；可加 lint 规则防止重复 await。

#### P3-5 流水契约与钱包页信息

- `src/lib/edition/contracts/client.ts:33-39`：`amount` / `balanceAfter` 改为可选，新增 `*Fen`，削弱 static contract。
- `src/lib/commerce/routes.ts:98-102`：未返回 `description` / `projectName`，流水信息变少。
- `src/app/[locale]/profile/page.tsx:196-208`：只取第一页 20 条，无翻页。
- `ProfileBilling.tsx`：4s 固定轮询，无退避；worker 未运行时（demo）长期空转。

**建议**：按 edition 使用判别联合类型；补流水分页/加载更多；轮询加退避并在过期/关闭时停止。

#### P3-6 首页恢复流程缺测试

- `src/lib/home/quick-start-submit.ts:80-124` 的 checkpoint/断点续传逻辑无测试。
- `src/app/[locale]/home/page.tsx:139-170` 的 `submittingRef` 仅在失败时释放；若 `resolveErrorMessage`/`setError` 自身抛错，锁不会释放。
- `recovery` 成功后依赖跳转卸载清理，而非显式清空。

**建议**：补 happy path、上传中断恢复、异常路径的测试；在 `finally` 中按“是否成功导航”兜底释放锁。

#### P3-7 `commerce:worker` 与 demo 文档冲突

- `package.json:12` 与 `scripts/commerce-worker.ts:7-9` 强制 `BILLING_MODE=ENFORCE`。
- `COMMERCIAL.md:60` 的 demo 配置为 `BILLING_MODE=OFF`。

**建议**：允许 demo 下以 `OFF` 运行恢复（demo provider 无真实资金），或在文档中明确 demo 不启动该 worker。

#### P3-8 命名与注释漂移

- `prisma/schema.prisma:274-278` 注释仍写 `usage_costs.cost` 为 credits，但 commercial 存分；`chargedCredits` 同理。
- `src/lib/profile/sections.ts`：`billing → wallet` 重命名，历史深链 `?section=billing` 会改道（逻辑安全，但需确认外部链接）。
- `src/lib/billing/currency.ts:1`：`BILLING_CURRENCY` 从 `'CREDITS'` 改为 `'CNY'`，本仓库无其他引用，但需确认 EE/导出消费者。

**建议**：把共享列注释改为“单位随 edition”；同步外部链接与 EE 使用方。

#### P3-9 仓库卫生

- `AGENTS.md`、`CLAUDE.md` 为 `next dev` 自动生成且未跟踪（是否提交需团队约定）。
- `public/images/story-presets/ten-minute-warning-cover.jpg`（900×1067）来源/授权未记录，商用版发布前确认版权与出处。

---

## 3. 执行顺序（建议）

- [ ] **阶段 1：展示单位统一**（P1-1）
  - [ ] 新增 edition-aware 金额格式化
  - [ ] 替换 workspace 项目成本、canvas 确认弹窗、assistant 报价
  - [ ] 补展示层双 edition 单测
- [ ] **阶段 2：初始化与测试闭环**（P1-2、P1-3）
  - [ ] 新库迁移直接置 `CNY_FEN`（或文档强制 `commerce:migrate-money`）
  - [ ] commerce 测试自举版本行 + 加入 CI
  - [ ] 更新 `COMMERCIAL.md`、测试治理文档
- [ ] **阶段 3：跨版本契约**（P1-4）
  - [ ] EE 同步字段重命名并配套发版
  - [ ] release checklist 增加 EE typecheck 门禁
- [ ] **阶段 4：UX 死路与收款时序**（P2-1 ~ P2-4）
  - [ ] action→路由按 edition 注入
  - [ ] 过期订单可重置 + 幂等键轮换
  - [ ] 付款成功自动刷新 + 下单前账本 fence
  - [ ] 订单级锁 / `creating` 状态
- [ ] **阶段 5：健壮性收敛**（P2-5、P3-*）
  - [ ] 启动校验策略确认
  - [ ] 迁移分批、错误可读性
  - [ ] recovery/provider 缓存与错误分类
  - [ ] webhook 未知事件 ACK
  - [ ] `ledger.ts` 清理
  - [ ] 流水分页与轮询退避
  - [ ] 首页恢复流程测试
  - [ ] 文档/注释/仓库卫生收尾

---

## 4. 复现与验证命令

```sh
# 静态与类型
DEPLOYMENT_EDITION=commercial npm run typecheck
DEPLOYMENT_EDITION=self-hosted npm run typecheck
npm run lint:all

# 计费单测
npx vitest run tests/unit/billing

# 商业版关键集成（需已初始化的隔离 MySQL）
npm run test:critical:commerce

# 全新商业库验证（阶段 2 后应可一条链路完成）
node scripts/run-with-env.mjs .env.commercial.local -- npx prisma migrate deploy
node scripts/run-with-env.mjs .env.commercial.local -- npm run commerce:migrate-money
```

---

## 5. 风险提示

1. 本次改动包含**共享 Prisma 列名变更**，任何与旧版本服务并存的部署都可能读写单位不一致；升级必须遵循“停服务 → 迁移 → 转换 → 起新服务”的顺序。
2. `commercial` 与 self-hosted **不得共库**（`COMMERCIAL.md` 已声明），审查结论默认该前提成立。
3. 阶段 1 的展示修复涉及共享组件，务必回归 self-hosted，避免把商业币种泄漏到自托管界面。
