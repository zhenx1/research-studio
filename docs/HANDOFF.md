# 交接文档 · dsh-research-studio

> 写于 2026-11-11。读完本文应能独立接手：知道它是什么、代码在哪、怎么改、怎么验、哪些坑踩过。

## 一、这是什么

DSH（DeepSeek Harness）的 Web 插件，给中文学位论文写作提供一套"写作台"：在右侧栏里浏览工作区文件、按块编辑 Markdown、选中一段精确引用到对话、让 agent 只改那一段。附带两个随包技能与一个改稿卡片工具。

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
| `lib/index.js` | 1399 | 插件入口：`Config`、路由注册、技能注册、提示词段落、`rs_revision_card` 工具 |
| `lib/ooxml.js` | 225 | 自研的 docx/xlsx 解包→HTML（officecli 不可用时的兜底），含 `sanitizeHtml()` |
| `lib/cards/revision.html` | — | 改稿卡片的 iframe 版兜底页（当前主路径已改为 toolview，此页仅备用） |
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
| `/card` | prefix | 预置卡片页（iframe 兜底） |

写文件走 **版本校验 + 串行队列**：`Map<abs, Promise>` 保证同一文件不并发，`baseHash` 不匹配就拒绝并提示冲突。

### Client 半部（浏览器侧）

源码在 `src/client/`，由 `scripts/build-client.mjs` 用 `// @include` **零依赖拼接**成 `lib/client.js`（单文件，无打包器）。**不要在 `src/client/*.js` 里写 `import`**——它们是同一工厂闭包的片段。

| 分片 | 行数 | 职责 |
|---|---|---|
| `index.js` | 191 | `__ModuleLoader__.load` 入口 + 注册（tab 类型、面板、设置页、toolview） |
| `10-katex.js` | 66 | KaTeX 懒加载与就绪回调 |
| `20-styles.js` | 283 | 全部 CSS（数组形式，注入一个 `<style>`） |
| `30-markdown.js` | 473 | Markdown 解析/渲染/序列化、TeX 兜底、HTML 消毒 |
| `40-data.js` | 72 | `call()` 数据通道 + `kindOf()` 类型判定 |
| `50-bridge.js` | 403 | 引用插入、`appendAndSend`、UI 状态读写、改稿桥 |
| `60-studio.js` | **1596** | 写作台主体：文件树、编辑、保存、大纲、选区引用 |
| `70-settings.js` | 239 | 设置页（体积上限、外部进程、卡片预览） |
| `80-card.js` | 221 | 改稿卡片 toolview 渲染器 |

## 四、关键机制（改代码前必读）

### 4.1 按块编辑与保存

正文不是 textarea，是**逐块渲染的 contentEditable**。`paint` effect 把 `parseBlocks(srcRef.current)` 的结果分块写进 `artRef`；编辑时靠 `data-blk` 标记哪块脏了，`collect()` 只把脏块序列化回去。

**坑（已修，别再踩）**：
- `input` 事件的 `target` 有时是 `.rs-doc` 容器而不是具体块 → 靠"选区块反查 + 全脏兜底"两条路兜住。
- 原文非空而新内容为空时**必须拒绝写入**，否则一次误操作能清空整篇。
- 保存按钮的无障碍名要恒定（"保存到磁盘"），状态只能放 `data-tip`。

### 4.2 大纲（TOC）

照 `dsh-better-sidebar` 的 `MdToc` 做：顶栏一个按钮，点开是浮层面板。

**坑（已修）**：标题列表**不能在渲染期同步读 DOM**（`artRef` 的内容要等 `paint` 提交后才写进去，首帧必然读到空）。现在是 `paint` 每画完一块就 `setTocEntries(scanHeadings())`，按钮 150ms 内出现。**不做"当前章节高亮"**——用户明确不要。

### 4.3 改稿卡片 `rs_revision_card`

模型只发参数，卡片由 client 的 `tool.call.toolview[key=rs_revision_card]` 原生渲染（不是 iframe）。

- 参数：`file` / `line` / `after` 或 `variants[{id,label,after}]` / `style`
- 风格：`whale`（默认）/ `paper`（稿件纸面）/ `terminal`（深色等宽）
- 按钮「确定并修改」不发工具调用，而是把「采用上面的修改（文件:行）执行…」发回对话，由 agent 执行
- 正文可直接编辑，发送时以编辑后文本为准

**坑（踩过，血泪）**：
- `output.schema` 开了 `additionalProperties: false`，返回值多一个没声明的字段就**整次调用失败**（曾被这个坑死过一次）。已有回归断言守着。
- 官方 `visualize` 的帧文档 CSP 含 `frame-src 'none'`，**往里嵌 iframe 行不通**——所以卡片必须自己画，不能借它的 iframe。
- 本工具直接注册原始 JSON Schema，**Cordis 不替你校验参数**，`execute` 里必须自己校验。

### 4.4 引用改稿的意图门禁

**引用块本身不是改稿指令。** 用户划选引用可能只想让 agent 读、想讨论、想问对不对。只有消息里另有明确要求（改一下／优化／多给几个方案）才进入改稿流程，否则先问一句。这条同时写在提示词第 0 条、技能 §7.2、工具描述里。

