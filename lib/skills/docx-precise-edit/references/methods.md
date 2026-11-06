# 方法细节

## 一、三种手段的分工

| 手段 | 改的是什么 | 何时用 |
|---|---|---|
| officecli | OpenXML 节点（路径寻址） | 整段改写、表格单元格、需要先定位 |
| lxml 直改 `word/document.xml` | `w:t` 文本节点 | 段内改字、必须保住 run 拆分 |
| Word COM | 由 Word 引擎重排整篇 | 只用于更新域（TOC / SEQ / REF / PAGE） |

前两者都不经过 Word 排版引擎，所以图片字节与未被触及的 XML 节点保持原样；第三方会重写整个包。

## 二、officecli

本机位置：`C:\Users\pc\AppData\Local\OfficeCLI\officecli.exe`（v1.0.157，无 `auth` 子命令，纯编辑版）。

### 定位

```bash
officecli view 文件.docx outline          # 带 [n] 段落号，定位用这个
officecli view 文件.docx stats            # 段数 / 字数 / 样式与字体分布
officecli view 文件.docx text --start 170 --end 170   # 取某段纯文本（行号口径不同，别用来定位）
officecli view 文件.docx issues           # 排版问题清单
officecli query 文件.docx "paragraph[style=Heading1]" --json
```

### 改写

```bash
officecli open 文件.docx
officecli set 文件.docx '/body/p[N]' --prop text="新文字"
officecli close 文件.docx
```

- **`open` / `close` 不可省。** 单独执行 `set` 会打印 `Updated` 但不写盘，进程退出即丢；下次运行会警告 `edits made after ... may be lost`。
- 带行内格式的段落慎用 `text=`：整段会被压成一个 run，下标与局部粗斜体会丢。
- 元素可用稳定 ID 寻址（`/body/p[@paraId=...]`），插入删除后仍有效，适合多步操作。

### 校验

```bash
officecli validate 文件.docx     # OpenXML schema 校验，报 "Found N validation error(s)"
```

原稿常自带若干处不合规（例如 `w:jc` 出现在 `w:tblPr` 里），Word 能容忍。判断标准是**改动后错误数不增加**，而不是必须为零。

### 渲染自查

`view ... screenshot` 可渲染页面 PNG，配合 `--page` / `--grid` 出缩略图；`--render auto` 在装了 Word 的 Windows 上走 Word 原生渲染。适合检查文字溢出、图表错位。

## 三、lxml 直改

### 基本骨架

```python
import zipfile, shutil
from lxml import etree

NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W = "{%s}" % NS

with zipfile.ZipFile(src) as z:
    xml = z.read("word/document.xml")
root = etree.fromstring(xml)
body = root.find(W + "body")
paras = body.findall(W + "p")     # 只取 body 直属段落；表格内段落要单独进 w:tbl 找
```

写回时只替换 `word/document.xml`，其余条目按原顺序、原 `compress_type` 字节拷贝（`scripts/docx_wt_edit.py` 的 `save()` 已实现）。

### 定位段落

```python
def ptext(p):
    return "".join(t.text or "" for t in p.iter(W + "t"))

hits = [(i, p) for i, p in enumerate(paras) if "锚点" in ptext(p)]
```

### run 内替换（保格式）

```python
runs = p.findall(W + "r")
pos = 0
for r in runs:
    ts = r.findall(W + "t")
    txt = "".join(t.text or "" for t in ts)
    if old in txt:
        ts[0].text = txt.replace(old, new)
        for t in ts[1:]:
            t.text = ""
    pos += len(txt)
```

若 `old` 跨 run，需先把区间内各 run 的文字拼起来、写入首个 run、清空其余 run 的 `w:t`（`rPr` 全部保留，只是文字搬家）。这会牺牲区间内的局部格式，所以跨 run 情形应先向用户说明。

设置 `w:t` 文字后若首尾含空格，需加 `xml:space="preserve"`：

```python
t.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
```

### 追加段落（继承格式）

```python
prev = paras[-1]
new_p = etree.fromstring(etree.tostring(prev))   # 深拷贝，pPr 与 rPr 一并带来
t = new_p.find(W + "r").find(W + "t")
t.text = "新段落文字"
prev.addnext(new_p)
```

