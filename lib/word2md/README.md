# 学位论文 Word 转 Markdown 转换器 v0.8

v0.8针对v0.7实际预览中“表5-3第一列公式渲染异常”进行修复。

## v0.9 表格输出策略（重要）

v0.8之前，`tables_to_html.lua` 会把**所有** Word 表格无条件写成 HTML table，
导致连不含合并单元格的简单表格也无法以 Markdown 原生表格形式出现。
v0.9改为按表格结构分流：

| 表格特征 | 输出形式 | 原因 |
| --- | --- | --- |
| 无 rowspan / colspan | 标准 Markdown 管道表格（GFM pipe table） | 语法即可完整表达 |
| 含 rowspan 或 colspan | 保留 HTML table | GFM 管道表格无法表达合并单元格，强转会丢失合并语义 |

因此 `5.1测试.md` 中：

- 表5-1（无合并单元格）输出为标准 `| ... |` 管道表格；
- 表5-2（`rowspan`）、表5-3（`colspan` 两级表头）仍为 HTML table。

这是**有意的取舍**，不是遗漏。若要把带合并单元格的表格也转成管道表格，
必须接受合并单元格被展开为重复单元格的语义损失。

## 根因

复杂Word表格为了保留rowspan和colspan，会输出为HTML table。

v0.7在HTML单元格中写入：

```text
<td>
  <span class="math inline">\(\bar{q}_g\)</span>
</td>
```

很多Markdown阅读器把整个table当成raw HTML，不会在其中再次执行MathJax解析。

因此正文公式正常，而HTML表格第一列中的公式可能显示异常。

另外，表5-3第一列公式单元格没有`text-align:center`，而其他数据单元格均为居中，因此视觉上也不一致。

## v0.8处理方式

HTML表格中的简单变量公式改成浏览器原生HTML，不再依赖MathJax二次解析。

例如：

```text
\bar{q}_g
q_{g,max}
V_{g,d}
V_{g,p}
G_L
V_{g,\Sigma}
R_p
```

会生成类似：

```html
<span class="math-inline-native">
  <var>V</var><sub><var>g</var>,<var>d</var></sub>
</span>
```

`\bar{q}_g`的上划线也使用原生HTML/CSS渲染。

这类HTML在普通浏览器、VS Code Markdown预览、Typora等环境中不需要MathJax即可显示。

## 单元格对齐

对于“整个单元格只有一个数学变量”且Word/Pandoc没有输出对齐方式的单元格，v0.8自动增加：

```html
style="text-align: center;"
```

因此表5-3第一列会与其他数值列保持一致。

## 重要边界

正文公式仍然保持标准LaTeX：

```text
$\bar{q}_g$
```

独立公式仍然保持：

```text
$$
...
$$
```

只有raw HTML table内部的简单数学变量使用原生HTML表示。

如果表格中出现复杂分式、积分、求和、矩阵等公式，程序不会强行简化，会保留原有MathJax形式并在后续版本继续处理。

## 使用

Word重新转换：

```text
run.bat
```

已有Markdown直接优化：

```text
optimize_md.bat
```

## v0.8.1检查修正

表格原生数学HTML会合法使用`<sub>`下标。检查报告现在会忽略`math-inline-native`内部这些正常下标，只统计真正遗留的旧式HTML下标，避免误报。
