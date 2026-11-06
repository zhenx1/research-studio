# RS 插件 × DSH 官方插件契约对照表

> 对象：`dsh-research-studio`（RS，本仓库 `D:\boshi\research-studio`）
> 目的：把官方文档中「插件开发」相关契约逐条抽出来，与 RS 现状逐条比对，给出「官方等价写法」与「待补清单」。
> 取证时间：2026-11-06。文档来自官方站点（URL 末尾加 `.md` 得到原始 Markdown）+ 本机 skill 权威文本。
> 本文只做描述与对齐建议，不改动 RS 任何代码或配置。

---

## 0. 摘要：先看这五条

1. **官方存在两套通道，推荐的是 Remote，不是裸 HTTP。** Host 业务服务用 `@Remote` / `@RemoteScope` 暴露方法，走 Connection 的 `/api` RPC；**只有「下载 / RPC 信封之外的响应」才注册精确 Fetch 路由**。RS 把全部数据面压在自己的一条 `/research-studio` 前缀路由上，官方等价写法是 Remote 一元/流方法（`write`/`read`/`list`）+ 一条精确路由（`asset` 二进制、`office-view` 不能照搬，见 §2.2）。（来源：<https://deepseek-harness.github.io/deepseek-harness/reference/api-gateway.md>、<https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-client.md>）

2. **「插件自建 HTTP 前缀路由」官方是支持的，但它不是 Host↔Client 数据通道的推荐姿势，而且不继承任何认证。** `ctx.webServer.register({ kind: 'prefix' | 'exact', path, handler })` 是公开服务 API 并返回 disposer；但载体本身「不拥有认证或 Origin 策略」，Host/Origin 校验与浏览器会话认证是 Connection 插件为 Host API 路由提供的。RS 的前缀路由目前**没有任何认证/Origin 校验**，这是最需要先补的一处（官方现成 API：`ctx.connection.requestRejection(request)`）。（来源：<https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-server.md>）

3. **RS 的「把 skill 拷到 `~/.dsh/skills/`」是偏离做法。** 官方让插件在 `apply` 里 `ctx.skills.register()` / `ctx.skills.registerProvider()`，返回的是 effect disposer，随插件卸载回滚，并落在调用方 scope 的层里；拷到用户 home 属于 `user-dsh`（rank 400）来源，会与用户自己的 skill 抢名字，且卸载后残留。（来源：<https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/skills.md>）

4. **`RS_MAX_*_MB` 环境变量应改成插件 Config；官方对「能否热改」给了明确二分**：普通字段改动会重启插件（`apply` 重建状态），`.volatile()` 字段原地更新、用 `config.x.get()` 读取并监听 `loader/volatile-update`。上限值适合 volatile，进程路径（python 解释器等）适合普通字段。推荐 Config + `ctx.settings.configure({ auto: true })` 让官方设置页自动出表单，不必自造 UI。（来源：<https://deepseek-harness.github.io/deepseek-harness/reference/cookbook/adding-a-settings-card.md>、<https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/settings.md>）

5. **展示元数据基本到位，但有三处硬伤**：`files` 里列了不存在的 `README.md`；UI 文案全硬编码中文、没有走 Client locale 服务（`locale/*.json` 只被 Plugin Manager 读 `meta`）；`guide` 传的是数组而官方契约是单个入口框对象。（来源：<https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/sidebar-right.md>、skill `cordis-plugin-development` 的 [host-plugin.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/host-plugin.md)）

---

## 0.1 取证方式与一处 URL 更正

任务清单里给的 `reference/subsystems/api-gateway.md` **返回 404**（实测 HTTP 404）。正确路径在 `reference/` 下、不带 `subsystems/` 前缀：

- ✅ <https://deepseek-harness.github.io/deepseek-harness/reference/api-gateway.md>（HTTP 200，本文 §2 的主依据）
- 关联页：<https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/typert.md>（Typert 类型与 Gateway 公共约定）

该 URL 由官方页 <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-client.md> 中的相对链接 `../api-gateway.md` 反推确认。

### 0.2 对 RS 现状描述的校正（以实际文件为准）

任务书里的 RS 现状有三处与仓库实际文件不一致，本文按实际文件比对：

| 任务书描述 | 实际 | 证据 |
|---|---|---|
| 「无 locale/icon 导出」 | **都有**：`locale/en.json`、`locale/zh.json`（均含 `meta.title`/`meta.description`）、`icon.svg`（762 B，合法 SVG）；`exports` 里有 `./locale/*.json` 与 `./icon`，`package.json` 顶层还有 `"icon": "./icon.svg"` | [package.json](D:/boshi/research-studio/package.json)、[en.json](D:/boshi/research-studio/locale/en.json)、[zh.json](D:/boshi/research-studio/locale/zh.json)、[icon.svg](D:/boshi/research-studio/icon.svg) |
| `dsh.client = { inject: [], platform: 'web' }` | `inject` 非空，且 `immediately: true`：`["@deepseek-ai/dsh-client-locale", "@deepseek-ai/dsh-client-modules", "@deepseek-ai/dsh-client-ui-slots", "dsh-better-sidebar"]` | [package.json](D:/boshi/research-studio/package.json) |
| — | `files` 里列了 `README.md`，但仓库根**没有**这个文件（`Test-Path README.md` → False） | [package.json](D:/boshi/research-studio/package.json) |

---

## 1. 官方契约速查表

### 1.1 `dsh.client` 的每个字段

官方没有一篇「dsh.client 字段手册」，语义分散在 client-modules 的 wire 类型与两处流程页。合并后的权威口径：

| 字段 | 取值规则 | 语义 | 来源 |
|---|---|---|---|
| `platform` | 必填，Web 插件填 `'web'` | 扫描器只认这种声明；声明了 `dsh.client` 且 `platform: 'web'` 的包才进入 client 图 | 扫描段：<https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/client-modules.md> |
| `immediately` | 可选布尔，缺省不预取 | **第一阶段（stage-one）预取标记**：标了它的 row 在 module-face boot 期间就加载脚本以完成 factory 注册（registration barrier）。同一 combo 内的 row 共享一次脚本传输，不同 combo 独立加载 | `WebBootEntry.immediately` 定义同上页 |
| `inject` | 可选，**npm 包名数组** | 重载为「package-name dependency edges」：既用于 factory 到达顺序（这些包的 factory 必须先 materialize），也被 Cordis 用来组合 entry。**它只排序激活、不授予导入权**；Harness Client 包不能当模块 require | 同上 + skills 侧 [practices.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/practices.md) |
| `external` | 可选，模块说明符数组；没有就不写 | 「非 baseline 运行时导入」的精确说明符；图里动态包 row 必须排在请求它的 row 之前 | `WebBootEntry.external` + [ui-plugin.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/ui-plugin.md) |

