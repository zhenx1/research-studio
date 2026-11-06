# 任务目标（官方文档驱动）

判定标准：每一条都能指到官方文档的具体契约，并且有可执行的验证方式。序号与 [code-audit.md](code-audit.md) 的 R 编号对齐；官方原文看 `docs/official/zh/**`（本地镜像，`npm run docs:fetch` 重建）。

## ✅ 已完成

| # | 事项 | 官方依据 | 验证 |
|---|---|---|---|
| M1 | manifest 对齐：`manifestVersion`、`dsh.client.inject`、`immediately`、`locale/icon` 导出、`files` | `reference/subsystems/client-modules.md`（inject 是包名边、immediately 是阶段一预取） | 实机 `__DSH_BOOT__.entries` 里 RS 的 `inject` 从 `[]` 变为四个包 |
| M2 | 技能改为 `ctx.skills.register()`，`source: bundled` + `resourceBase` | `reference/subsystems/skills.md` | `test/host.mjs` 断言两个技能注册与 `resourceBase` 路径 |
| M3 | 提示词段落强制「先加载技能」：`research-studio/docx-editing`(460)、`research-studio/thesis-writing`(465) | `reference/subsystems/system-prompt.md`（`section()` 返回 disposer、按 scope 分层） | `test/host.mjs` 断言段落名、点名技能、order 有限 |
| M4 | Connection 策略校验 `rejectionOf()` | `reference/subsystems/web-server.md`（载体不拥有认证，认证属于 Connection） | `test/host.mjs`「Connection 拒绝时路由直接 403」 |
| M5 | 工作区根只从会话解析，客户端 `cwd` 默认不采信 | `reference/subsystems/workspace.md` + `filesystem.md` | `test/host.mjs`「伪造 sessionId + 绝对 cwd 不被采信」 |
| M6 | `/asset` 体积上限 + `CSP sandbox` + `nosniff` | `reference/subsystems/web-server.md`（响应由插件自己负责） | `test/host.mjs` 两条 asset 断言 |
| M7 | `renderMath` 未声明变量（KaTeX 缺失必抛）与 `mathCache` 不命中；`cwd` 先用后声明 | — （实测缺陷） | `test/smoke.mjs` + 真实页面 255 个 `.katex`、0 个 `.rs-txt` 回退 |
| M8 | 卡片桥来源/载荷校验；界面状态按会话保存；`keepMounted` | `reference/subsystems/web-client.md` + better-sidebar `TabDescriptor` | `test/smoke.mjs` 13 条新断言 |

## 🚧 进行中（本轮）

| # | 事项 | 官方依据 | 验收标准 | 谁 |
|---|---|---|---|---|
| R11 | Host 路由改 `kind: 'exact'` 逐条注册；`requireRoot` 中间件；`lstat` 先判 symlink；`/write` 目标类型校验；并发闸；错误不回显绝对路径 | `subsystems/web-server.md`（exact/prefix 语义、duplicate 抛错）、`subsystems/filesystem.md`（lstat 不跟随链接） | `node test/host.mjs` 全绿并新增 symlink/目录写/并发写/未注册路径断言 | host-hardening |
| R11b | Office 预览 HTML 清洗 + 响应头 CSP | 同上 | `/office` 响应不含 `<script`，带 CSP | host-hardening |
| ~~C1~~ | ~~限额配置化~~ **已完成**：`Config` + `.volatile()` + 设置页 | `reference/cookbook/adding-a-settings-card.md`、`reference/config-catalog.md`、`develop/basic/config.md` | `test/host.mjs` 7 条（Config 生效/回落/热改/环境变量）+ `test/smoke.mjs` 8 条（设置页注册与渲染）；⚠️ 需重启 Harness 才在界面上出现 | ✅ 本轮 |

## ⏳ 待做（按价值排序）

| # | 事项 | 官方依据 | 难点 / 前置 |
|---|---|---|---|
| ~~R10~~ | ~~KaTeX 外置~~ **已完成**：Host 的 `/research-studio/vendor/*` 懒加载 + 客户端加载器 + 兜底 | `reference/subsystems/web-server.md`（插件自有响应头与缓存）、`client-modules.md` | `lib/client.js` **769 KB → 147 KB**；`test/host.mjs` 9 条 vendor 断言、`test/smoke.mjs` 公式双态断言、`scripts/vendor-katex.mjs` 守卫（已并入 `npm run verify`） |
| R5–R9 | 把 `client.js` 拆成可构建的模块（CSS → Markdown 引擎 → 数据通道 → 卡片桥 → hooks） | `reference/cookbook/adding-a-package.md`、`develop/basic/publish.md` | R10 已完成（147 KB），但**拆分的前提是引入构建步骤**：浏览器模块表只提供基线模块（`react`），`__ModuleLoader__` 一个包只注册一个 factory，手写多文件无法互相 `require`。两条路：① 引入 esbuild/tsdown 把多文件打成 `lib/client.js`（要装 devDependency）；② 维持单文件、改用「按节注释 + 段落顺序」的人工分区。需要决策后再动手 |
| R12 | 自建 HTTP 路由迁移到官方 Remote / API Gateway | `reference/api-gateway.md`、`reference/subsystems/typert.md` | Remote 的 Client 端拒绝缺严格 codec 的 SRC 描述符 → 纯 JS 无 TS 构建的插件进不去；前置是引入 TS 构建 |
| S3b | 卡片桥的 `apply-line` 直写通道是否彻底改为「一律经 agent」 | `reference/subsystems/conversation.md`（业务节点） | 现在保留 `apply-line` 作为微改入口；若要更保守，改成只发指令、不直接落盘 |
| UI1 | 界面文案走 Client locale 服务（`ctx.locale`），现在中文硬编码 | `subsystems/client-modules.md` + `develop/basic/index.md` | 需要把 `locale/*.json` 真正接进 `ctx.locale`，而不是只给 Plugin Manager 读 `meta` |
| UI2 | Office 预览与原生预览的边界：`.docx` 用 `actions.openResource` 还是插件内渲染 | `subsystems/sidebar-right.md`、better-sidebar `FileViewerDescriptor` | 目前两条路都在，取决于 `kindOf` 与 `tabInfo.actions` |
| T1 | 测试补 `client.js` 的 DOM 级用例（当前只覆盖纯函数与 vm 加载） | — | 引入 jsdom 或 Playwright 才有意义；会与「零依赖单测」策略冲突，需要决策 |
| T2 | `check_style.py` 纳入 CI：`npm run verify` 里对 `testdata/论文样本/第三章.md` 跑一次并接受已知问题清单 | — | 需要一个 baseline 文件记录已知 ERROR，否则永远红 |

## 已放弃 / 不做

| 事项 | 原因 |
|---|---|
| 把 `docx-precise-edit` 拷到 `~/.dsh/skills/` | 官方 `skills.register()` 已覆盖，拷贝会与 `user-dsh` 抢名 |
| 用 `git submodule` 管 `docs/official` | 镜像可随时 `npm run docs:fetch` 重建，进 git 只会制造 diff 噪音 |