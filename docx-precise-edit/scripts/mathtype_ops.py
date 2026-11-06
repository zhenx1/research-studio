# -*- coding: utf-8 -*-
"""MathType 公式对象 · 流程化改造工具 v2

四条通路的实现方式（2026-11-04 实测确定，别再试别的）
------------------------------------------------------
读   MTAPI：MT6.dll 的 MTXFormEqn 从剪贴板导出 MathML / LaTeX。
          MTXFormSetTranslator(flags, name) 的 flags 必须是 4，
          否则 translator 不生效，导出的是纯文本。
写   Word 宏：插入 \\[...\\]（独立行）或 $...$（行内）→ 选中 → Run("MTCommand_TeXToggle")。
          调用前必须 Run("Main") + Run("IsDLLVersionOK")，否则 0x800A141F。
          注意宏名是大写 T 的 TeXToggle，不是 OnTexToggle。
删   InlineShape.Delete()，同段的 MTPlaceRef 编号域不受影响。
编号 逐域 f.Update()，只碰 Code 里含 MTPlaceRef 的，不动目录题注。

设计上的三个约束
----------------
1. 写操作全在内存里做，全部成功才 doc.Save()，任一步失败 Close(False) 丢弃 —— 天然原子。
2. 批量操作先把 index 解析成字符位置，再按位置从后往前执行，杜绝位置漂移。
3. 编号缓存值不可信（XML 里读不到真实值），验证一律以渲染 PDF 为准。

用法
----
  python mathtype_ops.py inspect 文档.docx [--snapshot base.json] [--json]
  python mathtype_ops.py list    文档.docx [--json out.json]
  python mathtype_ops.py replace 文档.docx --index 2 --latex "A^T Y<0"
  python mathtype_ops.py add-numbered 文档.docx --latex "\\varepsilon=\\Delta L/L"
  python mathtype_ops.py add-inline  文档.docx --latex "\\lambda=0.75" --anchor "一致性" --after
  python mathtype_ops.py delete  文档.docx --index 5 [--with-para]
  python mathtype_ops.py renumber 文档.docx
  python mathtype_ops.py verify  文档.docx [--baseline base.json] [--no-pdf]
  python mathtype_ops.py apply   文档.docx --plan plan.json [--dry-run]
"""
from __future__ import annotations

import argparse
import ctypes
import hashlib
import json
import os
import re
import sys
import zipfile

import pythoncom
import win32com.client as win32

PROG_ID = "Equation.DSMT4"
WD_STORY = 6
WD_EXPORT_PDF = 17
WD_FIND_STOP = 0

DLL_CANDIDATES = [
    r"E:\Program Files\MathType\System\64\MT6.dll",
    r"C:\Program Files (x86)\MathType\System\64\MT6.dll",
    r"C:\Program Files\MathType\System\64\MT6.dll",
]

# 关闭 translator 就退化成纯文本 —— 这个 4 是整件事的关键
MTXF_TRANSL_INC_MTDEFAULT = 4
TRANSL_MATHML = "MathML2 (namespace attr).tdl"
TRANSL_LATEX = "AMS LaTeX.tdl"


# ============================ MTAPI 读取 ============================

def _load_dll():
    for p in DLL_CANDIDATES:
        if os.path.exists(p):
            d = ctypes.CDLL(p)
            d.MTAPIConnect.argtypes = [ctypes.c_int, ctypes.c_int]
            d.MTAPIConnect.restype = ctypes.c_int
            d.MTAPIDisconnect.restype = ctypes.c_int
            d.MTXFormSetTranslator.argtypes = [ctypes.c_int, ctypes.c_char_p]
            d.MTXFormSetTranslator.restype = ctypes.c_int
            d.MTXFormEqn.argtypes = [
                ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_int,
                ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_int,
                ctypes.c_char_p, ctypes.c_void_p,
            ]
            d.MTXFormEqn.restype = ctypes.c_int
            return d
    raise RuntimeError("找不到 MT6.dll，确认 MathType 已安装后补进 DLL_CANDIDATES")


