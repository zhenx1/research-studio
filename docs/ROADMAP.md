# RS 路线图（按风险从低到高）

序号与 [code-audit.md](code-audit.md) §4 对齐，改了哪条的代码就回来勾掉。每条都写了「验证方式」——没有验证方式的条目不许开工。

## 第 0 层：已经做完（本轮）

| # | 事项 | 状态 | 验证 |
|---|---|---|---|
| manifest-1 | `dsh.client.inject` 补 `dsh-better-sidebar` / `ui-slots` / `client-locale` / `client-modules`，加 `immediately: true`、`manifestVersion: 1` | ✅ | `package.json` 对照 `node_modules/dsh-better-sidebar/package.json` |
| manifest-2 | `locale/{zh,en}.json`、`icon.svg`、`exports`/`files` 补齐 | ✅ | 插件管理器能读到 `meta.title`，图标非默认 |
| manifest-3 | `lib/types/index.d.ts`（原先 `types` 指向不存在的文件） | ✅ | `node -e "require('fs').accessSync('lib/types/index.d.ts')"` |
| S1 | `resolveRoot()` 不再采信客户端 `cwd` | ✅ | `test/host.mjs`「伪造 sessionId + 绝对 cwd 不被采信」 |
| S2 | `/asset` 体积上限 + `CSP sandbox` + `nosniff` | ✅ | `test/host.mjs` 两条 asset 断言 |
| S4-a | 自建路由补 Connection 策略校验 `rejectionOf()` | ✅ | `test/host.mjs`「Connection 拒绝时路由直接 403」 |
| R4-a | `renderMath` 未声明 `rendered` 导致 KaTeX 缺失即抛错 | ✅ | 真实页面 255 个 `.katex`、0 个 `.rs-tex` |
| R4-b | `cwd` 先用后声明使 `rsRuntime.cwd` 恒为 `undefined` | ✅ | 页签文件树按工作区根展开 |

## 第 1 层：低风险，当天可做

### R1 删掉根目录 3 字节的 `thesis_postprocess.py`
空壳会截胡 `import thesis_postprocess`（Python 会命中同目录空模块而不是 `lib/word2md/` 的真身）。
验证：`python -c "import thesis_postprocess; print(thesis_postprocess.__file__)"` 指向 `lib/word2md/`。
（本轮未删：仓库不是 git 仓库，删文件没有可回滚的基线，先做 R0。）

### R0 建立版本基线（前置，非代码）
```bash
cd D:/boshi/research-studio
git init && printf 'node_modules/\n*.tmp-*\n*.bak\n_archive/\n*.docx\n*.pdf\n' > .gitignore
git add -A && git commit -m "baseline before refactor"
```
之后每一层都能一键回退；也是删 R1/R2 那类文件的前提。

### R2 把生成物与历史残留移出仓库
`_archive/`（92.3 MB / 15 个 `_tmp_ch2_sync*`，全仓 0 引用）、`test/*.png`（43 个，0 引用）、`新章节图像/_高清源件`。
验证：`npm run verify` 仍全绿；`grep -r "_archive" lib test scripts` 无命中。

### R3 Python 工具链单一来源
`lib/word2md/` 是根 `word_to_md_thesis/` 的严格超集（+172 / +100 行、独有 5+3 个函数，根目录是 9/17 的旧快照）。
做法：保留 `lib/word2md/` 为唯一来源，根目录那份整体归档到 `_archive/tools-2026-11/`。
验证：`node test/host.mjs` 里 `/word2md` 相关路径仍指向 `lib/word2md/word_to_md.py`。

### R4-c / R4-d 剩余两处机械修正
`viewer` 重复定义、`test/audit.mjs` 永不置退出码（`npm run verify` 因此不含 audit；要么给它 `--strict`，要么维持「只作报告工具」并写进文档）。
验证：`npm run verify` 与 `node test/audit.mjs --strict` 行为符合预期。

