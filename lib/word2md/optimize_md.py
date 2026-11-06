#!/usr/bin/env python3
# -*- coding: utf-8 -*-

from pathlib import Path
import sys

from thesis_postprocess import postprocess_thesis_markdown


def configure_console():
    try:
        if hasattr(sys.stdout, "reconfigure"):
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        if hasattr(sys.stderr, "reconfigure"):
            sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass


def main():
    configure_console()

    if len(sys.argv) >= 2:
        source = Path(
            sys.argv[1].strip('"')
        ).expanduser().resolve()
    else:
        source = Path(
            input("请输入需要优化的Markdown文件完整路径：")
            .strip()
            .strip('"')
        ).expanduser().resolve()

    if not source.exists():
        print("文件不存在：", source)
        return 2

    if source.suffix.lower() not in {".md", ".markdown"}:
        print("请输入Markdown文件。")
        return 2

    original = source.read_text(
        encoding="utf-8"
    )

    optimized, stats, warnings = postprocess_thesis_markdown(
        original
    )

    target = source.with_name(
        source.stem + "_优化.md"
    )

    target.write_text(
        optimized,
        encoding="utf-8",
    )

    print("")
    print("优化完成：", target)
    print("")
    print("处理统计：")
    print("  LaTeX规范化：", stats["normalized_latex_formulas"])
    print("  旧式变量转LaTeX：", stats["converted_legacy_math_variables"])
    print("  章节标题转换：", stats["converted_markdown_headings"])
    print("  表格单元格清理：", stats["normalized_table_cells"])
    print("  表格公式转原生HTML：", stats["converted_table_math_to_native_html"])
    print("  纯公式单元格自动居中：", stats["centered_formula_only_table_cells"])

    if warnings:
        print("")
        print("仍需人工确认：")

        for warning in warnings:
            print("  -", warning)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
