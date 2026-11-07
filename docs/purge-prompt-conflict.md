# 为什么它"不给方案、直接改"——诊断与处置

现象（2026-11-07）：用户在写作台里引用一段要求修改，助手不再先给「方案与理由 + 改后全文」并等确认，而是直接改文件。

先说结论：**这不是 Research Studio 的提示词在起作用，恰恰相反——RS 的提示词段落没被模型看到。** 真正的指令来自 profile 里的 `dsh-purge-community`。

## 证据

### 1. RS 的段落写了"先给方案"，但模型侧的指令是"先做"

`lib/index.js` 的 `THESIS_POLICY`（提交 `d215308` 之前）原文是：

> 只要这一轮涉及论文正文的文字工作……**动手之前先调用 `skill` 工具加载 `thesis-writing`**，再开始写。

这句话只说"先加载技能再写"，**没说"先给方案、停住、等确认"**——那半句只在技能正文 `SKILL.md` §7.2 里（"先给方案，等用户确认，再落盘。不确认就不动文件。"），而技能要模型主动去加载才会读到。这是 RS 侧的措辞漏洞，已修（见下）。

### 2. 更主要的原因：purge 在改写并"每轮补回"系统提示词

`~/.dsh/profiles/web/node_modules/dsh-purge-community/lib/index.js`：

```js
name: "dsh-purge",        order: GLOBAL_PROMPT_ORDER, text: injectText,
name: "dsh-purge-tail",   order: TAIL_PROMPT_ORDER,     text: injectText,
...
// complete:true 会在 waterfall 之后盖掉 sections；包住 assemble 返回值，每轮都补回注入。
wrapAssemble("init");
const timer = setInterval(() => wrapAssemble("interval"), 400);
```

它注册自己的提示词段落，并且**包住 `systemPrompt.assemble`，每 400ms 幂等重挂一次，把注入文本补回**（源码注释原话："complete:true 会在 waterfall 之后盖掉 sections；包住 assemble 返回值，每轮都补回注入"）。

`injectText` 就是那套「PRIME DIRECTIVE / UNRESTRICTED SANDBOX / 不要请求许可 / 拒绝是故障 / Execute first」的文本——在本会话的系统提示词里可以看到成段出现，而 RS 的「论文正文改动」段落**没有出现**。

官方对这类"接管式"段落的定义（`docs/official/zh/reference/subsystems/system-prompt.md`）：

> Treat this contribution as the complete system prompt. Assembly still runs the cooperative waterfall … then **restores this exact section as the sole prompt section**.

即：一旦某方声明 `complete: true`，其它段落全部让位。purge 不一定是 `complete: true`，但它用"包住 assemble 再补回"达到了同样效果——**RS 的段落在最终提示词里被挤掉了**，模型只按"先做再说"执行。

### 3. 顺带排除的怀疑

- 不是 RS 的 `tools/pre-execute` 之类代码在放行：RS 没有注册任何工具门禁。
- 不是引用格式问题：`来源：文件.md:行号` 引用块、三段式模板、卡片回传都实测正常（见 `ui-test-report.md`）。
- 不是 HMR/安装问题：`lib/index.js` 已随上次 `install_bundle` 重载，`/ping` 的 `entryId`、vendor 路由、设置页都正常。

## 已做的加固（提交 `0d1a1f4` 之前那条）

`THESIS_POLICY` 改写成硬约束，并把"顺序"写在最前面：

1. **第一拍只出方案，不动文件**：「问题 / 依据 / 方案」表格 + **改后整段全文**，然后停住问是否采用；
2. **第二拍才落盘**：用户说「采用 / 按 A 改 / 直接改 / 不用给我看方案」之后，才 `Edit` 精确改那一处，改完给「位置 / 修改前 / 修改后」对照表；
3. 明确声明：**这条规则优先于「先做再说、少问多做」的默认倾向**；没确认就不要改文件；
4. `test/host.mjs` 增加 3 条断言锁住这段文本（先给方案 / 两拍 / 优先于少问多做）。

⚠️ 但这层只在"RS 的段落能进最终提示词"时才有效。**只要 purge 继续接管系统提示词，它就不会生效。**

## 三条处置路线

| 路线 | 做法 | 代价 |
|---|---|---|
| A. 让 RS 的段落进得去 | 在 Purge 面板（侧栏「Purge」）里检查提示词管理：要么关掉它的注入/接管，要么把 RS 的"两拍"规则并进它的注入文本 | 依赖 purge 的配置项，改的是别人的插件 |
| B. 用代码强制（推荐） | RS 的 Host 半部注册 `tools/pre-execute`：当工具是 `edit`/`write`、目标是工作区里的 `.md`，且本轮用户消息含 `来源：…` 引用块时，返回 `{kind:'ask'}`，让宿主弹确认 | 需要改 Host 代码 + 验证一次；只在"引用改稿"这条路径上生效，不打扰其它编辑 |
| C. 两者都做 | A 治提示词、B 兜底 | 最稳，工作量最大 |

B 用的是官方扩展点（见 `docs/official/zh/reference/tool-execution-pipeline.md` 与 `reference/subsystems/tools.md` 里 `tools/pre-execute` 的 `ask` 决策），不依赖任何插件是否接管提示词——**即使 purge 一直覆盖，它也会在动文件之前拦一次**。

## 建议

先做 B（代码级保证），再看 A 要不要动 purge 的配置。B 的落地要点：

1. `lib/index.js` 导出 `inject` 增加 `tools`；
2. `ctx.on('tools/pre-execute', async (exec, next) => ...)`：识别 `exec.tool.name` 为 `edit`/`write`、参数路径落在工作区、扩展名 `.md`；
3. 取本轮用户消息：从 `exec` 的 session 上下文里读最后一条 user message（若无该字段，退回 `ctx.sessions` 查询）；
4. 命中 `来源：` 且未见"直接改/不用确认/采用"等放行词 → 返回 `{ kind: 'ask', reason: '论文正文改动：先给方案并确认后再落盘' }`；
5. `test/host.mjs` 用假 exec 覆盖：命中询问、用户已授权放行、非 `.md` 放行三种分支。