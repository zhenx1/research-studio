# 交接文档 · dsh-research-studio

> 写于 2026-11-11。读完本文应能独立接手：知道它是什么、代码在哪、怎么改、怎么验、哪些坑踩过。

## 一、这是什么

DSH（DeepSeek Harness）的 Web 插件，给中文学位论文写作提供一套"写作台"：在右侧栏里浏览工作区文件、按块编辑 Markdown、选中一段精确引用到对话、让 agent 只改那一段。附带两个随包技能。

| 项 | 值 |
|---|---|
| 包名 | `dsh-research-studio` |
| 版本 | 0.2.0 |
| 仓库 | https://github.com/zhenx1/research-studio（私有） |
| 当前安装形态 | **链接安装**：profile 里 `link:D:/boshi/research-studio`（Junction） |
| 开发机 | Windows，Node 24，Python 用 `C:/Python314/python.exe` |

## 二、五分钟上手

```bash
cd D:/boshi/research-studio
npm run verify            # 构建 + 全部测试，必须全绿
```

改完客户端代码 → `node scripts/build-client.mjs` → 刷新页面即可（HMR 也会自动推）。
改完 Host（`lib/index.js`）→ 需要重装或重启 DSH：

```
plugin_manager remove_bundle("dsh-research-studio")
plugin_manager install_bundle("D:\\boshi\\research-studio")
```

**改 `package.json` 的任何 manifest 字段必须重装**，热重载不覆盖 manifest。

## 三、代码地图

### Host 半部（Node 侧）

| 文件 | 行数 | 职责 |
|---|---|---|
| `lib/index.js` | 1223 | 插件入口：`Config`、路由注册、技能注册、提示词段落 |
| `lib/ooxml.js` | 225 | 自研的 docx/xlsx 解包→HTML（officecli 不可用时的兜底），含 `sanitizeHtml()` |
| `lib/word2md/` | — | Word→Markdown 的 Python 工具链（`word_to_md.py` 等） |
| `lib/skills/thesis-writing/` | — | 随包技能：中文学位论文写作规范 + 引用改稿协议 + `check_style.py` |
| `lib/skills/docx-precise-edit/` | — | 随包技能：docx 精确改字 + MathType 公式通路 |

路由（`PREFIX = '/research-studio'`）：

| 路径 | 方法 | 用途 |
|---|---|---|
| `/ping` | GET | 就绪状态、生效配置、工具链绝对路径、Loader 条目 id |
| `/asset` | GET | 图片/PDF/HTML 字节 |
| `/office-view` | GET | officecli 整页渲染（沙箱 iframe 加载） |
| `/list` `/read` `/write` `/office` | POST | 目录、读文件、写文件、Office 转换 |
| `/vendor/*` | prefix | KaTeX 静态资源（白名单） |

写文件走 **版本校验 + 串行队列**：`Map<abs, Promise>` 保证同一文件不并发，`baseHash` 不匹配就拒绝并提示冲突。

### Client 半部（浏览器侧）

源码在 `src/client/`，由 `scripts/build-client.mjs` 用 `// @include` **零依赖拼接**成 `lib/client.js`（单文件，无打包器）。**不要在 `src/client/*.js` 里写 `import`**——它们是同一工厂闭包的片段。

| 分片 | 行数 | 职责 |
|---|---|---|
| `index.js` | 191 | `__ModuleLoader__.load` 入口 + 注册（tab 类型、面板、设置页、toolview） |
| `10-katex.js` | 66 | KaTeX 懒加载与就绪回调 |
| `20-styles.js` | 283 | 全部 CSS（数组形式，注入一个 `<style>`） |
| `30-markdown.js` | 556 | Markdown 解析/渲染/序列化、TeX 兜底、HTML 消毒、块行号与行号定位纯函数 |
| `40-data.js` | 72 | `call()` 数据通道 + `kindOf()` 类型判定 |
| `50-bridge.js` | 231 | 引用插入、`appendAndSend`、UI 状态读写 |
| `60-studio.js` | **1839** | 写作台主体：文件树、编辑、保存、大纲、左侧行号栏与跳行、选区引用 |
| `70-settings.js` | 205 | 设置页（体积上限、外部进程） |

