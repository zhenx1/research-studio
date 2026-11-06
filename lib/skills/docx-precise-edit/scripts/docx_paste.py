#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""docx_paste.py —— 生成“可直接粘进 Word”的正文文字，并检查排版禁忌。

为什么要它：聊天窗口里输出的 π₁、CH₄ 用的是 Unicode 上下标字符（U+2081、U+2084），
粘进 Word 只是“小一号的普通字”，不是真下标（vertAlign=subscript），排版一看就露。
本脚本把这类字符转成 _{1}、^{4} 标记，配合 docx_wt_edit.py 的 --text 直接生成真下标；
在用户自己粘贴时，则输出“哪些字要设为下标”的清单，避免逐个去找。

同时按论文写作约定检查：
    1. Unicode 上下标字符
    2. 数字与单位之间缺空格（%，不空格）
    3. 中文之间多余空格、全角空格
    4. 全角拉丁字母/数字
    5. 用冒号引出下文
    6. 中文里混用半角标点

用法：
    python docx_paste.py check  --text "…"          # 只检查
    python docx_paste.py fix    --text "…" --out text.txt   # 输出修正后的可直接粘贴文本
    python docx_paste.py fix    --file 段落.txt --out text.txt
"""

from __future__ import annotations

import argparse
import re
import sys

SUB_MAP = {
    "₀": "0", "₁": "1", "₂": "2", "₃": "3", "₄": "4", "₅": "5", "₆": "6",
    "₇": "7", "₈": "8", "₉": "9", "₊": "+", "₋": "-", "₌": "=", "₍": "(",
    "₎": ")", "ₐ": "a", "ₑ": "e", "ₒ": "o", "ₓ": "x", "ₕ": "h", "ₖ": "k",
    "ₗ": "l", "ₘ": "m", "ₙ": "n", "ₚ": "p", "ₛ": "s", "ₜ": "t",
}
SUP_MAP = {
    "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6",
    "⁷": "7", "⁸": "8", "⁹": "9", "⁺": "+", "⁻": "-", "⁼": "=", "⁽": "(",
    "⁾": ")", "ⁿ": "n", "ⁱ": "i",
}

UNITS = [
    "mm/min", "mm/r", "kN·m", "N·m", "MPa", "kPa", "kN", "rpm", "r/min",
    "mm", "cm", "m", "kg", "min", "r/s", "mL/min", "L/min", "mL", "L",
    "h", "s", "℃", "Pa", "Hz", "V", "A", "W", "d", "°",
]


def out(msg: str) -> None:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    print(msg, flush=True)


def _is_cjk(ch: str) -> bool:
    return "\u4e00" <= ch <= "\u9fff" or ch in "，。、；：“”‘’（）《》！？…—·"


def convert_unicode_scripts(text: str):
    """Unicode 上下标 → _{x} / ^{x} 标记，并返回转换清单。"""
    notes = []
    res = []
    i = 0
    while i < len(text):
        ch = text[i]
        if ch in SUB_MAP:
            j = i
            buf = []
            while j < len(text) and text[j] in SUB_MAP:
                buf.append(SUB_MAP[text[j]])
                j += 1
            res.append("_{" + "".join(buf) + "}")
            notes.append(("下标", "".join(buf), text[max(0, i - 3):j]))
            i = j
        elif ch in SUP_MAP:
            j = i
            buf = []
            while j < len(text) and text[j] in SUP_MAP:
                buf.append(SUP_MAP[text[j]])
                j += 1
            res.append("^{" + "".join(buf) + "}")
            notes.append(("上标", "".join(buf), text[max(0, i - 3):j]))
            i = j
        else:
            res.append(ch)
            i += 1
    return "".join(res), notes


def check(text: str):
    issues = []

    _, notes = convert_unicode_scripts(text)
    if notes:
        issues.append(("FAIL", f"{len(notes)} 处 Unicode 上下标字符（粘进 Word 只是小字，不是真下标）"))
        for kind, val, ctx in notes[:6]:
            issues.append(("  ·", f"{kind}「{val}」出现在 …{ctx}…"))

    # 数字与单位之间缺空格
    miss = []
    for u in sorted(UNITS, key=len, reverse=True):
        for m in re.finditer(r"(\d)(" + re.escape(u) + r")(?![a-zA-Z])", text):
            miss.append(m.group(0))
    if miss:
        issues.append(("WARN", f"{len(miss)} 处数字与单位之间缺空格：{sorted(set(miss))[:6]}"))

    # 百分号前后多余空格
    pct = re.findall(r"\d\s+%", text) + re.findall(r"%\s+\d", text)
    if pct:
        issues.append(("WARN", f"{len(pct)} 处百分号与数字之间有多余空格"))

    # 中文之间的空格 / 全角空格
    cjk_space = re.findall(r"[\u4e00-\u9fff]\s+[\u4e00-\u9fff]", text)
    if cjk_space:
        issues.append(("WARN", f"{len(cjk_space)} 处中文之间有多余空格：{cjk_space[:3]}"))
    if "\u3000" in text:
        issues.append(("WARN", f"含全角空格 {text.count(chr(0x3000))} 处"))

    fw = re.findall(r"[\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]", text)
    if fw:
        issues.append(("FAIL", f"{len(fw)} 个全角拉丁字母/数字：{sorted(set(fw))[:8]}"))

    colons = [m.start() for m in re.finditer("：", text)]
    if colons:
        issues.append(("WARN", f"{len(colons)} 处中文冒号（论文正文不用冒号引出下文）："))
        for p in colons[:4]:
            issues.append(("  ·", "…" + text[max(0, p - 12):p + 14] + "…"))

    bad = [m.group(0) for m in re.finditer(r"[\u4e00-\u9fff][,;:()!?]", text)]
    if bad:
        issues.append(("WARN", f"{len(bad)} 处中文里混用半角标点：{bad[:6]}"))

    return issues


def fix_text(text: str) -> str:
    s, _ = convert_unicode_scripts(text)
    trans = {}
    for a, b in zip("０１２３４５６７８９", "0123456789"):
        trans[ord(a)] = b
    for i in range(26):
        trans[ord(chr(0xFF21 + i))] = chr(ord("A") + i)
        trans[ord(chr(0xFF41 + i))] = chr(ord("a") + i)
    s = s.translate(trans)
    s = s.replace("\u3000", " ")
    s = re.sub(r"(?<=[\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])", "", s)
    s = re.sub(r"\s*%\s*", "%", s)
    for u in sorted(UNITS, key=len, reverse=True):
        s = re.sub(r"(?<=\d)(" + re.escape(u) + r")(?![a-zA-Z])", r" \1", s)
    return s


def main() -> int:
    ap = argparse.ArgumentParser(description="Word 粘贴文字检查与修正")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def add_src(p):
        g = p.add_mutually_exclusive_group(required=True)
        g.add_argument("--text", help="直接给文字")
        g.add_argument("--file", help="从文件读入")

    c1 = sub.add_parser("check", help="只检查")
    add_src(c1)

    c2 = sub.add_parser("fix", help="修正并输出可粘贴文本")
    add_src(c2)
    c2.add_argument("--out", default=None, help="输出文件；不给则打印")

    args = ap.parse_args()
    text = args.text if args.text is not None else open(args.file, encoding="utf-8").read()

    if args.cmd == "check":
        issues = check(text)
        if not issues:
            out("未发现问题。")
            return 0
        for level, msg in issues:
            out(f"[{level:4}] {msg}")
        fails = sum(1 for lv, _ in issues if lv == "FAIL")
        out("")
        out(f"结论：{fails} 项必须改正" if fails else "结论：只有提示项")
        return 1 if fails else 0

    fixed = fix_text(text)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(fixed)
        out(f"已写入: {args.out}")
    else:
        out(fixed)
    rest = check(fixed)
    if rest:
        out("")
        out("修正后仍有提示：")
        for level, msg in rest:
            out(f"[{level:4}] {msg}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
