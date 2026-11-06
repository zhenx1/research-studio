#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""docx_wt_edit.py —— 在 run 级别精确改写 .docx，不破坏行内格式。

为什么需要它：把一个段落的文字整体赋值，会把段内所有 run 合并成一个，
下标（π1 的 1）、上标、局部加粗斜体、域代码全部丢失。本脚本只动 w:t 里的字，
其余 XML 节点（rPr / pPr / 域 / 书签）保持原样；写回时只替换 word/document.xml，
其余 zip 条目按原字节拷贝，图片不会被重编码。

子命令：
    locate   列出命中段落（含表格单元格内段落）及其 run 切分与行内标记
    replace  在单个 run 内替换一段文字（跨 run 会拒绝，不强行合并）
    rewrite  整段改写，但按字符级 diff 回填，未改动的字保持原有 run 与格式（推荐）
    set      整段覆盖：按新文字重建 run，可用 _{x} / ^{x} 生成真下标/上标
    split    在指定位置把一个段落拆成两个（新段继承 pPr）
    merge    与下一段合并（可选 --sep 连接词）
    insert   在目标段前/后插入新段落（继承 pPr 与首个 run 的 rPr）
    delete   删除整段
    apply    按 JSON 计划批量执行，全部成功才写盘（原子）

定位方式二选一：
    --find "锚点关键词" [--occurrence N]     正文与表格单元格都会搜
    --path "p[12]" 或 "t[2]/r[1]/c[3]/p[0]"  精确定位，locate 会打印路径

示例：
    python docx_wt_edit.py locate  第二章.docx --find "本章围绕"
    python docx_wt_edit.py replace 第二章.docx --find "本章围绕" --old "三项工作" --new "三部分工作"
    python docx_wt_edit.py rewrite 第二章.docx --find "依Buckingham" --text "…π_{1}…π_{10}…"
    python docx_wt_edit.py set     第二章.docx --path "t[2]/r[1]/c[3]/p[0]" --text "16"
    python docx_wt_edit.py split   第二章.docx --find "（2）" --at "其中"
    python docx_wt_edit.py apply   第二章.docx --plan plan.json
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import re
import shutil
import sys
import zipfile
from typing import Dict, List, Optional, Tuple

from lxml import etree

NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
XML_SPACE = "{http://www.w3.org/XML/1998/namespace}space"
W = "{%s}" % NS_W
DOC_PART = "word/document.xml"

# CT_RPr 子元素的顺序（Word 对此敏感，乱序会被判为不合规节点）
RPR_ORDER = [
    "rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike",
    "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid",
    "vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz",
    "szCs", "highlight", "u", "effect", "bdr", "shd", "fitText", "vertAlign",
    "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath",
]


def out(msg: str) -> None:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    print(msg, flush=True)


# ---------------------------------------------------------------- 基础读取

def para_text(p) -> str:
    return "".join(t.text or "" for t in p.iter(W + "t"))


def runs_of(p) -> List:
    """段落直属的 w:r；超链接里的 run 不计入（改写时会被拒绝）。"""
    return p.findall(W + "r")


def run_text(r) -> str:
    return "".join(t.text or "" for t in r.findall(W + "t"))


def has_field(p) -> bool:
    """段落里是否含域代码（目录、题注 SEQ、交叉引用等）。"""
    return p.find(".//" + W + "fldChar") is not None or p.find(".//" + W + "instrText") is not None


def has_inline_nontext(p) -> Optional[str]:
    """段落里是否有改写会破坏的行内元素，有则返回名字。"""
    for tag, label in ((W + "hyperlink", "超链接"), (W + "fldSimple", "简化域"),
                       (W + "drawing", "内嵌图形"), (W + "pict", "图片"),
                       (W + "object", "嵌入对象"),
                       ("{http://schemas.openxmlformats.org/officeDocument/2006/math}oMath", "公式"),
                       ("{http://schemas.openxmlformats.org/officeDocument/2006/math}oMathPara", "公式块")):
        if p.find(".//" + tag) is not None:
            return label
    for r in runs_of(p):
        for tag, label in ((W + "tab", "制表符"), (W + "br", "换行"), (W + "sym", "符号字"),
                           (W + "drawing", "图形"), (W + "footnoteReference", "脚注引用")):
            if r.find(tag) is not None:
                return label
    return None