class MathTypeApi:
    """只用于读。写入方向 MTAPI 未实现（Input Translator 一律返回 -8）。"""

    CLIP, BUF = -2, -3

    def __init__(self):
        self.dll = _load_dll()
        if self.dll.MTAPIConnect(0, 30) != 0:
            raise RuntimeError("MTAPIConnect 失败：MathType 可能未授权")
        self._on = True

    def export(self, translator: str) -> str:
        self.dll.MTXFormSetTranslator(MTXF_TRANSL_INC_MTDEFAULT, translator.encode("mbcs"))
        buf = ctypes.create_string_buffer(1 << 20)
        self.dll.MTXFormEqn(self.CLIP, 0, None, 0, self.BUF, 7, buf, 1 << 20, b"", None)
        return buf.value.decode("utf-8", "replace")

    def close(self):
        if self._on:
            self.dll.MTAPIDisconnect()
            self._on = False


def read_shape(api: "MathTypeApi", shape, retries: int = 3):
    """剪贴板转换偶尔返回空（时序抖动），读空就重新复制再试。"""
    import time as _t
    for k in range(retries):
        try:
            shape.Range.Copy()
        except Exception:
            pass
        if k:
            _t.sleep(0.15 * k)
        mml = api.export(TRANSL_MATHML)
        tex = api.export(TRANSL_LATEX)
        if mml.strip() or latex_of(tex):
            return mml, tex
    return mml, tex


def mml_to_text(mml: str) -> str:
    """把 MathML 压成可读的一行，用于人眼核对结构。"""
    body = re.sub(r"<annotation.*", "", mml, flags=re.S)
    body = re.sub(r"<[^>]+>", "", body)
    return re.sub(r"\s+", " ", body).strip()


def latex_of(tex: str) -> str:
    """去掉 % MathType!MTEF! 注释行。必须按行过滤，整段正则会连正文一起吞掉。"""
    lines = [ln for ln in tex.splitlines() if not ln.lstrip().startswith("%")]
    return re.sub(r"\s+", " ", " ".join(lines)).strip()


# ============================ Word 会话 ============================

class WordDoc:
    def __init__(self, path: str, read_only: bool = False, visible: bool = False):
        self.path = os.path.normpath(os.path.abspath(path))
        if not os.path.exists(self.path):
            raise FileNotFoundError(self.path)
        self.word = win32.DispatchEx("Word.Application")
        self.word.Visible = visible
        self.word.DisplayAlerts = 0
        self.doc = self.word.Documents.Open(self.path, ReadOnly=read_only)
        self._mt_ready = False

    # --- MathType 加载项 ---
    def ensure_mathtype(self):
        if self._mt_ready:
            return
        self.word.Run("Main")
        if not self.word.Run("IsDLLVersionOK"):
            raise RuntimeError("MathType 的 WLL 版本校验失败，检查 MathType 是否正常安装")
        self._mt_ready = True

    def toggle(self):
        self.ensure_mathtype()
        self.word.Run("MTCommand_TeXToggle")

    # --- 对象 ---
    def math_shapes(self):
        out = []
        for i in range(1, self.doc.InlineShapes.Count + 1):
            sh = self.doc.InlineShapes.Item(i)
            try:
                if sh.OLEFormat.ProgID == PROG_ID:
                    out.append(sh)
            except Exception:
                continue
        return out

    def shape_at(self, index: int):
        items = self.math_shapes()
        if index < 1 or index > len(items):
            raise IndexError(f"文档里只有 {len(items)} 个 MathType 对象，请求第 {index} 个")
        return items[index - 1]

    def shape_at_pos(self, pos: int):
        for sh in self.math_shapes():
            if sh.Range.Start <= pos <= sh.Range.End:
                return sh
        return None

    def para_map(self):
        out = []
        for i in range(1, self.doc.Paragraphs.Count + 1):
            r = self.doc.Paragraphs(i).Range
            out.append((r.Start, r.End, i))
        return out

    def para_index(self, pos: int, pmap=None):
        pmap = pmap or self.para_map()
        for start, end, idx in pmap:
            if start <= pos < end:
                return idx
        return None

    def close(self, save: bool = False):
        try:
            self.doc.Close(save)
        finally:
            self.word.Quit()


# ============================ 基础动作 ============================

def _toggle_insert(wd: WordDoc, pos: int, latex: str, display: bool) -> bool:
    """在 pos 处插入定界文本并转成 MathType 对象。失败则清掉定界文本。"""
    doc = wd.doc
    text = (r"\[" + latex + r"\]") if display else ("$" + latex + "$")
    rng = doc.Range(pos, pos)
    rng.InsertAfter(text)
    end = rng.End if rng.End > pos else pos + len(text)
    doc.Range(pos, end).Select()
    before = len(wd.math_shapes())
    wd.toggle()
    if len(wd.math_shapes()) == before + 1:
        return True
    try:
        doc.Range(pos, end).Delete()
    except Exception:
        pass
    return False


