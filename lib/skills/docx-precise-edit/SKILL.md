---
name: docx-precise-edit
description: 精确、可验证地修改既有 .docx 文件（论文、报告、合同等已排版文档）的文字、段落、表格与 MathType 公式。当用户要求"改这份 Word 文档里某段""把第二章小结改一下""替换文档里的某句话""改表格内容""把两段合成一段""删掉这一段""批量改这几处""把这个公式改一下""末尾加一个带编号的公式""删掉那个公式""公式编号乱了重排一下"，且文档已含图片/表格/公式/自定义样式时必须使用本技能。文字走 XML 级精改（图片不重编码、下标/上标/局部粗斜体/域不被拍平、未授权段落零改动），MathType 公式走独立的 Word 宏通路（增删改查 + 编号重排 + 渲染级验证），两段之间用审计脚本交接；另附粘贴文字体检。不适用于从零生成新文档。
agent_created: true
---

# docx 精确修改

## 这个技能解决什么

改一份已排版的 .docx，有五个坑会静默发生，等发现时已经改了几十处。

**坑一：整包重写导致图片重编码。** 用 Word COM（或任何"打开—另存"路径）保存，Word 会重新编码 `word/media` 下的图片。实测一份 7.08 MB 的学位论文章节保存后变成 4.38 MB，图片字节不再与原件一致。

**坑二：整段赋值导致 run 合并。** 把一段文字一次性赋给段落，段内所有 `w:r` 会被并成一个，`π1` 的下标、局部粗体斜体、域代码随之消失。段落级格式（缩进、行距）看着还在，行内格式已经没了。

**坑三：下标被写成"小字"。** 聊天窗口里的 `π₁`、`CH₄` 用的是 Unicode 上下标字符（U+2081、U+2084），粘进 Word 只是小一号的普通字，不是 `vertAlign=subscript`。看上去像、打印出来不对。

**坑四：改动漏一处、多一处都不自知。** 论文里一次改十几处，靠肉眼核对等于没核对。

**坑五：公式对象里一个字都没有。** Word 里的公式分两种，处理方式完全不通用：

| 类型 | 特征 | 内容形态 | 怎么改 |
|---|---|---|---|
| MathType 对象 | 双击弹出 MathType 独立窗口 | OLE（`Equation.DSMT4`）+ MTEF 二进制 | 只有 Word 宏通路，`mathtype_ops.py` |
| Word 自带公式 | 双击在页面上就地编辑 | OMML（`m:oMath`） | XML 通路，`docx_wt_edit.py` |

对 MathType 对象改 `w:t` 是无效的——它没有 `w:t`。而对 OMML 用 MathType 那套也不行。搞错对象，改十遍也不会变。

前四个坑的对策依次是：只替换 `word/document.xml`、其余 zip 条目字节拷贝；只动 `w:t` 里的字、其余节点原样；用 `_{1}` / `^{4}` 标记生成真下标；审计脚本把"没改坏"变成可测量的结论。第五个坑的对策是分通路加分段审计。

## 何时使用

- 用户指着一份已排版的 .docx 要求改某段、某句、某表格单元格
- 需要拆段、合段、插入、删除段落
- 一次要改多处（表号顺次改、图号重排、若干段替换）
- 文档含图片、表格、公式、题注、交叉引用、自定义段落格式
- **文档里有 MathType 公式对象，要改内容、加带编号的公式、删公式、重排编号**
- **不确定公式是 MathType 还是 Word 自带**，需要先判定
- 改完需要向用户证明"只改了该改的地方"
- 用户说"发我文字我自己贴进 Word"，需要先给文字做体检

## 何时不用

- 从零生成新文档 → 用文档创作类技能
- 纯格式转换（docx→pdf）→ 直接转换
- 需要重排整章、更新目录页码、刷新题注编号 → 用 Word 更新域，放最后一步
- MathType 没装、或 Word 里没有 `MathType Commands 2016.dotm` → 公式部分无法处理，只能改文字

## 能力清单

`scripts/docx_wt_edit.py` —— 文字、段落、表格

