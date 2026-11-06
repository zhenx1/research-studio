# 限额与外部进程配置化方案（dsh-research-studio）

> 目标：把 `lib/index.js` 里 `LIMITS`（5 个体积上限）与 `RS_PYTHON` / `OFFICECLI_BIN` / `RS_WORD2MD_DIR`
> 三个外部进程变量，改成**插件 Config 字段**，能在界面里改、改完**不重启**生效；并给出设置页落点、
> 兼容策略、验证清单与风险。
>
> 本文只做方案，不改任何代码或配置文件。所有结论后面标注证据来源。
> 采集时间：2026-11-07；运行时：`dsh`（npx 缓存树 `C:\Users\pc\AppData\Local\npm-cache\_npx\1e7f6d9597241db0`），
> 活动 profile：`C:\Users\pc\.dsh\profiles\web`，Node `v24.14.0`。

---

## 0. 结论先行

| 问题 | 结论 | 依据 |
| --- | --- | --- |
| 能不能做到「改完热生效」 | **能，Host 侧改一个文件即可**：5 个上限 + 3 个进程路径全部可以做到不重启生效。前提是**每个字段都带 `.volatile()`**，并在**每次操作开始时**读 `.get()` | `docs/official/zh/develop/cordis-tutorial/05-config.md:70-95`；`docs/official/zh/reference/subsystems/settings.md:5` |
| 哪几项必须重启 | 从「值变化」角度：**没有**。三类例外必须重启或额外处理：① **Config schema 结构变化**（增删字段、改类型）会让 Loader 重挂载插件实例；② 任何**非 volatile 字段**的值变化同样走「卸载旧实例→加载新实例」，即插件重启；③ `OFFICECLI_BIN` 表面可热改，但代码里 `officecliAvailable()` 把探测结果**记忆化**了、`officeViewCache` 也不含 bin 维度，必须显式失效，否则「改了等于没改」 | `docs/official/zh/develop/cordis-tutorial/05-config.md:93`；`docs/official/zh/develop/basic/config.md:98-100`；`lib/index.js:212-230` |
| 要改几个文件 | **2 个必需 + 1 个可选**：`lib/index.js`（Host：Config + 取值链 + `/ping`）、`package.json`（peerDependencies + `dsh.client.inject`）；可选 `lib/client.js`（设置页表单；不写这一半就**没有界面**，只能改 YAML） | 见 §3、§2 |
| 设置页走 `auto` 还是自渲染 | **必须自渲染**。`ctx.settings.configure({auto:true})` 存在且是默认值，但**本套 GUI 里没有任何组件消费 `autoGenerate` 去生成表单**：官方配置页全部由各自的 client 半部注册 `settings.section` / `plugins.item` 并接收 `form.state` + `form.mutate` | `docs/official/zh/reference/subsystems/settings.md:31-38`；`dsh-settings/lib/index.js:426`；全量 grep `autoGenerate` 只命中 wire 层（§3.1） |
| `/ping` 的 `limits` 字段 | **字段名一个都不能变**（`editBytes` / `previewBytes` / `bodyBytes` / `readBytes` / `officeBytes`），但值要改成「每次 ping 现算」 | `lib/index.js:629-634`；`lib/client.js:63-84` |

一句话方案：**加一个 `export const Config = Schema.object({ limits: {...5 个 volatile number}, processes: {...3 个 volatile string} })`，把 4 个模块级常量改成取值函数，`/ping` 现算，界面用一个自渲染的 `settings.section`。**

---

## 1. 事实核定（每条都验过，不凭印象）

### 1.1 `Config` 怎么声明：从 `@deepseek-ai/schemastery` 导入，`Schema.object({...})`，与 `apply(ctx, config)` 配合

官方口径（`docs/official/zh/develop/basic/config.md:11-32`，原文）：

```ts
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'

export const name = 'my-plugin'

export interface Config {
  greeting: string
  maxRetries: number
  verbose?: boolean
}

export const Config: Schema<Config> = Schema.object({
  greeting: Schema.string().default('Hello'),
  maxRetries: Schema.number().default(3),
  verbose: Schema.boolean().default(false),
})

export function apply(ctx: Context, config: Config) {
  console.log(config.greeting)  // User value or schema default.
}
```

- 导入来源是 **`@deepseek-ai/schemastery`**（不是 `@deepseek-ai/cordis`）：`docs/official/zh/develop/cordis-tutorial/05-config.md:34`
  ——「本仓库使用 Schemastery 定义 schema；Cordis 本身接受任意 Standard Schema 验证器，因此将普通对象导出为 `Config` 无法工作」。
- `@deepseek-ai/cordis` 只导出**类型** `Volatile`：`@deepseek-ai/cordis/lib/types/index.d.ts:15-16`
  → `export type { Volatile, VolatileSnapshot } from '@deepseek-ai/cosmokit'`。
- `Volatile<T>` 的运行时形状就是一个 `{ get() }`：`@deepseek-ai/cosmokit/lib/types/volatile.d.ts:6-10`。
- `volatile()` 在 schema 上的签名与产物：`@deepseek-ai/schemastery/lib/types/index.d.ts:156`、
  `:205-207`（`SchemaMode = 'plain' | 'defined' | 'volatile' | 'volatile-defined'`，`volatile` 模式的输出类型是 `Volatile<T | undefined>`）。

**已安装插件里的真实产物**（这就是我们要贴的「已构建产物」证据）：

`C:\Users\pc\.dsh\profiles\web\node_modules\@nagi-ovo\dsh-visualize\lib\index.js:3039-3042`：

```js
/** Schemastery configuration validated by the Loader. */
const Config = z.object({
	maxFragmentBytes: z.natural().default(1e6),
	style: styleFieldSchema()
});
```

同文件 `:2798-2801` 是 `volatile()` 的原文（注意它做了「老 schemastery 没有 `.volatile()`」的降级）：

```js
function styleFieldSchema(schema = z) {
	const field = schema.union(STYLE_IDS.map((id) => schema.const(id).description(STYLES[id].label))).default(DEFAULT_STYLE).description("Card style …");
	return typeof field.volatile === "function" ? field.volatile() : field;
}
```

而 `z` 来自 `import z from "@deepseek-ai/schemastery";`（同文件 `:1`）。
`dsh-ego-browser\lib\index.js:3061-3070` 是「批量 volatile」的另一种写法，可直接抄：

```js
const volatilePrefs = Object.fromEntries(Object.entries(prefs).map(([key, field]) => [key, field.volatile()]));
const Config$1 = z.object({
	...volatilePrefs,
	/** Optional Node-executable runtime script (not the official .exe). */
	egoBin: z.string(),
	castFpsCap: z.number().min(0).max(60).step(1),
	…
});
```

> 注意 `egoBin` / `castFpsCap` 这几个**没有** `.volatile()` —— 它们在改动时需要重启插件，这正是我们要避免的写法。

### 1.2 `.get()` 的读取方式与热更新事件 `loader/volatile-update`

- 读取：`config.x.get()`，**在操作开始时读一次，或读到的值只在这一次操作里用（可以跨 `await`），不能缓存到后续操作**：
  `docs/official/zh/develop/cordis-tutorial/05-config.md:91`；`docs/official/zh/reference/cookbook/adding-a-settings-card.md:30`。
- 事件签名（已安装包里的确切声明）：`cordis-plugin-loader/lib/types/index.d.ts:29`：

  ```ts
  'loader/volatile-update'(paths: readonly (readonly string[])[]): void;
  ```

  → 参数是**变化路径的键数组列表**（如 `[['limits','editMb']]`），不是变化后的值。
- 语义（官方原文，`05-config.md:93`）：「Loader 比较原始配置时忽略 schema 声明的 volatile 字段。仅 volatile 变化会经目标插件的 `internal/config` 钩子解析并校验；当所有普通字段的有效值仍然一致时，Loader 把新值提交到运行中的引用，并向所属实例发出一次 `loader/volatile-update`，参数是以键数组表示的变化路径，**不进入目标插件的 `internal/update`**。等值更新不通知。无效候选会记录日志，运行中的引用保持不变，直到下次激活。**普通字段有效值变化…沿用原更新流程，旧引用不更新也不接收通知**。」
- 也就是说：**只有 volatile 字段能热改**；普通字段改动 = 插件重挂载（等价重启），并且旧引用不会被更新。
  `docs/official/zh/develop/basic/config.md:98-100` 同样写明「配置变更会触发插件热替换：修改 `cordis.yml` 中某个插件的 `config` 后，框架会卸载旧实例并加载新实例」。
