#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""docx_audit.py —— 修改 .docx 前后的对比审计。

用法：
    # 1) 改之前存基线
    python docx_audit.py snapshot 原稿.docx -o base.json

    # 2) 改完对比（--expect-changed 给出允许变化的段落关键词，可重复）
    python docx_audit.py check 改后.docx --baseline base.json --expect-changed "本章围绕" \
        --report 改动报告.md

    # 3) 题注编号体检（图/表编号连续性、重复）
    python docx_audit.py captions 改后.docx

检查项（逐条输出 PASS/FAIL）：
    1. word/media 下每个图片条目的 md5 全部相同（Word 重存会重编码图片）
    2. 表格数、图片数不变
    3. 用 difflib 对齐段落序列后，只有命中 --expect-changed 的段落发生了变化
       （表格单元格内段落单独比对，同样受 --expect-changed 约束）
    4. 变化段落的段落级格式（首行缩进 / 行距 / 对齐 / 字号 / 样式）与旧段一致
    5. 变化段落的行内格式：下标 / 上标 run 数不得减少（减少即下标被拍平），
       局部斜体、粗体、西文字体变化给 WARN
    6. w:t / run / 段落数与包条目数变化（INFO）
    7. 可选：officecli validate 的错误数不增加（--officecli 指定可执行文件）