def precheck(path: str) -> None:
    """改前检查：文件是否被 Word/预览占用。占用时后续写入会失败，提前报清楚。"""
    if not os.path.exists(path):
        raise SystemExit(f"文件不存在: {path}")
    d, f = os.path.split(os.path.abspath(path))
    locks = []
    try:
        for n in os.listdir(d):
            if n.startswith("~$") and n[2:] and f.endswith(n[2:]):
                locks.append(n)
    except OSError:
        pass
    try:
        with open(path, "r+b"):
            pass
    except PermissionError:
        raise SystemExit(
            f"文件被占用，无法写入: {path}\n"
            f"  检测到锁文件: {locks or '无'}\n"
            f"  处理: 关闭 Word / WPS / 预览面板后重试。"
        )


def load(path: str):
    precheck(path)
    with zipfile.ZipFile(path) as z:
        xml = z.read(DOC_PART)
    return etree.fromstring(xml)


def save(src: str, dst: str, root) -> None:
    """只替换 document.xml，其余条目按原顺序、原压缩方式字节拷贝。"""
    data = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    if os.path.abspath(src) == os.path.abspath(dst):
        tmp = dst + ".tmp"
        with zipfile.ZipFile(src) as zin, zipfile.ZipFile(tmp, "w") as zout:
            for item in zin.infolist():
                raw = zin.read(item.filename)
                if item.filename == DOC_PART:
                    raw = data
                zi = zipfile.ZipInfo(item.filename, date_time=item.date_time)
                zi.compress_type = item.compress_type
                zi.external_attr = item.external_attr
                zout.writestr(zi, raw)
        shutil.move(tmp, dst)
    else:
        shutil.copy2(src, dst)
        save(dst, dst, root)


# ---------------------------------------------------------------- 定位

def iter_paras(root) -> List[Tuple[str, object]]:
    """按文档顺序列出正文段落与表格单元格段落，路径即改写时的 --path。"""
    body = root.find(W + "body")
    if body is None:
        raise SystemExit("找不到 w:body")
    res: List[Tuple[str, object]] = []
    pi = ti = 0
    for child in body:
        if child.tag == W + "p":
            res.append((f"p[{pi}]", child))
            pi += 1
        elif child.tag == W + "tbl":
            for ri, tr in enumerate(child.findall(W + "tr")):
                for ci, tc in enumerate(tr.findall(W + "tc")):
                    for qi, p in enumerate(tc.findall(W + "p")):
                        res.append((f"t[{ti}]/r[{ri}]/c[{ci}]/p[{qi}]", p))
            ti += 1
    return res


def resolve_path(root, path: str):
    path = path.strip()
    m = re.fullmatch(r"p\[(\d+)\]", path)
    if m:
        body = root.find(W + "body")
        ps = body.findall(W + "p")
        i = int(m.group(1))
        if i >= len(ps):
            raise SystemExit(f"路径越界: {path}（正文共 {len(ps)} 段，0 基）")
        return ps[i]
    m = re.fullmatch(r"t\[(\d+)\]/r\[(\d+)\]/c\[(\d+)\]/p\[(\d+)\]", path)
    if m:
        ti, ri, ci, qi = (int(x) for x in m.groups())
        body = root.find(W + "body")
        tbls = body.findall(W + "tbl")
        if ti >= len(tbls):
            raise SystemExit(f"路径越界: {path}（共 {len(tbls)} 个表格）")
        trs = tbls[ti].findall(W + "tr")
        if ri >= len(trs):
            raise SystemExit(f"路径越界: {path}")
        tcs = trs[ri].findall(W + "tc")
        if ci >= len(tcs):
            raise SystemExit(f"路径越界: {path}")
        ps = tcs[ci].findall(W + "p")
        if qi >= len(ps):
            raise SystemExit(f"路径越界: {path}")
        return ps[qi]
    raise SystemExit(f"看不懂的路径: {path}（形如 p[12] 或 t[0]/r[1]/c[2]/p[0]）")


