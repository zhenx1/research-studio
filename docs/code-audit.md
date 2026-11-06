# Research Studio（dsh-research-studio）代码审计报告

- 审计对象：`D:\boshi\research-studio`（DSH Web 插件，右侧栏 Markdown 写作台 + Word→Markdown 工具链）
- 审计方式：只读静态审计 + 只读运行时取证（`lib/index.js` 路由用内存桩调用，未写任何文件）
- 版本：`package.json` v0.2.0（审计开始时为 v0.1.0，见下），无 git 仓库（`git rev-parse` 失败）
- 审计范围：`lib/`、`scripts/`、`test/`、`vendor/`、`lib/word2md/`、仓库根 `word_to_md_thesis/`

> **快照声明（重要）**：本报告的行号以如下 sha256 快照为准，审计期间仓库正被并行修改，重跑前请先比对。
>
> | 文件 | 行 / 字节 | sha256 前 12 位 | mtime |
> |---|---|---|---|
> | `lib/client.js` | 2,693 / 774,242 | `61C72D430948` | 2026-11-06 23:12 |
> | `lib/index.js` | **589 / 21,642** | `54CFADF69949` | 2026-11-06 23:42 |
> | `lib/ooxml.js` | 194 / 7,772 | `C01532B6587F` | 2026-11-06 16:16 |
> | `package.json` | 72 / 1,868 | `764581CA94A7` | 2026-11-06 23:33 |
>
> 审计过程中发生的变化（非本次审计所为，为并行工作）：
> - `lib/index.js` 从 562 行 / 20,600 B 增至 **589 行 / 21,642 B**，新增 `rejectionOf()`（231-249）与 `handle()` 顶部的连接策略闸（255-260），**路由整体下移约 27 行**；`resolveRoot()` / `inside()` / `/write` 逻辑逐字未变，故 §3 的结论全部仍然成立，仅行号需按本表对齐。
> - `package.json` 从 v0.1.0（58 行 / 1,407 B）升至 **v0.2.0（72 行 / 1,868 B）**：新增 `manifestVersion`、`dsh.client.inject`、`immediately`、`exports` 的 `./locale/*.json` 与 `./icon`、`files` 增加 `locale/*.json`/`icon.svg`/`README.md`、新增 `verify` 脚本。
> - `README.md`、`lib/types/index.d.ts`、`locale/{zh,en}.json` 于 23:33 改写，`icon.svg` 于 23:33 新增。
> - `test/*.mjs`、`scripts/*.mjs`、`lib/client.js`、`lib/ooxml.js`、`cordis.patch.yml` **在审计全程未被改动**（mtime 均早于 23:12），因此这些文件的行号可直接使用。

## 0. 规模与结论摘要

| 指标 | 数值 |
|---|---|
| 全仓文件数 / 体积 | 953 个 / 171,810,972 B ≈ 163.9 MB |
| 其中代码（JS） | 3 个文件 3,449 行 / 802,614 B |
| 其中代码（Python） | 4 个文件 3,276 行 / 104,333 B |
| 其中测试 | 4 个文件 627 行 / 31,373 B |
| 其中脚本 | 4 个文件 307 行 / 15,229 B |
| 数据目录 | `word_to_md_thesis` 93.2 MB/731 文件、`新章节图像` 53.4 MB/39 文件、`第三章_md` 5.0 MB/37 文件 |
| `lib/client.js` | 2,693 行 / 774,242 B，其中 639,893 B（82.6%）是两行 KaTeX 生成物（第 32、38 行） |
| `lib/index.js` | 589 行 / 21,642 B（审计开始时 562 行，并行改动 +27 行） |

**最严重的三条**（详见 §3）：

1. **工作区边界可被客户端 `cwd` 完全绕过**：`lib/index.js:139-154` 的 `resolveRoot()` 在会话查不到时直接信任请求参数里的绝对路径 `cwd`。已实测：`POST /research-studio/read {sessionId:"no-such-session", cwd:"C:/Windows", path:"win.ini"}` 返回 `ok:true`（92 B 内容）。同一入口的 `/write` 等价于任意文件写。（审计期间 23:42 新增的 `rejectionOf()` 连接策略闸**不能**修复这一点，见 §3.1 S1 的补充说明。）
2. **`/asset` 无体积上限 + 无鉴权 + SVG 同源直出**：`lib/index.js:295-306` 对工作区内任意文件 `fsp.readFile` 全量入内存，`mimeOf`（167-187）把 `.svg` 定为 `image/svg+xml`，浏览器在 Harness 同源下执行其中的脚本，可直接调 `/write`。
3. **卡片桥 `postMessage` 无 origin 校验，且能直写盘/自动发送**：`lib/client.js:1168-1222` 只校验 `data.type`，且回执用 `'*'`。配合 2467/2480 的 `sandbox="allow-scripts"` iframe（工作区内任意 `.html`、officecli 渲染产物），一个文件即可向对话注入指令或改写文档。

**最短重构路径**：先做 §4 的 R1–R4（纯删除/机械修正，半天量级，不动架构），再做 R11 的「`requireRoot` 中间件 + 并发闸」（修掉 P0 边界问题），最后才做 R5–R10 的拆分。**不要先拆 `client.js`**——当前的 82.6% 体积是 KaTeX 生成物，拆分必须先做 R10（外置），否则拆出来的模块仍然是 756 KB。

---

## 1. 模块地图

### 1.1 `lib/index.js` — Host 半部（589 行）

职责：在 `/research-studio` 前缀下提供受工作区约束的 HTTP 读写路由；启动时把随包技能同步到 `~/.dsh/skills/`。

对外接口：`export const inject = ['webServer']`（131）、`export function apply(ctx)`（571-589）。

| 行号区间 | 符号 | 职责 |
|---|---|---|
| 1-13 | 文件头注释 | 声明三条路由契约与「工作区相对路径 + 包含性校验」的约定 |
| 22-23 | `PREFIX` / `HERE` | 路由前缀、插件目录 |
| 26-42 | `mb()` / `LIMITS` | `RS_MAX_*_MB` 环境变量 → 字节上限（edit 12 / preview 12 / body 20 / read 24 / office 48 MB）；`MAX_BODY`/`MAX_FILE`/`MAX_OFFICE`/`MAX_READ_BYTES` 在 39-42 展开 |
| 50-93 | `syncBundledSkill()` | 递归走 `lib/skills/docx-precise-edit`，按 sha256 前 16 位写 `.bundle-version` 标记，指纹相同则跳过；任何异常 `console.warn` 后返回 null |
| 96-105 | `officecliAvailable()` | 首次调用 `execFile('officecli',['--version'],{timeout:8000})`，结果缓存在模块级 Promise，**永不重试** |
| 108-113 | `officeViewCache` / `cacheSet()` | `Map` 最多 3 条，**FIFO 淘汰（非 LRU）** |
| 115-128 | `renderWithOfficecli()` | `officecli view <abs> html`，120 s 超时，`maxBuffer` 64 MB |
| 131 | `inject` | 仅 `webServer` 为必需依赖 |
| 139-154 | `resolveRoot()` | 先查 `agents.get(sessionId)` → `workingDirectory.get(session)`；**失败则退回请求方提供的绝对路径 `cwd`** |
| 157-164 | `inside()` | `isAbsolute` 拒绝 + `relative()` 后判 `..`；**不做 `realpath`** |
| 167-187 | `mimeOf()` | 扩展名 → MIME（含 `.svg` → `image/svg+xml`） |
| 190-192 | `hashText()` | sha256（版本判定一律用内容哈希，不用 mtime） |
| 194-209 | `json()` / `ok()` / `fail()` | 响应包装；统一 `cache-control: no-store` |
| 211-229 | `readBody()` | 流式累加，超 `MAX_BODY` 时 reject + `req.destroy()` |
| **231-249** | **`rejectionOf(ctx, req)`** | **并行改动新增**：向 `connection.requestRejection(headers)` 问一次策略，返回状态码则拒绝。`connection` 服务缺席时返回 0（**不额外校验**），见 §3.1 S1 的补充说明 |
| 251-565 | `handle()` | 路由分发主体 |
| 255-260 | 连接策略闸 | `rejectionOf()` 非 0 即 `res.end('rejected by connection policy')`，早于任何文件系统调用 |
| 263-293 | `GET /ping` | 就绪 + word2md/docxAudit 绝对路径 + 五项上限 |
| 295-306 | `GET /asset` | 工作区内资源直出（图片/PDF/HTML/文本） |
| 308-352 | `GET /office-view` | officecli 整页渲染，作为 iframe 文档返回；键 = `abs|mtimeMs|size` |
| 354-379 | POST 前置 | 方法判定 → `readBody` → `JSON.parse` → `resolveRoot` → `inside` |
| 381-391 | `POST /list` | `readdir(withFileTypes)` |
| 393-428 | `POST /read` | 支持 `maxBytes` 截断读，超限返回前 N 字节 + `truncated:true` |
| 430-484 | `POST /word2md` | `execFile(python, ['-X','utf8', script, '-i', abs, '-o', dirname(abs)], {timeout:300000, maxBuffer:16MB})`，产物 `<stem>.md` + `<stem>_md/` |
| 486-510 | `POST /office` | docx/xlsx/pptx → 由 `ooxml.js` 转内联 HTML；officecli 可用时附 `viewer` 地址 |
| 512-559 | `POST /write` | `baseHash` 乐观并发（409 + 回带磁盘内容）→ `.bak` 备份 → `.tmp-<pid>-<ts>` 原子改名 |
| 561-564 | 兜底 | 未知路由 404 / 异常 500（回显 `error.message`） |
| 571-589 | `apply()` | `ctx.effect` 注册路由（577-580）、注册技能同步（582-587）、打印就绪日志 |

### 1.2 `lib/ooxml.js` — OOXML → HTML（194 行）

零依赖（只用 `node:zlib`），不追求版式还原，只求「面板里读得懂」。

| 行号 | 符号 | 说明 |
|---|---|---|
| 11-43 | `readZip(buffer)` | 自写 zip 中央目录解析；EOCD 反扫上限 66,000 B；支持 store/deflate |
| 51-57 | `xmlText()` | 取 `<w:t>` / `<a:t>` / `<t>` 文本并反转义 |
| 60-114 | `docxToHtml()` | `<w:p>`/`<w:tbl>` 块切分 → `h1..h6` 启发式（`pStyle` 的 HeadingN/标题N、字号 ≥32/≥28/≥24、`\d+(\.\d+)*` 编号）→ `<p>` |
| 117-163 | `xlsxToHtml()` | 共享字符串表 + 内联字符串，每 sheet 一张 `<table>`，首行 `th` |
| 166-185 | `pptxToHtml()` | 按 `slide\d+` 数字序，每页 `<h3>第 N 页</h3>` + 段落 |
| 188-194 | `officeToHtml()` | 按扩展名分发；不支持则 `{ok:false, reason}` |

