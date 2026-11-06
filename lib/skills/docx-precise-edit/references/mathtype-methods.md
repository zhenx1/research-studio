# MathType 技术细节

> 本文件是 `docx-precise-edit` 技能的公式部分。文字部分的配方见 `methods.md`。

## 本机环境（2026-11-04 实测）

| 项 | 值 |
|---|---|
| MathType | 7，装在 `E:\Program Files\MathType\` |
| MTAPI 库 | `E:\Program Files\MathType\System\64\MT6.dll`（x64） |
| Word 加载项 | `%APPDATA%\Microsoft\Word\STARTUP\MathType Commands 2016.dotm`（已装，无需另配） |
| 转换器目录 | `E:\Program Files\MathType\Translators\`，278 个 `.tdl` |
| 公式 ProgID | `Equation.DSMT4` |
| Python | `C:\Python314\python.exe`（含 pywin32、lxml、PyMuPDF、Pillow） |

## 一、读取

### MTAPI 函数签名

```
MTAPIConnect(dword flags, dword timeout_sec) -> int
MTXFormSetTranslator(dword flags, char* translator_name) -> int      ← 2 个参数
MTXFormEqn(dword src, dword src_fmt, char* src_buf, dword src_len,
           dword dst, dword dst_fmt, char* dst_buf, dword dst_len,
           char* translator, void* reserved) -> int
MTAPIDisconnect() -> int
```

`src` / `dst` 特殊值：`-2` 是剪贴板，`-3` 是内部缓冲区。

### 关键：flags 必须是 4

`MTXFormSetTranslator` 的第一个参数是 `mtxfmTRANSL_INC_MTDEFAULT` 标志位，值为 4。传 0 时函数**仍然返回 0（成功）**，但 translator 不生效，`MTXFormEqn` 导出的是纯文本，整个公式被包成一个 `\text{...}`。

这就是"读出来的 LaTeX 全是 `\text{}`"和"写入后 WMF 里是裸 XML 文本"的共同根因——同一个 bug 的两个表现。

```python
dll.MTXFormSetTranslator(4, b"MathML2 (namespace attr).tdl")   # 对
dll.MTXFormSetTranslator(0, b"MathML2 (namespace attr).tdl")   # 假成功
```

### 可用的输出转换器

| 名字 | 用途 |
|---|---|
| `MathML2 (namespace attr).tdl` | 结构核对，最可靠 |
| `AMS LaTeX.tdl` | 给人看的内容摘要 |
| `LaTeX.tdl` | 同样可用，格式略有差异 |

这三个都是 **Output Translator**（文件首行写着 `MathType Output Translator`），只能 MTEF → 文本。

### 读取流程

```python
shape.Range.Copy()                                   # 把 OLE 对象放剪贴板
dll.MTXFormSetTranslator(4, b"MathML2 (namespace attr).tdl")
dll.MTXFormEqn(-2, 0, None, 0, -3, 7, buf, size, b"", None)   # -2 读剪贴板，-3 写内部缓冲
mml = buf.value.decode("utf-8", "replace")
```

**剪贴板有时序抖动**：偶发返回空串。已内置重试（重新 `Copy` 再导出，最多 3 次，间隔递增）。判断标准是 MathML 和 LaTeX 同时为空才算真失败。

LaTeX 导出结果带 `% MathType!MTEF!` 注释头。**必须按行过滤**：

```python
lines = [ln for ln in tex.splitlines() if not ln.lstrip().startswith("%")]
```

不能用 `re.sub(r"%\s*MathType!MTEF.*", "", tex, flags=re.S)`，那个正则会把后面的正文一起吞掉（`.` 配 `S` 标志会跨行匹配到最后）。

## 二、写入

### 唯一可行的通路

```
插入定界文本  →  选中这段文本  →  Application.Run("MTCommand_TeXToggle")  →  MathType 解析成 OLE
```

三个必须做对的细节：

**1. 调用前的初始化**

```python
word.Run("Main")               # 加载 MathType 的 Word 宏与 WLL
word.Run("IsDLLVersionOK")     # 返回 True 才算就绪
```

跳过这两步，`MTCommand_TeXToggle` 报 `com_error 0x800A141F`（"找不到宏"）。

**2. 宏名大小写**

是 `MTCommand_TeXToggle`，`T` 大写。写成 `MTCommand_OnTexToggle` 或 `OnTexToggle` 都会失败。

**3. 定界符**

| 目标 | 写法 |
|---|---|
| 独立行公式 | `\[` + latex + `\]` |
| 行内公式 | `$` + latex + `$` |

裸 LaTeX 文本（没有定界符）不会被转换，Toggle 静默无操作。

### 写入的原子性

`_toggle_insert` 先记录插入前后的对象数，转换成功则 +1，失败则把残留的定界文本删掉回滚。整份文档的写操作不做 `Save`，直到全部成功才 `doc.Save()`；任一步失败就 `doc.Close(False)`，改动全部丢弃。Word 的改动在内存里，`Close(False)` 就是天然的 rollback，不需要临时文件。

### 为什么不能用 MTAPI 写

`MTXFormEqn` 的 `src_fmt` 方向需要 **Input Translator**，目录里只有三个：

```
Presentation MathML input.tdl
Texvc input.tdl
HTML Input.tdl
```

`MTXFormSetTranslator(4, "Presentation MathML input.tdl")` 一律返回 **-8**（invalid translator）。slot 0–7、`in_format` 1–20 全部穷举过，只有 4 和 7 被接受，且都是 Output 型。

结论：**MTAPI 的写入方向在这台机器上没有实现**。不要在这上面继续花时间。

## 三、公式编号

### 编号段的 XML 结构

一个右编号公式段，实测（`v2test.docx`）的节点序列是：

```
<TAB> <TAB> <TAB> <OLE 对象> <TAB>
  instrText: " MACROBUTTON MTPlaceRef \* MERGEFORMAT "
  instrText: " SEQ MTEqn \h \* MERGEFORMAT "        ← 静默递增计数器，不显示
  instrText: "("
  instrText: " SEQ MTChap \c \* Arabic \* MERGEFORMAT "
  instrText: "2"                                    ← 章节号（缓存值）
  instrText: "-"
  instrText: " SEQ MTEqn \c \* Arabic \* MERGEFORMAT "
  instrText: "1"                                    ← 公式序号（缓存值）
  instrText: ")"