（曾经做过一个"出卡片方案"按钮，点一下就替用户发"请给 2~3 个方案"——这是替用户造需求，已撤销，别再加。）

### 4.5 系统提示词与 purge

`dsh-purge-community` 会**接管系统提示词**（包 `systemPrompt.assemble`，每 400ms 补回注入），把本插件的 `research-studio/thesis-writing` 段落挤掉。所以：

- 本插件的提示词段落**可能进不了模型**，不要指望它
- 可靠通道只有两条：**工具描述**（随 schema 每轮发送，改不了）和 **技能正文**（`skill` 工具现取）

详见 `docs/purge-prompt-conflict.md`。

## 五、测试与校验

```bash
npm run verify   # = build-client && smoke && host && lint-dead && vendor-katex && check-encoding && check-package
```

| 脚本 | 断言数 | 覆盖 |
|---|---|---|
| `test/smoke.mjs` | 174 | vm 加载客户端、纯函数（markdown/桥/卡片/大纲）、设置页元素树 |
| `test/host.mjs` | 136 | 路由、路径越界与 symlink、并发写、Config 透传、vendor、技能、提示词、工具校验 |
| `scripts/lint-dead.mjs` | — | 未引用的函数/变量/CSS 类 |
| `scripts/vendor-katex.mjs` | — | KaTeX 产物守卫 |
| `scripts/check-encoding.mjs` | — | **BOM 守卫**（package.json 带 BOM 会让 Loader 跳过整个 bundle） |
| `scripts/check-package.mjs` | — | 打包白名单：`test/ scripts/ docs/ testdata/` 与 `*.pyc *.log` 不得进包 |

其余工具脚本：`build-client.mjs`（拼接）、`fetch-docs.mjs`（抓官方文档）、`layout-harness.mjs`、`bench-render.mjs`、`preview-card-styles.mjs`（生成卡片风格预览页）。

## 六、踩过的坑（按痛苦程度排序）

1. **PowerShell `Set-Content -Encoding utf8` 会写 BOM**，导致 Loader 静默跳过整个 bundle。已经在 `check-encoding.mjs` 里拦住。批量改文件用 `node -e` + `utf8` 编码，或用 `edit` 工具。
2. **`node --check` 只查语法，查不出变量顺序**。曾因 `outlineIcon` 用了后面才声明的 `editable`（TDZ）导致整块白屏。**改完必须实机验证**。
3. **批量文本替换在 CRLF 文件上静默失败**。用 `\n` 做锚点的多行替换在 CRLF 上不匹配，而脚本只报"锚点未找到"就退出，容易误以为改成功了。替换后**必须回读**。
4. **`npm pack` 默认带 `lib/` 下的一切**，`__pycache__` 与运行时日志都进过包。现在有否定模式 + `check-package.mjs` 守着。
5. **ego 浏览器偶发掉到 `about:blank`**，脚本会静默返回空结果。看到"元素找不到"先查 `location.href`。

## 七、官方规范符合度

对照 `docs/official/zh/` 的 `develop/basic/*` 与 `reference/cookbook/adding-a-tool.md`，当前 **18/18 符合**。上一轮补齐的 5 条：

- `rs_revision_card` 输入校验（官方要求：裸 JSON Schema 工具自校验）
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
| Office 首次打开 | `officecliAvailable()` 的失败结果被永久缓存 + 首次渲染 3.4s 无反馈。方案已定（失败可重试 / 立刻返回 viewer 地址 / 兜底加 `degraded` 提示），**尚未实施** |
| 60-studio 拆分 | 1596 行、64 个 hook、4 个 160~220 行的大函数。可行性够但风险大，建议单独一轮 |
| 14 处 `eslint-disable exhaustive-deps` | 是"effect 依赖不完整"类 bug 的温床，大纲那个问题就从这来 |

## 九、相关文档

| 文档 | 内容 |
|---|---|
| `docs/official-map.md` | 官方文档与本插件机制的逐条映射 |
| `docs/code-audit.md` | 分模块代码审计（70 KB，最详细） |
| `docs/ui-test-report.md` | 浏览器实操测试报告（含文件树空目录那个 bug 的复现记录） |
| `docs/packaging.md` | 打包边界、两种安装形态、验证命令 |
| `docs/purge-prompt-conflict.md` | 为什么提示词会被覆盖、三条处置路线 |
| `docs/card-test-log.md` | 改稿卡片的实调测试记录（含那次 schema 事故） |
| `docs/TASKS.md` / `docs/ROADMAP.md` | 历史任务与路线 |

## 十、接手第一天建议做的三件事

1. `npm run verify` 跑一遍，确认基线全绿
2. 在 GUI 里打开 `testdata/论文样本/第三章.md`，走一遍：切写作 Studio → 编辑一段 → 保存 → 划选引用 → 大纲
3. 读 `docs/purge-prompt-conflict.md`——它会解释为什么很多"提示词不生效"的现象不是本插件的 bug