### 1.3 `lib/client.js` — Client 半部（2,693 行 / 774,242 B）

包装：`window.__ModuleLoader__.load({ id, factory })`（14-2693），`factory` 返回 `{ inject, apply, __test }`。

**读取注意**：第 32 行为 KaTeX JS（272,537 B）、第 38 行为内联 CSS（367,356 B，含 20 个 base64 woff2），单行不可读，审计时应跳过。

| 行号区间 | 区块 | 主要符号（行号） |
|---|---|---|
| 1-13 | 文件头注释 | 两段式注册说明 |
| 14-23 | loader 包装 | `require('react')` 归一化 → `h` |
| 26-39 | KaTeX 注入区 | `<<<KATEX_JS>>>`（27-35）、`<<<KATEX_CSS>>>`（36-39） |
| 41-89 | 常量 | `TAB_ID` 43、`POLL_MS` 46=2000、`SAVE_DELAY` 47=400、`WATCH_DEBOUNCE` 48=300、`MD_EXTS` 49、`IMAGE_EXTS` 50、`OFFICE_EXTS` 51、`TOOLS` 54、`LIMITS` 55-59、`syncLimits()` 63-85、`PAINT_CHUNK` 86=180、`TEXT_EXTS` 87 |
| 91-242 | 样式 | `CSS` 数组 93-227、`ensureStyle()` 229-242（同时注入 KaTeX CSS 与自有 CSS） |
| 244-293 | 公式 | `mathCache` 254、`renderMath()` 255-280、`safeRender()` 283-293 |
| 295-315 | 错误边界 | `ChildBoundary`（`React.Component` 存在才建） |
| 316-798 | Markdown 引擎 | `esc` 318、TeX 表 `TEX_GREEK`/`TEX_SYMBOLS`/`TEX_SPACING` 325-339、`readTexArg` 342、`renderTex` 365-420、`inlineImgTag` 421-432、`HTML_BLOCK_START`/`HTML_ALLOWED`/`HTML_ATTRS`/`STYLE_ALLOWED` 433-446、`filterStyle` 448、`sanitizeHtml` 455-494、`inline` 495-528、`isFence` 529、`parseBlocks` 533-696、`joinSoftBreaks` 697-709、`renderBlock` 710-738、`renderTable` 739-754、`textOf` 755、`serializeBlock` 760-785、`linesOf` 786-799 |
| 800-870 | 数据通道 | `apiUrl` 802、`call` 806-828、`kindOf` 831-842、`hasExt` 844、`entryKind` 850、`joinRel` 857、`baseName` 862、`dirRel` 866 |
| 872-1223 | 引用/卡片桥 | `foldOffset` 875、`appendOffsetOf` 889、`mentionFor` 915、`insertDraftText` 932、`referenceInChat` 966、`insertQuoteToComposer` 971-1042、`replaceParagraph` 1050-1114、`appendAndSend` 1121-1149、`bridge`/`seenRequests`/`lastEdits` 1155-1158、`installRevisionBridge` 1164-1223（`window.addEventListener('message')` 1168） |
| 1225-1361 | 组件杂项 | `fileAddress` 1228、`refreshButton` 1235（含 `animationend` 监听 1248）、`rsRuntime` 1265、`relTo` 1274、`buildConvertPrompt` 1287、`buildSyncPrompt` 1305、`RowAccessory` 1314-1361（`pill()` 1321、转 MD 1337、@文件 1352） |
| 1362-2618 | `makeStudio(ctx)` | 整个写作台组件（见下表） |
| 2619-2677 | 注册 | `icon` 2621、`apply` 2633（三个 `ctx.effect`：2639 tab 类型 / 2662 limits / 2667 tab body，含 2672 的 `slots.inject` 兜底重试） |
| 2679-2691 | 导出 | `exports.apply`、`exports.inject`（5 个服务）、`exports.__test`（2691 内 17 个符号） |

`makeStudio` 内部（1,257 行的单函数，实际是 40+ 个闭包）：

| 行号 | 符号 | 职责 |
|---|---|---|
| 1363-1400 | 组件头 | `useTabInfo` 恒定调用 1368、`rsRuntime` 刷新 1371-1375、`pingSessionId/pingCwd` 1376-1377、**`var cwd` 1381**、`rootAbs` 1391、`toRel` 1393-1400 |
| 1402-1450 | 状态 | 18 个 `useState`（1402-1418，**1438/1440 重复声明 `viewer`**）、24 个 `useRef`（1420-1450） |
| 1453-1496 | 基建 | `guarded` 1453-1462、`flash` 1464、`setDirtyBoth` 1470、`markDirtyBlock` 1473、`reportSave` 1483、`readDisk` 1488、`reloadView` 1498 |
| 1510-1547 | 目录读取 | `listDir`（Host 失败退 `ctx.remote.workspaceFiles`）1510、`loadDir` 1520（隐藏 `.git`/`node_modules`/`.dsh`） |
| 1555-1638 | 4 个 effect | `pair-docx` 1555、`tree-watch` 1574（每目录一个 `files.changes` 流 + `AbortController` + focus 兜底）、`loadRoot` 1634 |
| 1652-1783 | 打开 | `openEntry` 1652、`openViewer` 1671、`convertCurrentDocx` 1717、`reopenCurrent` 1732、`openFile` 1739、`reloadOpenFile` 1767 |
| 1789-1895 | 外部更新 | `applyExternal` 1789-1838（按块打补丁）、`captureCaret` 1841、`restoreCaret` 1855、`refreshFromDisk` 1882 |
| 1902-2023 | 5 个 effect | `bridge-sync` 1902、`watch` 1910（变更流 + 断流后 `setInterval` 轮询 1935）、`fit-scale` 1961（`ResizeObserver`）、`tab-scroll` 1977、`paint` 1987（`PAINT_CHUNK` 分块 + `requestAnimationFrame`） |
| 2025-2144 | 保存链 | `resolveSrc` 2025、`collect` 2034、`flushSave` 2062-2131（含 `attempt()` 2091 的 409 重试）、`saveNow` 2133、`scheduleSave` 2138 |
| 2146-2275 | 选区与标签 | `onArticleMouseUp` 2147、`selectionPayload` 2169、`quoteToChat` 2192、`toggleStudio` 2202、`backToTree` 2213、`closeTab` 2221、`renderTabs` 2233 |
| 2276-2440 | 文件树 / 文档视图 | 原生树工厂 2276-2375、编辑区 2376-2440 |
| 2441-2617 | 预览与按钮 | `renderViewer` 2441-2506（image/pdf/html/office/text 五分支）、`iconButton` 2509-2617 |

`exports.__test`（2681-2690）暴露 17 个符号：`parseBlocks`、`renderBlock`、`serializeBlock`、`inline`、`linesOf`、`renderMath`、`renderTex`、`insertQuoteToComposer`、`foldOffset`、`kindOf`、`mentionFor`、`referenceInChat`、`insertDraftText`、`buildConvertPrompt`、`buildSyncPrompt`、`TOOLS`、`relTo`。

### 1.4 `scripts/`（4 个文件 / 307 行）

| 文件 | 行 | 职责 | 副作用 |
|---|---|---|---|
| `vendor-katex.mjs` | 83 | 把 `vendor/katex/katex.min.js` 与内联了字体的 CSS 写回 `lib/client.js` 的两个标记区（`replaceRegion` 68-73） | **改写 `lib/client.js`** |
| `bench-render.mjs` | 63 | `node:vm` 加载 client.js，用真实 `第三章.md` 及 0.5/1/2/4 MB 拼接稿量解析/首绘/重绘耗时 | 只读 |
| `layout-harness.mjs` | 102 | 抽出 `CSS` 数组 + 复刻骨架，生成 `test/layout.html` 与 `test/viewer.html` | **写两个 html** |
| `lint-dead.mjs` | 59 | 正则扫未引用函数/变量/CSS 类；先剔除 KaTeX 区（11-15） | 只读 |

### 1.5 `test/`（4 个文件 / 627 行）

| 文件 | 行 | 手段 | 覆盖 |
|---|---|---|---|
| `smoke.mjs` | 372 | `node:vm` 跑 client.js + 假 React | 注册契约 31-71、Markdown 引擎 74-122、引用 chip 三通道 124-166、类型分派 168-182、`@` 提及与 `insertDraftText` 184-289、首屏渲染 291-320、公式/表格/HTML 清洗/图片守卫 322-370 |
| `host.mjs` | 108 | 假 ctx + 假 req/res 桩 | ping 66、read/hash 68-73、write 75-80、`.bak` 存在 81、409 冲突 83-88、重试 90-95、越界 97-100、缺文件 102、无根 105 |
| `audit.mjs` | 101 | 渲染真实稿件后按 9 条正则扫「该处理却漏下」的字面量 | 仅统计，**不改 exit code**（101 行只 `console.log`） |
| `preview.mjs` | 46 | 打印 3 条公式块 / 1 条表格的渲染片段 | 人工目视 |

`package.json:64` 的 `test` 只跑 `smoke` + `host`；`:70` 新增的 `verify` 把 `audit` 也串了进来，但 `audit.mjs` 本身不置退出码（见 §5.2 #13），所以 `verify` 依然拦不住渲染回归。`preview`、`lint:dead`、`harness` 是独立脚本，不参与任何门禁。

### 1.6 `lib/word2md/` — Python 工具链（3,276 行 / 104,333 B）

`word_to_md.py`（1,942 行）主流程：诊断依赖 → 扫描 docx → 把 OLE 公式换成占位符 → 调 pandoc → 还原公式 → 挂公式编号 → 修图链 → 写报告。

| 行号 | 符号 | 说明 |
|---|---|---|
| 66-136 | `setup_logging` / `log_exception` / `run_command_logged` | 日志同时落 `logs/` 与 stdout |
| 138-251 | `full_dependency_diagnostics` / `dependency_diagnostics` / `verbose_dependency_diagnostics` | lxml / Pillow / olefile / mtef-py / pandoc 探测 |
| 252-343 | `log_environment_diagnostics` / `validate_formula_dependencies_or_abort` | 公式依赖缺失即中止（避免静默丢公式） |
| 363-422 | `FormulaRecord` / `ScanInfo` / `ConversionInfo` 数据类 | 转换元数据 |
| 424-551 | `configure_console` / `local_name` / `attr_by_local_name` / `is_equation_ole_object` / `make_placeholder` / `set_text` / `protect_text_latex_in_paragraphs` / `locate` | XML 与占位符基建 |
| 553-710 | `parse_document_relationships` / `paragraph_is_display_formula` / `replace_equation_ole_with_markers` / `scan_and_prepare_docx` | docx 预处理 |
| 712-1057 | `normalize_latex` / `_normalize_ole_stream_name` / `extract_equation_native_with_olefile` / `extract_mtef_body_from_equation_native` / `translate_raw_mtef_body` / `decode_one_mathtype_ole` / `strip_outer_math_delimiters` / `decode_mtef_ole_formulas` | MathType OLE → LaTeX（最核心、最易碎的一段） |
| 1059-1211 | `placeholder_inside_html_table` / `try_convert_vector_to_png` / `extract_ole_formula_previews` / `restore_placeholders` | 公式回填（含 WMF→PNG 兜底） |
| 1213-1317 | `normalize_all_markdown_math` / `parse_number_tokens` / `attach_equation_numbers` | 公式编号与定界符归一 |
| 1319-1467 | `_rebase_asset_links` / `fix_src` / `fix_md` / `flatten_images` / `convert_vector_images` / `collect_image_references` / `count_output_math` | 图片扁平化与相对链接修正 |
| 1469-1532 | `find_pandoc` / `run_pandoc` / `unique_output_dir` | pandoc 调用；同名目录冲突时改 `<stem>_转换` |
| 1534-1692 | `write_reports` | 生成 `转换报告.md/.json` |
| 1694-1890 | `convert` / `parse_args` / `main` | CLI 入口（`-i`/`-o`），Host 用 `execFile` 调它 |