配套硬规则：

- 必须同时导出 `exports["./client"]`，即构建好的浏览器半 bundle。**只有说明符恰为裸包名的那一行**会挂上浏览器半；从子路径导出的行永远不带半侧。（来源：<https://deepseek-harness.github.io/deepseek-harness/reference/cookbook/adding-a-settings-card.md> §5）
- `id` **等于包名**（`WebBootEntry.id` 注释：Entry name == package name）。
- 声明畸形或 bundle 缺失：**激活期**聚合成一个 `AggregateError`（该 fiber 进 FAILED）；**稳态**只记 warn，不殃及其他包。
- 同一包名被两个活跃 Loader source 解析到 → 组合失败。
- `dsh.client.inject` 不应被用来「绕过包边界」：<https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-client.md> 包边界一节明确禁止「只为绕过此规则而添加 `dsh.client.external`」。

### 1.2 client 模块注册格式

lazy-CJS factory，向页面模块加载器登记「包名 + factory」：

```js
window.__ModuleLoader__.load({
  id: '<与 package.json name 完全一致>',
  factory(require) {
    const React = require('react')            // React 来自浏览器 module table，不要自带副本
    return { inject: ['slots'], apply(ctx) { /* ... */ } }
  },
})
```

- 加载 bundle **只注册 factory**；materialize entry 时才用同步 `require` 跑 factory。（来源：<https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-client.md> 浏览器启动）
- **factory 必须无副作用**；样式、定时器、监听器等资源一律在 `apply` 里用 `ctx.effect`/`ctx.on` 注册并返回清理函数。（来源：[ui-plugin.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/ui-plugin.md)）
- 编译型源码要用部署自带的 client 构建工具产出这个格式；仓库之外要自己复刻 `clientBundle` 那一步（官方明说该 tsdown 预设不在任何已发布包里）。（来源：<https://deepseek-harness.github.io/deepseek-harness/reference/cookbook/adding-a-settings-card.md> §5）
- 模块导出面：对象形式的 `{ inject, apply }`（template 写法）或 `exports.apply` / `exports.inject`（RS 写法），两者等价。

### 1.3 slot 注册与 dispose 约定

| 契约 | 内容 | 来源 |
|---|---|---|
| 贡献入口 | `ctx.slots.register(options, Component)` | <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/slots.md> |
| **跨包贡献必须包一层** | `ctx.slots.inject(ownerKey, () => ctx.slots.register(...))`：回调在**每段声明生命周期**内重跑，owner 折叠时其 effect 随之移除，owner 重新挂载时重新运行 | 同上 + [practices.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/practices.md) |
| 未声明 slot | 向未声明的 slot 注册、或重复声明别人已拥有的 child，**在插件激活时失败** → 这正是 RS 需要 try/catch 兜底的根因 | slots.md 声明与生命周期 |
| 选项 | `name`、`id`（list）/`key`（keyed）、`order`、`priority`、`store`、`inject`（功能私有注入工厂）、`locale`（locale 命名空间）、`children` | slots.md 组件输入表 |
| cardinality | `single`（priority 胜者）/`list`（必填 id，先 order 后注册序）/`keyed`（owner 传 entryKey）/`chain`（`select(owner)` 选举） | slots.md |
| priority 语义 | `single`/`list`/`keyed` 是**遮蔽优先级**；`chain` 是选举顺序。数值越小越先 | slots.md |
| 组件输入边界 | **组件永远收不到 `ctx`**；service 和 model 留在 `apply` 闭包里，只把 callback / observable 投影进组件 | slots.md |
| dispose | 注册即 effect；销毁 entry 移除其贡献并**递归折叠它声明的 child slots** | slots.md |
| 一个位置一个 owner | 每个声明只能有一个存活 owner；运行时声明由拥有该渲染位置的组件在 `children` 里给出 | slots.md |
| 反模式 | 不要 `require('@deepseek-ai/dsh-client-ui-primitives')` 之类的 Harness Client 包；组件抛错会**整条 slot entry 变空**（`slot entry crashed in '<slot>'`） | [practices.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/practices.md) |

### 1.4 `ctx.effect` 资源清理约定

- Host 半：`apply` 里**每一个**资源都用 `ctx.effect` 或 `ctx.on` 注册并返回 cleanup（[host-plugin.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/host-plugin.md)：`Register every resource inside apply with ctx.effect or ctx.on and return its cleanup.`）。
- Client 半：同上（[ui-plugin.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/ui-plugin.md)：`Register styles, timers, listeners and other resources inside apply with ctx.effect/ctx.on and return their cleanup functions.`）。
- 第二参数是给人看的标签；返回的就是 disposer，可以直接 `return ctx.x.register(...)`。
- 双重所有权：注册在别的 context（如 `agent.ctx`）上时，**也要**把 disposer 留在自己的 effect 里，任一侧 teardown 都能移除（[practices.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/practices.md) 原则 2）。
- 回调式 effect 的返回值必须是函数：RS 的 `ctx.effect(() => { void sync(); return () => {} }, ...)` 形态合法，但「启动即写盘、清理为空」意味着这个副作用**不可撤销**——见 §3。
- HMR 视角：`每个注册都是一个 ctx.effect → 随仓库提供的 HMR 直接生效`（<https://deepseek-harness.github.io/deepseek-harness/reference/cookbook/extension-cookbook.md> 功能→机制映射末行）。

### 1.5 静态资源 / 样式的官方做法

| 事项 | 官方做法 | 来源 |
|---|---|---|
| 插件页面 | **渲染成 slot 里的 React 组件**。明确禁止「Host 出 HTML 页面 + iframe 嵌进来」：iframe 文档拿不到宿主 theme token、明暗切换和 `ctx.locale` | [practices.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/practices.md) UI 段 |
| 配色 | 只用 `cordis_inspect_query` `Theme` 列出的 `--dsw-alias-*` token；字面色只允许出现在 artwork | 同上 |
| 组件局部样式 | 以 React 元素形式渲染（unmount 即消失），或抽 CSS 但类名加插件前缀 | [ui-plugin.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/ui-plugin.md) + practices.md |
| 自绘控件 | 从 host primitive 抄 markup/CSS/行为（Modal focus、Esc、`role="switch"`+`aria-checked`、Tooltip 位置），不要 import 它们的运行时 | practices.md |
| bundle 托管 | Host 自己在 `/plugins/??<pkg>/client.js,...&rev=<rev>` 提供组合脚本；未知/被改的资源列表、缺 rev、陈旧 rev → **404**，其他方法 **405**；已物化响应长期 immutable 缓存 | <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/client-modules.md> |
| SPA 静态 | 兜底席位由 `dsh-host-frontend-static` 独占（一个 owner，二次注册抛错）：非 GET/HEAD 405、越界遍历 403、缺失 404 | <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-server.md> |
| index 注入 | 想往 index.html 加东西：结构化 `webserver/index-inject` emit 行，或 `ctx.webServer.tapIndex()` 逃生口 | 同上 |