## 第 2 层：中等风险，需要设计

### R11 Host 路由按安全边界重写（S1/S4/S5 + 并发闸一次做完）
现在是 8 条路由共用一条 `prefix`；重写后：
- 每条路由独立 `kind: 'exact'`，`/research-studio/*` 前缀不再兜底；
- 统一的 `requireRoot` 前置中间件：会话 → cwd → `fs.resolve` + `fs.contains` + `lstat` 拒 symlink（官方原语，替换自写的 `relative()` 判断）；
- `/write` 校验目标类型（目录、只读、`.bak` 自身）与并发闸；
- 错误信息不再回显绝对路径（S6）。
验证：`test/host.mjs` 扩充到「symlink 越界」「目录写」「并发写同一文件」三类用例。

### S3 postMessage 卡片桥加 origin 校验
`client.js:1168-1222` 的回执用 `'*'`，而触发源是工作区里的 `sandbox="allow-scripts"` iframe（`client.js:2467/2480`）——工作区里放一个恶意 `.md` 就能驱动 `apply-line` 直写盘或 `appendAndSend` 自动发消息。
做法：`event.origin` 白名单 + `event.source` 与待处理的 iframe 窗口比对 + 回执改成具体 origin。
验证：`test/smoke.mjs` 增加「陌生 origin 的 message 被忽略」。

### Config 化：`RS_MAX_*` 环境变量 → 插件 Config
官方二分：**上限值**用 `.volatile()`（原地热改，`config.x.get()` + `loader/volatile-update`），**进程路径**（`RS_PYTHON`、`OFFICECLI_BIN`）用普通字段（改则重启）。再 `ctx.settings.configure({ auto: true })` 让官方设置页自动出表单，不必自造 UI。
验证：设置页改上限后 `/ping` 的 `limits` 立即变；改 python 路径后插件重启生效。

### skills 注册：拷 home → `ctx.skills.register()`
现在启动时把 `lib/skills/docx-precise-edit` 拷进 `~/.dsh/skills/`，落地来源是 `user-dsh`（rank 400），会和用户自己的同名 skill 抢位，卸载后残留。官方做法是在 `apply` 的 `ctx.effect` 内 `ctx.skills.register({ resourceBase: { kind: 'directory' } })`，返回 disposer，随卸载回滚并落在调用方 scope 层。
验证：禁用插件后技能从工具面消失；`ls ~/.dsh/skills` 不再有该目录。

## 第 3 层：结构性，按收益排序

### R10 KaTeX 外置（**先做这条，后面的拆分才有意义**）
82.6% 的字节是内联 KaTeX。官方口径：非基线运行时依赖走 `dsh.client.external`，静态资源走 client-resources。
验证：`lib/client.js` 体积降到 <150 KB，页签公式渲染与现在逐像素一致（截图对比）。

### R5–R9 把单文件拆成可构建的模块
顺序：CSS（R5）→ Markdown 引擎（R6）→ 数据通道与路径工具（R7）→ 卡片桥（R8）→ `makeStudio` 拆 hooks（R9）。
每一步都保持 `window.__ModuleLoader__.load({ id: 'dsh-research-studio', factory })` 这个外部形状不变，`exports.__test` 的键逐条保留（`test/smoke.mjs` 依赖它）。
验证：每步 `npm run verify` 全绿 + 页签视觉回归截图。

### R12（可选）迁移到官方 Remote/API Gateway
目标态：Host 侧 `@Remote` 一元/流方法（`read`/`write`/`list`），只把二进制与 iframe 文档留在精确 Fetch 路由上。
**硬约束**：Remote 的 Client 端拒绝挂载缺严格 codec 的 SRC 描述符，纯 JS、无 TS 构建的树外插件无法直接上——先完成 R10 + 引入 TS 构建，再谈迁移。过渡态就用 R11 的精确路由 + `rejectionOf()`。