## 四、关键机制（改代码前必读）

### 4.1 按块编辑与保存

正文不是 textarea，是**逐块渲染的 contentEditable**。`paint` effect 把 `parseBlocks(srcRef.current)` 的结果分块写进 `artRef`；编辑时靠 `data-blk` 标记哪块脏了，`collect()` 只把脏块序列化回去。

**坑（已修，别再踩）**：
- `input` 事件的 `target` 有时是 `.rs-doc` 容器而不是具体块 → 靠"选区块反查 + 全脏兜底"两条路兜住。
- 原文非空而新内容为空时**必须拒绝写入**，否则一次误操作能清空整篇。
- 保存按钮的无障碍名要恒定（"保存到磁盘"），状态只能放 `data-tip`。

**「保存成功但刷新变回旧版本」（2026-11-11 定位并修复，三个独立根因，都会重演）**：

1. **空操作被当成保存成功**。`flushSave` 里有 `if (next === baseRef.current) → 报"已保存"`。`collect()` 对表格/公式/HTML 块走 `serializeBlock` 的兜底分支原样吐 `b.md`，于是"改了表格"和"没改"拿到同一份文本 → 一个字节都不写盘，状态行却显示已保存，点刷新自然变回旧表格。修法：`serializeTable()` 真从 DOM 反序列化 GFM 表格（表头/分隔行/竖线转义/沿用原对齐写法）；公式块与 HTML 块没有可靠反序列化，渲染时加 `contenteditable="false"` 从源头禁止就地输入，`collect()` 再把这类块记进 `collectLossyRef`，保存时如实报错而不是报成功。
2. **写盘之前发出的读被当成"外部修改"回灌**。文件变更事件去抖 300ms，一次保存触发的读很可能在**下一次**写盘之后才回来；那份内容比刚写进去的旧，`refreshFromDisk` 却按"hash 不同 + 不脏"把它 `applyExternal` 回编辑器 → 编辑器退回上一版，而用户的下一次编辑会把这份旧内容原样写回磁盘（真实数据丢失）。修法：`writeTickRef`（每次写盘自增）+ `lastWriteMtimeRef`（上次写盘的 mtime），读结果若晚于发起时又在写盘之后，或 mtime 比上次写入更旧，直接丢弃。
3. **刷新按钮不落盘**。`reloadOpenFile()` 直接读磁盘覆盖编辑器，落在 400ms 自动保存窗口里的改动被无声丢弃。修法：有脏块先 `flushSave()` 再读。

**写回的第三个坑：行内结构不能靠 innerText 重建**。旧实现 `textOf(el)`（innerText）回写段落，改一个标点就会把 `$\rho_T$` 写成 `ρT`、把 `![](x.png)` 写成空。现在渲染时把原文记在 DOM 上（`data-tex` 公式、`data-md` 图片、`data-href` 链接），回写走新增的 `serializeInline()`。另：`collect()` 现在沿用文件原本的换行风格（CRLF 不再被每次保存改成 LF）。回归用例在 `test/smoke.mjs`（`serializeInline` / `serializeTable` / 公式块 `contenteditable`）。

### 4.2 大纲（TOC）

照 `dsh-better-sidebar` 的 `MdToc` 做：顶栏一个按钮，点开是浮层面板。

**坑（已修）**：标题列表**不能在渲染期同步读 DOM**（`artRef` 的内容要等 `paint` 提交后才写进去，首帧必然读到空）。现在是 `paint` 每画完一块就 `setTocEntries(scanHeadings())`，按钮 150ms 内出现。**不做"当前章节高亮"**——用户明确不要。

### 4.3 左侧行号栏与跳行（2026-11 新增）

块的行号来自 `parseBlocks()`：每个块带 `line`（起始源码行号，1 起）与 `endLine`（结束行号），`renderBlock()` 经 `lineAttrs(b)` 写进 HTML——`data-line="3"`，多行块再加 `data-line-end="7"`。