def select(root, args) -> Tuple[str, object]:
    """按 --path 或 --find 选出目标段落，返回 (路径, 段落节点)。"""
    if getattr(args, "path", None):
        return args.path, resolve_path(root, args.path)
    hits = [(path, p) for path, p in iter_paras(root) if args.find in para_text(p)]
    if not hits:
        raise SystemExit(f"没有段落包含「{args.find}」")
    occ = getattr(args, "occurrence", 1)
    if len(hits) < occ:
        raise SystemExit(f"只找到 {len(hits)} 个命中段落，第 {occ} 个不存在")
    path, p = hits[occ - 1]
    if len(hits) > 1:
        out(f"  提示: 共 {len(hits)} 处命中，已取第 {occ} 处（{path}）；"
            f"其余: {', '.join(h[0] for h in hits if h[0] != path)[:120]}")
    return path, p


# ---------------------------------------------------------------- 行内格式

def _rpr_children(rpr) -> List[str]:
    return [etree.QName(c).localname for c in rpr]


def set_vert_align(rpr, val: str) -> None:
    """在 rPr 里设置 vertAlign，按 CT_RPr 顺序插入（顺序错会被判不合规）。"""
    va = rpr.find(W + "vertAlign")
    if va is None:
        va = etree.SubElement(rpr, W + "vertAlign")
        rpr.remove(va)
        idx = RPR_ORDER.index("vertAlign")
        pos = 0
        for i, c in enumerate(list(rpr)):
            nm = etree.QName(c).localname
            if nm in RPR_ORDER and RPR_ORDER.index(nm) < idx:
                pos = i + 1
        rpr.insert(pos, va)
    va.set(W + "val", val)


def set_text(node_t, text: str) -> None:
    node_t.text = text
    if text != text.strip():
        node_t.set(XML_SPACE, "preserve")


def markup_segments(text: str, enable: bool = True) -> List[Tuple[str, Optional[str]]]:
    """把 _{下标} / ^{上标} 解析成 (文字, vertAlign)。不启用时整段原样返回。"""
    if not enable:
        return [(text, None)] if text else []
    segs: List[Tuple[str, Optional[str]]] = []
    buf = []
    i = 0
    while i < len(text):
        if text[i] in "_^" and i + 1 < len(text) and text[i + 1] == "{":
            j = text.find("}", i + 2)
            if j == -1:
                buf.append(text[i])
                i += 1
                continue
            if buf:
                segs.append(("".join(buf), None))
                buf = []
            segs.append((text[i + 2:j], "subscript" if text[i] == "_" else "superscript"))
            i = j + 1
        else:
            buf.append(text[i])
            i += 1
    if buf:
        segs.append(("".join(buf), None))
    return [s for s in segs if s[0]]


def make_run(template_rpr, text: str, va: Optional[str] = None):
    r = etree.Element(W + "r")
    if template_rpr is not None:
        rpr = copy.deepcopy(template_rpr)
        r.append(rpr)
    else:
        rpr = None
    if va and rpr is not None:
        set_vert_align(rpr, va)
    elif va and rpr is None:
        rpr = etree.SubElement(r, W + "rPr")
        set_vert_align(rpr, va)
    t = etree.SubElement(r, W + "t")
    set_text(t, text)
    return r


def build_runs(text: str, template_rpr, markup: bool = True) -> List:
    return [make_run(template_rpr, seg, va) for seg, va in markup_segments(text, markup)]


# ---------------------------------------------------------------- 编辑操作

def _write_run_text(r, text: str) -> None:
    ts = r.findall(W + "t")
    if not ts:
        t = etree.SubElement(r, W + "t")
        ts = [t]
    set_text(ts[0], text)
    for t in ts[1:]:
        set_text(t, "")