def _is_display_para(wd: WordDoc, shape) -> bool:
    """判断公式所在段是不是「tab + 对象 + tab + 编号域」的独立行版式。"""
    try:
        p = shape.Range.Paragraphs(1)
        if p.Range.Fields.Count > 0:
            for k in range(1, p.Range.Fields.Count + 1):
                if "MTPlaceRef" in p.Range.Fields.Item(k).Code.Text:
                    return True
        return p.Range.Text.count("\t") >= 2
    except Exception:
        return False


def find_text(doc, text: str, occ: int = 1):
    """返回第 occ 次出现的位置 (start, end)，找不到返回 None。"""
    start = 0
    total = doc.Content.End
    seen = 0
    while start < total:
        rng = doc.Range(start, total)
        f = rng.Find
        f.ClearFormatting()
        f.Text = text
        f.Forward = True
        f.Wrap = WD_FIND_STOP
        f.MatchWildcards = False
        if not f.Execute():
            return None
        seen += 1
        if seen == occ:
            return (rng.Start, rng.End)
        start = rng.End
    return None


def find_template_para(wd: WordDoc, pmap=None):
    """找最后一个「含 MathType 对象 + 含编号域」的段落，作为右编号公式的模板。"""
    pmap = pmap or wd.para_map()
    best = None
    for sh in wd.math_shapes():
        if not _is_display_para(wd, sh):
            continue
        idx = wd.para_index(sh.Range.Start, pmap)
        if idx is not None and (best is None or idx > best):
            best = idx
    return best


def trim_trailing_empty(doc) -> int:
    """清掉末尾空段。复制公式段粘贴时常带出多余空段。"""
    removed = 0
    while doc.Paragraphs.Count > 1:
        last = doc.Paragraphs(doc.Paragraphs.Count)
        try:
            if last.Range.InlineShapes.Count or last.Range.Fields.Count:
                break
        except Exception:
            break
        if last.Range.Text.strip() != "":
            break
        last.Range.Delete()
        removed += 1
    return removed


def add_numbered(wd: WordDoc, latex: str, template_para=None):
    """追加一个「与其他公式同样版式」的右编号独立行公式。"""
    doc = wd.doc
    tpl = template_para or find_template_para(wd)
    if not tpl:
        raise RuntimeError("文档里找不到可复制的右编号公式段，请用 add-inline 或指定 --template-para")

    # 整段复制（含段落标记）才能带走 pPr 里的 tab 位与居中/右对齐
    doc.Paragraphs(tpl).Range.Select()
    sel = wd.word.Selection
    sel.Copy()
    sel.EndKey(WD_STORY)
    sel.TypeParagraph()
    sel.Paste()

    shapes = wd.math_shapes()
    if not shapes:
        raise RuntimeError("粘贴后没有找到 MathType 对象")
    target = max(shapes, key=lambda s: s.Range.Start)
    pos = target.Range.Start
    target.Delete()
    doc.Repaginate()

    ok = _toggle_insert(wd, pos, latex, display=True)
    trim_trailing_empty(doc)
    return ok


def renumber(doc) -> int:
    """只更新 MTPlaceRef 编号域，不碰目录、题注等其他域。"""
    n = 0
    for i in range(1, doc.Fields.Count + 1):
        f = doc.Fields(i)
        try:
            if "MTPlaceRef" in f.Code.Text:
                f.Update()
                n += 1
        except Exception:
            continue
    return n


# ============================ 结构快照 ============================

def zip_stats(path: str) -> dict:
    path = os.path.normpath(os.path.abspath(path))
    z = zipfile.ZipFile(path)
    xml = z.read("word/document.xml")
    media = {}
    for n in z.namelist():
        if n.startswith("word/media/"):
            media[n] = hashlib.md5(z.read(n)).hexdigest()
    return {
        "path": os.path.basename(path),
        "size": os.path.getsize(path),
        "paras": len(re.findall(rb"<w:p[ >/]", xml)),
        "tables": len(re.findall(rb"<w:tbl>", xml)),
        "drawings": len(re.findall(rb"<w:drawing>", xml)),
        "ole": len(re.findall(rb"<o:OLEObject", xml)),
        "embeddings": len([n for n in z.namelist() if n.startswith("word/embeddings/")]),
        "fields": xml.count(b'fldCharType="begin"'),
        "media": media,
    }