- 值的形态：`05-config.md:91` —— 「对象和数组值是脱离输入、递归冻结的普通数据快照；函数、类实例和循环引用会被拒绝」。所以拿到的对象**不能就地改**。
- 限制：`05-config.md:95` —— 「在固定对象路径上声明 volatile 字段，或将整个对象、数组标记为 volatile。**数组、字典、union 或 intersect 分支、lazy、transform 或另一个 volatile 值内部的独立引用会被拒绝**」。→ 我们的 8 个字段都是「固定对象路径上的标量」，合法。
- 反面教材（不要写）：`dsh-ego-browser\lib\index.js:3206-3231` 用 `unwrapVolatile()` 去猜对象是不是引用 —— 那是给「不知道宿主是否支持 volatile」的旧版本兜底用的；在 `.volatile()` 可用的宿主上直接 `.get()`。
  `dsh-visualize\lib\index.js:2807-2810` 是同一件事的更干净写法：

  ```js
  function readStyle(setting) {
  	if (typeof setting === 'object' && setting !== null && typeof setting.get === 'function') return styleIdFrom(setting.get());
  	return styleIdFrom(setting);
  }
  ```

### 1.3 `ctx.settings.configure({ auto: true })` 存在，签名如下

`@deepseek-ai/dsh-settings/lib/types/index.d.ts:74-82`：

```ts
/** Register the calling plugin instance's page policy without changing its Config.
 * @param presentation Automatic-page policy for this instance; `auto` defaults to true.
 * @param owner Plugin instance the policy belongs to; defaults to the calling fiber.
 * @returns Disposer; register it with the calling plugin's effects.
 * @throws If this instance already has a registered policy.
 */
configure(presentation: { auto?: boolean }, owner?: Fiber): () => void;
```

`docs/official/zh/reference/subsystems/settings.md:31-38` 是同一段（生成目录）。实现见
`dsh-settings/lib/index.js:370-381`：同一个 fiber 第二次调用会 `throw new Error("Settings presentation is already configured for this plugin instance")`。

**实际用法只有两种**：
- 不调用 → `auto` 默认 `true`（`dsh-settings/lib/index.js:426`：`const autoGenerate = this.presentations.get(entry.fiber.ctx.fiber)?.auto ?? true;`）。
- 调用来**拒绝**自动页：`dsh-visualize\lib\index.js:3111-3118`

  ```js
  function declineGeneratedSettingsPage(ctx) {
  	ctx.inject(["settings"], (scope) => {
  		const settings = scope.get("settings");
  		if (typeof settings?.configure !== "function") return;
  		const configure = settings.configure.bind(settings);
  		scope.effect(() => configure({ auto: false }, ctx.fiber), "dsh-visualize: settings page policy");
  	});
  }
  ```

  `dsh-better-sidebar\lib\index.js:9321` 用法相同（`sctx.settings.configure({ auto: false }, ctx.fiber)`）。

### 1.4 本部署没有「自动生成表单」的客户端

`autoGenerate` 只出现在 wire / schema 层，**没有任何 UI 消费它**：

- Host 侧 `describe()` 产出 `autoGenerate`：`dsh-settings/lib/index.js:426`、`:441-451`。
- 类型：`dsh-settings/lib/types/index.d.ts:10-12`（`autoGenerate: boolean`）。
- 全量 grep（`@deepseek-ai` 下所有 `*.js` / `*.d.ts`）命中的只有：`dsh-api-remotes/lib/client.js`（远程视图类型）、
  `dsh-api-settings-controller`（不透明转发）、`dsh-settings`（自身）、`dsh-tool-cordis/lib/types/api-catalog.js`。
  **`dsh-web-frontend/dist/assets/index-*.js` 里 0 命中**。
- 插件页渲染逻辑里也没有 fallback：`dsh-client-ui-plugin-manager/lib/client.js:6919-6927` 只在
  `configurations.some(view => view.ns === id)`（即 `describe()` 里有这个命名空间）时才取 `configForms.get(id)`；
  `:5790-5800` 只是 `renderSlot('plugins.item', { view: 'page', form }, { only: item.id })`、
  `renderSlot('plugins.detail.section', { subject })` —— **没注册就没东西**。
- 官方配置页全部是自渲染：`dsh-client-ui-settings-web-search/lib/client.js:720-727`（`whileServed` + `plugins.item`）、
  `dsh-client-ui-settings-plugins/lib/client.js:255-266`（`settings.section`）、
  `dsh-client-ui-plugin-manager/lib/client.js:3160-3181`（把 `configForms.get(id)` 的 `{ state, mutate }` 交给页面）。

结论：**`auto:true` 只保证「Host 会把这个条目的 schema + 当前值 + revision 通过 `describe()` 暴露出去、并接受写入」，不保证有界面**。
界面必须我们自己在 client 半部注册（§3）。

### 1.5 设置服务的写入路径只认 volatile 字段

`dsh-settings/lib/index.js`：

- `:122-131` `volatileForm(schema)` —— **schema 里一个 volatile 字段都没有时返回 `undefined`**，该条目直接**不进** `describe()`。
- `:501-507` `write()`：`if (form === void 0) throw new Error('Plugin entry "${ns}" has no volatile fields')`；
  随后 `if (path.length && !isVolatilePath(schema, path)) throw new Error('Config field "${path.join('.')}" is not volatile')`。
- `:513-523` 写入前还会对整棵提交值做 `validatePaths()`，任何非 volatile 路径都会被拒。
- `:417` `describe()` 只统计 `entry.fiber.state === 2`（ACTIVE）且 runtime 上真有 `Config` schema 的条目。

→ **表单里能改的每一个字段，都必须是 volatile 的标量。** 这决定了 §2 的 schema 结构。

### 1.6 依赖可解析性：本插件当前**零 Harness 运行时导入**

这是本方案最容易踩的坑，实测：

- 活动 profile 里这个插件是**目录联接**：`C:\Users\pc\.dsh\profiles\web\node_modules\dsh-research-studio` → `D:\boshi\research-studio`
  （`packages.json` 侧是 `"dsh-research-studio": "link:D:/boshi/research-studio"`），
  `fs.realpathSync(.../node_modules/dsh-research-studio/lib/index.js)` 返回 **`D:\boshi\research-studio\lib\index.js`**。
- 因此在 Node（`preserveSymlinks=false`）下，模块 URL 是 `file:///D:/boshi/research-studio/lib/index.js`，
  裸导入从 `D:\boshi\research-studio` 逐级向上找 `node_modules`：

  ```
  node --input-type=module -e "import('@deepseek-ai/schemastery')"   # cwd = D:\boshi\research-studio
  → FAIL ERR_MODULE_NOT_FOUND: Cannot find package '@deepseek-ai/schemastery' imported from D:\boshi\research-studio\[eval1]

  同一句在 cwd = C:\Users\pc\.dsh\profiles\web
  → OK function
  ```

- 而 `D:\boshi\research-studio\node_modules`、`D:\boshi\node_modules`、`D:\node_modules` **都不存在**。
- 现状佐证：`lib/index.js:15-20` 只导入 Node 内置模块与同目录的 `./ooxml.js`；对 `@deepseek-ai/cordis` 的引用只出现在 `lib/types/index.d.ts` 的 `import(...)` 类型位置。
- 运行树里可用的版本：npx 树 `@deepseek-ai/schemastery@3.19.0`（`cordis-plugin-loader` 的依赖正是 `~3.19.0`），
  profile 树 `@deepseek-ai/schemastery@3.18.5`。

→ **必须给插件补一条可解析的 schemastery**，否则一加 `import Schema from '@deepseek-ai/schemastery'` 就会在激活时炸。
具体做法见 §2.1（推荐「一个目录联接」，零源码侵入）。

### 1.7 字节上限当前的全部读点（改常量→改函数时不能漏）

`lib/index.js` 里 `LIMITS` 与派生的 4 个常量：