> RS 的 `vendor/katex/katex.min.js` 被打进 client bundle（`<<<KATEX_JS>>>` 生成物），这个做法本身没问题（自包含、无外部 CDN）；问题只在于它让 bundle 达到 774 KB，以及 `lib/client.js` 是**手写 + 内联生成物**而不是构建产物——官方期望的是构建工具输出，但这不是硬性契约。

---

## 2. Host ↔ Client 通道对照

### 2.1 官方的推荐姿势：Remote（Typert API Gateway）

#### 服务名与方法签名

```ts
import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService, Remote, RemoteScope } from '@deepseek-ai/dsh-typert-protocol'
import type { Agent } from '@deepseek-ai/dsh-agent'

export class ResearchStudioService extends TypertRemoteService {
  constructor(ctx: Context) {
    super(ctx, 'researchStudio')            // ← Cordis 服务 key，同时是默认 Remote namespace
  }

  @Remote('write')                          // 导出名可别名化
  write(agent: Agent, request: WriteRequest, signal: AbortSignal): Promise<WriteResult> { /* ... */ }

  @Remote({ mode: 'stream' })               // 流式
  async *progress(agent: Agent, signal: AbortSignal): AsyncIterable<ProgressFrame> { /* ... */ }

  @RemoteScope('agent', 'current')          // 作用域调用：先解析 identity 成 scoped Context，再取服务
  currentForClient(): CurrentValue { /* ... */ }
}
```

硬规则（<https://deepseek-harness.github.io/deepseek-harness/reference/api-gateway.md>）：

- 只有被 `@Remote` / `@RemoteScope` 标注的方法才进生成的 Client 类型与运行时贡献；**未标注 = Client 不可见**。
- 必须是**公开、非 static、有具体实现的实例方法**；不能泛型；参数必须具名必填简单标识符（**不允许解构、默认值、rest、可选参数**）。
- 协作式取消：Host 签名最后一个参数要是 `signal: AbortSignal`。它进描述符、**不进 `args`**；生成的 Client 方法收最后一个可选 `AbortSignal`。
- 复杂 Host 对象不能直接过 wire：必须在 `TypertLookupMap` 声明 + 运行时 `ctx.typert.lookups` 注册 resolver（如 `agent` → wire 字段 `agentId`）。纯 JSON 类型由 Typert 生成严格 schema。
- 已有别的基类时改用 `readonly typertRemote = bindTypertRemote(this, serviceKey)`。
- `resources` 读取函数决定访问控制看的资源身份；不声明则 Gateway 按 lookup 参数 / scoped Context / `typert.resources` 默认字段兜底，**都没有就访问 `global`**——「access control never checks a resource they omit」。

#### 类型与产物从哪来

生成器 `@deepseek-ai/dsh-typert-generator` 从 Host `ts.Program` 严格分析，写进业务包**自己的 `lib/`**：

| 文件 | 消费方 | 内容 |
|---|---|---|
| `typert.host.js` / `.d.ts` | Host Loader / Host 类型系统 | 运行时反射、严格调用描述符、schema 注册值 |
| `typert.remote-client.js` | `api-remotes` | 可挂载的 `TypertRemoteContribution`（严格描述符 + 运行时 codec） |
| `typert.remote-client.d.ts` | Client 类型系统 | `TypertRemoteNamespaceMap` / `TypertRemoteScopeMap` 声明合并 |
| `typert.remote-client.d.ts.map` | 编辑器 | Client 调用 → Host 源方法的跳转 |

包必须 `exports["./typert"]`（Host 入口）与 `exports["./remote"]`（Host-for-Client 入口）。

#### 客户端调用方式

```ts
export const inject = ['remote', 'remote.researchStudio']   // 两个都要，且由真正调用方声明
await ctx.remote.researchStudio.write(agentId, { path, content, baseVersion })
await agentCtx.remote.researchStudio.write({ path, content })   // 作用域：省略 identity 参数
const handle = ctx.remote.researchStudio.progress(); for await (const f of handle) { /* ... */ }
```

- wire 形态：`POST /api/<namespace>/<method>`，payload 只有 `{ args }`；Client 侧等价于 `connection.rpc.call('/api', '<ns>/<method>', { args }, signal)`。
- 「只有一个 lookup 参数、且同名 `TypertContextMap` 用相同 wire identity」时，生成的作用域签名**省略该 identity 参数**。
- 每个 namespace 是 `remote.<namespace>` 子服务；卸载贡献会移除描述符与具体方法、中止进行中的调用、让陈旧 handle 拒绝调用。

> ⚠️ **对 RS 的现实约束**：SRC 回退（`node --import tsx/esm` 直接跑源码）只解决 Host 分发，**Client 明确拒绝挂载缺严格 codec 的 SRC 描述符**。所以一个纯 JS、无 TS 构建的树外插件**无法**真正用上 Remote。见 §2.4 的三条路线。

### 2.2 官方到底支不支持「插件自建 HTTP 前缀路由」？——支持，但不是推荐通道

逐条证据：

1. **API 是公开的**：`WebServer.register(route)` 接受 `kind: 'exact' | 'prefix'`（`'prefix'` 匹配 `p` 与 `p/<anything>`），返回 disposer；重复 `(kind, path)` 抛错。匹配顺序固定：exact 表 → 最长前缀 → 兜底席位。（来源：<https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-server.md>）
2. **但载体不负责认证**：同页原文——载体「不拥有认证或 Origin 策略」；「其 Connection 插件为每个 Host API route 与 stream 提供 Host/Origin 校验和浏览器会话认证」。也就是说：`prefix` 路由注册上去以后，**默认对任何能访问该端口的进程/页面开放**。
3. **官方方向是分层而非合一**：`API 各层按 remotes → gateway → connection → webserver 组织`；「Controller 操作应进入生成的 Remote method 或显式 Remote stream；**功能自有的下载则注册精确 Fetch 路由**」；「需要 RPC 信封之外响应的功能注册精确的 Connection Fetch 路由」。（来源：api-gateway.md 边界 + <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-client.md> Remote 通信）

**结论**：官方**有**「插件自建 HTTP 路由」的公开支持，因此**不存在**「官方没有公开支持、只能换方案」的情形；官方**没有**把前缀路由当作 Host↔Client 数据面的推荐姿势，推荐姿势是 Remote，前缀/精确路由的正确用途是「RPC 信封之外的响应」（下载、HTML/PDF 流、SSE）。RS 的偏离不是「用了不存在的 API」，而是「用低层通道承载了本该由 Remote 承载的业务 CRUD」，并且**漏掉了 Connection 的准入校验**。