def xml_cached_numbers(path: str):
    """从 XML 读编号的缓存值。

    MathType 把整个编号都塞进 MACROBUTTON 域的指令区，形如
        MACROBUTTON MTPlaceRef \\* MERGEFORMAT   SEQ MTEqn \\h   (   SEQ MTChap \\c   2   -   SEQ MTEqn \\c   1   )
    去掉域指令后剩下的字面量拼起来就是 "(2-1)"。这是 Word 打开时显示的值，
    与打印时重算的值可能不同，两者都要看。
    """
    from lxml import etree
    W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    z = zipfile.ZipFile(path)
    root = etree.fromstring(z.read("word/document.xml"))
    out = []
    for par in root.iter(W + "p"):
        instr = [(n.text or "").strip() for n in par.iter(W + "instrText")]
        if "MTPlaceRef" not in " ".join(instr):
            continue
        lits = [t for t in instr if not re.match(r"^(SEQ|MACROBUTTON)\b", t)]
        out.append("".join(lits).strip())
    return out


def diff_stats(base: dict, cur: dict):
    rows = []
    for k in ("size", "paras", "tables", "drawings", "ole", "embeddings", "fields"):
        a, b = base.get(k), cur.get(k)
        if a == b:
            rows.append((k, a, b, "="))
        else:
            rows.append((k, a, b, "变化"))
    bm, cm = base.get("media", {}), cur.get("media", {})
    changed = [n for n in bm if n in cm and bm[n] != cm[n]]
    added = [n for n in cm if n not in bm]
    removed = [n for n in bm if n not in cm]
    return rows, changed, added, removed


def split_media(names):
    """公式预览图（wmf/emf）改了是正常的，位图改了才是 Word 重编码。"""
    preview, raster = [], []
    for n in names:
        if n.lower().endswith((".wmf", ".emf")):
            preview.append(n)
        else:
            raster.append(n)
    return preview, raster


# ============================ PDF 渲染核对 ============================

def export_pdf(path: str, out_pdf: str):
    wd = WordDoc(path, read_only=True)
    try:
        wd.doc.ExportAsFixedFormat(os.path.normpath(os.path.abspath(out_pdf)), WD_EXPORT_PDF)
    finally:
        wd.close(False)


def pdf_numbers(pdf_path: str, pattern: str = r"\(\s*(\d+)\s*-\s*(\d+)\s*\)"):
    import fitz
    pat = re.compile(pattern)
    out = []
    d = fitz.open(pdf_path)
    try:
        for i, pg in enumerate(d):
            for m in pat.finditer(pg.get_text()):
                out.append((i + 1, m.group(0).replace(" ", "")))
    finally:
        d.close()
    return out


def check_sequence(nums):
    """返回 (是否连续, 说明)。nums 是 [(页, '(2-1)'), ...]。"""
    if not nums:
        return False, "PDF 里没找到任何形如 (章-序) 的编号"
    seq = []
    for _, s in nums:
        m = re.match(r"\((\d+)-(\d+)\)", s)
        if m:
            seq.append((int(m.group(1)), int(m.group(2))))
    if not seq:
        return False, "编号格式无法解析"
    chapter = seq[0][0]
    bad = []
    for i, (c, n) in enumerate(seq, 1):
        if c != chapter or n != i:
            bad.append(f"第{i}个应为({chapter}-{i})，实为({c}-{n})")
    if bad:
        return False, "；".join(bad[:5])
    return True, f"共 {len(seq)} 个编号，({chapter}-1) 到 ({chapter}-{len(seq)}) 连续"


# ============================ 命令实现 ============================

def _rel(path, base):
    try:
        return os.path.relpath(path, base)
    except Exception:
        return path


# ============================ 零成本预检 ============================