| 行 | 内容 | 谁用 |
| --- | --- | --- |
| `:31-37` | `LIMITS = { edit, preview, body, read, office }`（由 `mb('RS_MAX_*_MB', n)` 得到字节） | 全局 |
| `:39-42` | `MAX_BODY` / `MAX_FILE` / `MAX_OFFICE` / `MAX_READ_BYTES` | 下列读点 |
| `:342` | `if (size > MAX_BODY)`（`readBody`，请求体上限，读流时计） | `POST /write` 等带体路由 |
| `:629-634` | `/ping` 返回 `limits: { editBytes, previewBytes, bodyBytes, readBytes, officeBytes }` | 客户端 `syncLimits()` |
| `:657` | `if (stat.size > MAX_READ_BYTES)`（`/asset` 类整文件读） | 二进制资源 |
| `:766-771` | `postRead`：`cap = min(max(wanted,1024), MAX_READ_BYTES)`，否则 `MAX_FILE` | 读写主路径 |
| `:816` | `if (stat.size > MAX_OFFICE)`（word2md 入口） | `POST /word2md` |
| `:891-892` | `if (stat.size > MAX_OFFICE)`，且**错误文案里硬编码了 "48 MB"** | `POST /office` |

外部进程变量读点：

| 行 | 内容 |
| --- | --- |
| `:217` | `execFile(process.env.OFFICECLI_BIN \|\| 'officecli', ['--version'], …)`，结果被 `officecliReady` 记忆化（`:213-223`） |
| `:236` | `renderWithOfficecli` 再次读 `OFFICECLI_BIN` |
| `:226-230` | `officeViewCache`，键为 `abs\|mtimeMs\|size`（`:650`），**不含 bin 维度** |
| `:820` | `const toolDir = process.env.RS_WORD2MD_DIR \|\| join(HERE, 'word2md')` |
| `:828` | `const python = process.env.RS_PYTHON \|\| 'python'` |

客户端对 `/ping` 的消费（字段名契约）：`lib/client.js:63-84`

```js
function syncLimits(sessionId, cwd) {
  try { request = call('ping', { sessionId: pid || '', cwd: pingCwd || '' }) } catch (error) { return Promise.resolve(LIMITS) }
  …
      var l = value && value.limits
      if (!l) return LIMITS
      if (l.editBytes > 0) LIMITS.editBytes = l.editBytes
      if (l.previewBytes > 0) LIMITS.previewBytes = l.previewBytes
      if (l.bodyBytes > 0) LIMITS.bodyBytes = l.bodyBytes
```

以及两处把环境变量名写进用户提示的地方（要一起改文案）：`lib/client.js:2195-2196`（`可用 RS_MAX_EDIT_MB 调大上限`）、
`lib/client.js:2616`（`可用 RS_MAX_PREVIEW_MB 调大`）。

---

## 2. 精确改造清单

总表（按此顺序做，每步都可独立回滚）：

| # | 文件 | 位置 | 动作 | 热生效 |
| --- | --- | --- | --- | --- |
| 1 | `package.json` | `peerDependencies` / `dsh.client.inject` | 加 `@deepseek-ai/schemastery`；要设置页则再加 `@deepseek-ai/dsh-client-ui-settings` | — |
| 2 | `node_modules/@deepseek-ai/schemastery` | 项目根 | 建一条目录联接（§2.1B），否则 `import` 解析失败 | — |
| 3 | `lib/index.js` | 导入区之后 | 新增 `export const Config = Schema.object({…})`（§2.2） | 结构固定后不再变 |
| 4 | `lib/index.js` | `:25-49` | `mb()/LIMITS/MAX_*` → `resolveMb()/resolvePath()/LIMITS()/PROC()`（§2.3） | 是 |
| 5 | `lib/index.js` | `:342`、`:629-634`、`:657`、`:766-771`、`:816`、`:891-892` | 常量读点改函数调用；`:892` 文案去掉硬编码 48 | 是 |
| 6 | `lib/index.js` | `:217`、`:236`、`:820`、`:828` | `process.env.*` → `PROC.*()` | 是（officecli 需失效缓存） |
| 7 | `lib/index.js` | `apply(ctx)` → `apply(ctx, config)` | 装配 `LIMITS`/`PROC`，注册 `loader/volatile-update` 清 `officecliReady` | 是 |
| 8 | `lib/index.js` | `/ping` 响应 | `limits.*` 现算；可选加 `settingsNs`（§3.4） | 是 |
| 9 | `lib/types/index.d.ts` | 导出区 | 补 `Config` + `Volatile` 类型（§2.5） | — |
| 10 | `lib/client.js` | `:2799` `exports.inject` | 加 `'configForms'`（仅当写设置页） | — |
| 11 | `lib/client.js` | `apply()` 内 | 注册 `settings.section`（§3.2） | 页面本身随插件 |
| 12 | `lib/client.js` | `:2195-2196`、`:2616` | 用户提示文案改成「设置 → Research Studio」 | — |

### 2.1 依赖：`package.json` + 一条目录联接（必做）

**A. `package.json`**

```jsonc
{
  "peerDependencies": {
    "@deepseek-ai/cordis": "^4.0.1",
    "@deepseek-ai/schemastery": "^3.18.5",   // ← 新增
    "dsh-better-sidebar": "^0.28.0",
    "react": "^18.2.0"
  },
  "peerDependenciesMeta": {
    "@deepseek-ai/cordis": { "optional": true },
    "@deepseek-ai/schemastery": { "optional": true }, // ← 新增（与现有风格一致；运行期由 §2.1B 保证可解析）
    "dsh-better-sidebar": { "optional": true },
    "react": { "optional": true }
  },
  "dsh": {
    "client": {
      "platform": "web",
      "immediately": true,
      "inject": [
        "@deepseek-ai/dsh-client-locale",
        "@deepseek-ai/dsh-client-modules",
        "@deepseek-ai/dsh-client-ui-slots",
        "@deepseek-ai/dsh-client-ui-settings",   // ← 新增：提供 ctx.configForms（仅当要写设置页时）
        "dsh-better-sidebar"
      ]
    }
  }
}
```

依据：`package.json` 现状（`peerDependencies` 只有 cordis / better-sidebar / react，`dsh.client.inject` 四项）；
`docs/official/zh/reference/cookbook/adding-a-settings-card.md:62-70` 给出「要在浏览器侧用到设置表单就得注入 settings 包」的样例。

**B. 让 `@deepseek-ai/schemastery` 在**本项目路径**可解析（关键，见 §1.6）**

推荐：在本项目建一个指向运行时副本的目录联接（Node 会沿真实路径解析，联接只是补齐 `node_modules` 搜索起点）：

```powershell
# 与 Loader 同版本（npx 树里的 3.19.0），一致性最好
New-Item -ItemType Directory -Force 'D:\boshi\research-studio\node_modules\@deepseek-ai' | Out-Null
New-Item -ItemType Junction `
  -Path   'D:\boshi\research-studio\node_modules\@deepseek-ai\schemastery' `
  -Target 'C:\Users\pc\AppData\Local\npm-cache\_npx\1e7f6d9597241db0\node_modules\@deepseek-ai\schemastery'
```

备选（路径更稳定、不随 npx 缓存哈希漂移）：指向 profile 树里的 `3.18.5`
`C:\Users\pc\.dsh\profiles\web\node_modules\@deepseek-ai\schemastery`。
两份都是同一个包的 minor 版本差异；`.volatile()` 的产物是纯数据（`meta.volatile` / `dict`，见
`dsh-settings/lib/index.js:122-131`、`:153-158`），同 minor 即可被 Loader 正确识别。

验证（必须过）：

```powershell
cd D:\boshi\research-studio
node --input-type=module -e "const m=await import('@deepseek-ai/schemastery'); const S=m.default; const s=S.object({a:S.number().default(1).volatile()}); console.log('ok', s.dict.a.meta.volatile)"
# 期望输出：ok true
```

> 加 `.gitignore`：`node_modules/`（若尚未忽略）。

### 2.2 `lib/index.js`：Config 声明（可直接抄）

放在 `lib/index.js` 顶部导入区之后、`PREFIX` 附近（建议插在 `:22-23` 之间）：