`thesis_postprocess.py`（1,253 行 / 32,946 B）：纯文本后处理，38 个函数，出口是 `postprocess_thesis_markdown(text) -> (md, stats, warnings)`；负责 LaTeX 归一、旧式变量转 LaTeX、章节标题、表格单元格清理、表内公式转原生 HTML。
`optimize_md.py`（81 行）：CLI 薄壳，读 md → `postprocess_thesis_markdown` → 写 `<stem>_优化.md`。
`tables_to_html.lua`（1,447 B）：pandoc filter，无 `rowspan/colspan` 走 GFM 管道表、有合并走 HTML table。
`requirements.txt`：`lxml>=5.0` / `Pillow>=10.0` / `olefile>=0.47` / `mtef-py>=0.1.0`（pandoc 另行安装，`find_pandoc:1469`）。

---

## 2. 重复与冗余

### 2.1 `lib/word2md/` vs 根 `word_to_md_thesis/`

**结论：`lib/word2md/` 是唯一权威版本，根目录是 2026-09-17 的旧快照。**

| 文件 | lib 行/字节 | 根 行/字节 | SHA-256 前 8 位（lib vs 根） | 判定 |
|---|---|---|---|---|
| `word_to_md.py` | 1,942 / 69,293 | 1,819 / 61,777 | `154DA622` vs `CB7ABF3E` | **不一致，lib 更新** |
| `thesis_postprocess.py` | 1,253 / 32,946 | 1,153 / 26,823 | `21C727DB` vs `A4826B43` | **不一致，lib 更新** |
| `optimize_md.py` | 81 / 2,094 | 81 / 2,094 | 相同 | 完全一致 |
| `README.md` | 2,992 | 2,992 | 相同 | 完全一致 |
| `requirements.txt` / `tables_to_html.lua` | 52 / 1,447 | 同 | 相同 | 完全一致 |

mtime 佐证：`lib\word2md\word_to_md.py` = 2026-11-06 21:28；`word_to_md_thesis\word_to_md.py` = 2026-09-17 12:26。

函数级差集（`def`/`class` 名比对）：

- `word_to_md.py`：lib 56 个、根 51 个；**lib 独有 5 个** `full_dependency_diagnostics`、`verbose_dependency_diagnostics`、`_rebase_asset_links`、`fix_src`、`fix_md`；根无独有项。
- `thesis_postprocess.py`：lib 38 个、根 35 个；**lib 独有 3 个** `_restore_function_names`、`_glue_fix`、`_split_command_glue`；根无独有项。

即 lib 是严格的超集（+172 行主脚本、+100 行后处理），方向明确。

根目录独有 17 个外围文件（`check_image_dpi.py`、`check_md_render.py`、`check_tex_formula.py`、`mathtype_diagnose.py`、`match_figure_source.py`、`env_diagnose.py`、`install_deps.py`、7 个 `.bat`、`QUICKSTART.txt`）。它们是**给人类双击用的辅助脚本**，插件运行时不引用（`lib/index.js:417` 只拼 `word2md/word_to_md.py`）。但 `diagnose_mathtype.bat` / `诊断MathType公式.bat` 指向同目录的 `mathtype_diagnose.py`，一旦删根目录，这些入口一起失效。

### 2.2 根 `thesis_postprocess.py` 只有 3 字节

实测字节：`EF BB BF` —— **纯 UTF-8 BOM，空文件**，无任何 Python 语句。

后果：`word_to_md_thesis\optimize_md.py:7` 与 `word_to_md_thesis\word_to_md.py:39` 的 `from thesis_postprocess import (...)` 会 `ImportError: cannot import name ... from 'thesis_postprocess'`（模块能加载，但没有任何属性）。也就是说**根目录那套工具链此刻是坏的**，任何人从根目录 `run.bat` 跑都会在 import 阶段失败。

三个可能的成因（按可能性排序）：脚本把同名文件写成了空；一次误操作 `> thesis_postprocess.py`；迁移到 `lib/word2md/` 时的半截复制。无论哪种，这个文件都应删除——它是**最危险的冗余**：名字与真实模块相同，若有人从仓库根执行 `python word_to_md_thesis/word_to_md.py`，Python 的 `sys.path[0]` 会优先命中根目录这个空壳，而不是 `lib/word2md/` 里的正版。

### 2.3 `_archive` 体积与引用情况

| 项 | 数值 |
|---|---|
| `word_to_md_thesis/_archive` 总大小 | 695 文件 / 92.3 MB（占全仓 56%） |
| `_tmp_ch2_sync*` 目录数 | **15 个**（`_tmp_ch2_sync`、`sync2`…`sync15`），每个内含一份完整 `第二章_md/`（含 `image1.png` 73.9 KB×15 份、`转换报告.json`×15 份） |
| 其它临时目录 | `_tmp_ch2_verify`、`_tmp_ch4_audit`、`_tmp_ch5`、`_tmp_ch5_sync`、`_tmp_out`、`_tmp_verify_ch4`、`_tmp_verify_ch4_final`、`_tmp_verify_ch5`、`_tmp_verify_ch5_56`、`_tmp_verify_ch5_final`、`smoke_out`、`smoke_out2`、`_tmp` |
| `_archive/logs` | 48 个日志 / 1.89 MB（最大单文件 78.9 KB） |
| 是否仍被引用 | **否**。对全仓 `*.py / *.mjs / *.js / *.bat / *.yml / *.json`（排除 `_archive` 自身）检索 `_archive`，**0 命中**；`lib/`、`scripts/`、`test/`、`package.json` 中亦无任何路径引用 |

结论：`_archive` 是纯历史残留，可整体移出仓库（建议 `git mv` 到仓库外的 `_attic/`，而不是 `rm`，因为 `smoke_out*/第三章_md/images/*.png` 是唯一的转换基线图像）。

### 2.4 `test/*.png`：43 个，0 引用

| 项 | 数值 |
|---|---|
| 数量 | **43 个** |
| 总体积 | ≈ 1.98 MB（最大 `tooltip.png` 155.8 KB、`tooltip-all.png` 150.0 KB、`sync-btn.png` 146.0 KB、`docx-sent.png` 143.4 KB） |
| 命名分组 | 布局类 19（`hover-*`/`tip-*`/`tab-*`/`exp-*`/`ok-*`/`single-*`/`fix-*`）、docx 流程 5（`docx-*`/`convert-flow`/`w2m-final`）、保存/重载 6（`v-*`/`final-*`）、其它 13 |
| 是否被脚本引用 | **否**。`test/*.mjs` 与 `scripts/*.mjs` 中对 `.png` 的命中全部是**测试数据字符串**（`smoke.mjs:173` 的 `'图3-1_试样.png'`、`smoke.mjs:339-369` 的 `a.png`、`layout-harness.mjs:68` 的标签名），没有一处读取这些文件 |

它们是人工验收截图（早期「截图后目视比对」的工作方式留下的）。`test/layout.html` 与 `test/viewer.html` 由 `layout-harness.mjs` 生成，用浏览器打开后才是当前的有效产物，PNG 已过期。建议移到 `docs/screenshots/`（如果还想留证据）或整目录删除。

### 2.5 `docx-precise-edit` 的双份拷贝

| 位置 | 文件数 | 字节 |
|---|---|---|
| 仓库根 `docx-precise-edit/` | 9 | 147,762 |
| `lib/skills/docx-precise-edit/` | 9 | 147,762 |

逐个文件 sha256 比对：**0 处差异**（`references/methods.md`、`references/mathtype-pitfalls.md`、`references/pitfalls.md`、`scripts/docx_paste.py`、`scripts/docx_audit.py` 等 9 个全部一致）。

两份都在被使用，但语义不同：

- `lib/skills/` 是**随包发布的源**，`lib/index.js:50-93` 启动时把它同步到 `~/.dsh/skills/`；
- 仓库根的 `docx-precise-edit/` 是**工作区内的副本**，被 `lib/index.js:266-271` 的 `/ping` 用来探测 `docx-precise-edit/scripts/docx_audit.py` 是否存在于当前工作区（`pingRoot` 下 `access` 成功才回填 `paths.docxAudit`），同时 `client.js:54` 的 `TOOLS.docxAudit` 默认值也指向它。

风险：两者是**内容相同但无同步机制**的两份，一旦只改一份，`/ping` 下发的绝对路径与插件实际安装的技能就会分叉。这两份的 147 KB 都在 `files: ["lib/"]` 之外/之内各一份，等于同一资产入库两次。

### 2.6 KaTeX 供应商产物 vs `vendor/katex`

| 位置 | 内容 | 体积 |
|---|---|---|
| `vendor/katex/katex.min.js` | 源 | 272,537 B |
| `vendor/katex/katex.min.css` | 源（引用 `fonts/*.woff2`） | 23,827 B |
| `vendor/katex/fonts/*` | 20 个 woff2 | 259,792 B |
| `vendor/katex` 合计 | | **556,156 B（0.53 MB）** |
| `lib/client.js:32` | 同一份 `katex.min.js` 原样内联 | 272,537 B |
| `lib/client.js:38` | 同一份 CSS，但 `@font-face` 的 `src` 已换成 20 个 base64 woff2 | **367,356 B** |

结论：**同一份资产在磁盘上存在两次**。`vendor/` 是构建输入，`client.js` 是构建产物，两者共 1.15 MB；其中 367,356 − 23,827 ≈ **343.5 KB 是 base64 字体膨胀**（base64 对比原始 woff2 有 4/3 膨胀，259,792 × 4/3 ≈ 346 KB，与实测吻合）。

此外 `scripts/vendor-katex.mjs` 是**幂等的就地改写**（75-77 行直接 `writeFileSync` 目标文件），没有生成到独立文件，因此：