def rewrite_para(p, new_text: str, markup: bool = True) -> Dict[str, int]:
    """整段改写但保住未改动文字的 run 与格式：字符级 diff 后按原位回填。"""
    import difflib

    bad = has_inline_nontext(p)
    runs = runs_of(p)
    if not runs:
        raise SystemExit("目标段落没有直属 run，无法改写")
    if bad:
        raise SystemExit(f"目标段落含{bad}，改写会破坏它；请改用 replace 只换局部文字")

    # 旧字符 → 所属 run
    seq: List[Tuple[int, str]] = []
    for k, r in enumerate(runs):
        for t in r.findall(W + "t"):
            for ch in (t.text or ""):
                seq.append((k, ch))
    old = "".join(ch for _, ch in seq)

    segs = markup_segments(new_text, markup)
    new = "".join(s for s, _ in segs)
    # 新字符的样式（按 markup 分段展开）
    styles: List[Optional[str]] = []
    for s, va in segs:
        styles.extend([va] * len(s))

    pieces: List[List[Tuple[str, Optional[str]]]] = [[] for _ in runs]
    sm = difflib.SequenceMatcher(None, old, new, autojunk=False)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            for off in range(i2 - i1):
                k = seq[i1 + off][0]
                pieces[k].append((new[j1 + off], None))
        elif tag in ("replace", "insert"):
            if i1 < len(seq):
                anchor = seq[i1][0]
            elif seq:
                anchor = seq[-1][0]
            else:
                anchor = 0
            for off in range(j2 - j1):
                pieces[anchor].append((new[j1 + off], styles[j1 + off]))
        # delete: 什么都不做，字符自然消失

    added = 0
    for k, r in enumerate(runs):
        pk = pieces[k]
        if not pk:
            _write_run_text(r, "")
            continue
        # 同一 run 内按格式分组，保证新增下标的字落在原位置而不是段尾
        groups: List[list] = []
        for ch, st in pk:
            if groups and groups[-1][1] == st:
                groups[-1][0] += ch
            else:
                groups.append([ch, st])
        first_text, first_st = groups[0]
        _write_run_text(r, first_text)
        if first_st:
            if r.find(W + "rPr") is None:
                r.insert(0, etree.Element(W + "rPr"))
            set_vert_align(r.find(W + "rPr"), first_st)
        anchor = r
        for text, st in groups[1:]:
            tpl = anchor.find(W + "rPr")
            tpl = copy.deepcopy(tpl) if tpl is not None else None
            if st is None and tpl is not None:  # 普通正文段落不带 vertAlign
                va = tpl.find(W + "vertAlign")
                if va is not None:
                    tpl.remove(va)
            nr = make_run(tpl, text, st)
            anchor.addnext(nr)
            anchor = nr
            added += 1
    return {"runs": len(runs), "added_runs": added}


def cmd_locate(args) -> int:
    root = load(args.docx)
    if args.path:
        p = resolve_path(root, args.path)
        path = args.path
    else:
        path, p = select(root, args)
    txt = para_text(p)
    out(f"命中 {path}，{len(txt)} 字，{len(runs_of(p))} 个 run")
    out(f"  文本: {txt[:100]}{'…' if len(txt) > 100 else ''}")
    if has_field(p):
        out("  注意: 该段含域代码，改写需 --force")
    bad = has_inline_nontext(p)
    if bad:
        out(f"  注意: 该段含{bad}，只能用 replace（rewrite/set 会拒绝）")
    pos = 0
    for k, r in enumerate(runs_of(p)):
        t = run_text(r)
        flags = []
        rpr = r.find(W + "rPr")
        if rpr is not None:
            va = rpr.find(W + "vertAlign")
            if va is not None:
                flags.append("vertAlign=" + str(va.get(W + "val")))
            if rpr.find(W + "b") is not None:
                flags.append("b")
            if rpr.find(W + "i") is not None:
                flags.append("i")
            rf = rpr.find(W + "rFonts")
            if rf is not None and rf.get(W + "ascii"):
                flags.append("ascii=" + rf.get(W + "ascii"))
        out(f"  run[{k}] 区间 {pos}-{pos + len(t)} {('(' + ','.join(flags) + ')') if flags else ''}: {t!r}")
        pos += len(t)
    return 0


def cmd_replace(args) -> int:
    root = load(args.docx)
    path, p = select(root, args)
    if has_field(p) and not args.force:
        raise SystemExit("该段含域代码，为安全起见拒绝改写（确认可用 --force）")

    runs = runs_of(p)
    spans: List[Tuple[int, int, int]] = []
    pos = 0
    for k, r in enumerate(runs):
        t = run_text(r)
        spans.append((k, pos, pos + len(t)))
        pos += len(t)
    full = para_text(p)

    hit_runs = [k for k, s, e in spans if args.old in full[s:e]]
    if not hit_runs:
        raise SystemExit(
            f"「{args.old}」不是单个 run 内的连续文本（可能跨 run），未做修改。"
            f"先用 locate 看切分；跨 run 的整段改写请用 rewrite。"
        )

    for k in hit_runs:
        r = runs[k]
        txt = run_text(r)
        _write_run_text(r, txt.replace(args.old, args.new))

    dst = args.out or args.docx
    save(args.docx, dst, root)
    out(f"已替换 {len(hit_runs)} 个 run 内的「{args.old}」→「{args.new}」（{path}）")
    out(f"输出: {os.path.abspath(dst)}")
    return 0