### 2.3 RS 路由 → 官方等价写法

RS 的 Host 半只有一条 `kind: 'prefix', path: '/research-studio'`，handler 内部按尾段分派 8 个动作（[lib/index.js](D:/boshi/research-studio/lib/index.js)）。

| RS 路由（现状） | 现状实现要点 | 官方等价写法 | 依据 |
|---|---|---|---|
| `GET /research-studio/ping` → `{ready, version, paths, limits}` | 把 `word2md`/`docxAudit`/`skill` 绝对路径和 5 个上限下发给客户端 | 上限 → **Config**（经 Remote 或直接内联进 Client 常量）；路径 → `resourceBase`（`{kind:'directory', path}`）或 `ctx.settings.describe()`；`ready` → 服务存在性本身 | api-gateway.md；skills.md `SkillResourceBase` |
| `GET /asset?sessionId&path` （图片/PDF 字节） | `fsp.readFile` + `mimeOf` + `no-store` | **①资源地址**：`dsh-resource://file/session/<sid>/<path>`（`fileAddressFor`）+ `file` 协议提供方；**②** `@Remote readBytes`（`Uint8Array` 走二进制 Remote 传输）；**③** 精确 Fetch 路由（真正的「下载」用途） | <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/client-resources.md>；<https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/sidebar-right.md>；api-gateway.md |
| `GET /office-view?...`（返回**整页 HTML** 给 iframe） | `officecli view <abs> html` + 内存缓存 | **官方明确反对 iframe**。改成：Host 侧 Remote 返回结构化数据/字节 → Client 侧注册 `sidebar.right.tab.document` 渲染器（或 `sidebar.right.pane.tab` 正文）自绘 | [practices.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/practices.md)「Do not serve an HTML page from the Host and embed it in an iframe」；sidebar-right.md 文档渲染器节 |
| `POST /list` `{sessionId, cwd, path}` | `fsp.readdir` | **已有** `remote.workspaceFiles.list` | workspace.md `ctx.workspaceFiles` |
| `POST /read` `{..., maxBytes}` → `{text, mtimeMs, size, hash, truncated}` | `fsp.stat`+读前 N 字节 | `remote.workspaceFiles.read`（分页行）/ `readBytes`（字节窗）+ `stat.version` 作不透明版本令牌 | workspace.md；client-resources.md（`version` 是不透明相等令牌，不是可排序时间戳） |
| `POST /write` `{..., baseHash}` → `{hash, mtimeMs, size}` | 自研乐观并发（内容 sha256）+ `.bak` 备份 + tmp→rename 原子写 | `ctx.fs.writeText(target, content, { kind: 'replaceIfVersion', version })`：官方就是 `FS_STALE_VERSION` 语义，且 `FsWriteOutcome.before/after` 直接给 diff basis；原子性由 provider 保证 | <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/filesystem.md> |
| `POST /word2md`（跑 python 转换） | `execFile(python, [...])`，300 s 超时，返回产物相对路径 | `@Remote({mode:'stream'})` 产出进度帧 + 终帧；长任务走 `ctx.jobs` | api-gateway.md 流方法；<https://deepseek-harness.github.io/deepseek-harness/reference/cookbook/extension-cookbook.md>（后台任务 → `ctx.jobs`） |
| `POST /office`（docx/xlsx/pptx → HTML 片段） | 自研 `ooxml.js` 解包 | 同上：Remote 返回 JSON/HTML **片段**，由 Client 组件渲染 | practices.md |

**路径允许/拒绝校验的位置**——这是最有价值的一条对照：

| | RS | 官方 |
|---|---|---|
| 校验在哪 | handler 内的 `resolveRoot()` + `inside()`（`path.relative` + `..`/绝对路径判断）（[lib/index.js](D:/boshi/research-studio/lib/index.js) 第 139–164 行） | Remote 方法内、**`fs.resolve()` 之后、任何 I/O 之前**，用 `ctx.fs.contains(root, target)`；信任边界还要 `fs.lstat()` 在 resolve **之前**拒 symlink |
| 路径身份 | 自己 `resolve()` 字符串 | provider 的不透明 `FsTarget`（`targetKey` 禁止解析） |
| 越界证据 | `outside-workspace` 403 | `FS_PERMISSION_DENIED` / `FS_SANDBOX_DENIED` / `FS_STALE_VERSION` 等稳定码 |
| 版本令牌 | 内容 sha256（客户端回传） | provider 的 `FsVersion`（消费方不得解释内容） |

（来源：<https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/filesystem.md>）

> RS 手写的 `inside()` 在**纯路径层面**与官方语义等价（拒绝绝对路径、拒绝 `..` 越界），但它绕过两件事：符号链接（`relative()` 前若已 `realpath` 才安全，RS 没有）与后端沙箱策略（`dsh-fs-sandbox` 的模式边界）。

### 2.4 最小可抄代码

#### (A) 目标态：Remote 一元方法（推荐，需生成器）

```ts
// src/research-studio-service.ts
import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService, Remote } from '@deepseek-ai/dsh-typert-protocol'
import type { Agent } from '@deepseek-ai/dsh-agent'

export interface RsWriteRequest { path: string; content: string; baseVersion?: string }
export interface RsWriteResult { version: string; bytes: number }

export class ResearchStudioService extends TypertRemoteService {
  constructor(ctx: Context) { super(ctx, 'researchStudio') }

  @Remote('write')
  async write(agent: Agent, request: RsWriteRequest, signal: AbortSignal): Promise<RsWriteResult> {
    signal.throwIfAborted()
    const fs = this.ctx.fs
    const cwd = this.ctx.get('workingDirectory')?.get(agent.session)   // 可选依赖：缺了就用会话 cwd
    const root = await fs.resolve(cwd!, { signal })
    const target = await fs.resolve(request.path, { cwd, signal })

    // ── 允许/拒绝：就在这里。resolve 之后、写盘之前，一次 contains 决定 ──
    if (!fs.contains(root, target)) throw new Error('outside-workspace')
    // 信任边界要拒符号链接时，在 resolve 之前先探测：
    // const info = await fs.lstat(request.path, { cwd }, signal)
    // if (info?.type === 'symlink') throw new Error('symlink-rejected')

    const outcome = await fs.writeText(
      target,
      request.content,
      request.baseVersion
        ? { kind: 'replaceIfVersion', version: request.baseVersion as never }  // → FS_STALE_VERSION
        : undefined,                                                          // 省略 = 无条件覆盖
      signal,
    )
    return { version: String(outcome.version), bytes: Buffer.byteLength(outcome.after, 'utf8') }
  }

  // 流：把 word2md / office 的进度帧发出去
  @Remote({ mode: 'stream' })
  async *convert(agent: Agent, request: { path: string }, signal: AbortSignal): AsyncIterable<{ stage: string; tail?: string }> {
    yield { stage: 'start' }
    /* ... spawn，逐行 yield ... */
    yield { stage: 'done' }
  }
}

export const inject = ['fs']   // webServer 不再需要
```

