# Research Studio（`dsh-research-studio`）

右侧栏里的 Markdown 写作台：文件树 + 预览 + 整篇编辑，选中段落可直接引用到对话，AI 改稿能写回磁盘；附一条 Word→Markdown 工具链，把论文/报告的 `.docx` 转成可编辑的 Markdown。

DSH 原生的 `workspaceFiles` Remote 只读，所以本插件自带 Host 路由负责写盘；Host 半部还负责把随包附带的 `docx-precise-edit` 技能装进 `~/.dsh/skills/`。

左侧行号栏 + 跳行：文档视图按源码行号逐块标号，对着 agent 给的「文件:行」直接跳过去定位（`3`、`3-5`、`第三章.md:3-5` 都认）。行号栏浮在正文之外的独立轨道上，不碰 contentEditable。

## 安装

本包是一个 DSH bundle（`package.json` 声明 `dsh.bundle.patch`）。当前 profile 以目录链接方式挂载：

```jsonc
// ~/.dsh/profiles/web/package.json
"dependencies": { "dsh-research-studio": "link:D:/boshi/research-studio" },
"dsh": { "profile": { "bundles": [ /* … */ "dsh-research-studio" ] } }
```

`cordis.patch.yml` 只插入一行插件：

```yaml
- insert:
    - id: dsh-research-studio
      name: 'dsh-research-studio'
```

profile 的 `dsh.profile.patchReload: live` 会让插件随改动重载；**`package.json` 的 manifest 字段（`dsh.client.*`、`exports`、`locale`、`icon`）要重启 Harness 才生效**，因为它们参与 client 图组合。

## 目录

```
src/client/           客户端源码（构建源，别再直接改 lib/client.js）
  index.js            入口：__ModuleLoader__ 注册 + 装配（≈9 KB）
  10-katex.js         KaTeX 外部懒加载
  20-styles.js        组件样式（CSS 字符串 + ensureStyle）
  30-markdown.js      Markdown 解析/渲染/序列化 + 轻量 TeX + HTML 白名单清洗
  40-data.js          容忍降级的 call() 与变更流
  50-bridge.js        按会话界面状态、引用到对话、草稿写入与自动发送
  60-studio.js        写作台组件（文件树 / 文档视图 / 行号栏 / 工具条）
  70-settings.js      设置页（Config 表单）
lib/client.js         构建产物：npm run build:client（零依赖拼接，见 scripts/build-client.mjs）
lib/index.js          Host 半部：8 条 exact 路由 + vendor 静态资源 + 技能/提示词注册
lib/ooxml.js          docx / xlsx / pptx → HTML（输出经 sanitizeHtml 清洗）
lib/types/index.d.ts  对外契约的声明文件
lib/skills/           随包技能两个：thesis-writing（论文写作 + 引用改稿）+ docx-precise-edit
lib/word2md/          Word→Markdown 工具链（Python，随 Host 路由按需调用）
locale/{zh,en}.json   插件展示元数据与界面文案
icon.svg              插件图标
cordis.patch.yml      bundle 层：插入插件行
scripts/              build-client · vendor-katex(守卫) · layout-harness · lint-dead · bench-render · fetch-docs
test/                 进程内单测（client.js 用 node:vm 加载，无需依赖）
testdata/             测试样本：论文 docx/md、图片、旧工具链快照（不入 git，见其 README）
docs/                 TASKS.md · official-map.md · code-audit.md · ROADMAP.md · proposals/
docs/official/        官方文档站镜像（npm run docs:fetch 重建，不入 git）
```

## Host 路由