- `lib/client.js` 既是手写源码又是构建产物，无法用 diff 判断「谁改了什么」；
- `npm run vendor:katex` 会重新改写一个 774 KB 的手写文件（83 行脚本改 2,693 行文件），一次误跑就可能与其他改动冲突；
- `scripts/lint-dead.mjs:11-15` 和 `test/*.mjs` 都靠字符串标记（`// <<<KATEX_JS>>>`）来跳过这 625 KB，任何标记漂移都会让工具把 KaTeX 内部标识符当成「我们自己的死代码」。

### 2.7 其它冗余

| 项 | 证据 | 影响 |
|---|---|---|
| `lib/word2md/logs/` 29 个日志 / 1.09 MB | `package.json:21-27` 的 `files: ["lib/", ...]` 会整目录打包 | 发布物里带用户转换日志（可能含绝对路径与论文标题） |
| `lib/word2md/__pycache__/` 2 个 .pyc / 133,902 B | 同上 | 平台相关的二进制进包 |
| `viewer` 状态重复声明 | `client.js:1438` 与 `client.js:1440` 完全相同的 `var [viewer, setViewer] = React.useState(null)` | 前一个 `setViewer` 被后者覆盖（`var` 重复声明合法），死代码 |
| 仓库根数据目录 | `第三章.docx` 5.4 MB、`第三章.pdf` 2.2 MB、`第三章.md` 96.6 KB、`第三章_md/` 5.0 MB、`新章节图像/` 53.4 MB | 都不在 `files` 白名单内，但污染工作区；`新章节图像/图像/_高清源件/` 与 `图像/` 内有**逐字节相同的 PNG**（如 `图3-27_多场耦合关系示意图.png` 与 `图片3-27（与图3-27_多场耦合关系示意图.png 完全相同）.png`，都是 64.1 KB） |
| `lib/word2md/README.md` 与根 `README.md` 相同 | sha 相同 | 两份 2.9 KB 文档完全一致，改一处必然漏另一处 |
| `test/layout.html`、`test/viewer.html` | `layout-harness.mjs:71,101` 生成 | 生成物入库，每次跑 harness 都会产生 diff |

---

## 3. 风险点

严重度：**P0** 立即修 / **P1** 本迭代修 / **P2** 排期 / **P3** 顺手改。

### 3.1 安全

#### [P0] S1 工作区边界可被客户端 `cwd` 完全绕过

`lib/index.js:139-154`：

```
const agent = agents.get(sessionId)          // 查不到 → session undefined
...
if (typeof provided === 'string' && provided.length && isAbsolute(provided)) return resolve(provided)
```

`agents.get()` 失败（`ctx.get('agents')` 缺失、sessionId 拼错、会话未注册）时，**直接采用请求方传来的绝对路径**。`POST /read|/list|/write|/office|/word2md` 与 `GET /asset|/office-view` 全部走这一个函数，于是 `inside()` 的包含性校验失去了根 —— 根本身就是攻击者给的。

实测（只读，未写盘）：

```
POST /research-studio/read { sessionId: "no-such-session", cwd: "C:/Windows", path: "win.ini" }
→ { ok: true, value: { text: "...", size: 92 } }
GET  /research-studio/asset?sessionId=x&cwd=C:/Windows&path=win.ini
→ 200，直接返回字节
```

把 `read` 换成 `write` 就是任意文件写（`512-559`，且不校验扩展名）。`test/host.mjs:105-106` 的「无根目录的会话被拒绝」用例**恰好没有传 `cwd`**，因此给出了虚假的安全感。

成因链条：`resolveRoot` 的注释（134-138）把「客户端上报 cwd」当成**兼容兜底**，但它同时承担了**信任边界**的职责。

> **并行改动的影响（必读）**：23:42 新增的 `rejectionOf()`（231-249）+ `handle()` 顶部的闸（255-260）**不能替代**本条的修复。原因有三：<br>
> ① 它是**可选**的——`if (!connection || typeof connection.requestRejection !== 'function') return 0`（243），`connection` 服务缺席时直接放行，注释（236-237）也明说「与改造前行为一致」；<br>
> ② 它校验的是 **Host/Origin 与会话**，不校验 `cwd` 是否等于某个已注册会话的工作区。一个合法同源请求（Harness 页面自己发的、或任何在本机 `127.0.0.1:3080` 上运行的页面）照样能带 `cwd=C:/Windows`；<br>
> ③ 它不改变 `inside()` 的根来自请求体这一事实。修复必须在 `resolveRoot` 内部完成：要么删除 `provided` 分支，要么把 `provided` 与「该 sessionId 已注册的 cwd」做等值校验。

#### [P0] S2 `/asset` 无体积上限、无鉴权、SVG 同源执行

`lib/index.js:295-306`：`fsp.readFile(abs)` 不看 `stat.size`、不套 `MAX_READ_BYTES`、不流式。工作区内一个 2 GB 的 `.mkv` 或 `第三章.pdf`（2.2 MB）会被整块读入 Node 堆。`GET` 语义把攻击面扩大到：任意同源页面（含 `docs/official-map.md` 里描述的任何页面）、`<img>` 标签、以及 `office-view` 里被 sandbox 的 iframe（受限）。

`mimeOf`（167-187）给 `.svg` 定 `image/svg+xml`（178）且**无 `Content-Security-Policy` / `Content-Disposition: attachment`**。在 Harness 同源下打开 `http://127.0.0.1:3080/research-studio/asset?...&path=x.svg`，SVG 里的 `<script>` 会以文档脚本执行，进而可以 `fetch('/research-studio/write', {method:'POST', ...})` —— 配合 S1，等于本地任意文件写。`.html` 同理（182 行给 `text/html; charset=utf-8`）。

#### [P1] S3 `postMessage` 卡片桥无 origin 校验，可直写盘与自动发送

`client.js:1168-1170`：

```
window.addEventListener('message', function (event) {
  var data = event && event.data
  if (!data || typeof data !== 'object' || data.type !== 'dsh-research-studio:revision') return
```

只校验一个字符串常量。控件里既没有 `event.origin` 白名单，也没有 `event.source === window` 判断；回执（1180-1187）用 `postMessage(..., '*')`。

后果链：

- `action: 'apply-line'` → `replaceParagraph()`（1200）→ `POST /write`，**不经用户确认**，只要求「该行内容与卡片记录逐字一致」（1076-1085 有校验，但 `payload.before` 由消息提供，校验值也由攻击者给）。
- 其它 `action` → `appendAndSend()`（1220）→ 先写进输入框再 `input.submit()`（1136-1141）→ **直接替用户发出消息**，等于任意提示注入。

触发源就在工作区里：`client.js:2467` 用 `sandbox="allow-scripts allow-popups allow-downloads allow-modals"` 渲染工作区 `.html`，`2480` 用 `sandbox="allow-scripts"` 渲染 officecli 输出。两者都是独立源，无法读父页 DOM，但**能 `parent.postMessage`**，而桥不认源。也就是说：把一份带 `<script>` 的 `.html`（或一个能让 officecli 渲染出脚本的 docx）放进工作区 → 用户点开预览 → 脚本自动向对话发指令、或直接改写指定文件。

#### [P1] S4 路径包含性校验的边界

`inside()`（157-164）用字符串层面解决，实测覆盖情况：

| 攻击向量 | 结果 | 说明 |
|---|---|---|
| `../outside.md` | 拒绝 | `relative()` 得 `..\outside.md`，162 行命中 |
| `C:/Windows/win.ini` | 拒绝 | 159 行 `isAbsolute` |
| `\\server\share\x` | 拒绝 | `isAbsolute` 为真 |
| `\\?\C:\x`、`\\.\PhysicalDrive0` | 拒绝 | `isAbsolute` 为真 |
| 盘符大小写（`d:/` vs `D:/`） | 通过 | `path.win32.relative` 大小写不敏感，正确 |
| **符号链接 / 目录联接（junction）** | **逃逸** | 全程无 `realpath`/`lstat`。工作区内建一个 `link -> C:\Users\pc\.ssh`，`read path=link/id_rsa` 直接通 |
| 8.3 短名（`PROGRA~1`） | 通过 | `resolve` 后仍在根内，属误判方向安全 |

`host.mjs:15` 把测试根做了 `realpathSync(mkdtempSync(...))`，这恰恰让**符号链接用例永远不会出现**（临时目录本身已经解析过）。

#### [P1] S5 `write` 不校验目标类型

`lib/index.js:512-559` 接受任意 `path`（只要有 `content: string`）。结合 S1，可以覆盖 `lib/client.js` 自身（下次热重载即执行）、`.dsh` 配置、任何 `.py`。即使不绕过 S1，工作区内的 `.md` 与代码同处一棵树，一次误操作（AI 改稿写错路径）就能毁掉源码。`inside()` 只保证「在工作区内」，不保证「是一个文档」。

#### [P2] S6 错误信息回显绝对路径

`lib/index.js:563`：`fail(res, 500, 'internal', error.message)`。`ENOENT` 的 message 含完整绝对路径；`execFile` 失败时 `word2md` 分支（474）回 800 字符的 `stderr`，其中常见 `File "D:\boshi\..."`。属信息泄露（低危，但会给钓鱼提供路径情报）。

#### [P2] S7 `office-view` 与 `word2md` 的子进程

`execFile`（117-127、456-462）以插件进程权限运行 `officecli` / `python`，`cwd: toolDir`。`word2md` 的输出目录来自 `dirname(abs)`（453 行），即**用户可控的 docx 所在目录**，脚本会往那里写 `<stem>_md/`（`word_to_md.py` 正常行为）。没有 `--` 分隔、没有参数白名单——目前靠 `abs` 已被 `inside()` 约束，一旦 S1 被利用，`-i` 参数就指向任意路径。

### 3.2 资源清理