Client 侧：

```js
exports.inject = ['slots', 'sidebarRightTabs', 'remote', 'remote.researchStudio', 'sessions']
// ...
const res = await ctx.remote.researchStudio.write(sessionId, { path: rel, content, baseVersion })
```

#### (B) 中间态：精确 Fetch 路由 + Connection 准入（不需要 TS 构建，改动最小）

```js
// Host：把 prefix 收成两类精确路由，并补上 Connection 的准入校验
export const inject = ['webServer']

export function apply(ctx) {
  const server = ctx.webServer
  const connection = ctx.get('connection')       // 有就校验，没有就退化为仅限本机

  const guard = (req) => {
    if (!connection || typeof connection.requestRejection !== 'function') return 503
    const rejection = connection.requestRejection(req.headers)   // Host/Origin + 浏览器会话认证
    return rejection === undefined ? 0 : rejection
  }

  ctx.effect(() => server.register({
    kind: 'exact',                                // ← 不再用 'prefix'
    path: '/research-studio/asset',
    handler: (req, res) => {
      const denied = guard(req)
      if (denied) { res.writeHead(denied); res.end(); return }   // ← 拒绝点：任何 fs 调用之前
      /* ... */
    },
  }), 'rs: asset route')
}
```

`requestRejection(request: ConnectionTrustRequest)` 是 `ctx.connection` 上的公开方法，返回拒绝状态或 `undefined`（<https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-server.md> `ctx.connection` 段）。它正是「给另一条 Web 路由套上 Connection 的 Host/Origin 校验与浏览器认证」的官方入口。

#### (C) 路线选择

| 路线 | 可行性 | 代价 | 建议 |
|---|---|---|---|
| (A) Remote | 功能最全、类型最好、自动获得访问控制与二进制传输 | 必须引入 TS + Typert 生成（`lib/typert.*`），生成器/构建预设不在已发布包里，树外要自建 | **目标态**，逐步迁移 `write/read/list/word2md` |
| (B) 精确路由 + `requestRejection` | 纯 JS 可做，一天内可完成 | 仍自管分派、错误码、并发 | **立刻做**，先堵认证缺口 |
| 现状（prefix 无鉴权） | — | 同端口任何进程都能读写工作区文件 | 不应长期保留 |

---

## 3. skills 注册

### 3.1 官方契约

- `ctx.skills`（`SkillRegistry`）是**分层**注册表：注册落进**调用方 context scope** 对应的层（宿主行 / 仓库插件 → 全局层；agent preset 常驻组合挂载的插件 → 该 preset 层）；读取时把全局层与观察 scope 的链合并，**最近层的条目直接赢重名**，rank 只在单层内裁决。
- 两个入口，都**同步**在 `apply` 内注册、返回**精确的 Cordis effect disposer**：
  - `ctx.skills.registerProvider(create: (control) => SkillProvider)`（`list()` / `get()`，远程发现也在 `list()` 里 await）
  - `ctx.skills.register(skill: SkillRegistration)`（直接给 `{ name, description, content, invocation?, provider?, resourceBase? }`）
- 名字必须 kebab-case（`^[a-z0-9]+(?:-[a-z0-9]+)*$`）；本地提供方接受目录包 `<name>/SKILL.md` 或平铺 `<name>.md`；**不支持嵌套递归 `**/SKILL.md`**。
- 本地发现 rank 表（决定重名优先级）：

| rank | source | root |
|---|---|---|
| 100 | `project-dsh` | `<projectRoot>/.dsh/skills` |
| 200 | `project-agents` | `<projectRoot>/.agents/skills` |
| 300 | `custom` | `Config.customSkillDirs` |
| **400** | **`user-dsh`** | **`<dshHome>/skills`** |
| 500 | `user-agents` | `<agentsHome>/skills` |
| 600 | `bundled` | 配置了 `Config.bundledSkillDir` 时使用 |

- 随包 skill 的正规姿势：`dsh-skill-badge` 在 `BUNDLED_SKILL_RANK` 注册不可变 `bundled` 候选项，并通过 `resourceBase` 公开随包资产目录。
- 卸载/替换：provider 注册失败或 dispose 时其 control signal 中止；`skills/change` 是无过滤失效事件。

（以上均来自 <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/skills.md>）

### 3.2 RS 现状：拷到 `~/.dsh/skills/`

[lib/index.js](D:/boshi/research-studio/lib/index.js) 的 `syncBundledSkill()`（第 50–93 行）+ `apply` 里的 `ctx.effect`（第 555–560 行）：

1. 遍历 `lib/skills/docx-precise-edit/**`，算内容 sha256 前 16 位；
2. 与 `~/.dsh/skills/docx-precise-edit/.bundle-version` 比对；
3. 不一致就逐文件 `copyFile` 覆盖，写 marker；
4. 卸载时 `return () => {}`，**什么都不还原**。

### 3.3 偏离点逐条

| # | 偏离 | 后果 | 依据 |
|---|---|---|---|
| 1 | 写用户 home（`USERPROFILE`/`HOME`）而不是注册服务 | 工作区之外的文件副作用，卸载/禁用插件后 skill 仍留在 `~/.dsh/skills` | skills.md rank 表（`user-dsh` 是「用户自己的」来源） |
| 2 | 落在 `user-dsh`（rank 400） | 与用户手写 skill **同名抢位**；用户改一版就被下次启动覆盖 | skills.md 本地发现优先级 |
| 3 | disposer 是空函数 | 违反 `ctx.effect` 回收约定；HMR 反复 apply 只增不减 | [host-plugin.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/host-plugin.md) |
| 4 | 不参与 scope / preset 分层 | 无法「只在某个 agent preset 里可见」 | skills.md 分层结构 |
| 5 | 依赖 `USERPROFILE`/`HOME` | 无 home 的容器/沙箱环境下静默失效（只 `warn`） | RS 代码第 53 行 |
| 6 | 版本判定绑定 `.bundle-version` 私有 marker | 升级/回滚只能靠覆盖，无事务 | RS 代码第 56、74–88 行 |

### 3.4 替代写法（可直接抄）

```ts
// 方案 1：内容内联注册（skill 正文一个常量 / 构建时读入）
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const inject = ['skills']

export function apply(ctx) {
  ctx.effect(() => ctx.skills.register({
    name: 'docx-precise-edit',                      // kebab-case
    description: '精确、可验证地修改既有 .docx 的字、段落、表格与 MathType 公式。',
    content: /* SKILL.md 全文 */ '',
    resourceBase: { kind: 'directory', path: join(HERE, 'skills', 'docx-precise-edit') },
    invocation: { modelInvocable: true, userInvocable: true },
  }), 'rs: docx-precise-edit skill')
}
```