**行号栏和正文同在一个 `.rs-doc-wrap` 里，横向位置全交给 CSS。** 结构是 `.rs-body > .rs-doc-wrap > (.rs-doc + .rs-gutter-rail)`：`74ch` 居中与 `margin:0 auto` 挪到了 wrap 上，`.rs-doc` 改 `max-width:none`；行号栏 `position:absolute; left:0; top:0`，`left:0` 就是正文左缘。**绝不能把行号塞进 `.rs-doc`**——那是 contentEditable，多一个子节点就会被当成正文，回车、撤销、序列化都会碰到它。竖向位置只能量：`paintGutter()` 读每个块的 `getBoundingClientRect()`，按计算行高 + 上内距把数字对准块的第一行，再以 `.rs-g` span 写进轨道。

**坑（踩过）**：一度用 JS 把轨道的 `left/top` 设成正文左缘的测量值。拖动侧边栏时正文每帧重新居中/折行，量出来的是上一帧的值，数字直接叠到文字上。现在横向锚定是纯 CSS（wrap 和轨道一起动），只有竖向靠量。

- 重排时机：文档重绘（`tick`）、分块画完时补一次、`ResizeObserver` 观察 `.rs-doc` 的尺寸变化（回调里直接重量，不再等 `requestAnimationFrame`——拖侧边栏时慢一帧就会贴错段落）；行号栏只在文档视图绘制（`screen !== 'doc'` 直接返回）
- **性能（2026-11 改）**：`getComputedStyle` 不再每块调一次——块首行缩排量按「元素类型 + class」缓存（`gutterLeadCache`，字体加载完清一次）；另加「形状签名」`宽x高#块数`，签名没变整段跳过（打字触发的 RO 回调不再全量重量）。实测 361 块从每次 ~0.9ms 降到 ~0.4ms（首次仍有一次性样式解析）。
- 状态栏：保存状态 + 行号开关（`.rs-line-toggle`）+ 跳行输入框（`.rs-jump-input`），预览态也显示；开关按会话记在 `uiSave`/`uiLoad` 的 `lines` 字段，默认开启
- 纯函数（`__test` 已导出，smoke 直接单测）：`blockIndexAtLine(blocks, line)`——行号→块下标，落在块之间的空行上回退到前一个块，越界给 -1 或最后一个块；`parseLineSpec(text)`——「3」「3-5」「第 3 行」「第三章.md:3-5」→ `{start,end}`，解析不出给 `null`
- `jumpToLine(spec)`：滚到对应块并加 `data-line-hit="1"` 闪一下；行号超出全文时提示全文行数。点行号本身也会闪一下对应块并 toast「第 N 行」
- **新增块类型时记得在 `parseBlocks` 里用 `markBlock(...)` 包一层**：块没有 `line` 就没有 `data-line`，行号栏会跳过它（跳号）

### 4.4 改稿卡片：已移除（2026-11-11）

曾经有两条卡片通路：工具 `rs_revision_card` + client toolview（`80-card.js`）、以及更早的 iframe 版
（`lib/cards/revision.html` + `/card` 路由 + postMessage 桥）。两条都删了，连带 `.rs-card*` 样式、
设置页预览组、`scripts/preview-card-styles.mjs`、两份预览页与相关测试断言。

**为什么删**：卡片是纯展示层，唯一不可替代的能力是「就地改稿再回传」，实际用法是看完直接说 A / B，用不上；
而它多了一层「页面加载时注册 toolview」的依赖——页面不刷新就永远看不到卡片，排查成本远高于收益。

**现在怎么输出**：第一拍的「修改内容」写成引用块，一段一行；多方案每案一块，块前一行小标题写「推荐」；
表格行/题注/公式行用四空格缩进块包住。规则在系统提示段 `research-studio/thesis-writing` 与技能 §7.3，
`test/host.mjs` 有两条守门断言（工具不再注册、提示词里出现引用块规范）。后续别再把它做成卡片：
一旦引入渲染器，就又有「客户端构件陈旧」这类与写作无关的故障面。

### 4.5 引用改稿的意图门禁