def cmd_rewrite(args) -> int:
    root = load(args.docx)
    path, p = select(root, args)
    if has_field(p) and not args.force:
        raise SystemExit("该段含域代码，为安全起见拒绝改写（确认可用 --force）")
    before = len(runs_of(p))
    stat = rewrite_para(p, args.text, markup=not args.no_markup)
    after = para_text(p)
    dst = args.out or args.docx
    save(args.docx, dst, root)
    out(f"已改写 {path}：{before} 个 run 保持原位，新增格式 run {stat['added_runs']} 个")
    out(f"  新文本: {after[:100]}{'…' if len(after) > 100 else ''}")
    out(f"输出: {os.path.abspath(dst)}")
    return 0


def cmd_set(args) -> int:
    root = load(args.docx)
    path, p = select(root, args)
    if has_field(p) and not args.force:
        raise SystemExit("该段含域代码，为安全起见拒绝改写（确认可用 --force）")
    bad = has_inline_nontext(p)
    if bad:
        raise SystemExit(f"目标段落含{bad}，整段覆盖会破坏它；请改用 replace")

    runs = runs_of(p)
    if not runs:
        raise SystemExit("目标段落没有直属 run")
    dropped = []
    for k, r in enumerate(runs):
        rpr = r.find(W + "rPr")
        if k > 0 and rpr is not None:
            if rpr.find(W + "vertAlign") is not None:
                dropped.append("下标/上标")
            if rpr.find(W + "b") is not None or rpr.find(W + "i") is not None:
                dropped.append("局部粗体/斜体")

    template = copy.deepcopy(runs[0].find(W + "rPr")) if runs[0].find(W + "rPr") is not None else None
    for r in runs:
        p.remove(r)
    new_runs = build_runs(args.text, template, markup=not args.no_markup)
    tail = p.find(W + "sectPr")
    if tail is not None:
        for r in new_runs:
            tail.addprevious(r)
    else:
        for r in new_runs:
            p.append(r)

    dst = args.out or args.docx
    save(args.docx, dst, root)
    out(f"已覆盖 {path}，run 数 {len(runs)} → {len(new_runs)}")
    if dropped:
        out(f"  警告: 段内原有 {sorted(set(dropped))} 已被重建，未在新文字中用 _{{}} / ^{{}} 声明的格式会丢失")
    out(f"输出: {os.path.abspath(dst)}")
    return 0


def split_para(p, offset: int):
    """在字符偏移处把段落拆成两段，第二段继承同一 pPr。"""
    if offset <= 0 or offset >= len(para_text(p)):
        raise SystemExit(f"拆分位置 {offset} 超出段落范围（0-{len(para_text(p))}）")
    bad = has_inline_nontext(p)
    if bad:
        raise SystemExit(f"目标段落含{bad}，不支持拆分")
    kids = [c for c in p if c.tag != W + "pPr"]
    ignorable = {W + "proofErr"}
    for c in kids:
        if c.tag != W + "r" and c.tag not in ignorable:
            nm = etree.QName(c).localname
            raise SystemExit(f"段落里有 {nm} 节点，拆分可能弄断书签/批注范围，已中止")

    newp = etree.Element(W + "p")
    ppr = p.find(W + "pPr")
    if ppr is not None:
        newp.append(copy.deepcopy(ppr))

    pos = 0
    move: List = []
    split_done = False
    for c in kids:
        if c.tag != W + "r":  # proofErr 之类无文字节点：过了拆分点就跟着走
            if pos >= offset:
                move.append(c)
            continue
        t = run_text(c)
        n = len(t)
        if not split_done and pos < offset < pos + n:
            cut = offset - pos
            head = copy.deepcopy(c)
            tail = copy.deepcopy(c)
            _write_run_text(head, t[:cut])
            _write_run_text(tail, t[cut:])
            c.addprevious(head)
            p.remove(c)
            move.append(tail)
            split_done = True
            pos += n
            continue
        if split_done or pos >= offset:
            move.append(c)
        pos += n

    for node in move:
        if node.getparent() is p:
            p.remove(node)
        newp.append(node)
    p.addnext(newp)
    return newp

