#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""学位论文中文 Markdown 正文风格检查器。

只做只读检查，不改写文件。规则编号与 references/ 下的细则一致。

用法
    python check_style.py 第四章.md
    python check_style.py "论文草稿/Ch4 受载含瓦斯煤基础钻进响应规律实验研究"
    python check_style.py 第四章.md --ignore P004,P018
    python check_style.py 第四章.md --strict --json
    python check_style.py --list-rules

退出码 0 表示无 ERROR，1 表示存在 ERROR，2 表示参数或读取错误。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Iterable

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

RULES: dict[str, dict[str, str]] = {
    "P001": {
        "title": "全角冒号，正文不用冒号引出下文",
        "fix": "写成完整主谓句，或用分别承担、包括、就某某而言、由某某构成等句式承接",
        "level": "ERROR",
    },
    "P002": {
        "title": "破折号，禁止用于解释、补充、造复合名或收束",
        "fix": "拆成两句，或把补充信息并入前句定语，结论写进段落末句",
        "level": "ERROR",
    },
    "P003": {
        "title": "中文引号把词组做成概念标签",
        "fix": "去掉引号，把词语直接写进句子充当主语或宾语，术语按术语统一表书写",
        "level": "ERROR",
    },
    "P004": {
        "title": "加粗强调，不用加粗和引号给规律贴标签",
        "fix": "去掉加粗，结论落在段落末句的陈述句里",
        "level": "WARNING",
    },
    "P005": {
        "title": "元话语、问答口吻或流水账连接链",
        "fix": "一律陈述句，按物理过程或论证层次重排，不靠连接词推进",
        "level": "ERROR",
    },
    "P006": {
        "title": "程度副词或过度断言",
        "fix": "改用定量结果，结论加边界限定，最优改为表现较优",
        "level": "ERROR",
    },
    "P007": {
        "title": "使用第一人称复数",
        "fix": "改用本文",
        "level": "ERROR",
    },
    "P008": {
        "title": "说明出现，注意与表明、反映、体现轮换",
        "fix": "按语义换成表明、反映、体现、对应或归因于",
        "level": "WARNING",
    },
    "P009": {
        "title": "显著缺少显著性检验依据",
        "fix": "未经检验改为上升、下降、相差并给出数值，或补出检验方法",
        "level": "WARNING",
    },
    "P010": {
        "title": "空格或编号写法违规",
        "fix": "仅数字与单位间加空格，百分号前不加，章号图表号内部不加空格",
        "level": "ERROR",
    },
    "P011": {
        "title": "中文语句中混入半角标点",
        "fix": "中文正文一律全角标点，半角只用于公式、代码、路径与纯英文段落",
        "level": "ERROR",
    },
    "P012": {
        "title": "数值范围用了连字符",
        "fix": "范围用波浪号 ~，负号用减号 −",
        "level": "WARNING",
    },
    "P013": {
        "title": "四位以上整数加了千分位逗号",
        "fix": "去掉千分位逗号",
        "level": "WARNING",
    },
    "P014": {
        "title": "使用中文单位",
        "fix": "改用国际单位制符号，不写兆帕、分钟、小时、摄氏度",
        "level": "WARNING",
    },
    "P015": {
        "title": "工作稿备注残留",
        "fix": "删除提示文字，数据替换事项记入论文之外的独立记录",
        "level": "ERROR",
    },
    "P017": {
        "title": "箭头式符号化表述",
        "fix": "按时间或深度顺序写成两句，直接描述变化过程",
        "level": "WARNING",
    },
    "P018": {
        "title": "正文用项目符号罗列",
        "fix": "条目内容成段表述，用承接句式串成段落",
        "level": "WARNING",
    },
}