```ts
// 方案 2：把整个目录当提供方（多 skill、按需读正文时更合适）
ctx.effect(() => ctx.skills.registerProvider(() => ({
  name: 'dsh-research-studio',
  async list({ signal }) { /* 读 HERE/skills 下每个 <name>/SKILL.md 的 frontmatter → SkillCandidate[] */ return [] },
  async get(candidate, { signal }) { /* 读正文 → SkillDefinition */ return undefined },
})), 'rs: skill provider')
```

要点：`resourceBase` 让 `skill` 工具能按需解析显式引用的脚本/参考/资产（`scripts/docx_audit.py` 就在这个目录树里），**加载结果不枚举目录**，所以正文改动只影响后续工具调用。这样 `RS_*` 里那条「`paths.skill` 指向 `~/.dsh/skills/...`」的下发也就不需要了。

---

## 4. 设置项（Settings）

### 4.1 官方契约

| 契约 | 内容 | 来源 |
|---|---|---|
| 表单来源 | 「设置服务**从活动 profile 条目投影 volatile Config 字段**」——即设置页展示的是 **Config 的 volatile 字段**，不是任意状态 | <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/settings.md> |
| 命名空间 | 表单 ns = 当前 profile 中可唯一定位条目的**本地 id**；多个实例各自独立表单 | 同上 |
| 实例级页面策略 | `ctx.settings.configure({ auto?: boolean }, owner?)`，返回 disposer，必须注册进插件自己的 effects；同实例二次注册抛错 | 同上 `ctx.settings` |
| 读写 | `describe()` / `update(ns, patch, expectedRevision)` / `replace(ns, section, expectedRevision)` / `mutate(ns, ops, expectedRevision)`；每次写入**验证完整 Config** 并在持久化前**拒绝过期 revision** | 同上 |
| 秘密 | `role('secret')` 阻止值进表单响应；远程读取一律 `redactSecrets: true`；`mutate` 保留客户端未见的秘密 | 同上 + <https://deepseek-harness.github.io/deepseek-harness/reference/cookbook/adding-a-settings-card.md> |
| 普通字段 | 普通字段**不进**设置 schema | adding-a-settings-card.md §2 |
| 热改语义 | 改普通字段 → **重启插件**（`apply` 重建状态）；`.volatile()` 字段 → **原地更新**，用 `config.field.get()` 读 | [host-plugin.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/host-plugin.md) |
| 变更通知 | `loader/volatile-update`（需要刷新注册信息时）；UI 侧用 `settings/document-updated(ns, revision)` | settings.md |
| 三处官方 slot 落点 | `plugins.detail.actions`（页头控件）/ `plugins.detail.badge`（标题旁标签）/ `plugins.detail.section`（页面自身内容之下的区块）；都按页面 `subject`（`{kind:'bundle',pkg}` / `{kind:'row',pkg,row}` / `{kind:'item',id}`）渲染，无话可说就返回 `null` | adding-a-settings-card.md §4 |
| locale 要求 | slot 注册项要带 `locale: '<namespace>'`，组件里用注入的 `t()`；文案全部走 locale 文件 | 同上 §4 示例 |
| 自带命名空间伴生包 | 纯客户端包 + 空 Host `apply`，列入 Web 组合插件花名册，通过 `ctx.configForms.whileServed` 注册进 `plugins.item` | 同上 §5 |
| 持久化边界 | 插件**不得**读写/过滤/重写 profile 的 `cordis.patch.yml`；要改自身配置用 `ctx.get('configEditor').edit(ctx.fiber.entry, fn)` | host-plugin.md「Persist your own configuration」 |

### 4.2 RS 现状

5 个上限全部来自**环境变量**，在模块加载期就算成常量（[lib/index.js](D:/boshi/research-studio/lib/index.js) 第 26–42 行）：

```js
function mb(name, fallbackMb) { ... }               // 读 process.env
const LIMITS = { edit: mb('RS_MAX_EDIT_MB', 12), preview: ..., body: ..., read: ..., office: ... }
```

另外还有三个进程级路径变量：`RS_WORD2MD_DIR`、`RS_PYTHON`、`OFFICECLI_BIN`。

问题：① 改完必须重启 Harness（注释里已承认）；② 环境变量是进程级的，多 profile / 多实例无法区分；③ 不进设置页，用户不知道它们存在；④ Client 侧还维护了一份「兜底默认值」并通过 `/ping` 对齐（第 52、2661 行），形成双份真源。

### 4.3 两条改造路径

#### 路径 A：普通 Config 字段（改动即重启）

```ts
import z from '@deepseek-ai/schemastery'

export interface Config {
  maxEditMb: number
  maxBodyMb: number
  pythonPath: string
  word2mdDir?: string
  officecliBin?: string
}

export const Config = z.object({
  maxEditMb: z.number().step(1).min(1).default(12),
  maxBodyMb: z.number().step(1).min(1).default(20),
  pythonPath: z.string().default('python'),
  word2mdDir: z.string(),
  officecliBin: z.string().default('officecli'),
})

export function apply(ctx, config: Config) {
  const LIMITS = { edit: config.maxEditMb * 1024 * 1024, body: config.maxBodyMb * 1024 * 1024 /* ... */ }
  // handler 闭包里直接用 LIMITS
}
```

- 校验：`Config` 在激活时校验该行的 `config`；跨字段检查用 `.check()`（Host 侧执行、不进表单 schema）。
- 语义：用户保存新值 → 插件重启 → `apply` 用新 `LIMITS` 重建。
- 优点：实现最简，与现有「启动期常量」结构一一对应；缺点：改一个上限就重启。

#### 路径 B：Volatile 字段（原地热更新）

```ts
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

export interface Config {
  maxEditMb: Volatile<number>
  maxPreviewMb: Volatile<number>
  maxBodyMb: Volatile<number>
  maxReadMb: Volatile<number>
  maxOfficeMb: Volatile<number>
}

export const Config = z.object({
  maxEditMb: z.number().step(1).min(1).default(12).volatile(),
  maxPreviewMb: z.number().step(1).min(1).default(12).volatile(),
  maxBodyMb: z.number().step(1).min(1).default(20).volatile(),
  maxReadMb: z.number().step(1).min(1).default(24).volatile(),
  maxOfficeMb: z.number().step(1).min(1).default(48).volatile(),
})

export function apply(ctx, config: Config) {
  ctx.settings.configure({ auto: true })                 // 自动设置页，零 UI 代码
  const limits = () => ({                                 // 每个操作开头取一次快照
    edit: config.maxEditMb.get() * 1024 * 1024,
    preview: config.maxPreviewMb.get() * 1024 * 1024,
    body: config.maxBodyMb.get() * 1024 * 1024,
    read: config.maxReadMb.get() * 1024 * 1024,
    office: config.maxOfficeMb.get() * 1024 * 1024,
  })
  ctx.on('loader/volatile-update', () => { ctx.logger.info('RS limits: %o', limits()) })
  // handler 里：const L = limits()
}
```

