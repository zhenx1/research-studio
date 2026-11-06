# MathType 失败记录

> 本文件是 `docx-precise-edit` 技能的公式部分。文字部分的失败案例见 `pitfalls.md`。

按时间顺序，都是这次真实踩过的。每一条都记下"当时的判断"和"真相"，因为错误的中间结论比失败本身更贵——它会让人在死路上继续走。

## 一、九个错误判断

### 1. "MCP 服务已经实现了写入"

**当时**：`word-mathtype-mcp` 有 32 个工具，读写接口齐全，往返空转（读出来原样写回）15/16 张图片字节一致，看起来是通的。
**真相**：只有"原样写回"通。任何改内容的写入都会把 LaTeX 当纯文本塞进对象，预览图从 775×150 变成 9,185×155，WMF 里是裸 XML。
**代价**：在"API 能写"的假设下多试了 4 种输入格式（latex / mathml / serialized_latex / 改 MTEF 尾部），全部产废文件。

### 2. "`MTXFormSetTranslator` 是 2 个参数"

**当时**：MCP 封装里传 2 个参数，调用成功；我照着抄，判断参数个数是对的。
**真相**：确实是 2 个参数，但第一个是 **flags**，必须传 4。传 0 时函数返回 0（成功），translator 却不生效。
**代价**：这是整件事的核心 bug，却被"返回 0"掩盖了两个多小时。凡是以"字符指针"为参数的 API，都要警惕"成功返回但没干活"。

### 3. "`MTCommand_OnTexToggle` 是宏名"

**当时**：从记忆和几个博客里拼出来的名字，调用报 `com_error (-2147352567)`。
**真相**：宏名是 `MTCommand_TeXToggle`，**T 大写**。且调用前必须先 `Run("Main")` 和 `Run("IsDLLVersionOK")`，否则同样报错。
**代价**：一度判断"Word 宏这条路也不通"，差点放弃唯一可行的通路。最后是从 `felimet/mathtype-for-word` 的源码里 grep 出来的。

### 4. "转换失败是因为 MathType 没授权"

**当时**：连续失败，注册表里 `OutputTranslator = LaTeX.tdl` 而 `LaTeX.tdl` 调用返回 -8，怀疑是未授权导致功能受限。
**真相**：`LaTeX.tdl` 返回 -8 是因为它是 Output 型，用在了 input 位置。授权没问题，MathType 主进程一直正常在跑。

### 5. "转换器文件缺失"

**当时**：怀疑 `Translators` 目录不完整。
**真相**：278 个 `.tdl` 全在。缺的不是文件，是理解——`Output Translator` 和 `Input Translator` 是两类东西，文件名看不出来，得看文件首行。

### 6. "Input Translator 用绝对路径就能加载"

**当时**：`MTXFormSetTranslator(4, r"E:\...\Presentation MathML input.tdl")` 返回 -8，试了相对名、纯文件名、加引号。
**真相**：MTAPI 的读写方向不对称，input 方向压根没实现。slot 0–7 × `in_format` 1–20 全枚举过，只有 4 和 7 可用，都是 output。
**结论**：这条是死路，写进文档就是为了以后不再试。

### 7. "公式修改失败了"

**当时**：删掉旧对象再插新对象，`InlineShapes` 计数 15 → 14 → 15，我写的判断条件是"计数变化即为失败"，打印出"失败"。
**真相**：操作本身完全成功。判断条件写错了，多花一轮去核实。

### 8. "编号缓存在 `w:t` 里"

**当时**：写了个脚本按 `fldChar separate` 之后找 `w:t`，全是空。
**真相**：编号整个（含括号和数字）都在 `w:instrText` 里，是 MACROBUTTON 域的指令区。按 `w:t` 找永远找不到。

### 9. "XML 里读不到编号，只能导 PDF"

**当时**：上面第 8 条失败后的结论。
**真相**：能读到，只是位置找错了。抓 `instrText` 剔掉 `SEQ*`/`MACROBUTTON*` 剩下的字面量拼起来就是 `(2-1)`。这一条让 `verify` 快了一个数量级。