**引用块本身不是改稿指令。** 用户划选引用可能只想让 agent 读、想讨论、想问对不对。只有消息里另有明确要求（改一下／优化／多给几个方案）才进入改稿流程，否则先问一句。这条同时写在提示词第 0 条与技能 §7.2 里。

（曾经做过一个"出卡片方案"按钮，点一下就替用户发"请给 2~3 个方案"——这是替用户造需求，已撤销，别再加。）

### 4.6 系统提示词与 purge

`dsh-purge-community` 会**接管系统提示词**（包 `systemPrompt.assemble`，每 400ms 补回注入），把本插件的 `research-studio/thesis-writing` 段落挤掉。所以：

- 本插件的提示词段落**可能进不了模型**，不要指望它
- 可靠通道只有一条：**技能正文**（`skill` 工具现取，别指望模型自己记得）

详见 `docs/purge-prompt-conflict.md`。

### 4.7 流畅度：实测数据与优化点（2026-11）

先量再改。量法是浏览器里 `PerformanceObserver('longtask')` + 分阶段计时，样本 `tmp-perf.md`（37 KB / 361 块，之后删掉）：

| 阶段 | 实测 | 结论 |
|---|---|---|
| `parseBlocks` + `renderBlock`（361 块） | 3 ms | 纯 JS 不是瓶颈，别自欺欺人地优化正则 |
| `innerHTML = 32 KB`（不挂载） | 0.3 ms | 解析也不贵 |
| 挂进文档后首次样式+布局（361 块） | **~88 ms** | 真正的大头，且只跟文本量走（72 KB 的 18 块文档同样 ~300 ms） |
| `paintGutter` 全量（361 块，已布局） | 0.9 → **0.4 ms** | 缓存缩排量 + 签名跳过 |

据此改的四处：

1. **分块渲染**：`PAINT_CHUNK` 180 → 400，且「块数 ≤ 400 一次插完」。分块每次插入都要把已积累的 DOM 重排一遍，块数不多时反而更慢（一次布局 vs 好几次）。
2. **行号栏**：`gutterLeadCache` 按「类型+class」缓存 `getComputedStyle` 结果；`gutterSig`（宽×高#块数）没变就整段跳过。
3. **`renderedTextOf`**：绘制时比较「用户改没改」改用 `textContent`（不触发布局），序列化仍用 `innerText`（那里需要块间换行语义）。
4. **KaTeX 按需加载**：原来在 `apply()` 里无条件拉 266 KB 的库 + 字体；现在只有文档里真有 `$…$` / `\(…\)` 才加载。

顺带的判断：滚动/打字的卡顿若出现在 agent 正在输出的时候，多半是对话流式渲染在抢主线程，不是本插件——用 `PerformanceObserver` 对比「面板收起 / 展开」即可区分。

## 五、测试与校验

```bash
npm run verify   # = build-client && smoke && host && lint-dead && vendor-katex && check-encoding && check-package
```

| 脚本 | 断言数 | 覆盖 |
|---|---|---|
| `test/smoke.mjs` | 171 | vm 加载客户端、纯函数（markdown/引用插入/大纲/行号定位）、设置页元素树 |
| `test/host.mjs` | 115 | 路由、路径越界与 symlink、并发写、Config 透传、vendor、技能、提示词 |
| `scripts/lint-dead.mjs` | — | 未引用的函数/变量/CSS 类 |
| `scripts/vendor-katex.mjs` | — | KaTeX 产物守卫 |
| `scripts/check-encoding.mjs` | — | **BOM 守卫**（package.json 带 BOM 会让 Loader 跳过整个 bundle） |
| `scripts/check-package.mjs` | — | 打包白名单：`test/ scripts/ docs/ testdata/` 与 `*.pyc *.log` 不得进包 |

其余工具脚本：`build-client.mjs`（拼接）、`fetch-docs.mjs`（抓官方文档）、`layout-harness.mjs`、`bench-render.mjs`。

## 六、踩过的坑（按痛苦程度排序）