```js
import Schema from '@deepseek-ai/schemastery'

const MB = 1024 * 1024

/**
 * 插件配置：体积上限与外部进程。
 *
 * 全部字段 `.volatile()`：设置页改完由 Loader 直接提交到运行中的引用并发
 * `loader/volatile-update`，不重挂载插件（official: develop/cordis-tutorial/05-config.md:70-95）。
 *
 * 数值单位一律「MB」：表单里直观，字节在读取点乘 1024*1024。
 * 数值字段**不写 `.default()`**：留空才可能回落到环境变量（RS_MAX_*_MB），
 * 见 resolveLimitMb() 的三级优先级。
 */
export const Config = Schema.object({
  limits: Schema.object({
    editMb: Schema.number().min(1).max(4096).step(1).volatile()
      .description('整篇编辑/同步上限（MB）。留空 → 环境变量 RS_MAX_EDIT_MB → 12'),
    previewMb: Schema.number().min(1).max(4096).step(1).volatile()
      .description('只读预览上限（MB）。留空 → RS_MAX_PREVIEW_MB → 12'),
    bodyMb: Schema.number().min(1).max(4096).step(1).volatile()
      .description('保存请求体上限（MB）。留空 → RS_MAX_BODY_MB → 20'),
    readMb: Schema.number().min(1).max(8192).step(1).volatile()
      .description('单次读取天花板（MB）。留空 → RS_MAX_READ_MB → 24'),
    officeMb: Schema.number().min(1).max(8192).step(1).volatile()
      .description('Office 文件上限（MB）。留空 → RS_MAX_OFFICE_MB → 48')
  }).description('文件体积上限（MB）'),

  processes: Schema.object({
    pythonPath: Schema.string().default('').volatile()
      .description('Word→Markdown 用的 Python 可执行文件。留空 → RS_PYTHON → python'),
    officecliBin: Schema.string().default('').volatile()
      .description('officecli 可执行文件。留空 → OFFICECLI_BIN → officecli'),
    word2mdDir: Schema.string().default('').volatile()
      .description('word2md 目录（含 word_to_md.py）。留空 → RS_WORD2MD_DIR → 插件自带 lib/word2md')
  }).description('外部进程')
})
```

写法依据：
- 嵌套 `Schema.object` + 固定路径上的 `.volatile()` 合法：`docs/official/zh/develop/cordis-tutorial/05-config.md:95`。
- `volatileForm()` 会**逐层递归** object 的 `dict`，所以嵌套结构照样进表单：`dsh-settings/lib/index.js:122-131`。
- `.min()/.max()/.step()/.description()` 都是已安装版本跑通的写法：`dsh-ego-browser\lib\index.js:3038-3059`。
- `Schema.object({...})` 是官方示例写法：`docs/official/zh/develop/basic/config.md:23-27`。

### 2.3 `lib/index.js`：`LIMITS` 改成「从 config 派生」

现状（`:25-42`）：

```js
/** 环境变量覆盖上限（MB）；留空即用默认值。改完重启 Harness 生效。 */
function mb(name, fallbackMb) {
  const raw = Number(process.env[name])
  return (Number.isFinite(raw) && raw > 0 ? raw : fallbackMb) * 1024 * 1024
}

const LIMITS = { edit: mb('RS_MAX_EDIT_MB', 12), … }
const MAX_BODY = LIMITS.body
const MAX_FILE = LIMITS.edit
const MAX_OFFICE = LIMITS.office
const MAX_READ_BYTES = LIMITS.read
```

改成（**注意：保留变量名，把常量变成取数函数，改动面最小**）：

```js
/** 三级优先级：配置值 → 环境变量 → 内置默认（MB）。 */
function resolveMb(field, envName, fallbackMb) {
  const configured = field && typeof field.get === 'function' ? field.get() : field
  const fromConfig = Number(configured)
  if (Number.isFinite(fromConfig) && fromConfig > 0) return fromConfig * MB
  const fromEnv = Number(process.env[envName])
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv * MB
  return fallbackMb * MB
}

/** 三级优先级：配置值 → 环境变量 → 内置默认（路径）。 */
function resolvePath(field, envName, fallback) {
  const configured = field && typeof field.get === 'function' ? field.get() : field
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim()
  const fromEnv = process.env[envName]
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return fallback
}

/**
 * 每次调用都现读 .get()：volatile 引用是稳定对象，值会随 Loader 提交而变，
 * 所以「函数闭包持有引用」= 天然热生效（settings.md:5 / 05-config.md:91）。
 */
let LIMITS = {
  edit: () => 12 * MB,
  preview: () => 12 * MB,
  body: () => 20 * MB,
  read: () => 24 * MB,
  office: () => 48 * MB
}

let PROC = {
  python: () => 'python',
  officecli: () => 'officecli',
  word2mdDir: () => join(HERE, 'word2md')
}
```

在 `apply(ctx, config)` 开头（现在是 `: apply(ctx)`，`lib/index.js` 末尾）接上：

```js
export function apply(ctx, config) {
  const limits = (config && config.limits) || {}
  const procs = (config && config.processes) || {}

  LIMITS = {
    edit: () => resolveMb(limits.editMb, 'RS_MAX_EDIT_MB', 12),
    preview: () => resolveMb(limits.previewMb, 'RS_MAX_PREVIEW_MB', 12),
    body: () => resolveMb(limits.bodyMb, 'RS_MAX_BODY_MB', 20),
    read: () => resolveMb(limits.readMb, 'RS_MAX_READ_MB', 24),
    office: () => resolveMb(limits.officeMb, 'RS_MAX_OFFICE_MB', 48)
  }

  PROC = {
    python: () => resolvePath(procs.pythonPath, 'RS_PYTHON', 'python'),
    officecli: () => resolvePath(procs.officecliBin, 'OFFICECLI_BIN', 'officecli'),
    word2mdDir: () => resolvePath(procs.word2mdDir, 'RS_WORD2MD_DIR', join(HERE, 'word2md'))
  }

  // 可选但要写：officecli 的探测结果是记忆化的（officecliAvailable），
  // bin 变了必须让它重新探测，否则「改了等于没改」。
  ctx.on('loader/volatile-update', (paths) => {
    const touched = (paths || []).some((path) => path && path[0] === 'processes' && path[1] === 'officecliBin')
    if (touched) {
      officecliReady = undefined
      officeViewCache.clear()
    }
  })

  registerBundledSkills(ctx)
  …
}
```

`LIMITS` 的**全部读点**改成调用（对照 §1.7 的表）：

| 现文 | 改后 |
| --- | --- |
| `:342` `if (size > MAX_BODY)` | `if (size > LIMITS.body())` |
| `:629-634` `editBytes: LIMITS.edit, …` | `editBytes: LIMITS.edit(), previewBytes: LIMITS.preview(), bodyBytes: LIMITS.body(), readBytes: LIMITS.read(), officeBytes: LIMITS.office()` |
| `:657` `if (stat.size > MAX_READ_BYTES)` | `if (stat.size > LIMITS.read())` |
| `:769-771` `Math.min(Math.max(wanted, 1024), MAX_READ_BYTES) : MAX_FILE` | `Math.min(Math.max(wanted, 1024), LIMITS.read()) : LIMITS.edit()` |
| `:816` `if (stat.size > MAX_OFFICE)` | `if (stat.size > LIMITS.office())` |
| `:891-892` `if (stat.size > MAX_OFFICE)` + 文案 `'office file exceeds 48 MB'` | `if (stat.size > LIMITS.office())` + 文案改成 `'office file exceeds ' + Math.round(LIMITS.office() / MB) + ' MB'` |

外部进程的三个读点改成：

| 现文 | 改后 |
| --- | --- |
| `:217` `execFile(process.env.OFFICECLI_BIN \|\| 'officecli', …)` | `execFile(PROC.officecli(), …)` |
| `:236` 同上 | `PROC.officecli()` |
| `:820` `const toolDir = process.env.RS_WORD2MD_DIR \|\| join(HERE, 'word2md')` | `const toolDir = PROC.word2mdDir()` |
| `:828` `const python = process.env.RS_PYTHON \|\| 'python'` | `const python = PROC.python()` |

> 若不想让 `LIMITS` / `PROC` 成为可变模块状态，可把它们包成 `const getLimit = (key) => …` 的工厂并传参；
> 上面这版是为了**保持现有调用点最少改动**。两种都能热生效。

### 2.4 `RS_PYTHON` / `OFFICECLI_BIN` / `RS_WORD2MD_DIR` 的处理与优先级

**优先级固定为：插件配置（非空字符串）> 环境变量（非空）> 内置默认。**

- 配置侧用 `.default('')`：空串 = 「没设」，才回落到环境变量。这既让表单可清空回到 env，也让老部署「只设环境变量」的行为完全不变。
- 不做「配置空 → 直接内置默认」：会静默吞掉用户现有环境变量，属于回归。
- 空串在 `resolvePath()` 里统一 `trim()` 后判空，避免表单里一个空格把 python 变成 `' '`（`execFile` 会 ENOENT）。
- 三个字段同样 `.volatile()`，从而**都**热生效；`officecliBin` 因为探测记忆化需要额外失效（见 §2.3 的 `loader/volatile-update`）。

### 2.5 类型声明（`lib/types/index.d.ts`）

在现有 `export declare const name` 附近补：