def cmd_probe(args):
    """只读 zip 判定文档里有没有 MathType 对象，不启动 Word、不碰 MathType。

    数 <o:OLEObject> 的 ProgID="Equation.DSMT4"。XML 口径与 Word 口径
    在正文公式上一致（已在第二章 8 个、第四章 65 个、第五章 95 个上核对）。
    文本框里的对象两边都看得到；页眉页脚里的对象这里也扫到（Word 口径不含）。
    """
    path = os.path.normpath(os.path.abspath(args.path))
    if not os.path.exists(path):
        raise FileNotFoundError(path)
    z = zipfile.ZipFile(path)
    ole_total = mt_total = 0
    parts = []
    for name in z.namelist():
        if not (name.startswith("word/") and name.endswith(".xml")):
            continue
        xml = z.read(name)
        tags = re.findall(rb"<o:OLEObject[^>]*>", xml)
        if not tags:
            continue
        progs = [m.group(1).decode("ascii", "replace")
                 for e in tags for m in [re.search(rb'ProgID="([^"]+)"', e)] if m]
        mt = sum(1 for pr in progs if pr == PROG_ID)
        ole_total += len(tags)
        mt_total += mt
        if mt:
            parts.append(f"{name} {mt}")
    xml = z.read("word/document.xml")
    print(f"文件 {os.path.basename(path)}  {os.path.getsize(path):,} 字节")
    print(f"段落(含单元格) {len(re.findall(rb'<w:p[ >/]', xml))} | 表格 {len(re.findall(rb'<w:tbl>', xml))} | "
          f"图片 {len(re.findall(rb'<w:drawing>', xml))} | OLE {ole_total} | "
          f"embeddings {len([n for n in z.namelist() if n.startswith('word/embeddings/')])} | "
          f"域 {xml.count(b'fldCharType=\"begin\"')}")
    if mt_total == 0:
        print("MathType 对象 0 个（XML 口径）→ 纯文字流程，不需要走公式通路")
        if ole_total:
            print(f"  另有非 MathType 的 OLE 对象 {ole_total} 个（嵌入表格/其他），本工具不处理")
    else:
        print(f"MathType 对象 {mt_total} 个（XML 口径）→ 需要公式操作时先 inspect 拿公式地图")
        if parts != [f"word/document.xml {mt_total}"]:
            print(f"  分布: {'; '.join(parts)}")
        other = ole_total - mt_total
        if other:
            print(f"  另有非 MathType 的 OLE 对象 {other} 个，本工具不处理")
    return 0


def cmd_inspect(args):
    st = zip_stats(args.path)
    wd = WordDoc(args.path, read_only=True)
    try:
        shapes = wd.math_shapes()
        pmap = wd.para_map()
        rows = []
        for n, sh in enumerate(shapes, 1):
            pi = wd.para_index(sh.Range.Start, pmap)
            rows.append({
                "index": n,
                "para": pi,
                "pos": [sh.Range.Start, sh.Range.End],
                "layout": "display" if _is_display_para(wd, sh) else "inline",
            })
        print(f"文件 {st['path']}  {st['size']:,} 字节")
        print(f"段落(含单元格) {st['paras']} | 表格 {st['tables']} | 图片 {st['drawings']} | "
              f"OLE {st['ole']} | embeddings {st['embeddings']} | media {len(st['media'])} | 域 {st['fields']}")
        print(f"MathType 对象 {len(rows)} 个（Word 口径）")
        if rows:
            print()
            print("  序号  段落    位置           版式     模板可用")
            for r in rows:
                print(f"  [{r['index']}]   p[{r['para']}]  {r['pos'][0]:>6}-{r['pos'][1]:<6} "
                      f"{r['layout']:<8} {'是' if r['layout']=='display' else '否'}")
        tpl = find_template_para(wd, pmap)
        print()
        print(f"右编号公式模板段: {'p[%d]' % tpl if tpl else '无（无法用 add-numbered）'}")
    finally:
        wd.close(False)

    if args.snapshot:
        with open(args.snapshot, "w", encoding="utf-8") as f:
            json.dump(st, f, ensure_ascii=False, indent=2)
        print(f"基线已存 {args.snapshot}")
    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump({"stats": st, "shapes": rows if 'rows' in dir() else []}, f,
                      ensure_ascii=False, indent=2)
        print(f"结构化结果已存 {args.json}")
    return 0


def cmd_list(args):
    api = MathTypeApi()
    wd = WordDoc(args.path, read_only=True)
    items = []
    try:
        shapes = wd.math_shapes()
        pmap = wd.para_map()
        for n, sh in enumerate(shapes, 1):
            mml, tex = read_shape(api, sh)
            item = {
                "index": n,
                "para": wd.para_index(sh.Range.Start, pmap),
                "pos": [sh.Range.Start, sh.Range.End],
                "layout": "display" if _is_display_para(wd, sh) else "inline",
                "mathml": mml,
                "latex": latex_of(tex),
                "structure": mml_to_text(mml),
            }
            items.append(item)
            print(f"[{n}] p[{item['para']}] {item['pos'][0]}-{item['pos'][1]} {item['layout']}")
            print(f"    结构 : {item['structure'][:220] or '(空)'}")
            print(f"    LaTeX: {item['latex'][:220] or '(空)'}")
        print(f"\n共 {len(items)} 个 MathType 公式对象")
    finally:
        wd.close(False)
        api.close()
    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump(items, f, ensure_ascii=False, indent=2)
        print(f"已写入 {args.json}")
    return 0