## 二、五个实现坑

### 1. LaTeX 导出带注释头，正则吞正文

```python
# 错：会把后面所有内容一起删掉
body = re.sub(r"%\s*MathType!MTEF.*", "", tex, flags=re.S)

# 对：按行过滤
lines = [ln for ln in tex.splitlines() if not ln.lstrip().startswith("%")]
```

新建对象的导出结果首行是 `% MathType!MTEF!2!1!+- ...`，用 `re.S` 的 `.` 会跨行匹配到结尾，`list` 命令的输出全空。

### 2. 复制公式段粘贴，末尾多出空段

复制 `Paragraphs(n).Range` 会连段落标记一起复制（**必须这样**，否则 `pPr` 的 tab 位带不过去）。粘贴到文末时，`TypeParagraph()` 先建了一个空段，粘进来的段自带一个标记，于是每次粘贴多一个空段。两次追加就多两个，肉眼在一份 25 页文档的末尾根本看不出来。

处理：`trim_trailing_empty`，从后往前删"纯空且不含对象和域"的段落。

### 3. Word COM 不认正斜杠路径

`Documents.Open("D:/a/b.docx")` 在部分调用路径下会失败或打开错误文件。一律 `os.path.normpath(os.path.abspath(p))`。

顺带一个：在 `python -c "..."` 里写 Windows 反斜杠路径，会被 shell 的转义规则吃掉。老老实实写脚本文件。

### 4. `Field.Result.Text` 读不到编号

编号不在 result 区（`fldChar separate` 到 `fldChar end` 之间），而在 instruction 区的字面量里。`Result.Text` 返回空串不报错，很容易误判成"这段没有编号"。

### 5. 剪贴板时序抖动

`shape.Range.Copy()` 之后立刻 `MTXFormEqn(-2, ...)`，偶发读到空。不是每次都发生，8 个公式里大概 1 个。

处理：重试（重新 Copy，间隔 0.15s / 0.3s），以"MathML 与 LaTeX 同时为空"为真失败。

## 三、流程上的教训

### 一次性脚本爆炸

这次为了探路写了 30 个 `mt_*.py`：`mt_probe.py` 到 `mt_probe6.py`、`mt_toggle_tex.py` / `mt_toggle_tex2.py`、`mt_verify.py` / `mt_verify_toggle.py`、`mt_inspect_doc.py`、`mt_locate.py`、`mt_plan.py`、`mt_do_tasks.py`、`mt_clean_tail.py`、`mt_check_tail.py`、`mt_number_report.py`……

探路阶段写一次性脚本是对的，**但任务完成后必须收敛成工具**。否则下次遇到同类需求，等于从零再来一遍，而且会重复犯同样的错。

收敛的判据是：每个脚本要么变成一个子命令，要么被证明是死路写进文档。

### 每次都重开 Word

5 项操作拆成 5 段独立执行，每段 `DispatchEx` 起一个 Word 实例再退出，冷启动累计十几秒，而且中途每一段都要重新定位段落。

正确做法是一次会话做完所有改动（`apply`），因为改动在内存里不落盘，失败还能整体回滚。

### 靠肉眼代替验证

改完之后用 `Paragraphs(i).Range.Text` 读回来核对，读到的编号是空的，于是判断"没改对"。实际渲染是对的。

**Word 的很多效果只能用渲染结果核对**（编号、字体、域、公式）。`verify` 里那一步 PDF 不是为了好看，是唯一可靠的口径。

## 四、这次没解决的

- `doc.Fields.Update()` 会不会连带重算目录和题注，没测。现在的实现是逐个 `MTPlaceRef` 更新，规避了这个风险。
- MathType 对象的 `InlineShapes` 索引在文档被外部编辑后会变，`index` 只在"打开文档 → 解析 → 执行"这一次会话内有效。跨会话请用 `inspect` 重新取号。
- 公式内容里有中文（`\text{中文}`）时，`_toggle_insert` 里 `rng.End` 的字符计数与 Python 的 `len()` 不一致。现在的实现用 `rng.End` 而不是 `len(text)`，理论上支持，但没实测过。