META_WORDS = [
    "可以看出", "值得注意的是", "众所周知", "需要注意的是", "不难发现",
    "显而易见", "综上所述", "综上", "总而言之", "总的来说", "一句话概括",
    "换句话说", "如前所述", "接下来我们", "可以归纳为", "归纳为", "其本质是",
    "本节将介绍", "本章将介绍", "本章首先", "本节首先", "不难看出",
]
SEQ_WORDS = ["首先", "其次", "再次", "在此基础上", "进而", "然后", "最后", "第一步", "第二步", "第三步"]
DEGREE_WORDS = [
    "非常", "极其", "十分", "必然", "充分证明", "充分说明",
    "彻底", "最优", "最佳", "普适", "一律", "完美", "大幅",
]
WORK_NOTES = ["生成数据", "待替换", "待补", "TODO", "此处待", "占位", "XX数据", "xxx"]
CN_UNITS = ["兆帕", "分钟", "小时", "毫秒", "摄氏度", "立方厘米", "千克力"]
UNITS = (
    r"MPa|kPa|GPa|Pa|kN·m|N·m|kN|N|mm/min|m/min|m/s|r/min|mm|cm|km|"
    r"kg|mg|g|mL|L|m³|cm³|mm³|s|min|h|Hz|kJ|J|W|V|A|mol|°C|℃|Ω|μm|nm|rad|r"
)
RE_UNIT_NO_SPACE = re.compile(r"(?<![A-Za-z])(?<!\d\.)\d(?:\.\d+)?(?=" + UNITS + r")")
RE_PCT_SPACE = re.compile(r"\d\s+%")
RE_CN_SPACE = re.compile(r"(?<=[\u4e00-\u9fa5])[ \t]+(?=[\u4e00-\u9fa5])")
RE_REF_SPACE = re.compile(r"(?:如图|见表|见图|表|第|式)\s+\d")
RE_HALF_PUNCT = re.compile(r"(?<=[\u4e00-\u9fa5])[,;:!?()]|[,;:!?()](?=[\u4e00-\u9fa5])")
RE_RANGE = re.compile(r"(?<!\d)\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?")
RE_THOUSANDS = re.compile(r"(?<=\d),(?=\d{3}(?!\d))")
RE_BOLD = re.compile(r"\*\*[^*\n]+\*\*")
RE_LIST = re.compile(r"^\s*(?:[-*+]\s+|\d+[.、)]\s+)")
RE_REF_NUM = re.compile(r"(?:图|表|式|第|Fig\.|Table\s*)\s*\d+\s*-\s*\d+")
RE_CJK = re.compile(r"[\u4e00-\u9fa5]")


@dataclass
class Issue:
    file: str
    line: int
    rule: str
    level: str
    title: str
    excerpt: str
    fix: str


def strip_inline_math(text: str) -> str:
    """把行内公式替换成等长空格，避免公式里的符号被误判。"""
    return re.sub(r"\$[^$\n]*\$", lambda m: " " * len(m.group(0)), text)


def is_skippable(raw: str) -> bool:
    line = raw.strip()
    if not line:
        return True
    if line.startswith("```") or line.startswith("~~~"):
        return True
    if line.startswith("<") and line.endswith(">"):
        return True
    if line.startswith("!["):
        return True
    if re.match(r"^\s*\|[-: |]+\|\s*$", line):
        return True
    if re.match(r"^[>#]", line):
        return True
    if not RE_CJK.search(line):
        return True
    return False


def collect_lines(path: Path) -> tuple[list[str], set[int]]:
    text = path.read_text(encoding="utf-8-sig")
    lines = text.splitlines()
    skip: set[int] = set()
    in_fence = False
    in_display_math = False
    in_frontmatter = False

    for idx, raw in enumerate(lines, start=1):
        s = raw.strip()
        if idx == 1 and s == "---":
            in_frontmatter = True
            skip.add(idx)
            continue
        if in_frontmatter:
            skip.add(idx)
            if s == "---":
                in_frontmatter = False
            continue
        if s.startswith("```") or s.startswith("~~~"):
            in_fence = not in_fence
            skip.add(idx)
            continue
        if in_fence:
            skip.add(idx)
            continue
        if s.startswith("$$"):
            if s == "$$":
                in_display_math = not in_display_math
            skip.add(idx)
            continue
        if in_display_math:
            skip.add(idx)
            continue
        if is_skippable(raw):
            skip.add(idx)
    return lines, skip


def add(issues: list[Issue], path: Path, lineno: int, rule: str, raw: str,
        level: str | None = None, title: str | None = None, fix: str | None = None) -> None:
    meta = RULES[rule]
    issues.append(Issue(
        file=str(path),
        line=lineno,
        rule=rule,
        level=level or meta["level"],
        title=title or meta["title"],
        excerpt=raw.strip()[:110],
        fix=fix or meta["fix"],
    ))