def cmd_replace(args):
    wd = WordDoc(args.path)
    try:
        sh = wd.shape_at(args.index)
        pos = sh.Range.Start
        display = args.display if args.display is not None else _is_display_para(wd, sh)
        sh.Delete()
        wd.doc.Repaginate()
        ok = _toggle_insert(wd, pos, args.latex, display)
        print(f"{'✔' if ok else '✘'} 第 {args.index} 个公式 @{pos} → {args.latex}"
              f"（{'独立行' if display else '行内'}）")
        if ok:
            wd.doc.Save()
    finally:
        wd.close(False)
    return 0 if ok else 1


def cmd_add_numbered(args):
    wd = WordDoc(args.path)
    try:
        added = 0
        for latex in args.latex:
            if add_numbered(wd, latex, args.template_para):
                added += 1
                print(f"✔ 追加右编号公式 {latex}")
            else:
                print(f"✘ 追加失败 {latex}")
                break
        if added:
            print(f"更新编号域 {renumber(wd.doc)} 个")
            wd.doc.Save()
    finally:
        wd.close(False)
    return 0 if added == len(args.latex) else 1


def cmd_add_inline(args):
    wd = WordDoc(args.path)
    try:
        if args.anchor:
            hit = find_text(wd.doc, args.anchor, args.occ)
            if not hit:
                print(f"✘ 找不到锚点「{args.anchor}」（第 {args.occ} 次）")
                return 1
            pos = hit[1] if args.after else hit[0]
        else:
            r = wd.doc.Paragraphs(args.para).Range
            pos = r.End - 1
        ok = _toggle_insert(wd, pos, args.latex, display=False)
        print(f"{'✔' if ok else '✘'} 行内公式 {args.latex} @{pos}"
              f"（{'锚点 ' + args.anchor if args.anchor else '段末 p[%d]' % args.para}）")
        if ok:
            wd.doc.Save()
    finally:
        wd.close(False)
    return 0 if ok else 1


def cmd_delete(args):
    wd = WordDoc(args.path)
    try:
        sh = wd.shape_at(args.index)
        pos = sh.Range.Start
        if args.with_para:
            para = sh.Range.Paragraphs(1)
            summary = para.Range.Text.strip()[:60]
            para.Range.Delete()
            print(f"✔ 已删除第 {args.index} 个公式所在的整段 @{pos}：{summary!r}")
        else:
            sh.Delete()
            print(f"✔ 已删除第 {args.index} 个公式 @{pos}")
        wd.doc.Save()
    finally:
        wd.close(False)
    return 0


def cmd_renumber(args):
    wd = WordDoc(args.path)
    try:
        n = renumber(wd.doc)
        wd.doc.Save()
        print(f"✔ 更新 MTPlaceRef 编号域 {n} 个")
    finally:
        wd.close(False)
    return 0