```ts
/** 插件配置（Loader 校验后的运行时值；volatile 字段是稳定引用，用 .get() 读）。 */
export interface Config {
  limits?: {
    editMb?: import('@deepseek-ai/cordis').Volatile<number | undefined>
    previewMb?: import('@deepseek-ai/cordis').Volatile<number | undefined>
    bodyMb?: import('@deepseek-ai/cordis').Volatile<number | undefined>
    readMb?: import('@deepseek-ai/cordis').Volatile<number | undefined>
    officeMb?: import('@deepseek-ai/cordis').Volatile<number | undefined>
  }
  processes?: {
    pythonPath?: import('@deepseek-ai/cordis').Volatile<string>
    officecliBin?: import('@deepseek-ai/cordis').Volatile<string>
    word2mdDir?: import('@deepseek-ai/cordis').Volatile<string>
  }
}
```

`Volatile` 从 `@deepseek-ai/cordis` 取是官方写法（`docs/official/zh/reference/cookbook/adding-a-settings-card.md:10`），
类型位置 import 不会产生运行时依赖。

---

## 3. 设置页：走 `auto` 还是自渲染

### 3.1 `auto` 的真实含义（先说结论）

- `auto: true` 是**默认值**，含义是「这个条目的 schema 允许被表单渲染」：`dsh-settings/lib/index.js:426`。
- 它保证的是：`describe()` 会返回 `{ ns, autoGenerate, schema, value, base, user, revision, applies:'live', writable }`
  （`dsh-settings/lib/types/index.d.ts:8-19`），以及 `update/replace/mutate` 能用（`docs/official/zh/reference/subsystems/settings.md:49-70`）。
- 它**不保证**有任何界面（§1.4：全仓没有 `autoGenerate` 的渲染者）。

所以路线是：

| 路线 | 需要写 client | 落点 | 评价 |
| --- | --- | --- | --- |
| A. 只声明 Config，不写界面 | 否 | 只能改 `C:\Users\pc\.dsh\profiles\web\cordis.patch.yml`（profile 声明了 `"patchReload": "live"`）或 `settings.update()` 远程调用 | 改动最小、立刻热生效；但「设置页里能改」这条做不到 |
| B. `settings.section` 自渲染 | 是（`lib/client.js`） | 设置面板左侧多一个页签 | **推荐**：语义就是「设置页」，owner props 只有一个 `close` |
| C. `plugins.item` 自渲染 | 是 | 侧栏「插件」页里本插件卡片内的页面 | 宿主直接把 `form = { state, mutate }` 递给你，少写两行；但入口在「插件」页而非「设置」 |

### 3.2 路线 B：`settings.section`（推荐）

**slot 契约（不是猜的）** —— `@deepseek-ai/dsh-cordis-client-runner/lib/client.js:5754-5805` 是运行时导出的 slot 目录，
其中 `settings.section` 的条目原文包含：

```js
key: "settings.section",
kind: "list",
scope: "root",
summary: "One settings page per list entry.",
…
ownerProps: ["… export interface SettingsSectionOwnerProps {\n  /** Close the settings panel (the shell owns the open state). */\n  close: () => void\n}"],
…
occupants: [
  "client-ui-agent-preset AgentPresetSection id 'agent-presets'",
  "client-ui-settings-account AccountSection id 'account'",
  "client-ui-settings-general GeneralSection id 'general'",
  "client-ui-settings-models ModelsSection id 'models'",
  "client-ui-settings-plugins PluginsSettingsSection id 'plugins'"
],
example: "return {\n  inject: ['slots'],\n  apply(ctx) {\n    ctx.slots.inject('settings.section', () => ctx.slots.register(\n      { name: 'settings.section', id: 'my-entry', order: 100, label: 'My entry' },\n      () => React.createElement('div', null, 'hello'),\n    ))\n  },\n}"
source: "packages/client/ui-settings/src/client/contract/slots.ts:57"
```

注册参数：`id`（必填，`only` 过滤用）、`order`（可选，导航位置）、`label`（可选，`string | (() => string)`）。
owner props：`{ close: () => void }`。
真实注册样例：`dsh-client-ui-settings-plugins/lib/client.js:255-266`：

```js
ctx.slots.inject("settings.section", () => ctx.slots.register({
	name: "settings.section",
	id: "plugins",
	order: 15,
	label: () => t("nav"),
	locale: NS,
	inject: sectionInjected,
	children: { "settings.plugins.tab": { kind: "list", scope: "root" } }
}, PluginsSettingsSection));
```

**表单数据的来源**：`ctx.configForms`（客户端服务）
- `get(entryId)` → `ConfigFormController`，提供 `getSnapshot()` / `subscribe()` / `mutate(ops, expectedRevision)` /
  `set(field, value)` / `unset(field)`：`dsh-client-ui-settings/lib/client.js:1080-1208`、`:1294-1301`。
- `whileServed(namespaces, register)` —— 只有当 Host 的 describe 向本浏览器暴露了你盯的命名空间时才注册页面：
  `dsh-client-ui-settings/lib/client.js:1315-1329`（官方页面的标准用法：`dsh-client-ui-settings-web-search/lib/client.js:720`）。
- 快照形状（写进界面时要用）：`status` / `value` / `base` / `user` / `revision` / `writable`（`:1108-1115`、`:1222-1231`）。

**Entry id（`ns`）怎么拿**：`settings` 的 key 是 Loader 条目的 `options.id`，即 `cordis.patch.yml` 里的 `id`
（`cordis.patch.yml:4-6` → `id: dsh-research-studio`）。Host 侧取法可直接抄 `dsh-better-sidebar\lib\index.js:9226-9239` 的
`ownEntryId(ctx)`（遍历 `ctx.loader.entries()`，按 `options.name` + `entry.fiber === ctx.fiber` 命中）。
客户端拿不到 `ctx.loader`，所以**推荐把 id 从 Host 递过去**（3 行，见 §3.4），不要在两处硬编码。

**可抄代码（`lib/client.js`）** —— 文件是手写产物（`lib/types/index.d.ts` 首行注释：「这个包不发布 TS 源码，`lib/*.js` 是手写产物」），
`require('react')` 已在 `:20`，`h = React.createElement` 风格与全文一致：