| 项 | 位置 | 状况 |
|---|---|---|
| `ctx.effect` 返回 | `index.js:577-580` | 返回 `server.register(...)` 的结果，是合法 disposer |
| `ctx.effect` 返回 | `index.js:582-587`、`client.js:2662-2665` | 返回空函数 `() => {}`，**不取消内部异步**（`syncBundledSkill()` 与 `syncLimits()` 都无法中止，卸载后仍会 `setState`/写盘） |
| `ctx.effect` 返回 | `client.js:2639-2658` | `try { handle = register() } catch (e) { throw e }` —— 纯转发，无意义 |
| `window.addEventListener('message')` | `client.js:1168` | **永不移除**。`bridge.installed`（1155）保证同一模块实例只装一次，但模块热重载后模块状态重置 → 新监听 + 旧监听并存，旧闭包仍持有旧 `ctx`/`bridge`，形成泄漏与「幽灵写入」 |
| `window.addEventListener('focus')` | `client.js:1622` | 正常，1627 行在 cleanup 移除 |
| `addEventListener('animationend', {once:true})` | `client.js:1248` | 正常，自清理 |
| `setInterval`（轮询） | `client.js:1935` | 正常，1953 行 `clearInterval` |
| `setTimeout`（去抖/保存/超时） | `810 / 1138 / 1467 / 1585 / 1917 / 2140` | 除 `1138`（30 ms 提交，故意不清理）外均有对应清理；`2140` 的 `saveTimer` 在 2134 清 |
| `AbortController` | `808-811`、`1599-1602`、`1922-1927` | 三处都建了；`1599` 的在 cleanup `abort()`（1628-1630），`1922` 的在 cleanup `abort()`（1954），**`808` 的 `call()` 只在 `finally` 里 `clearTimeout`，`fetch` 完成后不 `abort`（无所谓），但 15 s 一到就中止 —— 见 E1** |
| `ResizeObserver` | `1970-1972` | 正常 `disconnect` |
| **组件卸载时未 flush** | 全部 10 个 `useEffect` | **没有任何 cleanup 调用 `flushSave()`/`saveNow()`**；无 `beforeunload`、无 `visibilitychange`（已检索确认）。切会话、关页签、重载 Harness 时，`SAVE_DELAY=400 ms` 窗口内的输入会丢 |
| `.tmp-*` 残留 | `index.js:547-555` | `rename` 失败时清理；但进程被 kill 时 `.tmp-<pid>-<ts>` 会永久留在工作区（且被 `/list` 列出、被文件树显示） |
| `lastEdits` / `seenRequests` | `client.js:1156-1158` | `seenRequests` 有 50 条上限（1175），`lastEdits` **无上限**，长会话里随每次卡片改稿线性增长 |

### 3.3 错误处理

#### [P1] E1 `call()` 统一 15 s 超时 vs Host 侧 120 s / 300 s

`client.js:806-828` 的 `call(method, body)` 硬编码 `15000 ms`（810 行），无 per-call 覆盖。而 Host 侧：

| 路由 | Host 超时 | 客户端超时 | 后果 |
|---|---|---|---|
| `POST /word2md` | 300,000 ms（459） | 15,000 ms | 一篇 5 MB 论文转换通常 60–180 s → 客户端 15 s 就 `AbortError` → `flash('转换失败：...')`；**Host 的 python 继续跑完并写盘**，产物悄悄出现，用户看到的是失败 |
| `GET /office-view` | 120,000 ms（120） | 15,000 ms | 首次 officecli 渲染 3.6 s 尚可，冷启动/大文件超 15 s 即失败；且 `officeViewCache` 只在成功时写入（123），失败永不缓存 |
| `POST /office` | 无（同步） | 15,000 ms | 48 MB docx 的正则扫描可能超 15 s |

这是**必然触发的误报**，不是概率问题。注释（807）说加超时是为了「不要让 `savingRef` 永远占用」，说明它本是给 `write` 设计的，却成了全局策略。

无重试：`call()` 层没有任何 `retry`；只有 `flushSave` 的 `attempt()`（2091-2118）在 `error.code === 'conflict'` 时重试一次。

#### [P1] E2 冲突重试可能退化成「无校验覆盖」

`flushSave` → `attempt(baseHash, retriesLeft)`（2091）：

```
if (error && error.code === 'conflict' && retriesLeft > 0) {
  return readDisk().then(function (disk) {
    if (disk) { ... }
    return attempt(disk ? disk.hash : null, retriesLeft - 1)   // ← disk 为 null
  })
}
```

`readDisk()`（1488-1496）在 `value.truncated === true` 时**返回 `null`**（1492，注释写明「截断内容不是磁盘真身」）。于是重试会带着 `baseHash: null` 发出写请求，而 Host 侧：

```
const baseHash = payload && payload.baseHash
if (typeof baseHash === 'string' && currentHash !== null && baseHash !== currentHash) { 409 }
```

`typeof null === 'object'` → 条件为假 → **跳过冲突检查，直接覆盖**。触发门槛是「文件 > `LIMITS.editBytes`（12 MB）且发生了 409」，即大稿 + 双端并发编辑，正是最需要保护稿件的场景。

#### [P2] E3 `readBody` 超限的响应语义错误

`index.js:217-223`：超限时 `rejectPromise(tooLarge)` 并 `req.destroy()`，但没有提前 `res.writeHead(413)` 并 `end()`；异常冒到 `562-564` 的 catch，走 `fail(res, 500, 'internal', 'request body too large')`。而此时 socket 已被 destroy，客户端拿到的是「网络错误」而不是 413/错误码。另外**从不检查 `content-length`**，超大上传要读到 20 MB 才失败。

#### [P2] E4 `JSON.parse` 与 `r.json()` 的非对称

Host 侧 `331-338` 有 try/catch（返回 `bad-json` 400）。客户端 `call()` 的 `818` 行 `.then(r => r.json())` 没有 try —— 若中间层（反代、Harness 的 502 页）返回 HTML，`r.json()` reject，异常冒到 `refreshFromDisk`→`applyExternal` 的调用方，多数调用点有 `.catch`（如 1507、1543、1761），但 `flushSave` 的 `2119` 只 `.catch` 到 `reportSave('failed', message)`，用户看到 `Unexpected token '<'` 这类无意义文案。

#### [P2] E5 `mimeOf` / `officeToHtml` 的失败语义

`officeToHtml` 返回 `{ok:false, reason}`（63、127、171、193），Host 映射为 415（471-474），语义清楚。但 `readZip`（11-43）**静默吞掉所有损坏条目**（38-40），docx 损坏时可能返回「只有一半段落」的 `ok:true`——面板会展示一份看起来正常但缺内容的文档，比报错更危险。

### 3.4 并发

| 项 | 位置 | 状况 |
|---|---|---|
| `baseHash` 冲突 | `index.js:528-538` | 设计正确（内容哈希 + 409 回带磁盘内容 + 客户端一次重试）。缺陷在 E2（重试可降级为无校验）与 S1（`cwd` 可指定任意根） |
| `.bak` 单槽覆盖 | `index.js:539-546` | 每次保存把**当前磁盘内容**拷到 `<abs>.bak`（`copyFile`，无 `force:false`）。因此 `.bak` 只保留**上一版**，且**冲突重试路径会再写一次**：第一次 409 前的 `.bak` 是用户信赖的旧内容，重试成功后 `.bak` 变成「外部抢先写入的那一版」，用户原本想回滚的目标被覆盖。多标签/多会话同时保存时，`.bak` 与 `abs` 之间也没有原子性（`copyFile` 与 `rename` 是两次独立系统调用） |
| `.bak` 自身污染工作区 | 同上 | `.bak` 会被 `/list`（381）列出、被文件树渲染；`kindOf('x.md.bak')` → `unknown` → 走 DSH 原生预览（1658-1664）。深层问题：备份放在被监视的目录里，每次保存都会触发 `tree-watch`（1574）与 `watch`（1910）一次自触发刷新（`refreshFromDisk` 靠 `knownHashRef` 回声判断才没形成死循环，1885） |
| 写盘并发 | `index.js:512` | 无锁、无队列。同一文件两个并发写：各自 `stat`→`read`→`compare`→`copyFile .bak`→`writeFile .tmp`→`rename`，最后 `rename` 胜者决定内容，`baseHash` 检查只在**读**的时刻有效（TOCTOU）。正常单用户单标签下不会触发，多标签（`tabs` 状态 1417）同时打开同一文件就会 |
| 客户端写队列 | `client.js:2062-2131` | `savingRef` + `queuedRef` 实现「同一时刻一个在途写」，逻辑正确；`paintingRef`（2065）把分块渲染期间的保存挂起，也正确 |
| `office` 渲染并发 | `index.js:308-352` | **无并发闸**。N 个请求同时触发 N 个 `officecli` 子进程（各 120 s 超时、64 MB `maxBuffer`）；`officeViewCache` 只挡「已完成」的，挡不住 in-flight |
| `office-view` 缓存 | `index.js:108-113` | `Map` 上限 3，`cacheSet` 是 `set` 后按插入序删最旧 → **FIFO 而非 LRU**；命中的条目不会刷新序位（339 行只是 `get`），所以「常看的 A + 偶尔看的 B/C/D」会把 A 挤掉 |
| `officecliAvailable` | `index.js:96-105` | 结果永久缓存。officecli 后装、或用 `OFFICECLI_BIN` 换路径、或首次探测超时，都会让 `/office` 永久走降级路径直到重启 Harness |
| `word2md` 并发 | `index.js:430-484` | 无并发闸、无幂等。两次并发转换同一 docx 会在同一 `<stem>_md/` 里交错写图；且 `unique_output_dir`（`word_to_md.py:1521`）改名逻辑在并发下会各自算出同一个「可用名」 |
| 客户端轮询 | `client.js:1934-1936` | 只在流不可用/断开时启动，且 cleanup 清理。设计合理；但 `POLL_MS=2000` 且每次 `refreshFromDisk` 整篇 `read`（1489，带 `maxBytes = editBytes`），12 MB 稿每 2 s 传一次 |

### 3.5 性能

| 项 | 数据 | 分析 |
|---|---|---|
| 单文件首屏 | `client.js` 774,242 B（756.1 KB），其中 639,893 B（82.6%）是 KaTeX | 该文件通过 `window.__ModuleLoader__` 加载，**解析即执行**：整份 KaTeX（272 KB minified）+ 20 个 base64 字体（343 KB 字符串字面量）在**首屏**就要被 JS 引擎解析。base64 字符串本身还要额外 1 次解码 + `document.head.appendChild` 注入（231-236），这一步发生在 `ensureStyle` effect，即**首屏渲染之后立即阻塞主线程** |
| KaTeX 全量内联的必要性 | 只有 `renderMath`（255）用得到；公式缓存 `mathCache` 上限 1200（277） | 纯文本书稿（无 `$`）也付出全部代价。文档面板很可能永远不渲染公式，却仍下载/解析 625 KB |
| 分块渲染 | `PAINT_CHUNK=180`（86）、`paint` effect 1987-2023 | 设计正确（>360 块才分块，`requestAnimationFrame` 逐帧追加）。这是当前唯一的首屏保护 |
| 公式缓存 | `renderMath` 254-280 | 键含 displayMode/forceDisplayStyle + 源串，命中即返回。缓存**满 1200 才整体 `clear()`**（277），不是 LRU → 清空后下一次全量重算 |
| Office 渲染 3.6 s | `index.js:107-108` 注释、`officeViewCache` | 首次 3.6 s、后续 <1 s 的策略合理，但被三件事抵消：FIFO 3 槽（易被挤掉）、客户端 15 s 超时（E1）、失败不缓存（123 只在 `!error` 时 `cacheSet`） |
| `officeToHtml` 大文件 | `MAX_OFFICE=48 MB`（36） | 主线程同步正则扫 48 MB XML：`docxToHtml` 的 `blockRe`（68）是 `<w:(p|tbl)\b[\s\S]*?<\/w:\1>`，回溯风险不高但常数极大；48 MB 文本常驻内存 + `blocks` 数组，一次预览可能吃掉数百 MB |
| `/asset` 大文件 | `index.js:302` `readFile` | 见 S2：无上限，直接进堆 |
| 测试/脚本启动 | `test/*.mjs` 与 `bench` 都 `runInContext(774 KB)` | 每次跑测试都要在 vm 里编译 756 KB 源码；`lint-dead.mjs` 先做 15 行字符串切片再跑约 15 个全局正则（`new RegExp` 逐个函数），随函数数线性 |
| `collect()` 全量回写 | `client.js:2034-2055` | 已有优化：只有 `dirtyMap` 标记过的块才 `innerText`，其余用 `block.md`。设计正确 |
| `toRel` 前缀比较 | `client.js:1393-1400` | 字符串 `indexOf(base + '/') === 0`，未做大小写归一。Windows 下 `cwd='D:/ws'` 而 `openPath='d:/WS/x.md'` 时相对化失败 → 返回绝对路径 → Host `inside()` 因 `isAbsolute` 拒绝 → 打开文件 403。属边缘但真实 |