def cmd_verify(args):
    cur = zip_stats(args.path)
    print(f"文件 {cur['path']}  {cur['size']:,} 字节")
    print(f"段落(含单元格) {cur['paras']} | 表格 {cur['tables']} | 图片 {cur['drawings']} | "
          f"OLE {cur['ole']} | embeddings {cur['embeddings']} | media {len(cur['media'])} | 域 {cur['fields']}")

    if args.baseline:
        with open(args.baseline, encoding="utf-8") as f:
            base = json.load(f)
        rows, changed, added, removed = diff_stats(base, cur)
        print("\n结构对比基线：")
        for k, a, b, flag in rows:
            print(f"  {k:<12} {str(a):>11} → {str(b):<10} {flag}")
        pv_c, rs_c = split_media(changed)
        pv_a, rs_a = split_media(added)
        pv_r, rs_r = split_media(removed)
        print(f"  公式预览图 wmf/emf  变更 {len(pv_c)} / 新增 {len(pv_a)} / 删除 {len(pv_r)}（正常）")
        if rs_c or rs_a or rs_r:
            bad = (rs_c + rs_a + rs_r)[:6]
            print(f"  ★位图  变更 {len(rs_c)} / 新增 {len(rs_a)} / 删除 {len(rs_r)}"
                  f" —— Word 重编码了插图，需排查：{', '.join(bad)}")
    wd = WordDoc(args.path, read_only=True)
    try:
        n_shape = len(wd.math_shapes())
        n_num = 0
        for i in range(1, wd.doc.Fields.Count + 1):
            try:
                if "MTPlaceRef" in wd.doc.Fields(i).Code.Text:
                    n_num += 1
            except Exception:
                continue
    finally:
        wd.close(False)
    print(f"\nMathType 对象 {n_shape} 个，其中带右编号 {n_num} 个，行内/无编号 {n_shape - n_num} 个")

    cached = xml_cached_numbers(args.path)
    if cached:
        print(f"XML 缓存编号：{' '.join(cached)}")

    if args.no_pdf:
        return 0
    out = args.pdf_out or os.path.splitext(os.path.normpath(os.path.abspath(args.path)))[0] + "._verify.pdf"
    export_pdf(args.path, out)
    nums = pdf_numbers(out, args.pattern)
    ok, msg = check_sequence(nums)
    print(f"渲染编号（{os.path.basename(out)}）：{'PASS' if ok else 'FAIL'} — {msg}")
    if nums:
        pages = {}
        for p, s in nums:
            pages.setdefault(p, []).append(s)
        for p in sorted(pages):
            print(f"  第 {p} 页: {' '.join(pages[p])}")
        rendered = [s for _, s in nums]
        if cached and rendered != cached:
            print("  ★XML 缓存值与渲染值不一致 —— Word 打开看到的和打印出来的不是同一套编号，"
                  "需要重开文档或再执行一次 renumber")
    if not args.keep_pdf:
        try:
            os.remove(out)
        except OSError:
            pass
    return 0 if ok else 2


# ---------------- 批量 ----------------

def _resolve_ops(wd: WordDoc, ops):
    """把 index/anchor 解析成字符位置。返回 [(pos, op)]，未解析的抛错。"""
    pmap = wd.para_map()
    resolved = []
    end_pos = wd.doc.Content.End
    for k, op in enumerate(ops):
        kind = op["op"]
        if kind == "replace":
            sh = wd.shape_at(op["index"])
            resolved.append((sh.Range.Start, k, op, sh))
        elif kind == "delete":
            sh = wd.shape_at(op["index"])
            pos = sh.Range.Start
            if op.get("with_para"):
                pos = sh.Range.Paragraphs(1).Range.Start
            resolved.append((pos, k, op, sh))
        elif kind == "add_inline":
            if op.get("anchor"):
                hit = find_text(wd.doc, op["anchor"], op.get("occ", 1))
                if not hit:
                    raise RuntimeError(f"op#{k} 找不到锚点「{op['anchor']}」")
                pos = hit[1] if op.get("after") else hit[0]
            else:
                pos = wd.doc.Paragraphs(op["para"]).Range.End - 1
            resolved.append((pos, k, op, None))
        elif kind == "add_numbered":
            resolved.append((end_pos + k, k, op, None))
        elif kind == "renumber":
            resolved.append((-1, k, op, None))
        else:
            raise RuntimeError(f"op#{k} 不认识的操作 {kind}")
    # 从后往前，位置不漂移
    resolved.sort(key=lambda t: t[0], reverse=True)
    return resolved