def check_line(path: Path, lineno: int, raw: str, issues: list[Issue]) -> str:
    text = strip_inline_math(raw)
    is_table_row = re.match(r"^\s*\|", raw) is not None
    is_caption = re.match(r"^\s*\*\*(?:图|表|Fig\.|Table)", raw) is not None

    if "：" in text:
        add(issues, path, lineno, "P001", raw)

    if not is_table_row:
        if "——" in text or re.search(r"(?<!\d)—(?!\d)", text):
            add(issues, path, lineno, "P002", raw)

    if re.search(r"[「」“”‘’]", text):
        add(issues, path, lineno, "P003", raw)

    if not is_caption and RE_BOLD.search(text):
        add(issues, path, lineno, "P004", raw)

    for word in META_WORDS:
        if word in text:
            add(issues, path, lineno, "P005", raw, title=f"元话语 {word}")
            break

    for word in DEGREE_WORDS:
        if word in text:
            add(issues, path, lineno, "P006", raw, title=f"程度副词或过度断言 {word}")
            break

    if "我们" in text or "笔者" in text:
        add(issues, path, lineno, "P007", raw)

    if "说明" in text and "充分说明" not in text and not re.search(r"说明(书|的是|了什么)", text):
        add(issues, path, lineno, "P008", raw)

    if "显著" in text and not re.search(r"检验|显著性|t\s*检验|p\s*[<＝=]|ANOVA|方差分析", text):
        add(issues, path, lineno, "P009", raw)

    if RE_UNIT_NO_SPACE.search(text):
        add(issues, path, lineno, "P010", raw, title="数字与单位之间缺空格")
    if RE_PCT_SPACE.search(text):
        add(issues, path, lineno, "P010", raw, title="百分号前多了空格")
    if RE_CN_SPACE.search(raw) and not is_caption:
        add(issues, path, lineno, "P010", raw, title="中文词句之间加了空格")
    if RE_REF_SPACE.search(text):
        add(issues, path, lineno, "P010", raw, title="章号或图表号内部加了空格")

    if RE_HALF_PUNCT.search(text):
        add(issues, path, lineno, "P011", raw)

    cleaned = RE_REF_NUM.sub(" ", text)
    cleaned = re.sub(r"[A-Za-z]{1,6}\d+\s*-\s*\d+", " ", cleaned)
    if RE_RANGE.search(cleaned):
        add(issues, path, lineno, "P012", raw)
    if RE_THOUSANDS.search(text):
        add(issues, path, lineno, "P013", raw)
    for word in CN_UNITS:
        if word in text:
            add(issues, path, lineno, "P014", raw, title=f"中文单位 {word}")
            break

    for word in WORK_NOTES:
        if word in text:
            add(issues, path, lineno, "P015", raw, title=f"工作稿备注 {word}")
            break

    if re.search(r"→|->|⇒|➜", text):
        add(issues, path, lineno, "P017", raw)

    if not is_table_row and RE_LIST.match(raw):
        add(issues, path, lineno, "P018", raw)

    return text


def check_paragraphs(path: Path, lines: list[str], skip: set[int], issues: list[Issue]) -> None:
    """按空行切段，识别首先其次最后这类序列链。"""
    para: list[tuple[int, str]] = []

    def flush() -> None:
        if not para:
            return
        hits: list[tuple[int, str]] = []
        for lineno, text in para:
            for word in SEQ_WORDS:
                if word in text:
                    hits.append((lineno, word))
        if len(hits) >= 2:
            words = "、".join(w for _, w in hits)
            seen: set[int] = set()
            for lineno, _ in hits:
                if lineno in seen:
                    continue
                seen.add(lineno)
                add(issues, path, lineno, "P005",
                    lines[lineno - 1], level="ERROR",
                    title=f"流水账连接链，本段出现 {len(hits)} 个序列词（{words}）")
        elif len(hits) == 1:
            lineno, word = hits[0]
            add(issues, path, lineno, "P005", lines[lineno - 1], level="WARNING",
                title=f"序列词 {word}，确认不是流水账起头")
        para.clear()

    for idx, raw in enumerate(lines, start=1):
        if idx in skip or not raw.strip():
            flush()
            continue
        para.append((idx, strip_inline_math(raw)))
    flush()