### 3.6 可测性

| 项 | 状况 |
|---|---|
| `exports.__test` 暴露面 | `client.js:2691`，17 个符号，含 `TOOLS`（**可变对象**）与 `insertDraftText`/`replaceParagraph` 这类有副作用的函数。没有 `__testVersion`/稳定性声明，重构时改名即破坏测试，但测试不会给出「契约变更」的信号 |
| 测试直接改内部状态 | `smoke.mjs:258-264` 把 `t.TOOLS.word2md` 改成 `E:/other/ws/...` 再 `Object.assign` 还原。这是对模块全局单例的写入，若断言中间抛错（`assert` 会 throw），`TOOLS` 就永久脏了，后续用例全歪 |
| 无 DOM 环境 | 4 个测试都用 `document: undefined` 的 sandbox（`smoke.mjs:11`），因此 **`sanitizeHtml` 之后所有涉及 DOM 的路径（`collect`/`serializeBlock` 的真 DOM 分支/`applyExternal` 的块替换/光标恢复）都只能用假对象**，`serializeBlock` 靠 `{innerText, querySelector}` 桩（114-118） |
| `runInContext` 假 React | 假 `useState` 返回 `[v, ()=>{}]`（33-38），`setState` 是空操作 → **任何依赖「setState 后重渲染」的行为都无法测**（保存状态机、dirty 标志、tabs） |
| 无覆盖率 | 无 `c8`/`vitest`/`tap`；`package.json:64` 的 `test` 只有 `node test/smoke.mjs && node test/host.mjs`；`:70` 的 `verify` 把 `audit` 串进来了，但见下条 |
| `audit.mjs` 永不失败 | 101 行只有 `console.log('合计问题条目: ' + totalIssues)`，**没有 `process.exit(totalIssues ? 1 : 0)`**。v0.2.0 虽把它串进了 `npm run verify`（`package.json:70`），但因退出码恒为 0，`verify` 在任何渲染回归下仍然通过 |

---

## 4. 可执行的重构序列（低风险 → 高风险）

约定：每条给出「改什么 / 拆成什么 / 收益 / 验证命令」。**每一步都应单独可回滚**（一次 commit 一件事），验证命令只用只读或有明确副作用的脚本。

### R1（低）删掉根目录 3 字节的 `thesis_postprocess.py`

- **改**：删除 `D:\boshi\research-studio\thesis_postprocess.py`（EF BB BF，无内容）。
- **为什么先做**：它会让 `word_to_md_thesis/` 的 import 静默命中空模块（§2.2），是「同名的错误版本」，风险高于收益为零。
- **收益**：消除一套工具链的启动即失败；减少一个「名字对但内容空」的陷阱文件。
- **验证**：`node -e "const b=require('fs').readFileSync('word_to_md_thesis/word_to_md.py');console.log('import 目标仍在')"`；再人工确认 `python lib/word2md/word_to_md.py --help`（不写盘）可正常打印帮助。
- **注意**：不要顺手删 `word_to_md_thesis/` 里的 `.bat`/辅助脚本，先把它们与 `lib/word2md/` 的差异列清（R3）。

### R2（低）把生成物与历史残留移出仓库

- **改**：
  - `test/*.png`（43 个 / 1.98 MB，0 引用）→ 删除或移到仓库外 `_attic/shots/`；
  - `lib/word2md/logs/`（29 个 / 1.09 MB）、`lib/word2md/__pycache__/`（2 个 / 133 KB）→ 删除，并在 `.gitignore` 加 `lib/word2md/logs/`、`__pycache__/`、`*.pyc`；
  - `test/layout.html`、`test/viewer.html` → `.gitignore`（`layout-harness.mjs:71,101` 每次重写）；
  - `package.json:21-27` 的 `files` 从 `["lib/"]`（v0.2.0 已扩到 `lib/ locale/*.json icon.svg cordis.patch.yml README.md`）收窄为 `["lib/*.js", "lib/types/", "lib/word2md/*.py", "lib/word2md/*.lua", "lib/word2md/README.md", "lib/word2md/requirements.txt", "lib/skills/", "locale/*.json", "icon.svg", "cordis.patch.yml", "README.md"]`。
- **收益**：发布物不含用户转换日志；`npm test` 不再被 43 个过期截图干扰；避免 `.pyc` 的平台相关二进制进包。
- **验证**：`npm pack --dry-run`（只列表，不写 tar）确认 `logs/`、`__pycache__`、`*.png` 不在清单里。
- **注意**：不要删 `_archive/`（92.3 MB）——那条走 R3 的独立动作，且需先确认 `smoke_out*/第三章_md/images/` 是否是唯一基线（§2.3）。

### R3（低-中）Python 工具链单一来源

- **改**：以 `lib/word2md/` 为唯一权威（lib 是严格超集，§2.1）。做法：把根 `word_to_md_thesis/` 中**仅根目录有**的 17 个辅助文件搬到 `lib/word2md/tools/`（或反过来：在根目录只留一个 `README.md` 指向 `lib/word2md/`，并把 17 个辅助脚本一起搬入），然后删除根的 `word_to_md.py`、`thesis_postprocess.py`、`optimize_md.py`、`tables_to_html.lua`、`requirements.txt`、`README.md` 六件重复。
- **`_archive/`（92.3 MB）单独处理**：移到仓库外（`_attic/word_to_md_thesis_archive/`），因为 0 引用（§2.3 已检索）。
- **收益**：全仓从 163.9 MB 降到约 68 MB；两套工具链不会再分叉；`git status` 可读。
- **验证**：`Get-FileHash` 对 6 个文件做前后比对（应只剩一份）；`node scripts/lint-dead.mjs` 不受影响；`python lib/word2md/optimize_md.py lib/word2md/README.md` 走一遍空转（会写 `<stem>_优化.md`，**只在临时目录里跑**）。

### R4（低）`client.js` 三处机械修正（不改结构，先止血）

只改 4 行，不影响任何对外契约：

1. **`rendered` 未声明**（`client.js:276/278/279`）：`if (rendered === null)` 引用了从未声明的标识符。KaTeX 缺失或 `renderToString` 抛错的路径会 **ReferenceError**（非严格模式下读未声明变量即抛），随后 `mathCache.set(cacheKey, rendered)` 与 `return rendered` 也依赖它。修法：在 258 行后加 `var rendered = null`，并把 276 行改成 `if (rendered === null) rendered = '<span class="rs-tex">' + renderTex(source) + '</span>'`（当前它是**唯一**的回退分支，注释「缺失时自动回退到内置排版器」（26 行）目前是假的）。
2. **`cwd` 先用后声明**（`client.js:1375`、`1377` 早于 `1381` 的 `var cwd = ''`）：`var` 提升使 `rsRuntime.cwd = undefined`、`pingCwd = undefined` **每次渲染都成立**。后果：`RowAccessory` 的「转 MD」（1341）把 `undefined` 传给 `buildConvertPrompt` → `relTo` 退化成绝对路径（1277）；`syncLimits()` 永远拿不到客户端 cwd。修法：把 1371-1377 的赋值移到 `cwd` 计算之后（1391 行后）。
3. **`viewer` 重复 useState**（1438 与 1440 完全相同）：删掉 1438。
4. **`audit.mjs` 无退出码**（`test/audit.mjs:101` 后）：加 `process.exitCode = totalIssues ? 1 : 0`，并在 `package.json` 增加 `"audit:ci": "node test/audit.mjs && ..."`。

- **收益**：修掉三个「静默错误」（一个回退路径、两个变量时序）+ 让审计脚本能真正当门禁。
- **验证**：`npm test`（`smoke`+`host`，两者都不写工作区；`host.mjs:15` 只写系统临时目录）；`npm run audit 第三章.md` 观察退出码。

### R5（中）把 CSS 从 `client.js` 抽出，改为标记注入

- **改**：`client.js:93-227` 的 `CSS` 数组（135 行）→ 新建 `lib/client/style.css`；`scripts/vendor-katex.mjs` 扩展为「把 `style.css` 与 KaTeX 区一起注入 `client.js`」，或直接把 `CSS` 也放进 `<<<KATEX_CSS>>>` 同款标记区（`// <<<STYLE>>> ... // <<<END_STYLE>>>`）。
- **收益**：`client.js` 立刻少 135 行；`scripts/layout-harness.mjs:14-22` 与 `scripts/lint-dead.mjs:36-38` 不必再用正则从 JS 里剥 CSS（两者都在靠 `var CSS = [` 的**字符串形状**工作，改动 CSS 结构就会静默失效）。
- **验证**：`node scripts/layout-harness.mjs`（会写 `test/layout.html`，用它自己的产物目视）+ `npm test`。
- **风险**：`lint-dead.mjs` 的 CSS 类使用率统计依赖 `className: '...'` 的正则（44-49），抽文件后要同步改脚本，否则「未引用 CSS 类」全变误报。

### R6（中）抽出 Markdown 引擎为独立模块

- **改**：新建 `lib/client/markdown.js`，迁入 `esc`(318)、TeX 表与 `readTexArg`/`renderTex`(322-420)、`inlineImgTag`(421)、HTML 白名单与 `filterStyle`/`sanitizeHtml`(433-494)、`inline`(495)、`isFence`/`parseBlocks`(529-696)、`joinSoftBreaks`(697)、`renderBlock`/`renderTable`(710-754)、`serializeBlock`(760)、`linesOf`(786)。`client.js` 侧改为 `var md = require('./markdown.js')` 同级引用（或模块内 `Object.assign`）。
- **收益**：
  - `test/smoke.mjs`、`test/audit.mjs`、`test/preview.mjs`、`scripts/bench-render.mjs` 从「`runInContext(756 KB)` + 假 React」变成 `import { parseBlocks } from '../lib/client/markdown.js'` —— 测试启动从秒级降到毫秒级，且不再需要维护假 React（4 个文件里各一份，`smoke.mjs:33-38`、`audit.mjs:29`、`preview.mjs:20`、`bench-render.mjs:24`）；
  - `exports.__test` 从 17 个符号缩到 5-6 个（剩下的都是桥/工具函数），暴露面显著收窄（§3.6）。