```

要点：

- 整个编号（含括号和数字）都写在 **`w:instrText`** 里，不在 `w:t` 里。这就是为什么按 `w:t` 找编号永远找不到。
- 数字是**缓存值**，只有域更新时才变。
- 章节号由 `SEQ MTChap \c` 提供，另一个独立的计数器；章首有一个 `SEQ MTEqn \r \h` 把公式计数器复位。

### 读编号的两种口径

| 口径 | 方法 | 含义 |
|---|---|---|
| 缓存值 | 抓 `instrText`，剔掉 `SEQ*` / `MACROBUTTON*`，剩下的字面量拼起来 | Word 打开时显示的值 |
| 渲染值 | 导 PDF，正则 `\(\s*(\d+)\s*-\s*(\d+)\s*\)` | 打印出来的值 |

两者**可能不一致**。实测过一份文档，XML 缓存是 2、8、11、12、13、16，导 PDF 却是 (2-1)…(2-6)——导出时 Word 重算了。所以验证要把两个都看一眼，不一致就说明还没真正落定。

### 更新编号

```python
for i in range(1, doc.Fields.Count + 1):
    f = doc.Fields(i)
    if "MTPlaceRef" in f.Code.Text:
        f.Update()
```

只更新这一类，不碰 `TOC`、`REF`、题注。**不要**用 `doc.Fields.Update()` 一把梭，会把目录和交叉引用一起重算，可能引入新问题。

`doc.Fields` 能枚举到嵌套域里的 `MACROBUTTON`，这是可行的；但 `Field.Result.Text` 读不到编号（编号不在 result 区，在 instruction 区的字面量里）。

## 四、右编号公式段的版式

从实测 XML 提取的 `pPr`：

```xml
<w:pPr>
  <w:tabs>
    <w:tab w:val="center" w:pos="3960"/>   <!-- 居中对齐点 -->
    <w:tab w:val="right"  w:pos="7920"/>   <!-- 右对齐点（编号贴右边） -->
  </w:tabs>
  <w:spacing w:beforeLines="10" w:before="31"
             w:afterLines="10"  w:after="31"
             w:line="312" w:lineRule="auto"/>
  <w:jc w:val="both"/>
  <w:rPr><w:kern w:val="2"/><w:sz w:val="24"/><w:szCs w:val="32"/></w:rPr>
</w:pPr>
```

内容用 `<w:tab/>` 把公式推到居中位、把编号推到右对齐位。公式那个 run 还带 `w:position w:val="-12"`（基线下移 12 半磅），是为了和编号基线对齐。

**所以新增公式不能凭空造段落**：`add-numbered` 复制最后一个右编号公式段当模板，就是为了继承这套 `tab` 位。自己新建空段落再插公式，公式会左对齐、编号跑到下一行。

复制时**必须连段落标记一起复制**（`Paragraphs(n).Range`，不减去 1），否则 `pPr` 不带过去。代价是粘贴后会多一个空段落，用 `trim_trailing_empty` 清掉。

## 五、位置解析与执行顺序

批量操作里 `index` 会漂移：删掉第 2 个，原来的第 5 个就变成第 4 个。

处理办法是**先解析、后执行**：

1. 打开文档，一次性把所有 `index` / `anchor` 解析成**字符位置**
2. 按位置**降序**排序
3. 依次执行。后面的改动不会影响前面位置的坐标，因为每次都在更靠后的地方动手

`add_numbered` 追加在文档末尾（最大位置），`renumber` 排最后。这条规则写死在 `_resolve_ops` 里，不需要调用方操心。

## 六、验证口径

`verify` 做四件事：

1. **zip 层结构**（不需要 Word）——段落数、表格、图片、OLE、embeddings、media、域数，与基线比对
2. **media 分类**——`.wmf/.emf` 是公式预览图，重存时被重画属正常；`.jpg/.png/.bmp` 才是正文插图，变了就是被重编码
3. **XML 缓存编号**——见上文
4. **渲染编号**——导 PDF 后提取，检查从 (章-1) 起连续

图片清单用 zip 的 md5 逐个比对，比"文件大小差不多"可靠。