比"新建空段落再手动设字体"可靠：项目里的首行缩进、行距 1.3、中文字体 `eastAsia` 全部原样继承。

### 删除段落

```python
body.remove(p)     # 段落与其 pPr 一起移除；注意不要误删后面的 sectPr
```

## 四、Word COM

仅用于更新域：

```python
import win32com.client as win32
app = win32.DispatchEx("Word.Application")
app.Visible = False
app.DisplayAlerts = 0
doc = app.Documents.Open(path)
doc.Fields.Update()
for i in range(1, doc.TablesOfContents.Count + 1):
    doc.TablesOfContents(i).Update()
doc.Save()
doc.Close(0)
app.Quit()
```

代价：保存会重编码图片。实测 7,081,001 字节 → 4,378,878 字节。所以这一步必须排在所有文字改动之后，只做一次。

## 五、解释器选择

`python-docx`、`lxml`、`pywin32` 在本机装在 `C:\Python314\python.exe`。脚本本身只依赖 `lxml`，若目标环境缺 `lxml`，`docx_audit.py` 会退化为只比对字节与文本（不解析段落），此时段落级检查会被跳过——看到 `[INFO]` 里段落数为 0 就是这个原因。

## 六、脚本里的关键实现

自己写脚本时按这四段照搬，能避开绝大多数格式丢失。

### 段落路径（正文 + 表格单元格）

```python
for child in body:
    if child.tag == W + "p":           path = f"p[{i}]"
    elif child.tag == W + "tbl":
        for ri, tr in enumerate(child.findall(W + "tr")):
            for ci, tc in enumerate(tr.findall(W + "tc")):
                for qi, p in enumerate(tc.findall(W + "p")):
                    path = f"t[{ti}]/r[{ri}]/c[{ci}]/p[{qi}]"
```

`body.findall(W + "p")` 只拿正文直属段落，**表格里的段落一个都拿不到**。改表就必须另走这条路，否则会出现"改了但没生效"。

### run 保真的整段改写

整段覆盖会合并 run，所以要按字符 diff 回填：

1. 把旧段落的每个字符映射到它所属的 run 序号；
2. `difflib.SequenceMatcher(None, old, new)` 逐段对齐；
3. `equal` 的字符留在原 run，`insert/replace` 的新字符挂到旧位置所在的 run 上；
4. 同一 run 内按格式分组，第一组写回原 run，其余组克隆 rPr 后依次插入。

结果：未改动的字仍在原 run，下标、局部斜体、Times New Roman 全部保住；run 数不变，审计第 6 项 PASS。

### vertAlign 的插入位置

`rPr` 的子元素有固定顺序，`vertAlign` 必须排在 `sz`、`u`、`effect` 之后，`rtl`、`lang` 之前。直接 `SubElement` 追加到末尾，遇到带 `lang` 的 run 就会写出不合规节点（officecli validate 会涨错误数）。按顺序表插入：

```python
ORDER = [... "u", "effect", "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang" ...]
```

### 拆段

在字符偏移处断开，难点是"断点落在 run 中间"。做法是克隆该 run 成前后两半，前半留原段，后半与之后的 run 一起移入新段；新段的 `pPr` 从原段深拷贝，行距缩进自然一致。

含 `bookmarkStart/End`、批注范围、公式、图片的段落不要拆、不要合——书签会被复制成两份，交叉引用直接失效。

### 批量执行要原子

十几处改动里第 7 处失败，前 6 处已经落盘，是最难收拾的局面。做法：全部在内存树上改完再写一次；任一操作抛错就整体放弃写盘。`path` 型目标在开工前一次性解析成节点引用，否则前面的 `insert` 会让后面所有 `p[143]` 指向错段。

## 七、粘贴文字的检查项

用户常常"你发我文字，我自己贴进 Word"。这时格式不在我们手里，但可以在文字里做三件事：

1. **把 Unicode 上下标转成标记。** `π₁`（U+2081）粘过去只是小字；`π_{1}` 至少能提醒用户这是下标。
2. **数字与单位之间补空格。** 项目约定除数字与单位外一律不加空格，百分号与数字之间也不加。
3. **标出中文冒号。** 正文不用冒号引出下文，`:` 出现在正文里就是要改的句子。

`docx_paste.py check` 会把这四类问题连同全角字母、半角标点一起列出来；`fix` 直接给出修正后的文字。