退出码 0 = 全通过；1 = 有 FAIL；2 = 用法/读取错误。
"""

from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import os
import re
import subprocess
import sys
import zipfile
from typing import Dict, List, Optional, Tuple

try:
    from lxml import etree
except ImportError:  # 允许退化为只比对字节与文本
    etree = None

NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W = "{%s}" % NS_W

DOC_PART = "word/document.xml"


def _out(msg: str) -> None:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    print(msg, flush=True)


def _md5(data: bytes) -> str:
    return hashlib.md5(data).hexdigest()


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _para_text(p) -> str:
    return "".join(t.text or "" for t in p.iter(W + "t"))


def _para_format(p) -> Dict[str, Optional[str]]:
    """抽取段落级格式，用于判断“格式没被改坏”。"""
    fmt: Dict[str, Optional[str]] = {
        "style": None,
        "align": None,
        "first_line_indent": None,
        "line_spacing": None,
        "line_rule": None,
        "size": None,
    }
    ppr = p.find(W + "pPr")
    if ppr is not None:
        st = ppr.find(W + "pStyle")
        if st is not None:
            fmt["style"] = st.get(W + "val")
        jc = ppr.find(W + "jc")
        if jc is not None:
            fmt["align"] = jc.get(W + "val")
        ind = ppr.find(W + "ind")
        if ind is not None:
            fmt["first_line_indent"] = ind.get(W + "firstLine")
        sp = ppr.find(W + "spacing")
        if sp is not None:
            fmt["line_spacing"] = sp.get(W + "line")
            fmt["line_rule"] = sp.get(W + "lineRule")
    r = p.find(W + "r")
    if r is not None:
        rpr = r.find(W + "rPr")
        if rpr is not None:
            sz = rpr.find(W + "sz")
            if sz is not None:
                fmt["size"] = sz.get(W + "val")
    return fmt


def _on(el) -> bool:
    """w:b / w:i 这类开关属性的“真值”判断（val=0/false 表示关闭）。"""
    if el is None:
        return False
    return (el.get(W + "val") or "true").lower() not in ("0", "false", "off")


def _inline_sig(p) -> Dict[str, object]:
    """行内格式指纹：下标/上标/斜体/粗体的 run 计数 + 用到的西文字体。"""
    sub = sup = it = bd = 0
    fonts = set()
    for r in p.findall(W + "r"):
        rpr = r.find(W + "rPr")
        if rpr is None:
            continue
        va = rpr.find(W + "vertAlign")
        if va is not None:
            v = (va.get(W + "val") or "").lower()
            if v in ("subscript", "sub"):
                sub += 1
            elif v in ("superscript", "sup"):
                sup += 1
        if _on(rpr.find(W + "i")):
            it += 1
        if _on(rpr.find(W + "b")):
            bd += 1
        rf = rpr.find(W + "rFonts")
        if rf is not None:
            f = rf.get(W + "ascii")
            if f:
                fonts.add(f)
    return {"sub": sub, "sup": sup, "i": it, "b": bd, "fonts": sorted(fonts)}


def _iter_nodes(root) -> Tuple[List, List]:
    """返回（正文段落列表, 表格单元格段落列表[(路径, 段落)]）。"""
    body = root.find(W + "body")
    if body is None:
        return [], []
    paras = body.findall(W + "p")
    cells: List[Tuple[str, object]] = []
    for ti, tbl in enumerate(body.findall(W + "tbl")):
        for ri, tr in enumerate(tbl.findall(W + "tr")):
            for ci, tc in enumerate(tr.findall(W + "tc")):
                for qi, p in enumerate(tc.findall(W + "p")):
                    cells.append((f"t[{ti}]/r[{ri}]/c[{ci}]/p[{qi}]", p))
    return paras, cells


def collect(path: str) -> dict:
    """把一个 docx 的结构摘要抽成可 JSON 化的 dict。"""
    if not os.path.exists(path):
        raise SystemExit(f"文件不存在: {path}")

    info = {
        "path": os.path.abspath(path),
        "size": os.path.getsize(path),
        "sha256": _sha256_file(path),
        "entries": 0,
        "wt": 0,
        "runs": 0,
        "tables": 0,
        "drawings": 0,
        "media": {},
        "paragraphs": [],
        "cells": [],
    }

    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        info["entries"] = len(names)
        for n in names:
            if n.startswith("word/media/"):
                info["media"][n] = _md5(z.read(n))
        info["drawings"] = sum(1 for n in names if n.startswith("word/media/"))
        xml = z.read(DOC_PART)

    info["wt"] = len(re.findall(rb"<w:t[ >/]", xml))
    if etree is None:
        return info

    root = etree.fromstring(xml)
    paras, cells = _iter_nodes(root)
    info["tables"] = len(root.find(W + "body").findall(W + "tbl")) if root.find(W + "body") is not None else 0
    for i, p in enumerate(paras):
        info["paragraphs"].append(
            {
                "i": i,
                "text": _para_text(p),
                "runs": len(p.findall(W + "r")),
                "fmt": _para_format(p),
                "inline": _inline_sig(p),
            }
        )
        info["runs"] += len(p.findall(W + "r"))
    for path_, p in cells:
        info["cells"].append(
            {
                "path": path_,
                "text": _para_text(p),
                "runs": len(p.findall(W + "r")),
                "fmt": _para_format(p),
                "inline": _inline_sig(p),
            }
        )
    # 域代码与嵌入对象的总量：题注 SEQ、交叉引用、MathType 公式都在这里
    info["fldchar"] = len(root.findall(".//" + W + "fldChar"))
    info["instr"] = len(root.findall(".//" + W + "instrText"))
    info["objects"] = len(root.findall(".//" + W + "object")) + len(
        root.findall(".//{http://schemas.openxmlformats.org/officeDocument/2006/math}oMath")
    )
    return info


def _match_any(text: str, keywords: List[str]) -> bool:
    return any(k in text for k in keywords if k)


def _fmt_diff(old: dict, new: dict) -> List[str]:
    keys = ["align", "first_line_indent", "line_spacing", "line_rule", "size", "style"]
    return [k for k in keys if (old or {}).get(k) != (new or {}).get(k)]


def _char_diff(old: str, new: str, limit: int = 3) -> str:
    """给出可读的字符级改动摘要，例如 删「三项」/ 增「三部分」。"""
    sm = difflib.SequenceMatcher(None, old, new, autojunk=False)
    bits = []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            continue
        if tag in ("delete", "replace") and old[i1:i2]:
            bits.append(f"删「{old[i1:i2]}」")
        if tag in ("insert", "replace") and new[j1:j2]:
            bits.append(f"增「{new[j1:j2]}」")
        if len(bits) >= limit * 2:
            bits.append("…")
            break
    return "；".join(bits) if bits else "（无文字变化）"


def cmd_snapshot(args) -> int:
    data = collect(args.docx)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    _out(f"基线已保存: {args.out}")
    _out(
        f"  段落 {len(data['paragraphs'])} / 表格 {data['tables']} / 图片 {data['drawings']}"
        f" / 单元格段落 {len(data['cells'])} / w:t {data['wt']} / 包条目 {data['entries']}"
        f" / {data['size']:,} 字节"
    )
    return 0


def cmd_check(args) -> int:
    with open(args.baseline, "r", encoding="utf-8") as f:
        base = json.load(f)
    cur = collect(args.docx)

    results: List[Tuple[str, str]] = []  # (level, message)
    fails = 0
    report: List[str] = []

    # 1. 图片字节
    bm, cm = base["media"], cur["media"]
    if set(bm) != set(cm):
        results.append(("FAIL", f"图片条目集合变化：{len(bm)} -> {len(cm)}"))
        fails += 1
    else:
        bad = [n for n in bm if bm[n] != cm[n]]
        if bad:
            results.append(("FAIL", f"{len(bad)}/{len(bm)} 张图片字节被改动（多为 Word 重存重编码）：{bad[:3]}"))
            fails += 1
        else:
            results.append(("PASS", f"图片 {len(bm)}/{len(bm)} 字节未变"))

    # 2. 表格 / 图片数
    for key, label in (("tables", "表格"), ("drawings", "图片数")):
        if base[key] == cur[key]:
            results.append(("PASS", f"{label} {cur[key]} 未变"))
        else:
            results.append(("FAIL", f"{label} {base[key]} -> {cur[key]}"))
            fails += 1

    # 2b. 域与嵌入对象（题注 SEQ、交叉引用、公式）
    for key, label in (("fldchar", "域字符"), ("instr", "域指令"), ("objects", "公式/嵌入对象")):
        if key in base and key in cur:
            if base[key] == cur[key]:
                results.append(("PASS", f"{label} {cur[key]} 个未变"))
            else:
                results.append(("FAIL", f"{label} {base[key]} -> {cur[key]}，域或公式被破坏"))
                fails += 1

    # 3. 正文段落对齐后哪些变了
    old = [p["text"] for p in base["paragraphs"]]
    new = [p["text"] for p in cur["paragraphs"]]
    sm = difflib.SequenceMatcher(None, old, new, autojunk=False)
    changed: List[Tuple[str, int, int, int, int]] = [
        op for op in sm.get_opcodes() if op[0] != "equal"
    ]

    unexpected: List[str] = []
    fmt_broken: List[str] = []
    inline_broken: List[str] = []
    inline_warn: List[str] = []
    for tag, i1, i2, j1, j2 in changed:
        old_txt = " / ".join(old[i1:i2])[:60]
        new_txt = " / ".join(new[j1:j2])[:60]
        hit = _match_any(old_txt + new_txt, args.expect_changed)
        if not hit:
            unexpected.append(f"[{tag}] 旧段 {i1}-{i2} → 新段 {j1}-{j2}：{new_txt or old_txt}")

        if tag == "replace" and (i2 - i1) == 1 and (j2 - j1) == 1:
            bo, bn = base["paragraphs"][i1], cur["paragraphs"][j1]
            if hit:
                d = _fmt_diff(bo["fmt"], bn["fmt"])
                if d:
                    fmt_broken.append(f"新段 {j1} 格式变化字段：{d}")
                io_, in_ = bo.get("inline") or {}, bn.get("inline") or {}
                if io_.get("sub", 0) > in_.get("sub", 0):
                    inline_broken.append(
                        f"新段 {j1}: 下标 run {io_['sub']} -> {in_['sub']}（下标被拍平成普通字或小字号）"
                    )
                if io_.get("sup", 0) > in_.get("sup", 0):
                    inline_broken.append(f"新段 {j1}: 上标 run {io_['sup']} -> {in_['sup']}")
                if io_.get("i", 0) > in_.get("i", 0):
                    inline_warn.append(f"新段 {j1}: 斜体 run {io_['i']} -> {in_['i']}")
                if io_.get("b", 0) > in_.get("b", 0):
                    inline_warn.append(f"新段 {j1}: 加粗 run {io_['b']} -> {in_['b']}")
                if io_.get("fonts") and in_.get("fonts") != io_.get("fonts"):
                    inline_warn.append(f"新段 {j1}: 西文字体 {io_['fonts']} -> {in_.get('fonts')}")
            report.append(
                f"### 正文 {j1} 段\n\n- 改动：{_char_diff(old[i1], new[j1])}\n\n"
                f"- 旧：{old[i1]}\n\n- 新：{new[j1]}\n"
            )
        else:
            if tag == "insert":
                desc = "新增段落：\n\n" + "\n\n".join(
                    f"- {x}" for x in new[j1:j2] if x
                )
            elif tag == "delete":
                desc = "删除段落：\n\n" + "\n\n".join(
                    f"- {x}" for x in old[i1:i2] if x
                )
            else:
                desc = f"段落重组：旧 {i2 - i1} 段 → 新 {j2 - j1} 段"
            report.append(f"### 结构变化（旧段 {i1}-{i2} → 新段 {j1}-{j2}）\n\n- {desc}\n")

    # 3b. 表格单元格段落
    bc = {c["path"]: c for c in base.get("cells", [])}
    cc = {c["path"]: c for c in cur.get("cells", [])}
    cell_unexpected: List[str] = []
    changed_cells = 0
    if bc and cc and set(bc) != set(cc):
        results.append(("FAIL", f"表格单元格段落数变化：{len(bc)} -> {len(cc)}"))
        fails += 1
    for path_ in sorted(set(bc) & set(cc)):
        bo, bn = bc[path_], cc[path_]
        if bo["text"] == bn["text"]:
            continue
        changed_cells += 1
        if not _match_any(bo["text"] + bn["text"], args.expect_changed):
            cell_unexpected.append(f"{path_}：{_char_diff(bo['text'], bn['text'])}")
        d = _fmt_diff(bo["fmt"], bn["fmt"])
        if d:
            fmt_broken.append(f"{path_} 格式变化字段：{d}")
        report.append(
            f"### 表格单元格 {path_}\n\n- 改动：{_char_diff(bo['text'], bn['text'])}\n\n"
            f"- 旧：{bo['text']}\n\n- 新：{bn['text']}\n"
        )

    if unexpected or cell_unexpected:
        results.append(("FAIL", f"{len(unexpected) + len(cell_unexpected)} 处未声明的段落变化"))
        for u in (unexpected + cell_unexpected)[:6]:
            results.append(("  ·", u))
        fails += 1
    else:
        results.append(("PASS", f"仅 {len(changed)} 段正文 + {changed_cells} 处单元格段落变化，全部命中 --expect-changed"))

    if fmt_broken:
        results.append(("FAIL", "变化段落的格式被改动"))
        for d in fmt_broken[:5]:
            results.append(("  ·", d))
        fails += 1
    elif changed:
        results.append(("PASS", "变化段落的缩进/行距/对齐/字号未变"))

    # 3c. 行内格式（下标是最容易静默丢失的）
    if inline_broken:
        results.append(("FAIL", "变化段落的下标/上标被破坏"))
        for d in inline_broken[:5]:
            results.append(("  ·", d))
        fails += 1
    elif changed:
        results.append(("PASS", "变化段落的下标/上标 run 数未减少"))
    if inline_warn:
        results.append(("WARN", "变化段落的局部斜体/粗体/西文字体有变"))
        for d in inline_warn[:5]:
            results.append(("  ·", d))

    # 3d. 变化段落 run 是否被合并
    flattened: List[str] = []
    for tag, i1, i2, j1, j2 in changed:
        if tag != "replace" or (i2 - i1) != 1 or (j2 - j1) != 1:
            continue
        if not _match_any(old[i1] + new[j1], args.expect_changed):
            continue
        ro = base["paragraphs"][i1]["runs"]
        rn = cur["paragraphs"][j1]["runs"]
        if rn < ro:
            flattened.append(f"新段 {j1}: run {ro} -> {rn}")
    if flattened:
        results.append(("WARN", "变化段落内部 run 被合并，行内格式（下标/上标/粗斜体）可能丢失"))
        for d in flattened[:5]:
            results.append(("  ·", d))
    elif changed:
        results.append(("PASS", "变化段落的 run 结构未被合并"))

    # 4. 计数信息
    results.append(
        (
            "INFO",
            f"w:t {base['wt']} -> {cur['wt']}，run {base['runs']} -> {cur['runs']}，"
            f"段落 {len(old)} -> {len(new)}，单元格段落 {len(bc)} -> {len(cc)}，"
            f"包条目 {base['entries']} -> {cur['entries']}",
        )
    )
    if cur["wt"] < base["wt"] * 0.5:
        results.append(("WARN", "w:t 大幅减少，可能整段被写成单一 run（下标/上标会丢失）"))

    # 5. schema 校验（可选）
    oc = args.officecli
    if oc and os.path.exists(oc):
        def vcount(p: str) -> Optional[int]:
            try:
                r = subprocess.run([oc, "validate", p], capture_output=True, text=True, timeout=180)
                m = re.search(r"Found (\d+) validation error", r.stdout + r.stderr)
                return int(m.group(1)) if m else 0
            except Exception:
                return None

        vb, vc = vcount(base["path"]), vcount(cur["path"])
        if vb is None or vc is None:
            results.append(("INFO", "officecli validate 未能执行，跳过"))
        elif vc > vb:
            results.append(("FAIL", f"schema 错误 {vb} -> {vc}，新增了不合规节点"))
            fails += 1
        else:
            results.append(("PASS", f"schema 错误 {vb} -> {vc}，未增加"))

    # 输出
    _out(f"审计对象: {cur['path']}")
    _out(f"基  线:  {args.baseline}（快照自 {os.path.basename(base['path'])}）")
    for level, msg in results:
        _out(f"[{level:4}] {msg}")

    if report:
        _out("")
        _out(f"变化明细（{len(report)} 处）：")
        for item in report[:10]:
            lines = item.splitlines()
            head = lines[0].replace("### ", "")
            body = " ".join(x.lstrip("- ").strip() for x in lines[2:] if x.strip())
            if len(body) > 120:
                body = body[:120] + "…"
            _out(f"  · {head} {body}")
        if len(report) > 10:
            _out(f"  · 其余 {len(report) - 10} 处见报告文件")

    if args.report:
        with open(args.report, "w", encoding="utf-8") as f:
            f.write(
                f"# 改动报告\n\n对象：`{cur['path']}`\n"
                f"基线：`{args.baseline}`（快照自 `{os.path.basename(base['path'])}`）\n\n"
            )
            f.write(f"文件大小：{base['size']:,} -> {cur['size']:,} 字节\n\n")
            f.write("\n".join(report) if report else "无文字变化。\n")
        _out(f"报告已写入: {args.report}")

    _out("")
    if fails == 0:
        _out("结论：全部通过")
        return 0
    _out(f"结论：{fails} 项失败")
    return 1


# 题注判定：图号后必须紧跟空白或行尾。正文里的「图3-3给出了…」「图3-9（a）表明…」
# 这类以图号开头的叙述句，图号后面直接接汉字或括号，不应算作题注。
CAP_RE = re.compile(r"^\s*(图|表)\s*(\d+)\s*[-–—.．]\s*(\d+)(?=\s|$)")


def cmd_captions(args) -> int:
    """列出图/表题注编号，报告重复与断号，并检查正文引用是否都有对应题注。"""
    import zipfile as _zip

    with _zip.ZipFile(args.docx) as z:
        root = etree.fromstring(z.read(DOC_PART))
    paras, _ = _iter_nodes(root)

    caps: List[Tuple[str, int, int, str, str]] = []
    for i, p in enumerate(paras):
        t = _para_text(p)
        m = CAP_RE.match(t)
        if m:
            caps.append((m.group(1), int(m.group(2)), int(m.group(3)), t[:60], f"p[{i}]"))

    _out(f"题注 {len(caps)} 条")
    for kind, ch, no, t, path_ in caps:
        _out(f"  {path_}  {kind}{ch}-{no}  {t}")

    problems = 0
    for kind in ("图", "表"):
        for ch in sorted({c[1] for c in caps if c[0] == kind}):
            nums = [c[2] for c in caps if c[0] == kind and c[1] == ch]
            dup = sorted({n for n in nums if nums.count(n) > 1})
            gaps = [n for n in range(1, max(nums) + 1) if n not in nums]
            if dup:
                _out(f"[FAIL] {kind}{ch} 编号重复: {dup}")
                problems += 1
            if gaps:
                _out(f"[WARN] {kind}{ch} 断号: {gaps}")
            if not dup and not gaps:
                _out(f"[PASS] {kind}{ch}-1…{max(nums)} 连续且不重复（{len(nums)} 条）")

    # 正文引用与题注对照
    refs = set()
    for p in paras:
        t = _para_text(p)
        if CAP_RE.match(t):
            continue
        for m in re.finditer(r"(图|表)\s*(\d+)\s*[-–—.．]\s*(\d+)", t):
            refs.add((m.group(1), int(m.group(2)), int(m.group(3))))
    have = {(c[0], c[1], c[2]) for c in caps}
    missing = sorted(r for r in refs if r not in have)
    if missing:
        _out(f"[WARN] 正文引用了 {len(missing)} 个不存在的题注: "
             + ", ".join(f"{k}{a}-{b}" for k, a, b in missing[:8]))
    else:
        _out("[PASS] 正文引用的图表号都有对应题注")
    return 1 if problems else 0


def main() -> int:
    ap = argparse.ArgumentParser(description="docx 修改前后对比审计")
    sub = ap.add_subparsers(dest="cmd", required=True)

    s1 = sub.add_parser("snapshot", help="保存基线快照")
    s1.add_argument("docx")
    s1.add_argument("-o", "--out", required=True)
    s1.set_defaults(func=cmd_snapshot)

    s2 = sub.add_parser("check", help="与基线对比")
    s2.add_argument("docx")
    s2.add_argument("--baseline", required=True)
    s2.add_argument(
        "--expect-changed",
        action="append",
        default=[],
        metavar="KEYWORD",
        help="允许变化的段落关键词，可重复传入",
    )
    s2.add_argument("--officecli", default=None, help="officecli 可执行文件路径，用于 schema 校验")
    s2.add_argument("--report", default=None, help="把逐段改动明细写成 markdown")
    s2.set_defaults(func=cmd_check)

    s3 = sub.add_parser("captions", help="图/表题注编号体检")
    s3.add_argument("docx")
    s3.set_defaults(func=cmd_captions)

    args = ap.parse_args()
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