- 语义：改值 → 不重启，`apply` 闭包不重建；下次操作 `limits()` 读到新值。
- 注意：必须在**操作开始时** `.get()`；需要一致快照的请求一次性捕获全部所需值。

#### 推荐：混合

| 字段 | 路径 | 理由 |
|---|---|---|
| `maxEditMb` / `maxPreviewMb` / `maxBodyMb` / `maxReadMb` / `maxOfficeMb` | **B（volatile）** | 纯读取阈值，无状态可重建；用户改完应立刻生效 |
| `pythonPath` / `word2mdDir` / `officecliBin` | **A（普通字段）** | 影响进程探测缓存（`officecliReady` 是模块级 Promise，第 95 行）与 spawn 目标，重启才干净 |
| 设置 UI | `ctx.settings.configure({ auto: true })` | 官方自动表单已足够；只有需要「转换测试」这类动作时才额外贡献 `plugins.detail.section` 并带 `locale` 命名空间 |

配套要做的两件小事：把 Client 侧的「兜底默认值」删掉，改为从 Config 描述下发；`/ping` 里的 `limits` 对象随之消失（Remote 化后自然解决）。

---

## 5. 展示元数据：RS 待补清单

### 5.1 官方要求（逐条）

| 项 | 要求 | 来源 |
|---|---|---|
| `locale/en.json` `meta.title` | 可识别的标题；英文 UI 标签用 **sentence case**（只首字母与专有名词大写） | [host-plugin.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/host-plugin.md) |
| `meta.description` | 描述「这个能力是什么」，不能留模板文案 | 同上 |
| 其他语言 | 同一组字段，如 `locale/zh.json`；用户语言必须有 | 同上 |
| icon | 原创或可再分发授权（保留署名）；SVG / PNG / JPEG / WebP，**≤ 256 KiB**，必须**在包内**；绝对路径、URL、越界符号链接一律拒绝 | 同上 |
| icon 声明 | `exports["./icon"]`；包根插件也可用 `package.json` 顶层 `icon`（**优先级高于 `./icon`**，路径相对 manifest 目录） | 同上 |
| `exports` | 必须导出 `./locale/*.json` 与 `./icon`，并保留既有运行时导出 | 同上 |
| `files` | patch、locale、icon 与**每个运行时文件**都必须在 `files` 里，新增模块/资源时同步更新；本地目录安装是链接 checkout，`files` 不过滤目录，仍要按实际检查 | 同上 |
| 缺失回落 | 包根插件缺 `meta` 字段回落 `package.json` 的 `name`/`description`；缺图用面板默认美术；**畸形元数据出诊断并保留有效文本** | 同上 |
| 验收 | 在 bundle 详情与插件行里看标题/描述/图标，英文与用户语言各看一遍，检查元数据诊断与非预期回落 | 同上 |
| tab 类型 `guide` | 单个入口框对象 `{ order, title(), description?(), icon? }`，**不是数组**；省略即不上引导页 | <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/sidebar-right.md> |

### 5.2 RS 逐条状态

| # | 项 | 状态 | 证据 / 待办 |
|---|---|---|---|
| 1 | `locale/en.json` `meta.title`+`description` | ✅ | `"Research Studio"` / 一句描述；sentence case 合规 |
| 2 | `locale/zh.json` `meta.title`+`description` | ✅ | `"研究写作台"` / 一句描述 |
| 3 | 更多语言 | ⚪ 未提供 | 可接受；交付说明里要写一句「仅 en/zh」 |
| 4 | icon 存在且在包内 | ✅ | `icon.svg`，762 B ≪ 256 KiB，合法 SVG（含 `viewBox`/`role="img"`/`aria-label`） |
| 5 | icon 声明方式 | ✅ | `package.json` 顶层 `"icon": "./icon.svg"` **且** `exports["./icon"]`（顶层优先，两者无需同时存在但一致无害） |
| 6 | `exports` 完整性 | ✅ | `"."` / `"./client"` / `"./locale/*.json"` / `"./icon"` / `"./cordis.patch.yml"` / `"./package.json"` |
| 7 | `files` 覆盖所有运行时文件 | ⚠️ 部分 | `lib/`（含 `lib/skills/**`、`lib/word2md/**`）、`locale/*.json`、`icon.svg`、`cordis.patch.yml` 都在；**`README.md` 被列出但文件不存在** → 删该条目或补文件 |
| 8 | `guide` 数据结构 | ⚠️ 偏离 | [lib/client.js](D:/boshi/research-studio/lib/client.js) 第 2646–2652 行传的是**数组** `guide: [{...}]`；官方契约为单个对象。若当前 sidebar 版本确实吃数组，需记下来源与版本；否则改成对象 |
| 9 | tab 定义缺省字段 | ⚠️ 未声明 | 未给 `patterns` / `priority` / `canOpen`。语义后果：该 kind 只能靠 `openTab('research-studio')` 打开，不参与资源地址认领；`priority` 缺省为 `extension`（最高档）。若只想做页面型 tab，这是**正确取舍**，但应在交付说明里写明 |
| 10 | `sidebar.right.pane.tab.title` | ⚪ 未注册 | 可选；不注册则 chip 显示打开时捕获的 `title(address)` 文本（RS 返回固定字符串，无法本地化） |
| 11 | UI 文案走 Client locale 服务 | ❌ 未接 | bundle 内文案硬编码中文（如第 2529、2544 行 `'写作 Studio：已开启…'`、`'保存'`），`locale/*.json` 只被 Plugin Manager/Settings 读 `meta`。待办：slot 注册带 `locale: 'rs'`，组件用注入的 `t()`；`locale/en.json`+`zh.json` 扩出 `tab/action/status` 命名空间（文件里已有雏形，只是没被消费） |
| 12 | 组件样式用 theme token | ⚠️ 未核实 | 有内联样式（`studioChipStyle`）；未见 `--dsw-alias-*` 引用。待办：容器与控件改用 token，artwork 才用自有颜色 |
| 13 | `dsh.manifestVersion: 1` | ❓ 无据 | 该字段未出现在本次抓取的任何官方页面中，也未被本地 skill 提及 → 标为**待核实**，不要当作契约 |
| 14 | `dsh.client.external` | ✅ 正确省略 | 只用 `require('react')`（baseline），无需声明外部包 |
| 15 | `dsh.client.inject` 内容 | ⚠️ 存疑 | 含 `@deepseek-ai/dsh-client-locale` / `dsh-client-modules` / `dsh-client-ui-slots` / `dsh-better-sidebar`。官方口径是「只排序激活、不授予导入权」，所以不会致命；其中 `dsh-client-modules`、`dsh-client-ui-slots` 是本包自身栈的一部分，声明它们基本是空操作。真正必要的是你**要等它**的那一个（`dsh-better-sidebar`，若仍依赖） |