- **拆分边界**：`markdown.js` **不要**依赖 `document`（当前 `sanitizeHtml` 只做字符串处理，`renderBlock` 返回 HTML 字符串，满足）。这是这一步能低风险的关键。
- **验证**：`npm test` 全绿；`npm run audit 第三章.md` 的问题条目数与拆分前**逐条相同**（这是最有力的等价性证据）；`node scripts/bench-render.mjs` 的解析/首绘耗时不变。

### R7（中）抽出数据通道与路径工具

- **改**：新建 `lib/client/api.js`，迁入 `apiUrl`(802)、`call`(806-828)、`kindOf`(831)、`hasExt`(844)、`entryKind`(850)、`joinRel`(857)、`baseName`(862)、`dirRel`(866)、`relTo`(1274)。顺手修 E1：`call(method, body, opts)` 增加第三参 `{timeoutMs}`，`word2md` 传 320000、`office` 传 140000，其余保持 15000。
- **收益**：756 KB 文件再减约 60 行；E1 的「必然误报」在这一步一并修掉（这是**最低成本修 P1** 的位置）；`api.js` 可被独立单测（注入假 `fetch`）。
- **验证**：`npm test`；`node test/host.mjs`；手工确认 `call('ping')` 仍带 15 s 超时（`grep timeoutMs`）。

### R8（中）抽出卡片桥

- **改**：新建 `lib/client/bridge.js`，迁入 `foldOffset`(875)、`appendOffsetOf`(889)、`mentionFor`(915)、`insertDraftText`(932)、`referenceInChat`(966)、`insertQuoteToComposer`(971)、`replaceParagraph`(1050)、`appendAndSend`(1121)、`bridge/seenRequests/lastEdits`(1155-1158)、`installRevisionBridge`(1164-1223)。
- **顺带修两处**：
  - S3：在 `1169` 前加 `if (!isTrustedOrigin(event.origin)) return`（白名单 = `location.origin` + 已知 Harness origin），回执 `'*'` 改成具体 origin；
  - 资源：`installRevisionBridge` 返回 disposer，`apply()` 的 `ctx.effect` 中注册（现在 `1168` 的监听**永不移除**）。
- **收益**：`makeStudio` 从 1,257 行降到约 1,100 行；S3（最容易被忽视的安全洞）在这里修掉；`replaceParagraph` 可脱离 React 单测。
- **验证**：`npm test`（`smoke.mjs:124-289` 的桥用例全部走 `__test`，拆分后应保持通过）；新增一条「非白名单 origin 的消息被忽略」的用例。

### R9（中-高）把 `makeStudio` 拆成 hooks

- **改**：新建 `lib/client/studio/`：
  - `useTree.js` ← `listDir`(1510)、`loadDir`(1520)、`pair-docx` effect(1555)、`tree-watch` effect(1574)、`toggleDir`(1640)、`loadRoot` effect(1634)；
  - `useDoc.js` ← `openEntry`(1652)、`openViewer`(1671)、`reopenCurrent`(1732)、`openFile`(1739)、`reloadOpenFile`(1767)、`convertCurrentDocx`(1717)、`refreshFromDisk`(1882)、`applyExternal`(1789)、`captureCaret`/`restoreCaret`(1841/1855)；
  - `useSave.js` ← `collect`(2034)、`flushSave`(2062)、`attempt`(2091)、`saveNow`(2133)、`scheduleSave`(2138)、`markDirtyBlock`(1473)、`setDirtyBoth`(1470)（顺手修 E2：`disk` 为 `null` 时**不重试**，改为 `reportSave('failed', '文件过大，无法判定版本')`；再顺手在 `useSave` 的 cleanup 里 `flushSave()`，修「卸载丢字」）；
  - `usePaint.js` ← `paint` effect(1987)、`mathCache` 的命中统计（可选）。
- **收益**：`makeStudio` 从 1,257 行降到 ~350 行；四个关注点各自可测（尤其 `useSave` 是风险最集中处）；卸载丢字与 E2 在同一处修掉。
- **风险**：**这是风险最高的一步**。闭包交叉引用极多（如 `openFile` 调 `saveNow` 调 `collect` 读 `artRef`；`applyExternal` 读 `blocksRef` 且 `paint` 也写 `blocksRef`；`scheduleSave` 与 `paintingRef`/`pendingSaveRef` 三方耦合）。做法建议：**先用 R5-R8 把非 React 部分全部抽走**（此时 `makeStudio` 里只剩 hooks 与 JSX），再一次性按 ref 依赖图切四个 hook，**每个 hook 只接收它需要的 ref 与 setter**，不要传整个 state 对象。
- **验证**：`npm test` + `npm run audit` 结果与 R6 后逐条一致 + `npm run harness`（写 `test/layout.html`，目视几何不变）。**没有浏览器 E2E 的情况下，R9 之后必须手工跑一遍**：打开文件 → 改字 → 400 ms 后保存 → 外部改同一文件 → 看是否弹「已同步外部修改」→ 关页签重开 → 撤销。

### R10（高）KaTeX 外置（体积问题的根）

- **改**：`client.js:26-39` 的两个标记区（639,893 B）改为**运行时加载器**：
  - Host 新增 `GET /research-studio/katex/:file`（白名单 `katex.min.js`、`katex.min.css`、`fonts/*.woff2`），直接从 `vendor/katex/` 流式返回并带长缓存头；
  - `client.js` 里 `var katex = null`，`ensureStyle()` 改为 `import('.../katex.min.js')` 或注入 `<link rel=stylesheet>` + `<script>` 后 `await`；
  - `renderMath` 在 `katex` 就绪前走 `renderTex` 回退（这正好依赖 R4 修好的 `rendered` 变量）。
- **收益**：`client.js` 从 774 KB 降到约 **134 KB**（−82.6%）；首屏不再解析 625 KB；字体改由浏览器按需请求（`unicode-range` 或只有用到才下载），20 个 woff2 从「一次性 343 KB base64」变成「按需 0 字节起」。这是唯一能让「拆分 756 KB 单文件」有意义的前置条件。
- **风险 / 权衡**：**离线可用性**。当前设计的一个隐含优势是「KaTeX 永远在、不依赖网络」——如果 Harness 在离线环境跑，外置会引入失败模式。折中方案：保留内联但只在**首次渲染数学块时**才 `eval`（把 KaTeX 源码放进取回的字符串里懒解析），可实现 −600 ms 首屏且零网络依赖。**建议先用 `bench-render.mjs` 量出「有无公式的稿子」的首绘差，再决定外置还是懒解析。**
- **验证**：`node scripts/bench-render.mjs`（对比拆分前后的解析/首绘数字）；`npm test` 中 `smoke.mjs:327/331` 的 `katex` 断言需改为「等待加载后再断言」；`node scripts/vendor-katex.mjs` 必须仍然幂等。

### R11（高）Host 路由按安全边界重写

- **改**：`lib/index.js` 单文件 589 行拆为：
  - `lib/host/root.js`：`resolveRoot()` **只信任** `agents`+`workingDirectory`，删除 `provided` 兜底（或仅在 `provided` 解析后**必须**等于某已注册会话的 cwd 才采用）；`inside()` 增加 `await fsp.realpath()` 后再 `relative()`（修 S4 的符号链接）；
  - `lib/host/routes/{ping,asset,list,read,write,office,word2md}.js`，每个导出一个 `handle(ctx, req, res, abs, payload)`；
  - `lib/host/guard.js`：统一 `requireRoot → requireInside → requireMethod`，并对 `write` 加扩展名白名单（`.md/.markdown/.txt/.json/...`，或至少禁止 `lib/**`、`*.js`）+ 每工作区一个写序列（修多标签写竞争）；
  - `/asset` 加 `stat.size` 上限（复用 `MAX_READ_BYTES`）与 `Content-Disposition`；`.svg`/`.html` 改为 `text/plain` 或加 `Content-Security-Policy: sandbox`；
  - `/office-view` 加并发信号量（上限 2）+ LRU 缓存（3 条，命中时 `delete` 再 `set`）+ `officecliAvailable` 加 60 s 负缓存过期。
- **收益**：修 S1（P0）、S2（P0）、S4、S5、E3、并发闸、缓存策略，一个动作清掉 7 条风险。
- **验证**：`node test/host.mjs`（**必须新增 S1 的回归用例**：`{sessionId:'unknown', cwd:'C:/Windows'}` 应 403 而不是 200）；`npm test`；加一条 symlink 用例（在临时根里 `mklink /D` 到外部目录，断言 403）。

### R12（高，可选）迁移到官方 Remote/API Gateway

`README.md:89` 已列为待办。收益是彻底摆脱自建 HTTP + 自建路径校验（S1/S4/S5 的根因是「自己解析路径」），代价是 `workspaceFiles` 当前只读，需要平台侧先提供写能力。**在所有上面的安全修复完成前，不建议动**——迁移会把风险从「我们自己的 bug」变成「我们不再控制的边界」，而当前的 bug 是有明确回归用例的。

---

## 5. 测试覆盖缺口

### 5.1 现有覆盖（逐条对账）