def cmd_split(args) -> int:
    root = load(args.docx)
    path, p = select(root, args)
    txt = para_text(p)
    idx = txt.find(args.at)
    if idx < 0:
        raise SystemExit(f"段落里没有「{args.at}」，无法确定拆分点")
    offset = idx if args.mode == "before" else idx + len(args.at)
    split_para(p, offset)
    dst = args.out or args.docx
    save(args.docx, dst, root)
    out(f"已在「{args.at}」处拆分 {path}，拆分点字符偏移 {offset}")
    out(f"  前段: {txt[:offset][-40:]!r}")
    out(f"  后段: {txt[offset:][:40]!r}…")
    out(f"输出: {os.path.abspath(dst)}")
    return 0


def cmd_merge(args) -> int:
    root = load(args.docx)
    path, p = select(root, args)
    nxt = p.getnext()
    while nxt is not None and nxt.tag != W + "p":
        if nxt.tag in (W + "tbl", W + "sectPr"):
            raise SystemExit("下一段不是段落（表格/节属性），不能合并")
        nxt = nxt.getnext()
    if nxt is None:
        raise SystemExit("目标段落后面没有可合并的段落")
    for tag in ("bookmarkStart", "bookmarkEnd", "commentRangeStart", "commentRangeEnd"):
        if nxt.find(".//" + W + tag) is not None:
            raise SystemExit(f"下一段含 {tag}，合并会复制书签/批注范围，已中止")
    bad_next = has_inline_nontext(nxt)
    if bad_next and not args.force:
        raise SystemExit(f"下一段含{bad_next}，合并会把它丢掉（确认可用 --force）")

    runs = runs_of(p)
    template = copy.deepcopy(runs[-1].find(W + "rPr")) if runs and runs[-1].find(W + "rPr") is not None else None
    if args.sep:
        for seg, va in markup_segments(args.sep, not args.no_markup):
            p.append(make_run(template, seg, va))
    for r in runs_of(nxt):
        p.append(copy.deepcopy(r))
    nxt.getparent().remove(nxt)

    dst = args.out or args.docx
    save(args.docx, dst, root)
    out(f"已把 {path} 与下一段合并，run 数 {len(runs)} + {len(runs_of(p)) - len(runs)}")
    out(f"输出: {os.path.abspath(dst)}")
    return 0


def cmd_insert(args) -> int:
    root = load(args.docx)
    path, p = select(root, args)
    if args.text is None:
        raise SystemExit("insert 需要 --text")
    newp = etree.Element(W + "p")
    ppr = p.find(W + "pPr")
    if ppr is not None:
        newp.append(copy.deepcopy(ppr))
    runs = runs_of(p)
    template = copy.deepcopy(runs[0].find(W + "rPr")) if runs and runs[0].find(W + "rPr") is not None else None
    for r in build_runs(args.text, template, markup=not args.no_markup):
        newp.append(r)
    if args.position == "before":
        p.addprevious(newp)
    else:
        p.addnext(newp)

    dst = args.out or args.docx
    save(args.docx, dst, root)
    out(f"已在 {path} {'之前' if args.position == 'before' else '之后'}插入 1 段")
    out(f"输出: {os.path.abspath(dst)}")
    return 0


def cmd_delete(args) -> int:
    root = load(args.docx)
    path, p = select(root, args)
    txt = para_text(p)[:60]
    bad = has_inline_nontext(p)
    if bad and not args.force:
        hint = ""
        if bad == "嵌入对象":
            hint = ("\n提示: 该段公式若是 MathType 对象（双击弹独立窗口），"
                    "改用 mathtype_ops.py delete --index N --with-para 走 Word 通路更稳妥；"
                    "若是 Word 自带公式则可用 --force。")
        raise SystemExit(f"{path} 含{bad}，删除会连带丢掉它（确认可用 --force）{hint}")
    parent = p.getparent()
    parent.remove(p)
    dst = args.out or args.docx
    save(args.docx, dst, root)
    out(f"已删除 {path}：{txt!r}")
    out(f"输出: {os.path.abspath(dst)}")
    return 0


# ---------------------------------------------------------------- 批量计划

def _target_of(root, op: Dict):
    """计划中的目标段落：path 已在开工前解析成节点引用，避免插入/删除导致序号漂移。"""
    if op.get("_el") is not None:
        return op["_el"]
    if op.get("path"):
        return resolve_path(root, op["path"])
    return select(root, argparse.Namespace(find=op["find"], occurrence=op.get("occurrence", 1), path=None))[1]