| 子命令 | 用途 | 何时用 |
|---|---|---|
| `locate` | 定位段落，打印路径、run 切分、行内标记 | 任何改动前先看一眼 |
| `replace` | 单个 run 内替换文字 | 改几个字，且目标落在单个 run 内 |
| `rewrite` | 整段改写，字符级 diff 回填，未改动的字保持原 run 与格式 | **整段重写的默认选择** |
| `set` | 整段覆盖，用 `_{x}` / `^{x}` 声明下标 | 原文格式本来就乱、需要重建时 |
| `split` | 在锚点处把一段拆成两段 | 一段里塞了两层意思 |
| `merge` | 与下一段合并，可加连接词 | 两段该并成一段 |
| `insert` | 在目标段前/后插入新段（继承 pPr 与 rPr） | 补过渡句、补说明段 |
| `delete` | 删除整段（含公式/图片的段落默认拒删） | 删冗余段 |
| `apply` | JSON 计划批量执行，全部成功才写盘 | 一次改十几处的场合 |

`scripts/mathtype_ops.py` —— MathType 公式对象（`Equation.DSMT4`）

| 子命令 | 用途 | 读/写 |
|---|---|---|
| `probe` | 只读 XML 判定有没有 MathType 对象，**不启动 Word**，约 0.2 秒 | 只读 |
| `inspect` | 结构体检 + 公式地图（序号、段落、位置、版式）+ 存结构基线，启动 Word | 只读 |
| `list` | 逐个导出 MathML 与 LaTeX，核对内容 | 只读 |
| `replace` | 原位替换第 N 个公式，版式自动跟随原段 | 写 |
| `add-numbered` | 追加右编号独立行公式，沿用模板段的 tab 位与对齐 | 写 |
| `add-inline` | 在锚点文字前/后插行内公式 | 写 |
| `delete` | 删第 N 个公式，`--with-para` 连整段删 | 写 |
| `renumber` | 只更新 MTPlaceRef 编号域，不碰目录与题注 | 写 |
| `verify` | 结构对比基线 + XML 缓存编号 + PDF 渲染编号 | 只读 |
| `apply` | JSON 计划批量执行，失败零改动 | 写 |

`scripts/docx_audit.py` —— 改动前后对照

| 子命令 | 用途 |
|---|---|
| `snapshot` | 存基线：段落文本、段落格式、行内格式指纹、图片 md5、表格数、域与对象计数 |
| `check` | 对比十项，逐条 PASS/FAIL，可输出 markdown 改动报告 |
| `captions` | 图/表题注编号连续性、重复、正文引用是否有对应题注 |

`scripts/docx_paste.py` —— 发文字给用户自己贴之前

| 子命令 | 用途 |
|---|---|
| `check` | 检查 Unicode 假下标、数字单位空格、全角字母、冒号引出下文、半角标点 |
| `fix` | 转成 `_{x}` 标记并修正常见排版问题，输出可直接粘的文字 |

## 标准流程

### 0. 分流：文档里有没有 MathType 对象

**先跑 `probe`，不要直接 `inspect`。** `probe` 只读 zip 里的 XML，不启动 Word、不碰 MathType，任何情况下都能执行（文档被 Word 占用、MathType 未装都不受影响）：

```bash
python scripts/mathtype_ops.py probe 目标.docx
```

输出里就有「MathType 对象 N 个（XML 口径）」。

- **N = 0** → 纯文字活，直接走第 1 步，本节和公式部分全部跳过。整条链路（locate/replace/rewrite/apply/audit）都是纯 XML 操作，一次 Word 都不用开
- **N > 0** → 先判断这次要不要动公式：
  - 只改文字，公式一个字都不碰 → 仍走第 1 步，`probe` 的结果记下来备用即可。`docx_wt_edit.py` 遇到含公式的段落会拒绝结构操作，正好是一道保险
  - 要动公式 → **先做公式，再做文字**，理由见下一节。此时才需要 `inspect`（启动 Word，约 10 秒）拿公式地图

`probe` 数的是 `<o:OLEObject ProgID="Equation.DSMT4">`，与 Word 口径在正文公式上一致（已在 8/65/95 个公式的三份文档上核对）。它同时报出非 MathType 的 OLE 对象（嵌入表格等），这些本工具不处理。

`inspect` 顺带给了每个公式的序号、所在段落、字符区间和版式（display/inline），后面所有公式操作都以这个输出为参照。

### 0.1 公式与文字都要改时，先公式后文字

MathType 的写操作只能由 Word 完成，而 Word 保存会整包重存——它会重画所有 `.wmf` 公式预览图，也可能重编码位图。这跟本技能"只替换 `document.xml`、其余字节拷贝"的原则天然冲突，所以两者不能混在一次里做。

正确的六步：