```js
    // ── 设置 → Research Studio ───────────────────────────────────────────
    var RS_SECTION_ID = 'research-studio'
    var RS_FIELD_SPECS = [
      { key: 'editMb',   label: '整篇编辑上限 (MB)' },
      { key: 'previewMb',label: '只读预览上限 (MB)' },
      { key: 'bodyMb',   label: '保存请求体上限 (MB)' },
      { key: 'readMb',   label: '单次读取上限 (MB)' },
      { key: 'officeMb', label: 'Office 文件上限 (MB)' }
    ]
    var RS_PATH_SPECS = [
      { key: 'pythonPath',   label: 'Python 可执行文件（留空 = RS_PYTHON / python）' },
      { key: 'officecliBin', label: 'officecli（留空 = OFFICECLI_BIN / officecli）' },
      { key: 'word2mdDir',   label: 'word2md 目录（留空 = 插件自带）' }
    ]

    function useFormSnapshot (form) {
      var React = ReactMod
      return React.useSyncExternalStore(
        function (cb) { return form.subscribe(cb) },
        function () { return form.getSnapshot() }
      )
    }

    function ResearchStudioSettings (props) {
      var React = ReactMod
      var form = props.hooks && props.hooks.form          // 见下方 inject 说明
      var snap = useFormSnapshot(form)
      var value = (snap && snap.value) || {}
      var limits = value.limits || {}
      var procs = value.processes || {}
      var writable = !!(snap && snap.writable)
      var [draft, setDraft] = React.useState({})
      var [note, setNote] = React.useState('')

      function fieldValue (group, key) {
        if (group === 'limits') return draft[key] !== undefined ? draft[key] : (limits[key] == null ? '' : String(limits[key]))
        return draft[key] !== undefined ? draft[key] : (procs[key] == null ? '' : String(procs[key]))
      }

      function submit () {
        var ops = []
        RS_FIELD_SPECS.forEach(function (spec) {
          if (draft[spec.key] === undefined) return
          ops.push({ op: 'set', path: ['limits', spec.key], value: Number(draft[spec.key]) })
        })
        RS_PATH_SPECS.forEach(function (spec) {
          if (draft[spec.key] === undefined) return
          ops.push({ op: 'set', path: ['processes', spec.key], value: String(draft[spec.key]) })
        })
        if (!ops.length) return
        // 写失败时 form 会自行回落并重新加载 Host 状态（ConfigFormController.recover）
        void form.mutate(ops, snap.revision).then(function (accepted) {
          setNote(accepted ? '已保存（无需重启即生效）' : '保存被拒绝，已回读 Host 当前值')
          if (accepted) setDraft({})
        })
      }

      return h('div', { className: 'rs-settings' },
        h('h2', null, 'Research Studio'),
        h('p', null, '文件体积上限（MB）。留空则回落到环境变量 RS_MAX_*_MB，再回落到内置默认。'),
        RS_FIELD_SPECS.map(function (spec) {
          return h('label', { key: spec.key, style: { display: 'block', margin: '6px 0' } },
            spec.label,
            h('input', {
              type: 'number', min: 1, step: 1, disabled: !writable,
              value: fieldValue('limits', spec.key),
              style: { width: '8em', marginLeft: '8px' },
              onChange: function (e) { setDraft(Object.assign({}, draft, { [spec.key]: e.target.value })) }
            })
          )
        }),
        h('p', null, '外部进程。留空则回落到环境变量 RS_PYTHON / OFFICECLI_BIN / RS_WORD2MD_DIR。'),
        RS_PATH_SPECS.map(function (spec) {
          return h('label', { key: spec.key, style: { display: 'block', margin: '6px 0' } },
            spec.label,
            h('input', {
              type: 'text', disabled: !writable,
              value: fieldValue('processes', spec.key),
              style: { width: '32em', marginLeft: '8px' },
              onChange: function (e) { setDraft(Object.assign({}, draft, { [spec.key]: e.target.value })) }
            })
          )
        }),
        h('button', { type: 'button', disabled: !writable, onClick: submit }, '保存'),
        note ? h('div', { style: { marginTop: '8px', opacity: 0.8 } }, note) : null
      )
    }

    /** 注册设置页：等 Host 开始服务本插件的命名空间之后再挂，避免无配置部署出现空页。 */
    function installSettingsSection (ctx) {
      if (!ctx.slots) return
      var ns = ctx.__rsSettingsNs || TAB_ID       // 由 ping 得到的 entry id，缺省用包名同款 id
      ctx.effect(function () {
        var register = function () {
          return ctx.slots.register({
            name: 'settings.section',
            id: RS_SECTION_ID,
            order: 40,
            label: function () { return 'Research Studio' }
          }, ResearchStudioSettings)
        }
        if (ctx.configForms && typeof ctx.configForms.whileServed === 'function') {
          return ctx.configForms.whileServed([ns], function () {
            return ctx.slots.inject('settings.section', register)
          })
        }
        return ctx.slots.inject('settings.section', register)
      }, 'dsh-research-studio: settings section')
    }
```

配套：
- `exports.inject` 增加 `'configForms'`（`:2799` 现为 `['slots','sidebarRightTabs','remote','remote.workspaceFiles','sessions']`）。
- 页面里怎么拿 `form`：`ResearchStudioSettings` 需要 `form` 实例。两种接法：
  1. 组件内部 `var form = ctx.configForms.get(ns)`（闭包捕获 `ctx`，最省事，`configForms.get` 是幂等的：`ui-settings/lib/client.js:1294-1301`）；
  2. 或用 slot 的 `inject` 面把 `{ form }` 传进 owner props（像 `dsh-client-ui-settings-web-search/lib/client.js:709-727` 里的 `card.inject()`）。
  上面的示例把 `form` 放在 `props.hooks.form`，实现时用 (1) 直接闭包即可。

### 3.3 路线 C：`plugins.item`（备选，宿主递 `form`）

契约原文（`@deepseek-ai/dsh-client-ui-plugin-manager/lib/types/client/slot-contract.d.ts:22-28`、`:143-147`、`:202-208`）：

```ts
/** The view the page asks a configuration entry for. */
export interface PluginConfigViewProps {
    readonly view: 'summary' | 'page';
    readonly form?: ConfigPageForm | undefined;
}
…
'plugins.item': { kind: 'list'; scope: 'root'; owner: PluginConfigViewProps };
…
export interface ConfigPageForm {
    readonly state: ConfigFormSnapshot<Record<string, unknown>>;
    readonly mutate: ConfigForm<Record<string, unknown>>['mutate'];
}
```

注册（id **必须等于** settings 命名空间，宿主按 `only: item.id` 过滤并 `configForms.get(item.id)`）：
`dsh-client-ui-plugin-manager/lib/client.js:5758-5800`、`:6919-6927`。样例参照
`dsh-client-ui-settings-web-search/lib/client.js:720-727`：

```js
ctx.effect(() => ctx.configForms.whileServed([NS], () => ctx.slots.inject('plugins.item', () => ctx.slots.register({
  name: 'plugins.item',
  id: 'web-search',
  order: 20,
  label: () => t('title'),
  locale: NS,
  inject: () => card.inject()
}, WebSearchCard))), 'ui-settings-web-search: page');
```

选 C 的话表单实现与 B 完全一致，只是 `form` 由宿主经 props 递入，不用自己 `configForms.get`。

### 3.4 Host 侧把 entry id 递出去（推荐，避免两处硬编码）

`/ping` 的响应里加一个字段（客户端已有「多字段不影响」的解析方式：`lib/client.js:71-82` 只挑它认识的键）：

```js
// lib/index.js，ping 的 ok(res, { … }) 内
settingsNs: ownEntryId(ctx),   // 见下
```

```js
/** 本插件在活动 profile 里的 Loader 条目 id（= settings 命名空间）。抄自 dsh-better-sidebar:9226-9239。 */
function ownEntryId(ctx) {
  try {
    for (const entry of ctx.loader.entries()) {
      if (entry.options.name !== 'dsh-research-studio') continue
      if (entry.fiber === ctx.fiber) return entry.options.id
    }
  } catch {
    // loader 不可用（测试/裁剪部署）：回落到固定 id
  }
  return 'dsh-research-studio'
}
```

客户端在 `syncLimits()` 里顺手存一份 `ctx.__rsSettingsNs`。
> 注意别把 `describe()` 目录里的 `include:dsh-research-studio` 当 ns：那是**路径限定 id**（`cordis_inspect_query host Config.listConfigs`
> 会返回 `{"id":"include:dsh-research-studio","patchId":"dsh-research-studio",…}`），而 settings 用的是 `entry.options.id`
> （`dsh-settings/lib/index.js:432`、`:502`；`dsh-config-editor/lib/index.js:30-34` 也以 `entry.options.id` 为键）。

---

## 4. 兼容与回滚

### 4.1 老环境变量还认不认

**认**，且优先级低于配置：配置（非空）> 环境变量（非空）> 内置默认（§2.3/§2.4）。
两个细节：
- 数值字段**不能**在 schema 里写 `.default(12)`：一旦有默认值，`config.limits.editMb.get()` 永远是数字，
  环境变量分支变成死代码（`docs/official/zh/develop/cordis-tutorial/05-config.md:51`：未提供字段由 schema 默认值补齐）。
  这也是本方案把默认值放在 `resolveMb()` 第三级、而不是 schema 里的原因。
- 若实现方坚持要「表单里能看到默认值」，改用 `.default(12)` 并把环境变量标记为**弃用**：
  此时应在启动日志里对「设了 RS_MAX_* 但配置也设了」打一条 warning，避免用户以为 env 还在生效。

### 4.2 `/ping` 的 `limits` 字段

- **字段名保持不变**：`editBytes` / `previewBytes` / `bodyBytes` / `readBytes` / `officeBytes`（`lib/index.js:629-634`），
  客户端逐字段赋值（`lib/client.js:79-82`）。
- **值改为现算**：每次 ping 读一次 `.get()`，客户端下一次 `syncLimits()` 就能拿到新值（`lib/client.js:2781-2784` 在 `apply` 时调一次；
  其它触发点保持现状即可）。
- 新增 `settingsNs` 属于纯增量，老客户端忽略即可。**不要**把 `limits` 改成嵌套、改名、或加单位后缀。

### 4.3 文案

三处把「环境变量」写进用户可见文案，需要一起改：

- `lib/index.js:892`：`'office file exceeds 48 MB'` → 现算数值。
- `lib/client.js:2195-2196`：`'…（可用 RS_MAX_EDIT_MB 调大上限）…'` → 建议 `'…（可在 设置 → Research Studio 里调大上限）…'`。
- `lib/client.js:2616`：`'…（其余未加载，可用 RS_MAX_PREVIEW_MB 调大）'` → 同上。

### 4.4 回滚