---

## 6. 与官方契约的整体差距（一页纸）

| 维度 | 官方推荐 | RS 现状 | 差距等级 |
|---|---|---|---|
| Client 数据面 | Remote 一元/流方法（`ctx.remote.<ns>`） | 自建 HTTP 前缀路由 + `fetch` | **大**（功能性偏离开，非违规） |
| 路由认证 | Connection 的 Host/Origin + 浏览器会话认证 | 无任何鉴权 | **严重**（先修） |
| 路由粒度 | `exact`（RPC 之外响应用精确路由） | `prefix` 一条大前缀内自分派 | 中 |
| 路径校验 | `fs.resolve` + `fs.contains` + `lstat` 拒 symlink | 自写 `relative()` 包含性判断 | 中 |
| 并发/版本 | `FsVersion` + `replaceIfVersion` → `FS_STALE_VERSION` | 自算 sha256 `baseHash` + `.bak` | 小（语义接近） |
| skills | `ctx.skills.register/registerProvider`（effect 内、随卸载回滚） | 拷到 `~/.dsh/skills`，disposer 为空 | **大** |
| 配置 | `Config` + `Volatile` + `ctx.settings` | `RS_MAX_*` 环境变量，需重启 | 中 |
| 展示元数据 | locale `meta` + icon + `files` | 基本齐全（1 处 files 错项、1 处 `guide` 形状） | 小 |
| locale | slot `locale` 命名空间 + `t()` | 硬编码中文 | 中 |
| 资源模型 | `dsh-resource://` + `useResource` | 未使用（走自建路由） | 中（可选升级方向） |

---

## 7. 来源清单

**官方站点**（均为 `+ '.md'` 原始 Markdown，HTTP 200 实测）

- <https://deepseek-harness.github.io/deepseek-harness/reference/api-gateway.md> —— `@Remote`/`@RemoteScope`、wire 形态、产物清单、边界（※ 任务书里的 `/reference/subsystems/api-gateway.md` 为 404）
- <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/typert.md> —— `ctx.typertGateway`、`ctx.typert`、`ctx.remoteAccess`、`InvocationDescriptor`、`RemoteStream`
- <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/client-modules.md> —— `dsh.client` 扫描、`WebBootEntry`（`platform`/`immediately`/`inject`/`external`）、`/plugins` bundle 路由
- <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/client-resources.md> —— `dsh-resource://`、`ctx.resources.register/pin`、`useResource`、`status` 四态
- <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/slots.md> —— `SlotMap`、cardinality/scope、`ctx.slots.inject/register`、组件输入边界
- <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-server.md> —— `WebRoute`/`kind`、匹配顺序、兜底席位、`ctx.connection.requestRejection/admit`、`webserver/index-inject`
- <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/filesystem.md> —— `ctx.fs` 全部原语、`FsWriteIntent`、`fs.contains`、`FS_*` 错误码、`fs/*` waterfall
- <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/workspace.md> —— `ctx.workspaceFiles`（`read`/`readBytes`/`stat`/`list`/`changes`）、`ctx.workspaceRegistry`
- <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/skills.md> —— `ctx.skills`、rank 表、`SkillRegistration`、`resourceBase`、`bundled` 提供方
- <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/settings.md> —— `ctx.settings`/`ctx.settingsController`、revision、`role('secret')`
- <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/sidebar-right.md> —— tab 类型字段表（`id`/`kind`/`patterns`/`priority`/`canOpen`/`title`/`keepMounted`/`guide`）、`ctx.sidebarRightTabs`、`sidebar.right.pane.tab`
- <https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/web-client.md> —— 分层与依赖方向、Remote 通信、包边界、重连语义
- <https://deepseek-harness.github.io/deepseek-harness/reference/cookbook/adding-a-settings-card.md> —— volatile Config、`ctx.settings.configure`、`plugins.detail.*`、浏览器半侧挂载规则
- <https://deepseek-harness.github.io/deepseek-harness/reference/cookbook/extension-cookbook.md> —— 功能→机制映射、UI 插件与协议驱动形态
- <https://deepseek-harness.github.io/deepseek-harness/reference/index.md> —— profile/组合包、`dsh` 字段、事件域划分
- <https://deepseek-harness.github.io/deepseek-harness/develop/framework/service.md> —— `inject`、`Service` 基类、`ctx.get()` 可选依赖、服务隔离

**本地 skill 权威文本**（本机 dsh 安装内）

- [cordis-plugin-development/SKILL.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/SKILL.md)
- [references/host-plugin.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/host-plugin.md) —— 清单、locale/icon/`files` 要求、Host 导出形态、`ctx.effect`、configEditor
- [references/ui-plugin.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/ui-plugin.md) —— client 模块、factory 无副作用、资源清理
- [references/practices.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/practices.md) —— 注册即 effect、禁 iframe、theme token、`ctx.slots.inject`
- [references/user-actions.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/user-actions.md) —— 一个操作两个调用方（Host service → Remote + agent tool）
- [templates/decoration/package.json](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/templates/decoration/package.json) —— `dsh.client` 最小声明
- [templates/decoration/client.js](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/templates/decoration/client.js) —— `__ModuleLoader__.load` + `ctx.slots.inject/register` 最小形态
- [cordis-composition-reference/SKILL.md](C:/Users/pc/AppData/Local/npm-cache/_npx/1e7f6d9597241db0/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-composition-reference/SKILL.md) —— patch 方言（`insert`/`override by id`/`group`/`disabled`/`isolate`/`!!js`）

**RS 侧被比对的文件**

- [package.json](D:/boshi/research-studio/package.json)
- [cordis.patch.yml](D:/boshi/research-studio/cordis.patch.yml)
- [lib/index.js](D:/boshi/research-studio/lib/index.js)（`apply` 在第 544–562 行，路径校验在第 139–164 行，`LIMITS` 在第 26–42 行，`syncBundledSkill` 在第 50–93 行）
- [lib/client.js](D:/boshi/research-studio/lib/client.js)（`apply` 在第 2633–2677 行，`exports.inject` 在第 2680 行，`fetch` 在 第 812 行）
- [locale/en.json](D:/boshi/research-studio/locale/en.json)、[locale/zh.json](D:/boshi/research-studio/locale/zh.json)、[icon.svg](D:/boshi/research-studio/icon.svg)