前缀 `/research-studio`，由 `ctx.webServer.register({ kind: 'prefix' })` 注册，绑在 `ctx.effect` 上随插件卸载注销。

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/ping` | 就绪探测 + 工具链绝对路径 + 各项字节上限 |
| GET | `/asset?sessionId&cwd&path` | 取工作区内图片/PDF 等资源（带 MIME；超 `readBytes` 拒绝；`CSP sandbox` + `nosniff`，SVG 不能在同源执行脚本） |
| GET | `/office-view?sessionId&cwd&path` | 用 `officecli` 整页渲染 Office，作为 iframe 文档返回（结果按 mtime+size 缓存 3 份） |
| POST | `/list` | 列目录 |
| POST | `/read` | 读文本，支持 `maxBytes` 截断读 |
| POST | `/write` | 写文本：`baseHash` 乐观并发、`.bak` 备份、临时文件原子改名 |
| POST | `/office` | docx/xlsx/pptx → 内联 HTML（`officecli` 可用时附 `viewer` 地址） |
| POST | `/word2md` | 调用 `lib/word2md/word_to_md.py`，产物落在 `.docx` 同级 |

路径一律按「工作区相对路径」传递，Host 用会话 cwd 解析并做包含性校验；越界（`..`、绝对路径）直接拒绝。

**工作区根只从会话解析。** 客户端上报的 `cwd` 是不可信输入，默认不采信；给拿不到 `workingDirectory` 服务的宿主留了显式开关 `RS_TRUST_CLIENT_CWD=1`（打开后会把客户端 `cwd` 当根，仅限可信部署）。

**认证**：Web 服务器载体本身不拥有认证或 Origin 策略。每条路由在碰文件系统之前先问 `ctx.connection.requestRejection(req.headers)`，被拒即返回该状态码；`connection` 服务缺席时退化为「不额外校验」（与旧行为一致）。

上限可用环境变量覆盖：`RS_MAX_EDIT_MB`、`RS_MAX_PREVIEW_MB`、`RS_MAX_BODY_MB`、`RS_MAX_READ_MB`、`RS_MAX_OFFICE_MB`，工具链路径用 `RS_WORD2MD_DIR`、`RS_PYTHON`、`OFFICECLI_BIN`。（下一步会把上限迁到插件 `Config`，见路线图。）

## Client 注册

```js
window.__ModuleLoader__.load({ id: 'dsh-research-studio', factory(require) { /* … */ } })
```

`factory` 返回 `{ inject, apply }`，`apply(ctx)` 里做两件事：

1. `ctx.sidebarRightTabs.register({ id, kind, title, guide })` —— 在「开始」页加一张卡片，点开就是一个页签；
2. `ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, Body)` —— 页签内容。

`dsh.client.inject` 声明工厂到达顺序：`@deepseek-ai/dsh-client-locale`、`@deepseek-ai/dsh-client-modules`、`@deepseek-ai/dsh-client-ui-slots`、`dsh-better-sidebar`（`sidebarRightTabs` 由后者提供）。`immediately: true` 让这份 bundle 在启动阶段一就预取，页签类型才会在首屏存在。

## 验证

```bash
npm run verify          # = smoke + host + lint:dead，全部 node 内置模块，无需安装依赖
node test/smoke.mjs     # client 半部：注册契约 + Markdown 引擎 + 首屏渲染（node:vm）
node test/host.mjs      # Host 路由：路径包含性、乐观并发、上限、CSP、Connection 拒绝
node test/audit.mjs     # 静态审计（报告工具，只对指定文档出清单）
node scripts/lint-dead.mjs
node scripts/layout-harness.mjs
```

## 已知差距与演进

- [docs/README.md](docs/README.md) —— 文档索引与一句话现状
- [docs/official-map.md](docs/official-map.md) —— 官方契约逐条对照（含可直接抄的等价写法）
- [docs/code-audit.md](docs/code-audit.md) —— 结构、重复、风险审计（R1–R12）
- [docs/ROADMAP.md](docs/ROADMAP.md) —— 按风险排好的施工顺序与验证方式

下一步优先级：R0 建 git 基线 → R1/R2/R3 清冗余 → R11 按安全边界重写 Host 路由 → Config 化 → skills 注册改为 `ctx.skills.register()` → R10 KaTeX 外置 → R5–R9 拆分 `client.js`。

## 许可

MIT。