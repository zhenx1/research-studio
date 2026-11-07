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