1. **PowerShell `Set-Content -Encoding utf8` 会写 BOM**，导致 Loader 静默跳过整个 bundle。已经在 `check-encoding.mjs` 里拦住。批量改文件用 `node -e` + `utf8` 编码，或用 `edit` 工具。
2. **`node --check` 只查语法，查不出变量顺序**。曾因 `outlineIcon` 用了后面才声明的 `editable`（TDZ）导致整块白屏。**改完必须实机验证**。
3. **批量文本替换在 CRLF 文件上静默失败**。用 `\n` 做锚点的多行替换在 CRLF 上不匹配，而脚本只报"锚点未找到"就退出，容易误以为改成功了。替换后**必须回读**。
4. **`npm pack` 默认带 `lib/` 下的一切**，`__pycache__` 与运行时日志都进过包。现在有否定模式 + `check-package.mjs` 守着。
5. **ego 浏览器偶发掉到 `about:blank`**，脚本会静默返回空结果。看到"元素找不到"先查 `location.href`。
6. **`parseBlocks` 会把「图注文字 + `<table>`」同一行拆成两行**（否则表格被转义成文字）。行号数组 `lno` 必须跟着 `splice` 同一个值拆成两段，漏了这一步整篇行号从那一行起全部下移 1——这类错位不会报错，只会让「跳到第 N 行」落到隔壁块。smoke 里有专门断言守着。

## 七、官方规范符合度

对照 `docs/official/zh/` 的 `develop/basic/*` 与 `reference/cookbook/adding-a-tool.md`，当前 **18/18 符合**。上一轮补齐的 5 条：

- 导出 `name`
- `engines.dsh = ">=0.2.0"`（不封顶）
- `repository`
- `devDependencies` 与 `peerDependencies` 同版本

## 八、待办（按价值排序）

| 事项 | 说明 |
|---|---|
| R12 | 自建 HTTP 路由迁到官方 Remote / API Gateway。阻塞点：Remote 的 Client 端拒绝缺严格 codec 的 SRC 描述符，纯 JS 无 TS 构建的插件进不去 → 前置是引入 TS 构建 |
| UI1 | 界面文案走 `ctx.locale`，现在中文硬编码 |
| UI2 | `.docx` 预览：`actions.openResource` 与插件内渲染两条路都在，需要定边界 |
| UI3 | 行号栏目前只在文档视图内、块级对齐（多行块只显示起始行）。要做「行内精确高亮」得给每行包 `<span>`，与按块编辑的序列化冲突，暂不做 |
| Office 首次打开 | `officecliAvailable()` 的失败结果被永久缓存 + 首次渲染 3.4s 无反馈。方案已定（失败可重试 / 立刻返回 viewer 地址 / 兜底加 `degraded` 提示），**尚未实施** |
| 60-studio 拆分 | 1839 行、64 个 hook、4 个 160~220 行的大函数。可行性够但风险大，建议单独一轮 |
| 14 处 `eslint-disable exhaustive-deps` | 是"effect 依赖不完整"类 bug 的温床，大纲那个问题就从这来 |

## 九、相关文档

| 文档 | 内容 |
|---|---|
| `docs/official-map.md` | 官方文档与本插件机制的逐条映射 |
| `docs/code-audit.md` | 分模块代码审计（70 KB，最详细） |
| `docs/ui-test-report.md` | 浏览器实操测试报告（含文件树空目录那个 bug 的复现记录） |
| `docs/packaging.md` | 打包边界、两种安装形态、验证命令 |
| `docs/purge-prompt-conflict.md` | 为什么提示词会被覆盖、三条处置路线 |
| `docs/card-test-log.md` | 改稿卡片的历史记录（功能已于 2026-11-11 移除，留档备查） |
| `docs/TASKS.md` / `docs/ROADMAP.md` | 历史任务与路线 |

## 十、接手第一天建议做的三件事

1. `npm run verify` 跑一遍，确认基线全绿
2. 在 GUI 里打开 `testdata/论文样本/第三章.md`，走一遍：切写作 Studio → 编辑一段 → 保存 → 划选引用 → 大纲
3. 读 `docs/purge-prompt-conflict.md`——它会解释为什么很多"提示词不生效"的现象不是本插件的 bug