```bash
# 1. 存基线 A
python scripts/docx_audit.py snapshot 目标.docx -o baseA.json

# 2. 改公式（Word 宏通路）
python scripts/mathtype_ops.py apply 目标.docx --plan 公式计划.json

# 3. 与基线 A 比对，确认位图没被重编码
python scripts/mathtype_ops.py verify 目标.docx --baseline baseA.json

# 4. 重新存基线 B —— 这一步不能省
python scripts/docx_audit.py snapshot 目标.docx -o baseB.json

# 5. 改文字（XML 通路）
python scripts/docx_wt_edit.py apply 目标.docx --plan 文字计划.json

# 6. 以基线 B 审计
python scripts/docx_audit.py check 目标.docx --baseline baseB.json --expect-changed "…"
```

第 3 步看什么：`公式预览图 wmf/emf` 有变更属正常；一旦出现 `★位图` 变更，说明正文插图被 Word 重编码了，要停下来查，别继续往下做。

第 4 步为什么不能省：加删公式会让 `fldchar`、`instr`、`objects` 三个计数变化（一个右编号公式带 3 个域）。拿基线 A 去审文字改动，这三项必然 FAIL，真正的问题会被淹在噪声里。

### 1. 定位（文字）

```bash
python scripts/docx_wt_edit.py locate 目标.docx --find "锚点关键词"
```

输出形如 `命中 p[171]，278 字，9 个 run`，以及每个 run 的区间与标记（`vertAlign=subscript`、`i`、`ascii=Times New Roman`）。表格里的话路径形如 `t[0]/r[1]/c[3]/p[0]`。

先看 run 切分再决定方法。目标文字落在单个 run 内 → `replace`；跨 run 或要整段重写 → `rewrite`。**有下标就直接用 `rewrite`，不要用 `set`。**

### 2. 存基线

```bash
python scripts/docx_audit.py snapshot 目标.docx -o base.json
```

必须动手前做，且与目标文件同目录（审计按路径找基线文件）。如果这次也动了公式，基线要在公式改完之后重新存一次。

### 3. 备份

docx 不进版本控制（本项目 md 走 git，docx 走 `论文草稿\_docx备份\`）。改前复制一份，命名 `章名_YYYYMMDD_HHMM.docx`。

### 4. 改

整段改写（推荐）：

```bash
python scripts/docx_wt_edit.py rewrite 目标.docx --find "锚点" --text "新的一段话，π_{1}~π_{5} 保留为下标"
```

只换几个字：

```bash
python scripts/docx_wt_edit.py replace 目标.docx --find "锚点" --old "旧片段" --new "新片段"
```

改表格单元格：

```bash
python scripts/docx_wt_edit.py replace 目标.docx --path "t[0]/r[1]/c[1]/p[0]" --old "144" --new "150"
```

结构调整：

```bash
python scripts/docx_wt_edit.py split  目标.docx --find "（2）" --at "其中"          # 拆
python scripts/docx_wt_edit.py merge  目标.docx --find "基础实验" --sep "，且"      # 合
python scripts/docx_wt_edit.py insert 目标.docx --find "见表2-5" --text "…" --position after
python scripts/docx_wt_edit.py delete 目标.docx --find "重复的那段"
```

一次改多处（推荐先干跑）：

```bash
python scripts/docx_wt_edit.py apply 目标.docx --plan plan.json --dry-run
python scripts/docx_wt_edit.py apply 目标.docx --plan plan.json
```

`plan.json` 形如

```json
{"ops":[
 {"op":"rewrite","path":"p[143]","text":"YC1共设置12组工况，其中…"},
 {"op":"replace","path":"t[0]/r[1]/c[1]/p[0]","old":"钻头直径","new":"钻头外径"},
 {"op":"insert","path":"p[85]","text":"式中各符号含义见表2-1。","position":"after"},
 {"op":"split","find":"（2）","at":"其中","mode":"before"}
]}
```

`apply` 是原子的：任一条失败，全部不写盘。`path` 型目标在开工前一次性解析成节点引用，所以同一计划里插入/删除不会让后面的序号漂移。

### 4b. 改公式

按用户的话选，不要一律用 `replace`：

| 用户说 | 命令 |
|---|---|
| "把这个公式改成…" | `replace --index N --latex "…"` |
| "末尾加两个带编号的公式" | `add-numbered --latex "…" --latex "…"` |
| "在这句话后面插个公式" | `add-inline --anchor "那句话的尾巴" --after --latex "…"` |
| "删掉这个公式" | `delete --index N` |
| "这一段连公式都不要了" | `delete --index N --with-para` |
| "编号乱了重排一下" | `renumber` |
| 一次改好几处 | `apply --plan plan.json` |

`replace` 不用手写 `--display`，按原段版式自动判断（有 MTPlaceRef 域或多个 tab 就是独立行）。

批量计划形如

```json
{"ops":[
 {"op":"add_numbered","latex":"\\varepsilon = \\Delta L/L"},
 {"op":"replace","index":2,"latex":"A^T Y<0"},
 {"op":"delete","index":5,"with_para":true},
 {"op":"add_inline","anchor":"一致性","after":true,"latex":"\\lambda=0.75"}
]}
```

三条规则：`index` 一律写"操作前的序号"（工具先解析成字符位置再降序执行，不会漂移）；不要手写 `renumber`（成功后自动重排）；先 `--dry-run` 看解析出的位置对不对。

锚点可能命中多处。`add-inline --anchor "一致性"` 默认取第 1 处，而你要插的可能是第 3 处——先用文字通路的定位看全：

```bash
python scripts/docx_wt_edit.py locate 目标.docx --find "一致性"
# 提示: 共 3 处命中，已取第 1 处（p[75]）；其余: p[117], p[171]
```

然后 `add-inline --anchor "一致性" --occ 3 --after`。

**注意两套段落号不能混用**：`docx_wt_edit.py` 的 `p[N]` 从 0 开始、只数 `body` 直属段落（不含表格单元格），`mathtype_ops.py` 的 `p[N]` 从 1 开始、连表格单元格和文本框一起数。文档里一有表格两者就错开。定位公式锚点时只信 `--occ` 和锚点文字，不要拿文字脚本的 p 号去填公式脚本的参数。

### 5. 审计

文字改动：

```bash
python scripts/docx_audit.py check 改后.docx --baseline base.json \
  --expect-changed "第（2）条的关键词" --expect-changed "钻头外径" \
  --report 改动报告.md