def check_file(path: Path, ignored: set[str]) -> list[Issue]:
    lines, skip = collect_lines(path)
    issues: list[Issue] = []
    for idx, raw in enumerate(lines, start=1):
        if idx in skip:
            continue
        check_line(path, idx, raw, issues)
    check_paragraphs(path, lines, skip, issues)
    p008 = [i for i in issues if i.rule == "P008"]
    issues = [i for i in issues if i.rule != "P008"]
    if len(p008) >= 3:
        first = min(p008, key=lambda x: x.line)
        add(issues, path, first.line, "P008", lines[first.line - 1],
            title=f"说明在全文出现 {len(p008)} 次，注意与表明、反映、体现轮换")
    return [i for i in issues if i.rule not in ignored]


def iter_targets(paths: Iterable[str]) -> list[Path]:
    out: list[Path] = []
    for item in paths:
        p = Path(item)
        if p.is_file():
            out.append(p)
        elif p.is_dir():
            for f in sorted(p.rglob("*.md")):
                if any(part.startswith("_备份") or part in {".git", "node_modules"} for part in f.parts):
                    continue
                out.append(f)
    return out


def print_report(issues: list[Issue], paths: list[Path]) -> None:
    by_file: dict[str, list[Issue]] = {}
    for i in issues:
        by_file.setdefault(i.file, []).append(i)

    for path in paths:
        key = str(path)
        found = sorted(by_file.get(key, []), key=lambda x: (x.line, x.rule))
        print(f"=== {key} ===")
        if not found:
            print("  无违规项")
            continue
        for i in found:
            print(f"  [{i.rule}] {i.level}  L{i.line}  {i.title}")
            print(f"      原文  {i.excerpt}")
            print(f"      改法  {i.fix}")
        print()

    errors = sum(1 for i in issues if i.level == "ERROR")
    warnings = sum(1 for i in issues if i.level == "WARNING")
    counts: dict[str, int] = {}
    for i in issues:
        counts[i.rule] = counts.get(i.rule, 0) + 1
    print(f"合计  {len(paths)} 个文件，ERROR {errors} 项，WARNING {warnings} 项")
    if counts:
        detail = "  ".join(f"{k}×{v}" for k, v in sorted(counts.items()))
        print(f"分布  {detail}")
    print("脚本不检查段落分总、承接句式重复、结论边界、图表编号一致性，须人工核对。")


def main() -> int:
    ap = argparse.ArgumentParser(description="学位论文中文 Markdown 正文风格检查")
    ap.add_argument("paths", nargs="*", help="md 文件或目录")
    ap.add_argument("--ignore", default="", help="忽略的规则编号，逗号分隔")
    ap.add_argument("--strict", action="store_true", help="WARNING 也计入失败")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    ap.add_argument("--list-rules", action="store_true", help="列出全部规则并退出")
    args = ap.parse_args()

    if args.list_rules:
        for rid, meta in RULES.items():
            print(f"{rid}  {meta['level']:<7}  {meta['title']}")
            print(f"          改法  {meta['fix']}")
        return 0

    if not args.paths:
        ap.print_help()
        return 2

    ignored = {x.strip().upper() for x in args.ignore.split(",") if x.strip()}
    paths = iter_targets(args.paths)
    if not paths:
        print("未找到可检查的 md 文件", file=sys.stderr)
        return 2

    issues: list[Issue] = []
    for p in paths:
        try:
            issues.extend(check_file(p, ignored))
        except OSError as exc:
            print(f"读取失败  {p}  {exc}", file=sys.stderr)
            return 2

    if args.json:
        print(json.dumps({
            "files": [str(p) for p in paths],
            "issues": [asdict(i) for i in issues],
            "errors": sum(1 for i in issues if i.level == "ERROR"),
            "warnings": sum(1 for i in issues if i.level == "WARNING"),
        }, ensure_ascii=False, indent=2))
    else:
        print_report(issues, paths)

    errors = sum(1 for i in issues if i.level == "ERROR")
    warnings = sum(1 for i in issues if i.level == "WARNING")
    if errors or (args.strict and warnings):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