| 场景 | 动作 |
| --- | --- |
| 想立刻回到旧行为 | 删掉 `export const Config`（或把它注释掉）→ Loader 判定 `status: absent`，代码走 `resolveMb(null, env, default)`，等价于今天的环境变量方案 |
| 只想让某字段回到 env | 表单里清空该字段（`unset`/空串）即可，无需改代码 |
| schema 写错导致插件不激活 | 见 §6.1：`ValidationError` 会让 fiber 进 FAILED；回滚 = 在 `cordis.patch.yml` 里删掉该条 `config:` 块，或临时把 `Config` 换回空对象 `Schema.object({})` |
| 依存解析出问题（§1.6） | 删掉 §2.1B 的联接并去掉 `import Schema`；插件回到零依赖状态 |

---

## 5. 验证清单（按顺序做，每步都有可观察结果）

1. **依赖可解析**
   ```powershell
   cd D:\boshi\research-studio
   node --input-type=module -e "const S=(await import('@deepseek-ai/schemastery')).default; const s=S.object({a:S.number().default(1).volatile()}); console.log('ok', s.dict.a.meta.volatile)"
   ```
   期望：`ok true`（现在这一步会 `ERR_MODULE_NOT_FOUND`，见 §1.6 的实测）。

2. **Config 被 Loader 看见**（Host inspect，只读）
   ```
   cordis_inspect_query(host, Config, listConfigs, { name: "dsh-research-studio" })
   # 改之前：{"id":"include:dsh-research-studio","patchId":"dsh-research-studio","status":"absent"}   ← 已实测
   # 改之后：status 变成 "schema"
   ```
   再用目录给的 id 查精确 schema（应能看到 `limits.editMb` 等字段与 `volatile` 标记）：
   ```
   cordis_inspect_query(host, Config, listConfigs, { entry: "include:dsh-research-studio" })
   ```

3. **HTTP 侧契约不变**
   ```powershell
   curl.exe -s "http://127.0.0.1:3080/research-studio/ping?sessionId=&cwd="
   ```
   期望：`limits` 五个字节字段齐全且等于默认（12/12/20/24/48 MB），另有 `settingsNs`。

4. **热生效（不改任何文件、不重启）**
   - 在设置页把「整篇编辑上限」从 12 改成 16 → 保存。
   - 立刻 `curl` 第 3 步，`limits.editBytes` 应从 `12582912` 变 `16777216`。
   - 打一份 >12MB 的 `.md`：改之前应 413/`too-large`，改之后能保存（`lib/index.js:342` 的 `readBody` 上限随之变化）。

5. **证明「没重启」**：观察 Harness 日志，应出现一次 `loader/volatile-update`（参数为 `[['limits','editMb']]` 之类），
   而**没有**该条目的 unload/load，也没有 `[research-studio] host routes ready` 第二次打印（`lib/index.js` 末尾的 `console.log` 只在 `apply` 里跑）。
   反向验证：把某个字段**去掉** `.volatile()` 再改它，会看到插件重挂载（路由重新注册）。

6. **设置页本身**
   - 设置 → Research Studio：五个数字框 + 三个路径框；`snap.writable` 为 false 时整页只读。
   - 提交非法值（如 `0`）应被 schema 拒绝：`settings.update` 抛 `settings/rejected`，页面回读 Host 原值
     （`ConfigFormController.mutate` 失败会 `recover()`：`dsh-client-ui-settings/lib/client.js:1171-1188`）。
   - 清空字段 → 回落到环境变量（改 `RS_MAX_EDIT_MB=30` 并重启一次，清空表单后再看 `/ping` 应为 30MB）。

7. **YAML 路线（无界面时）**：编辑 `C:\Users\pc\.dsh\profiles\web\cordis.patch.yml`，给该行加
   ```yaml
   - id: dsh-research-studio
     name: 'dsh-research-studio'
     config:
       limits:
         editMb: 16
   ```
   profile 包声明了 `"patchReload": "live"`，保存即热重组；再 `curl /ping` 复核。

8. **officecliBin 热改的专项验证**：把 `processes.officecliBin` 改成一个不存在的路径 → 下一次 `/office` 应不再给 `viewer`
   （`officecliAvailable()` 重新探测失败，`lib/index.js:902`）；改回后下一次又出现。若没有 `loader/volatile-update` 里的失效逻辑，
   这一步会「改了没反应」——这就是验证它是否真的接上了。

---

## 6. 风险清单（按严重度）

### 6.1 Config 校验失败 = 插件激活失败（fiber FAILED）

`docs/official/zh/develop/cordis-tutorial/05-config.md:64-68` 的原文示例：

```
ValidationError: invalid config:
  - $.targets expected array but got not-an-array (at targets)
插件的 fiber 进入 FAILED 状态…
```

`docs/official/zh/develop/basic/config.md:74` 同义。**因此：**

- 每一个字段都必须要么**可选**、要么**有默认值**——本方案里数值字段全可选（不写 `.default`），字符串字段 `.default('')`。
- 不要给数值字段写 `.required()`；不要用 `Schema.union([...])` 包脆弱值（且 union 分支内的 volatile 会被拒，见 `05-config.md:95`）。
- `.min(1)` 这类下界**保留**：它能挡住在表单里填 `0`/负数，而不会被 `resolveMb()` 静默当成「没设」。
- 上限（`.max(4096)` / `.max(8192)`）是防手抖；要放开就改这里，不要用 `.number()` 裸奔（一个 `1e9` MB 的 edit 上限会让 `readBody` 直接 OOM）。

### 6.2 只有 volatile 字段能被表单写

见 §1.5（`dsh-settings/lib/index.js:501-537`）。三个必然后果：
- 忘记给某个字段加 `.volatile()` → 该字段在表单里保存时报 `Config field "x" is not volatile`，且该字段改一次就触发插件重挂载。
- 新增**普通**字段（如 `enabled: Schema.boolean().default(true)` 不带 volatile）→ 只要它出现在 `volatileForm()` 结果里就会被拒；
  实际上 `volatileForm()` 只挑 volatile 路径，所以普通字段压根不在表单里，**用户看不到、也改不了**——这正是官方「普通字段被排除」的含义（`docs/official/zh/reference/subsystems/settings.md:9`）。

### 6.3 volatile 不是万能的：结构性变更仍会重挂载

- 加字段/删字段/改类型 = schema 变化 → Loader 重挂载（`docs/official/zh/develop/basic/config.md:98-100`）。
  对本插件的影响：`/research-studio/*` 八条 exact 路由在 `apply` 里注册（`lib/index.js` 末尾 `ROUTES.forEach`），
  重挂载期间会有一次极短的 404/未注册窗口，正在保存的 Studio 请求可能失败一次。→ schema 一旦发布就尽量别动结构。
- `Config` 若是**整对象 volatile**（`Schema.object({...}).volatile()`）也会被接受，但那样表单只能整体提交，
  且 `05-config.md:95` 允许这么做；本方案选择「字段级 volatile」是为了表单粒度与错误定位。

### 6.4 快照是冻结的

`05-config.md:91`：「对象和数组值是脱离输入、递归冻结的普通数据快照」。
→ `LIMITS`/`PROC` 的闭包只能**读**，不要 `config.limits.editMb.get().x = 1`；也不要把 `get()` 的结果缓存到模块级（那样就失去热更新）。

### 6.5 `Office` 相关的两个缓存

- `officecliReady`（`lib/index.js:213-223`）记忆化探测结果 → `officecliBin` 热改必须清它（§2.3 的 `loader/volatile-update`）。
- `officeViewCache`（`lib/index.js:226-230`）键为 `abs|mtimeMs|size`（`:650`）→ 换了 bin 之后同一文件仍是旧渲染，需要 `clear()`。

### 6.6 `ctx.settings.configure` 的重复注册

同一 fiber 第二次调用会抛错（`dsh-settings/lib/index.js:372`）。本方案**不调用**它（默认就是 `auto:true`）；
若将来要显式声明，务必只放在一处 `ctx.effect(() => settings.configure(...), '…')` 里（`dsh-visualize\lib\index.js:3112-3117` 的写法）。

### 6.7 客户端半部的注入面

- 用 `ctx.configForms` 就必须在 `exports.inject` 里加 `'configForms'`（`lib/client.js:2799`），
  并在 `package.json` 的 `dsh.client.inject` 里加 `@deepseek-ai/dsh-client-ui-settings`（§2.1A），否则服务不存在、页面静默不注册。
- `lib/client.js` 是**手写产物**，没有构建步骤；改它不需要打包，但需要遵守它的 `window.__ModuleLoader__.load({...})` factory 形态
  （`:14`）与 `h()` 写法，别引入新的 require（除 `react`，`require('react')` 已在 `:20`）。