```

十项检查，逐条 PASS/FAIL：

1. 图片 md5 全部相同
2. 表格数、图片数不变
3. 域字符、域指令、公式/嵌入对象计数不变
4. 只有命中 `--expect-changed` 的段落变了（正文与表格单元格分别比对）
5. 变化段落的缩进/行距/对齐/字号/样式未变
6. **下标/上标 run 数不减少**（减少即被拍平）；斜体、粗体、西文字体变化给 WARN
7. run 结构是否被合并
8. `officecli validate` 错误数不增加（可选）
9. 表格单元格段落数不变
10. 段落变化全部被声明

`--expect-changed` 是核心：每个允许变化的段落都必须列进去，漏列一处就 FAIL 并打印具体段落。同一个关键词同时覆盖正文与单元格。

公式改动：

```bash
python scripts/mathtype_ops.py verify 目标.docx --baseline base.json
```

四个口径一起看：

| 口径 | 判断标准 |
|---|---|
| 表格数、图片数 | 必须不变 |
| `ole` / `embeddings` | 变化量等于增删的公式数 |
| `公式预览图 wmf/emf` vs `★位图` | wmf 变了正常；位图变了说明插图被重编码，要查 |
| 编号 | XML 缓存值与 PDF 渲染值都从 (章-1) 连续，且彼此一致 |

编号不过关就不算改完。"屏幕看着对、导出后不对"是真实发生过的。

### 6. 交付

报告审计结论与逐段改动（`--report` 生成的文件可直接给用户看），不罗列原始数字。若项目同时维护 md，把改动同步回 md 并提交。

## 行内格式约定

新文字里的上下标用标记声明，由脚本生成真正的 `vertAlign` run：

- `π_{1}` → π 后跟下标 1
- `10^{2}` → 10 后跟上标 2
- 要写成文字本身时加 `--no-markup`

`rewrite` 只在受影响的 run 内插入带格式的新 run，未改动的字仍留在原 run，因此下标、局部斜体、西文字体全部保住。

公式不用这套标记——`add-inline` / `replace` 传的是 LaTeX，由 MathType 自己解析成结构化对象，上下标是对象内部的布局，不是 run 格式。

## 硬性规则

- **不整包重写。** 除非必须更新域或改公式，否则不用 Word COM 保存；确需时放到所有文字改动之前，作为独立一段。
- **整段改写优先 `rewrite`，不用 `set`。** 段内有下标、局部斜体、域代码时，`set` 一律丢格式。
- **`--expect-changed` 与改动一一对应。** 少写一个关键词，审计就失去意义。
- **审计不过不算改完。** 任一项 FAIL 就回到第 4 步，不用"看起来没问题"代替。
- **含公式、图片、超链接、书签的段落不动结构。** 脚本会拒绝，别用 `--force` 硬闯；真要删这种段落，用 `mathtype_ops.py delete --with-para` 走 Word 通路。
- **公式与文字都改时，先公式后文字，中间重存基线。** 否则域计数变化会让审计失真。
- **给用户粘贴用的文字先过 `docx_paste.py check`。** Unicode 上下标、单位空格、冒号引出下文，这三样是返工的主要来源。
- **备份先于动手。** 用户声明的只读稿即使被要求也不写入，改为输出副本。

MathType 专有的硬性规则：

- **不要试图用 MTAPI 写公式。** 三个 Input Translator 一律返回 -8，`MTXFormSetTranslator` 对它们假成功。
- **`MTXFormSetTranslator` 的第一个参数必须是 4。** 传 0 时 translator 不生效，导出全是 `\text{}`。
- **宏名是 `MTCommand_TeXToggle`**，大写 T。调用前必须先 `Run("Main")` 和 `Run("IsDLLVersionOK")`。
- **Toggle 只认定界形式**：独立行 `\[...\]`，行内 `$...$`。裸 LaTeX 不转换。
- **编号只认渲染值。** `Field.Result.Text` 读不到 MACROBUTTON 的缓存编号，导 PDF 核对。
- **`add-numbered` 不是凭空插段落**，它复制最后一个右编号公式段当模板。文档里一个右编号公式都没有时会报错，这时要先用 Word 手工做一个样板。
- **路径一律 `os.path.normpath`。** Word COM 不认正斜杠，也不认相对路径。

## 常见坑

| 现象 | 原因 | 处理 |
|---|---|---|
| `replace` 报"不是单个 run 内的连续文本" | 目标文字跨 run（Word 常在格式边界断 run） | 改用 `rewrite` |
| 审计 FAIL「下标 run 4 -> 0」 | 用了 `set` 或 Word 里手工删改 | 重新用 `rewrite`，或在 `--text` 里写 `_{}` |
| 粘进 Word 的下标是小一号的字 | 源文字用了 Unicode U+2080 段字符 | `docx_paste.py fix` 转标记，或用 `rewrite --text` 写 |
| 删段落报"含公式/嵌入对象" | 该段是 MathType 或 OMML 公式（文本为空） | OMML 用 `--force`；MathType 改用 `mathtype_ops.py delete --with-para` |
| 多张图里只有一张 md5 变了 | Word 重存时只重编码了它 | 审计会精确指出文件名 |
| `officecli set` 报 Updated 但文件没变 | resident 会话未冲写 | 必须 `open` → `set` → `close` |
| 写入报"文件被占用" | Word/WPS/预览面板锁着 | 脚本会先报锁文件名，关掉再跑 |
| 题注编号跳号 | 改图/表时手动改了编号 | `docx_audit.py captions` 体检，再用 Word 更新域 |
| `captions` 报图号大量重复 | 旧版正则把「图3-3给出了…」「图3-9（a）表明…」这类正文引用算成题注 | 已在 `CAP_RE` 加 `(?=\s|$)` 断言（图号后须跟空白），2026-11-05 修正；若仍误报先看是否图号后紧跟汉字 |
| 公式区域改了没反应 | 当成 OMML 处理了，实际是 MathType 对象 | 先 `mathtype_ops.py probe` 确认类型 |
| 公式导出全是 `\text{...}` | `MTXFormSetTranslator` 的 flags 传了 0 | 改 4 |
| 宏调用报 `0x800A141F` / 找不到宏 | 没初始化，或名字拼成 `OnTexToggle` | `Run("Main")` + `IsDLLVersionOK`；宏名 `MTCommand_TeXToggle` |
| Toggle 后没变化，正文留下 `\[...\]` | 裸 LaTeX，或没选中定界文本 | 加定界符，选中整段 |
| 追加公式后末尾多空段 | 复制整段会带段落标记 | 已内置 `trim_trailing_empty` |
| 编号乱跳 2、8、11… | 域里是历史缓存值 | `renumber` 后导 PDF 复核 |
| `list` 某个公式 MathML 为空 | 剪贴板时序抖动 | 已内置重试 |
| 删公式后编号域空了 | `--with-para` 连编号域所在段一起删了 | 想保留编号就只删对象 |

文字部分的命令细节与 XML 配方见 `references/methods.md`，失败案例见 `references/pitfalls.md`；MathType 部分见 `references/mathtype-methods.md` 与 `references/mathtype-pitfalls.md`。