def _apply_one(root, op: Dict) -> str:
    kind = op.get("op")
    if kind == "replace":
        p = _target_of(root, op)
        if op["old"] not in para_text(p):
            raise SystemExit(f"replace: 段落里没有「{op['old']}」")
        done = 0
        for r in runs_of(p):
            t = run_text(r)
            if op["old"] in t:
                _write_run_text(r, t.replace(op["old"], op["new"]))
                done += 1
        if not done:
            raise SystemExit(f"replace: 「{op['old']}」跨 run，改用 rewrite")
        return f"replace 「{op['old']}」→「{op['new']}」×{done}"

    if kind in ("rewrite", "set"):
        p = _target_of(root, op)
        if kind == "rewrite":
            st = rewrite_para(p, op["text"], markup=op.get("markup", True))
            return f"rewrite 1 段（新增格式 run {st['added_runs']}）"
        ns = argparse.Namespace(text=op["text"], no_markup=not op.get("markup", True), force=False)
        runs = runs_of(p)
        template = copy.deepcopy(runs[0].find(W + "rPr")) if runs and runs[0].find(W + "rPr") is not None else None
        for r in runs:
            p.remove(r)
        for r in build_runs(ns.text, template, markup=not ns.no_markup):
            p.append(r)
        return "set 1 段"

    if kind == "split":
        p = _target_of(root, op)
        txt = para_text(p)
        idx = txt.find(op["at"])
        if idx < 0:
            raise SystemExit(f"split: 段落里没有「{op['at']}」")
        mode = op.get("mode", "before")
        off = idx if mode == "before" else idx + len(op["at"])
        split_para(p, off)
        return f"split @「{op['at']}」({mode})"

    if kind == "merge":
        p = _target_of(root, op)
        nxt = p.getnext()
        if nxt is None or nxt.tag != W + "p":
            raise SystemExit("merge: 目标段后没有段落")
        for tag in ("bookmarkStart", "bookmarkEnd", "commentRangeStart", "commentRangeEnd"):
            if nxt.find(".//" + W + tag) is not None:
                raise SystemExit(f"merge: 下一段含 {tag}，已中止")
        bad_next = has_inline_nontext(nxt)
        if bad_next and not op.get("force"):
            raise SystemExit(f"merge: 下一段含{bad_next}（确认可用 force:true）")
        runs = runs_of(p)
        template = copy.deepcopy(runs[-1].find(W + "rPr")) if runs and runs[-1].find(W + "rPr") is not None else None
        if op.get("sep"):
            for seg, va in markup_segments(op["sep"], op.get("markup", True)):
                p.append(make_run(template, seg, va))
        for r in runs_of(nxt):
            p.append(copy.deepcopy(r))
        nxt.getparent().remove(nxt)
        return "merge 1 对"

    if kind == "delete":
        p = _target_of(root, op)
        bad = has_inline_nontext(p)
        if bad and not op.get("force"):
            raise SystemExit(f"delete: 目标段含{bad}（确认可用 force:true）")
        p.getparent().remove(p)
        return "delete 1 段"

    if kind == "insert":
        p = _target_of(root, op)
        newp = etree.Element(W + "p")
        ppr = p.find(W + "pPr")
        if ppr is not None:
            newp.append(copy.deepcopy(ppr))
        runs = runs_of(p)
        template = copy.deepcopy(runs[0].find(W + "rPr")) if runs and runs[0].find(W + "rPr") is not None else None
        for r in build_runs(op["text"], template, markup=op.get("markup", True)):
            newp.append(r)
        if op.get("position", "after") == "before":
            p.addprevious(newp)
        else:
            p.addnext(newp)
        return "insert 1 段"

    raise SystemExit(f"未知操作: {kind}")