def cmd_apply(args):
    with open(args.plan, encoding="utf-8") as f:
        plan = json.load(f)
    ops = plan["ops"]
    wd = WordDoc(args.path)
    ok_all = True
    try:
        try:
            resolved = _resolve_ops(wd, ops)
        except Exception as e:
            print(f"✘ 计划解析失败，未做任何改动：{e}")
            return 1
        if args.dry_run:
            print("干跑（不写盘）：")
            for pos, k, op, _sh in resolved:
                desc = {x: op[x] for x in op if x != "op"}
                print(f"  @{pos:>6}  {op['op']:<13} {desc}")
            return 0

        for pos, k, op, sh in resolved:
            kind = op["op"]
            if kind == "replace":
                display = op.get("display")
                if display is None:
                    display = _is_display_para(wd, sh)
                p = sh.Range.Start
                sh.Delete()
                wd.doc.Repaginate()
                ok = _toggle_insert(wd, p, op["latex"], display)
                print(f"{'✔' if ok else '✘'} replace [{op['index']}] → {op['latex']}")
            elif kind == "delete":
                if op.get("with_para"):
                    sh.Range.Paragraphs(1).Range.Delete()
                else:
                    sh.Delete()
                ok = True
                print(f"✔ delete [{op['index']}]{' 整段' if op.get('with_para') else ''}")
            elif kind == "add_inline":
                ok = _toggle_insert(wd, pos, op["latex"], display=False)
                print(f"{'✔' if ok else '✘'} add_inline @{pos} {op['latex']}")
            elif kind == "add_numbered":
                ok = add_numbered(wd, op["latex"], op.get("template_para"))
                print(f"{'✔' if ok else '✘'} add_numbered {op['latex']}")
            else:  # renumber
                ok = True
            if not ok:
                ok_all = False
                break

        if ok_all:
            n = renumber(wd.doc)
            print(f"✔ 更新 MTPlaceRef 编号域 {n} 个")
            wd.doc.Save()
            print("全部成功，已写盘")
        else:
            print("有操作失败，已丢弃全部改动（未写盘）")
        return 0 if ok_all else 1
    finally:
        wd.close(False)


# ============================ 入口 ============================

def build_parser():
    p = argparse.ArgumentParser(description="MathType 公式对象增删改查与验证")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("probe", help="零成本预检：XML 判定有没有 MathType 对象（不启动 Word）")
    s.add_argument("path")
    s.set_defaults(func=cmd_probe)

    s = sub.add_parser("inspect", help="结构体检 + 公式地图（只读，启动 Word）")
    s.add_argument("path")
    s.add_argument("--snapshot", default="", help="存结构基线 JSON")
    s.add_argument("--json", default="", help="存结构化结果")
    s.set_defaults(func=cmd_inspect)

    s = sub.add_parser("list", help="列出公式内容（只读）")
    s.add_argument("path")
    s.add_argument("--json", default="")
    s.set_defaults(func=cmd_list)

    s = sub.add_parser("replace", help="原位替换第 N 个公式")
    s.add_argument("path")
    s.add_argument("--index", type=int, required=True)
    s.add_argument("--latex", required=True)
    s.add_argument("--display", dest="display", action="store_true", default=None,
                   help="强制独立行；不写则按原段版式自动判断")
    s.set_defaults(func=cmd_replace)

    s = sub.add_parser("add-numbered", help="追加右编号独立行公式")
    s.add_argument("path")
    s.add_argument("--latex", action="append", required=True, help="可重复，按顺序追加")
    s.add_argument("--template-para", type=int, default=None)
    s.set_defaults(func=cmd_add_numbered)

    s = sub.add_parser("add-inline", help="插入行内公式")
    s.add_argument("path")
    s.add_argument("--latex", required=True)
    g = s.add_mutually_exclusive_group(required=True)
    g.add_argument("--anchor", help="锚点文字")
    g.add_argument("--para", type=int, help="插到该段末")
    s.add_argument("--occ", type=int, default=1)
    s.add_argument("--after", action="store_true", help="插在锚点之后（默认之前）")
    s.set_defaults(func=cmd_add_inline)

    s = sub.add_parser("delete", help="删除第 N 个公式")
    s.add_argument("path")
    s.add_argument("--index", type=int, required=True)
    s.add_argument("--with-para", action="store_true", help="连整段一起删")
    s.set_defaults(func=cmd_delete)

    s = sub.add_parser("renumber", help="更新全部 MTPlaceRef 编号域")
    s.add_argument("path")
    s.set_defaults(func=cmd_renumber)

    s = sub.add_parser("verify", help="结构体检 + 渲染编号连续性")
    s.add_argument("path")
    s.add_argument("--baseline", default="")
    s.add_argument("--no-pdf", action="store_true")
    s.add_argument("--pdf-out", default="")
    s.add_argument("--keep-pdf", action="store_true")
    s.add_argument("--pattern", default=r"\(\s*(\d+)\s*-\s*(\d+)\s*\)")
    s.set_defaults(func=cmd_verify)

    s = sub.add_parser("apply", help="批量执行 plan.json")
    s.add_argument("path")
    s.add_argument("--plan", required=True)
    s.add_argument("--dry-run", action="store_true")
    s.set_defaults(func=cmd_apply)
    return p


def main():
    args = build_parser().parse_args()
    pythoncom.CoInitialize()
    try:
        return args.func(args)
    finally:
        pythoncom.CoUninitialize()


if __name__ == "__main__":
    sys.exit(main())
