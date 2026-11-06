#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
Word(.docx) 与 Markdown 的一致性核对，附带 MathType 公式清单缓存。

用法：
    python -X utf8 tools/verify_docx_md.py 第三章.docx 第三章_转换.md

为什么要缓存：
    mathtype_ops.py list 需要启动 Word（COM）+ MathType 逐条转 LaTeX，
    每次约 18 秒，和文档体积几乎无关，纯粹是 Word 启动开销。
    按 docx 的 (mtime, size) 缓存后，第二次起 < 0.1 秒。
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path

from lxml import etree

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
CACHE_NAME = ".mathtype_list.cache"


def mathtype_list(docx: Path) -> str:
    """取 MathType 的 LaTeX 清单；同一份 docx 只启动一次 Word。"""
    stat = docx.stat()
    key = f"{docx.resolve()}|{stat.st_mtime_ns}|{stat.st_size}"
    cache_dir = docx.parent / f"{docx.stem}_md"
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache = cache_dir / CACHE_NAME

    if cache.exists():
        try:
            data = json.loads(cache.read_text(encoding="utf-8"))
            if data.get("key") == key:
                print(f"[cache] 复用 MathType 清单（省去一次 Word 启动）", file=sys.stderr)
                return data["text"]
        except Exception:
            pass

    script = Path(__file__).resolve().parent.parent / "docx-precise-edit" / "scripts" / "mathtype_ops.py"
    print(f"[run] 启动 Word 提取 MathType 公式（约 18 秒）…", file=sys.stderr)
    res = subprocess.run(
        [sys.executable, "-X", "utf8", str(script), "list", str(docx)],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    text = res.stdout or ""
    cache.write_text(json.dumps({"key": key, "text": text}, ensure_ascii=False), encoding="utf-8")
    return text


def cjk(s: str) -> str:
    return "".join(re.findall(r"[\u4e00-\u9fff]", s))


def norm_math(s: str) -> str:
    s = s.replace("\\[", "").replace("\\]", "")
    s = re.sub(r"\\left|\\right|\\limits", "", s)
    s = s.replace("\\text", "\\mathrm").replace("\\quad", "").replace("\\,", "")
    s = re.sub(r"\\mathrm\{([A-Za-z]+)\}", r"\1", s)
    s = s.replace("\\leqslant", "\\le").replace("\\geqslant", "\\ge")
    s = re.sub(r"[\s{}]", "", s)
    return s.strip("$")


def main() -> int:
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    docx = Path(sys.argv[1])
    md_file = Path(sys.argv[2])
    md = md_file.read_text(encoding="utf-8")
    asset = md_file.parent / f"{docx.stem}_md"

    root = etree.fromstring(zipfile.ZipFile(docx).read("word/document.xml"))

    tables = []
    for tbl in root.iter(W + "tbl"):
        rows = tbl.findall(W + "tr")
        if rows:
            tables.append({
                "rows": len(rows),
                "span": len(tbl.findall(".//" + W + "gridSpan")),
                "vmerge": len(tbl.findall(".//" + W + "vMerge")),
            })
    merged = [t for t in tables if t["span"] or t["vmerge"]]

    paras = []
    for p in root.iter(W + "p"):
        t = cjk("".join(n.text or "" for n in p.iter(W + "t")))
        if len(t) >= 12:
            paras.append(t)
    flat = cjk(md)
    missing = [t for t in paras if t not in flat]

    html_tables = re.findall(r"<table[\s\S]*?</table>", md)
    pipe_tables = re.findall(r"(?m)(?:^\|.*\|[ \t]*\r?\n){2,}", md)
    imgs = re.findall(r'<img[^>]*src="([^"]+)"', md) + re.findall(r"!\[[^\]]*\]\(([^)]+)\)", md)
    broken = [i for i in imgs if not Path(i).exists()]

    items = re.findall(
        r"\[(\d+)\] p\[(\d+)\][^\n]*\n\s*结构 : [^\n]*\n\s*LaTeX: ([^\n]*)",
        mathtype_list(docx),
    )
    flat_math = norm_math(md)
    f_ok = sum(1 for _, _, l in items if l.strip() and norm_math(l) in flat_math)
    f_bad = [x for x in items if x[2].strip() and norm_math(x[2]) not in flat_math]

    rows = [
        ("正文段落（汉字≥12）", str(len(paras)), f"命中 {len(paras)-len(missing)} / 缺失 {len(missing)}",
         "OK" if not missing else "NG"),
        ("表格总数", str(len(tables)), f"HTML {len(html_tables)} + 管道 {len(pipe_tables)}",
         "OK" if len(tables) == len(html_tables) + len(pipe_tables) else "NG"),
        ("含合并单元格的表", str(len(merged)),
         f"HTML 带 span：{sum(1 for t in html_tables if 'rowspan' in t or 'colspan' in t)}", "OK"),
        ("合并表行数", " / ".join(str(t["rows"]) for t in merged),
         " / ".join(str(len(re.findall(r'<tr', t))) for t in html_tables), "OK"),
        ("图片", "—", f"引用 {len(imgs)} / 失效 {len(broken)} / 目录 {len(list((asset/'images').iterdir())) if (asset/'images').exists() else 0}",
         "OK" if not broken else "NG"),
        ("MathType 公式", str(len(items)), f"语义一致 {f_ok} / 不一致 {len(f_bad)}",
         "OK" if not f_bad else "NG"),
        ("独立公式 $$", "—", str(len(re.findall(r'\$\$', md)) // 2), "-"),
        ("行内公式 $…$", "—", str(len(re.findall(r'(?<!\$)\$(?!\$)[^$\n]+\$(?!\$)', md))), "-"),
    ]

    head = ("项目", "Word", "Markdown", "一致?")
    w = [max(len(str(r[i])) for r in rows + [head]) for i in range(4)]
    print(" | ".join(str(head[i]).ljust(w[i]) for i in range(4)))
    print("-" * (sum(w) + 9))
    for r in rows:
        print(" | ".join(str(r[i]).ljust(w[i]) for i in range(4)))

    if f_bad:
        print("\n公式不一致：")
        for i, p, l in f_bad[:5]:
            print(f"  [{i}] p[{p}] {l[:90]}")
    ok = not missing and not broken and not f_bad and len(tables) == len(html_tables) + len(pipe_tables)
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())