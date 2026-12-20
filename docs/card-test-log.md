# 改稿卡片（rs_revision_card）测试记录

## 2026-11-07 · 首次实调：失败（schema 与返回值不一致）

由子代理在独立会话真调，两种参数都报同一个错：

```
tool "rs_revision_card" returned invalid output:
"value.style" is not a declared property (additionalProperties: false);
"value.variants" is not a declared property (additionalProperties: false)
```

原因：`output.schema` 开了 `additionalProperties: false`，却只声明了
`kind / file / line / after / variant`；而 `execute()` 返回的对象里有 `style` 和
`variants`，`presentationMeta()` 还要读这两个字段。校验发生在 `render()` 之前，
所以卡片一次都没渲染出来，模型侧也拿不到结果文本。

修法（提交 `8fbac23`）：

1. `output.schema.properties` 补 `style: string`、`variants: array(items:{id,label,after})`；
2. 新增回归断言：`execute()` 返回的每个字段、`presentationMeta()` 的每个字段，
   都必须在 `output.schema` 里声明——这类"多加一个字段就整次失败"的错误不会再漏。

## 2026-11-07 · 复测：通过

同样由子代理真调，两条都成功：

| 用例 | 参数 | 结果 |
|---|---|---|
| 多方案 | `file=第三章.md, line=11, variants=[A 保守润色, B 结构重排（推荐）], style=whale` | 成功，返回「已渲染修改卡片：第三章.md:11（未改文件，等用户确认）」 |
| 单方案 | `file=第三章.md, line=11, after=…, style=paper` | 同上 |

两次都没有写文件——符合"第一拍只展示方案"的语义。

## 仍未自动验证的部分

卡片的**视觉呈现**（标签页 A/B、正文可就地编辑、按钮回传）需要人在 GUI 里看：
子代理的会话没有连页面（`Slots.listSubTree` 超时），它看不到界面。

复核方式：在 GUI 里新开一个对话，说「用卡片给我两个方案看看」。
注意本会话不行——工具的注册发生在会话启动之后，本会话的工具表在开场时就固定了。

预览页 `test/card-style-preview.html`（浅色）/ `test/card-style-preview-dark.html`（深色）
用**发货的同一套 `.rs-card` 规则 + 与组件一致的标记**渲染，可先看观感；它不是真卡片，
只证明样式，不证明宿主派发。

## 2026-11-11 · 复现「卡片加载不出来」：不是渲染失败，是没调用工具

写作台会话（工作区 `D:\boshi\1毕业论文`，`session-e0b2a0e5`）里用户报「没看到方案 A/B，卡片加载不出来」。
解压会话日志（`session.v4.jsonl.zstd`）逐事件核对：

| 时间 | 事件 | 卡片 |
|---|---|---|
| 13:00:13 | `tool/call: rs_revision_card`（919 行，variants A/B） | 生成成功，result meta `kind: rs-revision` 完整 |
| 13:37:26 | `tool/call: rs_revision_card`（921 行） | 同上 |
| 15:11:47 | 只有 `tool/call: read`（读 953 行表 6-10） | 无 |
| 15:12:10 | 纯文本，末尾写「两版表格已放进卡片」 | 无——这句话是假的，A/B 两版只存在于那句话里 |

结论：15:12 那一轮的事件流是 `user → read → assistant text → turn/end`，没有卡片调用，
界面上当然没有卡片。13:00 与 13:37 两张当时没显示，是页面还在跑 14:52 之前的 `lib/client.js`
（旧构件），刷新后按新构件重绘，属于构建时序，不是渲染器缺陷。

真正的诱因是文档层：`thesis-writing` 的 `references/06-quote-revision.md` 还停在旧设计——
整篇按「`visualize` 内联 HTML 模板 + postMessage 回传」写，而 SKILL.md 第七节早已改成
`rs_revision_card`；两套机制并存，模型在「手写 HTML」「只写文字」「调工具」之间取舍，就选了最省事的那个。

修法：

1. `references/06-quote-revision.md` 全文重写，卡片只留 `rs_revision_card` 一条通路，
   删掉 HTML 模板、postMessage、iframe、`visualize` 的全部描述；
2. `SKILL.md` §7.3 与系统提示段 `research-studio/thesis-writing` 都加硬规则——
   **没调用工具就等于没有卡片**，正文里不得写「已放进卡片」，卡片确实没渲染时直说并把全文贴成文字；
3. `rs_revision_card` 的 `description` 末尾加同一条硬规则，模型在工具表里就能读到；
4. `test/host.mjs` 加三条回归断言：工具描述、系统提示段落、段落名分别含这条规则。
   `thesis-writing` 在 `~/.dsh/skills/` 与插件 `lib/skills/` 各有一份，两份已同步为同一内容。

宿主侧改动（`lib/index.js`）要重启 dsh 才生效；技能文件下次加载技能即生效。

## 2026-11-11 · 结案：整块移除卡片功能

上面那条「加硬规则」只治了措辞，治不了根——同一天 15:50 那轮确实调用了工具、result meta 完整
（`file=第六章.md, line=967, variants=2`），用户界面上仍然什么都没有：页面从早上开着，跑的是旧构件，
而 toolview 只在页面加载时注册。在一个新加载的页面里同一张卡是正常的（量到 `639×151`、两个标签页）。

结论是这层依赖不值得留：卡片唯一不可替代的能力是「就地改稿再回传」，实际用法是看完直接说 A / B。

移除范围：

| 删除 | 内容 |
|---|---|
| 宿主 | `rs_revision_card` 工具注册（~137 行）、`/research-studio/card` 路由、`lib/cards/revision.html` |
| 客户端 | `src/client/80-card.js`（246 行）、`.rs-card*` 与 `.rs-set-card-*` 样式（39 条）、设置页预览组、`installRevisionBridge` + `BRIDGE_*` + `bridgeSourceOk` + `replaceParagraph`（卡片专用） |
| 提示词/技能 | 系统提示段改为「修改内容 = 引用块」；SKILL.md §7.3 重写；`06-quote-revision.md` 重写；删 `card-styles.md` |
| 测试/脚本 | 两份预览页、`scripts/preview-card-styles.mjs`、smoke/host 里全部卡片断言（改为「不再注册」的守门断言） |

替换后的输出样式：第一拍 `修改方案和理由` 表格 → `**修改内容**` 后接引用块（一段一行，行内公式照写）→
多方案每案一块、块前小标题带「推荐」→ 表格行/题注/公式行用四空格缩进块。确认后才 `edit` 落盘。

守门断言：`test/host.mjs` 检查工具不再注册、提示词里出现引用块规范且不含工具名；
`test/smoke.mjs` 检查 toolview 不再注册。三条断言都过，`npm run verify` 全绿。