| 被覆盖的 | 位置 | 断言强度 |
|---|---|---|
| 模块 id / `apply` / `inject` 声明 | `smoke.mjs:30-45` | 强（精确等值） |
| tab 注册契约（id/kind/无 patterns/guide 三项） | `smoke.mjs:47-71` | 强 |
| `parseBlocks` 7 种块类型 + 数量 | `smoke.mjs:98-104` | 强 |
| `renderBlock` 的 `data-blk` 下标 | `smoke.mjs:107` | 强 |
| 原始 HTML 转义 / 事件属性 / `javascript:` / `<script>` | `smoke.mjs:108-109`、`359-363` | 强（4 条独立断言） |
| `inline` 的 `**`/`` ` ``/`[]()`/`<sup>`/`<img src>` | `smoke.mjs:111-112`、`339-345` | 强 |
| `serializeBlock` 的标题/段落/代码块/未编辑块 | `smoke.mjs:115-118` | 强 |
| `linesOf` 行号映射与重复内容拒绝 | `smoke.mjs:120-122` | 强 |
| 引用三通道（native quote / chip / 纯文本） | `smoke.mjs:124-163` | 强 |
| `foldOffset` chip 折算 | `smoke.mjs:165-166` | 中（2 例） |
| `kindOf` 7 种分派 + 带路径 + 空串 | `smoke.mjs:168-182` | 强 |
| `mentionFor` 5 种形态（含引号不可表达） | `smoke.mjs:185-189` | 强 |
| `referenceInChat` 6 种拒绝路径 | `smoke.mjs:216-240` | 强 |
| `buildConvertPrompt` / `buildSyncPrompt` 文案与相对路径 | `smoke.mjs:243-273` | 强（但断言的是**提示词文案**，不是行为） |
| 首屏渲染出 `rs-root`/「文件」/刷新按钮/onClick | `smoke.mjs:312-320` | 中（1 次浅渲染） |
| 公式块/`renderTex` 回退/表格/`<sup>`/`<img>` | `smoke.mjs:323-349` | 中（`smoke.mjs:327` 只断言输出含字符串 `katex`） |
| Host 注册/前缀 | `host.mjs:31-32` | 强 |
| `read`/`hash`/`write`/`.bak` 存在/409/409 回带内容/重试 | `host.mjs:66-95` | 强 |
| `../` 与绝对路径越界 | `host.mjs:97-100` | 强（但仅这两条向量） |

### 5.2 缺口（按「修了能挡住哪条风险」排序）

| # | 缺口 | 现状 | 建议用例 | 挡住 |
|---|---|---|---|---|
| 1 | **Host 路由的 `cwd` 兜底** | `host.mjs:105` 只测「无根 + 无 cwd」，**没有测「无根 + 有 cwd」**。实测该组合返回 200（§3.1 S1） | `invoke('POST','/read',{sessionId:'unknown',cwd:'C:/Windows',path:'win.ini'})` 断言 403 | S1（P0） |
| 2 | **符号链接逃逸** | 完全没有。`host.mjs:15` 用 `realpathSync` 创建根，天然回避了该场景 | 在临时根内 `mklink /D link <外部目录>`，`read path=link/secret.txt` 断言 403 | S4 |
| 3 | **`/asset` 与 `/office-view` 零覆盖** | 两个 `GET` 路由在 108 行测试里一次都没被调用 | `/asset` 的 MIME、越界 403、超大文件 413、`.svg` 的 content-type 与安全头 | S2（P0） |
| 4 | **`.bak` 回滚语义** | `host.mjs:81` 只断言「备份文件存在且等于旧内容」，**没有一次真正的回滚**，也没测「第二次保存把 `.bak` 覆盖成什么」 | 写→写→断言 `.bak` 等于第一版而不是第二版（当前实现会等于第一版，因为第二次写时磁盘是第一版）；再测冲突重试后 `.bak` 的内容 | E2 / `.bak` 单槽 |
| 5 | **Host 连续写盘的并发** | `host.mjs` 全部 `await` 串行，没有 `Promise.all` | 两个 `invoke('write')` 用同一 `baseHash` 并发 → 断言恰好一个 200、一个 409、且磁盘内容属于胜者 | 写竞争 / TOCTOU |
| 6 | **`word2md` 失败路径** | 0 覆盖（连成功路径都没有） | `RS_WORD2MD_DIR` 指向不存在目录 → 断言 501；`path` 指向 `.md` → 断言 400；伪造 python（`RS_PYTHON=nonexistent`）→ 断言 502 且 `error.message` 含 stderr 尾部；断言产物目录被创建 | E1/E5、S7 |
| 7 | **KaTeX 缺省时的回退** | `smoke.mjs:327/331` 在 KaTeX **存在**时断言；`276` 行的回退分支**无任何用例**（且该分支本身是坏的，`rendered` 未声明） | 用 `vm` 跑一份把第 26-39 行标记区替换成 `var katex = null` 的 client.js，断言 `renderMath('x')` 返回 `<span class="rs-tex">` 而不是抛异常 | R4 的 `rendered` / 回退契约 |
| 8 | **`call()` 的超时与中止** | 0 覆盖。`smoke.mjs:13` 的 `fetch` 直接 reject，永远走不到 15 s 分支 | 假 `fetch` 返回永挂的 Promise + 假 `setTimeout` 立即触发 → 断言 `AbortError` 冒到调用方、`savingRef` 被复位 | E1 |
| 9 | **`flushSave` 的三条分支** | 0 覆盖：`paintingRef` 挂起（2065）、`queuedRef` 合并（2066/2125）、409 重试（2108） | 三条独立用例，断言 `reportSave` 的状态序列与最终 `baseHashRef` | E2、写队列 |
| 10 | **`ooxml.js` 零覆盖** | 194 行一个测试都没有；`readZip` 的坏条目静默吞（38-40）也没测 | 用 `test/第三章.docx`（5.4 MB 已在仓库）做 `docxToHtml` 的段落数/表格数断言；再造一个截断 zip 断言 `ok:false` 或「条目缺失但不抛」 | E5 |
| 11 | **`applyExternal` 的块级补丁与光标** | 0 覆盖。需要真 DOM 或 `jsdom` | 块数不变/块数变化两条路径；`captureCaret`→替换→`restoreCaret` 的 index 一致性 | R9 的前置保险 |
| 12 | **组件卸载时丢字** | 0 覆盖（且当前实现确实丢，见 §3.2） | 假 React 记录 effect 的 cleanup，断言卸载时调用了 `flushSave`（R9 修完后） | 资源清理 |
| 13 | **`audit.mjs` 不能当门禁** | 无 `process.exit`，虽已串进 `npm run verify`（`package.json:70`）但恒退出 0 | 加 `process.exitCode`，并把「问题条目 = 0」写成硬断言（对 `第三章.md` 当前基线做快照） | 回归保护 |
| 14 | **`office`/`office-view` 的缓存与并发** | 0 覆盖 | 同一文件两次 `/office-view` 断言第 2 次未 spawn（可用假 `OFFICECLI_BIN` 计数）；4 个不同文件后断言第 1 个被淘汰（暴露 FIFO 语义） | 缓存策略 |
| 15 | **`listen-dead` / `harness` 的字符串耦合** | `lint-dead.mjs:11-15`、`layout-harness.mjs:14` 都靠 `// <<<KATEX_JS>>>` 与 `var CSS = [` 的字面形状工作，**没有任何测试保护这些标记** | 在 `vendor-katex.mjs` 末尾加自检：替换前后 `source` 长度差 = 预期、两次运行结果字节相同（幂等断言） | R5/R10 的安全网 |

### 5.3 测试基础设施缺口

1. **无 CI / 无覆盖率**：`package.json` 只有 7 条 node 脚本（`test`/`verify`/`audit`/`preview`/`lint:dead`/`harness`/`vendor:katex`）；没有 `.github/`、没有 `c8`。改动 `client.js` 后没有任何自动门禁，全靠人记得跑 `npm run audit`。
2. **4 份重复的 vm 加载器**：`smoke.mjs:6-23`、`audit.mjs:10-33`、`preview.mjs:5-22`、`bench-render.mjs:10-25` 各写一份 sandbox（字段略有差异，如 `smoke` 的 `window` 有 `addEventListener`、`preview` 没有）。任何一处 sandbox 字段变更都要改 4 遍；R6 抽出 `markdown.js` 后这 4 份**可以合成 1 份**（`test/helpers/load.mjs`）。
3. **假 React 使 setState 无效**：`smoke.mjs:33-38` 的 `useState: (v) => [v, () => {}]`，导致「保存状态机」「dirty 传播」「tabs 切换」这些**最该测的状态逻辑完全无法测**。R9 抽出 `useSave` 后应改为可断言的状态容器（例如 hook 返回 `{state, actions}` 而非直接调 `setState`）。
4. **无浏览器 E2E**：`test/*.png`（43 个）证明曾经是靠截图人工验收的（§2.4），现在这些截图既不被引用也已过期。若要做 R9/R10，至少需要一个 `playwright` 冒烟：打开页签 → 打开 `.md` → 改一个字 → 等 400 ms → reload → 断言内容持久化。

---

## 附录 A：审计过程中用到的关键证据

| 结论 | 证据 |
|---|---|
| `client.js` 2693 行（非 2565） | `LF` 计数 2692 + 末行无换行；`Get-Content` 因超长行（32/38）截断为 2565 条，须用 `[System.IO.File]::ReadAllLines` 读取 |
| 第 32 行 272,537 B、第 38 行 367,356 B | 逐行长度统计 |
| KaTeX 占 82.6% | (272,537 + 367,356) / 774,242 = 82.63% |
| `vendor/katex` 0.53 MB | js 272,537 + css 23,827 + fonts 20 个 259,792 = 556,156 B |
| `resolveRoot` 可被 `cwd` 绕过 | 内存桩调用 `POST /read {sessionId:'no-such-session', cwd:'C:/Windows', path:'win.ini'}` → `ok:true, size:92`；`GET /asset?cwd=C:/Windows&path=win.ini` → 200。**注意**：该取证在 23:42 新增 `rejectionOf()` 之前完成；新增的闸在 `connection` 服务缺席时返回 0（直接放行），在服务存在时也只校验 Host/Origin，不校验 `cwd`，故结论不变 |
| `rendered` 未声明 | 全文检索 `\brendered\b` 仅命中 276/278/279 三处，无任何声明 |
| `cwd` 先用后声明 | 1375/1377 早于 1381 的 `var cwd = ''`，`var` 提升 → 每次渲染均为 `undefined` |
| `viewer` 重复声明 | 1438 与 1440 文本完全相同 |
| 根 `thesis_postprocess.py` 为空 | 字节 `EF BB BF`，长度 3 |
| `_archive` 0 引用 | 全仓非 `_archive` 的 6 类文本文件检索 `_archive` → 0 命中 |
| 43 个测试 PNG 0 引用 | `test/*.mjs`、`scripts/*.mjs` 中 `.png` 命中全为测试数据字符串 |
| 两份 `docx-precise-edit` 完全相同 | 9 文件逐个 sha256 比对，差异条目 = 0，双方均为 147,762 B |
| `lib/word2md` 更新 | mtime 2026-11-06 21:28 vs 2026-09-17 12:26；`def` 差集显示 lib 是严格超集（+5 函数 / +3 函数） |
| 无 `beforeunload` / 无 `realpath` / 无 `lstat` | 全仓检索 0 命中（`host.mjs:15` 的 `realpathSync` 只用于测试自身的临时根） |

## 附录 B：本次审计未做的事

- 未运行 `npm test`（`test/host.mjs` 会写系统临时目录）、`npm run harness`（写 `test/layout.html`、`test/viewer.html`）、`npm run vendor:katex`（改写 `lib/client.js`）。
- 未调用 `officecli`、未实际执行 `word_to_md.py`（会写 `<stem>_md/` 与 `logs/`）。
- 未对 `第三章.docx`（5.4 MB）做真实转换，`ooxml.js` 的渲染保真度未实测。
- 未做浏览器端 E2E（无 playwright 环境），`makeStudio` 的 40+ 闭包行为靠静态阅读 + `smoke.mjs` 已有的浅渲染断言交叉验证。
- 唯一对系统的写操作：`lib/index.js` 的 `apply()` 会触发 `syncBundledSkill()` 往 `~/.dsh/skills/docx-precise-edit` 同步（插件自身启动行为，内容与 `lib/skills/` 一致，已有指纹标记，未改动工作区任何文件）。