def cmd_apply(args) -> int:
    with open(args.plan, "r", encoding="utf-8") as f:
        plan = json.load(f)
    ops = plan.get("ops") if isinstance(plan, dict) else plan
    if not ops:
        raise SystemExit("计划里没有 ops")

    root = load(args.docx)
    # path 型目标在开工前一次性解析成节点引用：后续插入/删除不会让序号漂移
    for op in ops:
        if op.get("path") and op.get("op") != "insert":
            try:
                op["_el"] = resolve_path(root, op["path"])
            except SystemExit as e:
                out(f"路径解析失败: {op.get('path')}：{e}")
                return 1
    logs: List[Tuple[bool, str]] = []
    for k, op in enumerate(ops, 1):
        try:
            msg = _apply_one(root, op)
            logs.append((True, f"{k:02d}. {op.get('op')}: {msg}"))
        except SystemExit as e:
            logs.append((False, f"{k:02d}. {op.get('op')}: {e}"))
            for ok, m in logs:
                out(("[OK]   " if ok else "[FAIL] ") + m)
            out(f"\n第 {k} 条失败，全部改动未写盘（原子执行）。修正计划后重跑。")
            return 1
        except Exception as e:  # noqa: BLE001
            logs.append((False, f"{k:02d}. {op.get('op')}: {type(e).__name__}: {e}"))
            for ok, m in logs:
                out(("[OK]   " if ok else "[FAIL] ") + m)
            out(f"\n第 {k} 条异常，全部改动未写盘（原子执行）。")
            return 1

    if args.dry_run:
        for ok, m in logs:
            out("[DRY]  " + m)
        out("干跑结束，未写盘。")
        return 0

    dst = args.out or args.docx
    save(args.docx, dst, root)
    for ok, m in logs:
        out("[OK]   " + m)
    out(f"\n{len(ops)} 条全部执行，输出: {os.path.abspath(dst)}")
    return 0


# ---------------------------------------------------------------- CLI

def main() -> int:
    ap = argparse.ArgumentParser(description="docx run 级精确改写")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def common(p):
        p.add_argument("docx")
        g = p.add_mutually_exclusive_group(required=True)
        g.add_argument("--find", help="锚点关键词（正文与表格单元格都会搜）")
        g.add_argument("--path", help="段落路径，如 p[12] 或 t[0]/r[1]/c[2]/p[0]")
        p.add_argument("--occurrence", type=int, default=1, help="第几个命中段落，默认 1")
        p.add_argument("--force", action="store_true", help="允许改写含域代码的段落")
        p.add_argument("--out", default=None, help="输出文件，默认原地覆盖")

    p1 = sub.add_parser("locate", help="查看命中段落与 run 切分")
    common(p1)
    p1.set_defaults(func=cmd_locate)

    p2 = sub.add_parser("replace", help="单 run 内替换文字")
    common(p2)
    p2.add_argument("--old", required=True)
    p2.add_argument("--new", required=True)
    p2.set_defaults(func=cmd_replace)

    p3 = sub.add_parser("rewrite", help="整段改写，按 diff 保住未改动文字的 run 与格式")
    common(p3)
    p3.add_argument("--text", required=True)
    p3.add_argument("--no-markup", action="store_true", help="不解析 _{下标} / ^{上标}")
    p3.set_defaults(func=cmd_rewrite)

    p4 = sub.add_parser("set", help="整段覆盖（重建 run，可用 _{x} / ^{x} 声明下标）")
    common(p4)
    p4.add_argument("--text", required=True)
    p4.add_argument("--no-markup", action="store_true")
    p4.set_defaults(func=cmd_set)

    p5 = sub.add_parser("split", help="在指定位置拆段落")
    common(p5)
    p5.add_argument("--at", required=True, help="拆分锚点文字")
    p5.add_argument("--mode", choices=["before", "after"], default="before",
                    help="从锚点文字之前/之后断开，默认 before")
    p5.set_defaults(func=cmd_split)

    p6 = sub.add_parser("merge", help="与下一段合并")
    common(p6)
    p6.add_argument("--sep", default="", help="两段之间的连接文字，默认空")
    p6.add_argument("--no-markup", action="store_true")
    p6.set_defaults(func=cmd_merge)

    p7 = sub.add_parser("insert", help="插入新段落")
    common(p7)
    p7.add_argument("--text", required=True)
    p7.add_argument("--position", choices=["before", "after"], default="after")
    p7.add_argument("--no-markup", action="store_true")
    p7.set_defaults(func=cmd_insert)

    p8 = sub.add_parser("delete", help="删除整段")
    common(p8)
    p8.set_defaults(func=cmd_delete)

    p9 = sub.add_parser("apply", help="按 JSON 计划原子批量执行")
    p9.add_argument("docx")
    p9.add_argument("--plan", required=True)
    p9.add_argument("--dry-run", action="store_true", help="只校验不写盘")
    p9.add_argument("--out", default=None)
    p9.set_defaults(func=cmd_apply)

    args = ap.parse_args()
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