### 6.8 我未能现场核实的点（交付前请补一次）

`cordis_inspect_query(client, Slots, listSubTree)` 在本会话 **两次 10s 超时**
（`Slots.listSubTree: Client inspect query … timed out after 10000ms. Open or reconnect the Harness page, then retry.`）——
原因是没有活动浏览器页在应答，不是 slot 不存在。所以本方案里的 slot 形状全部取自**已安装包里的契约源**
（`dsh-cordis-client-runner/lib/client.js` 的 slot 目录、`dsh-client-ui-plugin-manager/lib/types/client/slot-contract.d.ts`、
`dsh-client-ui-settings/lib/client.js`），并在正文标了行号。
实施时建议先打开 `http://127.0.0.1:3080` 再跑一次：

```
cordis_inspect_query(client, Slots, listSubTree, { root: "settings.section" })
cordis_inspect_query(client, Slots, listSubTree, { root: "plugins.item" })
```

对着 `occupants` 与 `ownerProps` 复核一眼即可（预期 `settings.section` 的 owner props 只有 `close`）。

---

## 附录 A：证据索引

### 本地官方文档镜像（repo 相对路径）

| 结论 | 位置 |
| --- | --- |
| Config 从 `@deepseek-ai/schemastery` 导入、`Schema.object({...})`、默认值写在 schema | `docs/official/zh/develop/basic/config.md:11-32` |
| 普通对象不能当 Config（必须 Standard Schema） | `docs/official/zh/develop/basic/config.md:45`、`docs/official/zh/develop/cordis-tutorial/05-config.md:34` |
| 校验失败 → 插件加载失败 | `docs/official/zh/develop/basic/config.md:74`、`docs/official/zh/develop/cordis-tutorial/05-config.md:64-68` |
| 「无硬编码可调参数」的约定 | `docs/official/zh/develop/basic/config.md:78-90` |
| 配置变更触发插件热替换（重挂载） | `docs/official/zh/develop/basic/config.md:98-100` |
| `.volatile()` + `.get()` + `loader/volatile-update` 示例 | `docs/official/zh/develop/cordis-tutorial/05-config.md:70-89` |
| volatile 语义全文（普通字段重挂载、无效候选保留旧值、路径参数） | `docs/official/zh/develop/cordis-tutorial/05-config.md:91-95` |
| 设置服务从 volatile Config 投影；普通字段被排除；消费者自己 `.get()` | `docs/official/zh/reference/subsystems/settings.md:5-9` |
| `update` / `replace` / `mutate` 语义与 revision | `docs/official/zh/reference/subsystems/settings.md:13`、`:49-70` |
| `configure(presentation, owner)` 签名与抛错 | `docs/official/zh/reference/subsystems/settings.md:31-38` |
| `settings/document-updated` 与 `loader/volatile-update` 的分工 | `docs/official/zh/reference/subsystems/settings.md:15` |
| 即时字段 cookbook（Config + apply + form.state/mutate + 客户端注入） | `docs/official/zh/reference/cookbook/adding-a-settings-card.md:9-42`、`:62-72` |
| `Volatile<T>` 在 config-catalog 里的生成形态（`Volatile<number>`、`Volatile<string \| undefined>`） | `docs/official/zh/reference/config-catalog.md:43-54`、`:391-408` |

### 已安装插件（构建产物）

| 结论 | 位置 |
| --- | --- |
| `Config = z.object({...})` + `.volatile()` 的真实产物 | `C:\Users\pc\.dsh\profiles\web\node_modules\@nagi-ovo\dsh-visualize\lib\index.js:3039-3042`、`:2798-2801` |
| `loader/volatile-update` 里重注册工具（热更新副作用怎么写） | 同上 `:3049-3062` |
| `configure({ auto: false }, ctx.fiber)` 包在 `ctx.inject(['settings'])` 里 | 同上 `:3111-3118`；`dsh-better-sidebar\lib\index.js:9321` |
| 批量 `.volatile()`、可空字符串字段（`z.string()` 无 default） | `dsh-ego-browser\lib\index.js:3061-3070` |
| volatile 引用形状与「别 JSON.stringify」注意点 | `dsh-ego-browser\lib\index.js:3206-3231` |
| 0.1.7 起 `settings.register` 已不存在，活值来自 loader 的 config | `dsh-ego-browser\lib\index.js:3328-3338` |
| `ownEntryId(ctx)`（用 loader 条目定自己的 ns） | `dsh-better-sidebar\lib\index.js:9226-9239` |
| `describe({redactSecrets:true}).find(ns)` + `update(ns, patch, revision)` | `dsh-better-sidebar\lib\index.js:9322-9357` |

### 运行时（npx 树 `C:\Users\pc\AppData\Local\npm-cache\_npx\1e7f6d9597241db0\node_modules`）

| 结论 | 位置 |
| --- | --- |
| `configure` 签名 + `SettingsDescriptor`（含 `autoGenerate`、`applies:'live'`） | `@deepseek-ai\dsh-settings\lib\types\index.d.ts:8-19`、`:74-82` |
| `autoGenerate` 取自 presentation，默认 true | `@deepseek-ai\dsh-settings\lib\index.js:426` |
| `describe()` 只收 ACTIVE 且有 schema 的条目 | `@deepseek-ai\dsh-settings\lib\index.js:413-419` |
| `volatileForm()`：无 volatile 字段 → 无表单 | `@deepseek-ai\dsh-settings\lib\index.js:122-131` |
| 写入只允许 volatile 路径（含报错文案） | `@deepseek-ai\dsh-settings\lib\index.js:501-523` |
| `configure` 重复注册抛错 | `@deepseek-ai\dsh-settings\lib\index.js:370-381` |
| `'loader/volatile-update'(paths)` 精确签名 | `@deepseek-ai\cordis-plugin-loader\lib\types\index.d.ts:29` |
| cordis 只导出 `Volatile` 类型；`volatile()` 的 SchemaMode | `@deepseek-ai\cordis\lib\types\index.d.ts:15-16`；`@deepseek-ai\schemastery\lib\types\index.d.ts:156`、`:205-207` |
| `Volatile<T> = { get(): VolatileSnapshot<T> }` | `@deepseek-ai\cosmokit\lib\types\volatile.d.ts:6-10` |
| `cordis-plugin-loader` 依赖 `@deepseek-ai/schemastery ~3.19.0` | `@deepseek-ai\cordis-plugin-loader\package.json` |
| `settings.section` 契约（owner props 仅 `close`，注册 `id/order/label`） | `@deepseek-ai\dsh-cordis-client-runner\lib\client.js:5754-5805` |
| `plugins.item` 契约（`view: 'summary'\|'page'`、`form`） | 同上 `:5103-5145`；`@deepseek-ai\dsh-client-ui-plugin-manager\lib\types\client\slot-contract.d.ts:22-28`、`:143-147`、`:202-208` |
| 页面宿主把 `{state, mutate}` 递给配置页 | `@deepseek-ai\dsh-client-ui-plugin-manager\lib\client.js:6919-6927`、`:5790-5800` |
| `configForms.get` / `whileServed` 语义 | `@deepseek-ai\dsh-client-ui-settings\lib\client.js:1294-1301`、`:1315-1329` |
| 官方页面的注册范式（`whileServed` + `plugins.item`） | `@deepseek-ai\dsh-client-ui-settings-web-search\lib\client.js:709-727` |

### 现场实测（本次会话）

| 事实 | 命令/结果 |
| --- | --- |
| 本插件在 profile 里是目录联接 | `node -e "fs.realpathSync('C:/Users/pc/.dsh/profiles/web/node_modules/dsh-research-studio/lib/index.js')"` → `D:\boshi\research-studio\lib\index.js` |
| 裸导入 schemastery 在项目路径失败 | `cd D:\boshi\research-studio; node --input-type=module -e "import('@deepseek-ai/schemastery')"` → `FAIL ERR_MODULE_NOT_FOUND` |
| 同一句在 profile 路径成功 | `cd C:\Users\pc\.dsh\profiles\web; …` → `OK function` |
| 当前条目没有 Config | `cordis_inspect_query(host, Config, listConfigs, {name:"dsh-research-studio"})` → `{"id":"include:dsh-research-studio","patchId":"dsh-research-studio","status":"absent"}` |
| client slot inspect 目前取不到（无活动页应答） | `Slots.listSubTree` 两次 10s 超时 |