#!/usr/bin/env python3
# -*- coding: utf-8 -*-

"""
学位论文 Word -> Markdown 转换器 v0.8

主要目标：
1. 输入 .docx，输出 Markdown + images + 转换报告。
2. 在 Pandoc 之前保护已经由 MathType 转成文本的 LaTeX 公式，避免 Markdown 转义破坏。
3. Word 原生 OMML 公式交给 Pandoc 转成 LaTeX。
4. 对MathType / Equation Editor OLE公式，先用olefile读取Equation Native并解析28字节头，再解析MTEF为LaTeX；双路径失败时才使用预览图兜底。
5. 提取图片并检查 Markdown 引用是否真实存在。
6. 处理常见的重复公式编号，例如 (35)(3-19)，优先保留章节式编号 (3-19)。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import logging
import platform
import site
import importlib.util
from datetime import datetime
import shutil
import subprocess
import sys
import tempfile
import traceback
import zipfile
import io
import struct
from collections import Counter
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from thesis_postprocess import (
    HTML_MATH_INLINE_RE,
    normalize_latex_thesis,
    postprocess_thesis_markdown,
)

try:
    from lxml import etree
except ImportError:
    print("缺少依赖 lxml。")
    print("请先执行：python -m pip install -r requirements.txt")
    raise SystemExit(2)


W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
V_NS = "urn:schemas-microsoft-com:vml"
XML_NS = "http://www.w3.org/XML/1998/namespace"
PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"


LOGGER = logging.getLogger("word_to_md")
LOG_FILE_PATH: Optional[Path] = None


def setup_logging(base_dir: Path) -> Path:
    """
    同时写控制台和日志文件。
    日志默认保存在程序目录/logs。
    """
    global LOG_FILE_PATH

    logs_dir = base_dir / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    LOG_FILE_PATH = logs_dir / f"word_to_md_{timestamp}.log"

    LOGGER.setLevel(logging.DEBUG)
    LOGGER.handlers.clear()

    formatter = logging.Formatter(
        "%(asctime)s | %(levelname)s | %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )

    file_handler = logging.FileHandler(LOG_FILE_PATH, encoding="utf-8")
    file_handler.setLevel(logging.DEBUG)
    file_handler.setFormatter(formatter)
    LOGGER.addHandler(file_handler)

    console_handler = logging.StreamHandler(sys.stdout)
    console_handler.setLevel(logging.INFO)
    console_handler.setFormatter(logging.Formatter("%(message)s"))
    LOGGER.addHandler(console_handler)

    LOGGER.info("日志文件：%s", LOG_FILE_PATH)
    return LOG_FILE_PATH


def log_exception(prefix: str) -> None:
    LOGGER.exception(prefix)


def run_command_logged(
    cmd: List[str],
    cwd: Optional[Path] = None,
    check: bool = False,
) -> subprocess.CompletedProcess:
    LOGGER.debug("执行命令：%s", " ".join(str(x) for x in cmd))
    if cwd:
        LOGGER.debug("工作目录：%s", cwd)

    result = subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )

    LOGGER.debug("命令返回码：%s", result.returncode)
    if result.stdout:
        LOGGER.debug("命令stdout：\n%s", result.stdout)
    if result.stderr:
        LOGGER.debug("命令stderr：\n%s", result.stderr)

    if check and result.returncode != 0:
        raise RuntimeError(
            f"命令执行失败，返回码={result.returncode}：{' '.join(cmd)}\n"
            f"{result.stderr}"
        )

    return result


def full_dependency_diagnostics() -> dict:
    """
    完整环境信息（会启动 pip 子进程，约 2.4 秒）。
    只在 --debug 或快速自检发现缺依赖时调用。
    """
    info = {
        "sys_executable": sys.executable,
        "python_version": sys.version,
        "platform": platform.platform(),
        "cwd": os.getcwd(),
        "script_dir": str(Path(__file__).resolve().parent),
        "sys_path": list(sys.path),
        "PATH": os.environ.get("PATH", ""),
        "PYTHONPATH": os.environ.get("PYTHONPATH", ""),
    }

    try:
        info["site_packages"] = site.getsitepackages()
    except Exception as exc:
        info["site_packages_error"] = repr(exc)

    try:
        info["user_site"] = site.getusersitepackages()
    except Exception as exc:
        info["user_site_error"] = repr(exc)

    modules = {}
    for name in ["olefile", "mtef_py", "lxml", "PIL"]:
        spec = importlib.util.find_spec(name)
        modules[name] = {
            "found": spec is not None,
            "origin": getattr(spec, "origin", None) if spec else None,
        }
    info["modules"] = modules

    # 用同一个 sys.executable 查询pip，避免“安装和运行不是同一个Python”的误判。
    try:
        pip_result = run_command_logged(
            [sys.executable, "-m", "pip", "--version"]
        )
        info["pip_version_returncode"] = pip_result.returncode
        info["pip_version"] = pip_result.stdout.strip()
        info["pip_version_stderr"] = pip_result.stderr.strip()
    except Exception as exc:
        info["pip_version_error"] = repr(exc)

    for pkg in ["olefile", "mtef-py", "lxml", "Pillow"]:
        key = "pip_show_" + pkg.replace("-", "_")
        try:
            result = run_command_logged(
                [sys.executable, "-m", "pip", "show", pkg]
            )
            info[key] = {
                "returncode": result.returncode,
                "stdout": result.stdout.strip(),
                "stderr": result.stderr.strip(),
            }
        except Exception as exc:
            info[key] = {"error": repr(exc)}

    pandoc = shutil.which("pandoc")
    info["pandoc_path"] = pandoc

    if pandoc:
        try:
            result = run_command_logged([pandoc, "--version"])
            info["pandoc_version"] = result.stdout.splitlines()[:3]
        except Exception as exc:
            info["pandoc_version_error"] = repr(exc)

    return info


def dependency_diagnostics() -> dict:
    """
    快速环境自检：只查模块能否 import、pandoc 在不在 PATH。

    以前每次都跑 `pip --version` 加 4 次 `pip show`，单次转换白花约 2.4 秒；
    这些信息只在排障时有用，所以挪到 --debug 的完整版里。
    """
    info = {
        "sys_executable": sys.executable,
        "python_version": sys.version,
        "platform": platform.platform(),
        "cwd": os.getcwd(),
        "script_dir": str(Path(__file__).resolve().parent),
        "modules": {},
        "pandoc_path": shutil.which("pandoc"),
    }

    modules = {}
    missing = []
    for name in ["olefile", "mtef_py", "lxml", "PIL"]:
        spec = importlib.util.find_spec(name)
        modules[name] = {
            "found": spec is not None,
            "origin": getattr(spec, "origin", None) if spec else None,
        }
        if spec is None:
            missing.append(name)
    info["modules"] = modules
    info["missing_modules"] = missing
    return info


def verbose_dependency_diagnostics() -> dict:
    """完整版：在快速版基础上补齐 pip / site-packages / pandoc 版本。"""
    info = full_dependency_diagnostics()
    quick = dependency_diagnostics()
    info.setdefault("modules", quick["modules"])
    info.setdefault("pandoc_path", quick["pandoc_path"])
    return info


def log_environment_diagnostics(deep: bool = False) -> dict:
    # 缺依赖时自动升级为完整诊断，方便排障；平时只做快速自检
    quick = dependency_diagnostics()
    info = verbose_dependency_diagnostics() if (deep or quick.get("missing_modules")) else quick

    LOGGER.info("")
    LOGGER.info("========== 运行环境诊断 ==========")
    LOGGER.info("Python可执行文件：%s", info.get("sys_executable"))
    LOGGER.info("Python版本：%s", info.get("python_version", "").splitlines()[0])
    LOGGER.info("操作系统：%s", info.get("platform"))
    LOGGER.info("程序目录：%s", info.get("script_dir"))
    LOGGER.info("当前目录：%s", info.get("cwd"))
    LOGGER.info("pip：%s", info.get("pip_version", "不可用"))
    LOGGER.info("Pandoc：%s", info.get("pandoc_path", "未找到"))

    modules = info.get("modules", {})
    for name in ["olefile", "mtef_py", "lxml", "PIL"]:
        item = modules.get(name, {})
        LOGGER.info(
            "模块 %-8s：%s%s",
            name,
            "已找到" if item.get("found") else "未找到",
            f" | {item.get('origin')}" if item.get("origin") else "",
        )

    LOGGER.debug(
        "完整环境诊断JSON：\n%s",
        json.dumps(info, ensure_ascii=False, indent=2),
    )
    LOGGER.info("==================================")
    LOGGER.info("")

    return info


def validate_formula_dependencies_or_abort() -> None:
    """
    OLE公式存在时，缺少olefile/mtef_py直接停止。
    不再偷偷回退为图片，避免用户误以为“公式转换成功”。
    """
    missing = []
    for module_name, pip_name in [
        ("olefile", "olefile"),
        ("mtef_py", "mtef-py"),
    ]:
        if importlib.util.find_spec(module_name) is None:
            missing.append((module_name, pip_name))

    if not missing:
        return

    LOGGER.error("")
    LOGGER.error("MathType公式解析依赖缺失，已停止转换。")
    LOGGER.error("当前运行转换程序的Python：%s", sys.executable)

    for module_name, pip_name in missing:
        LOGGER.error(
            "缺少模块：%s（pip包名：%s）",
            module_name,
            pip_name,
        )

    LOGGER.error("")
    LOGGER.error("请用“同一个Python解释器”执行：")
    for _, pip_name in missing:
        LOGGER.error(
            '"%s" -m pip install "%s"',
            sys.executable,
            pip_name,
        )

    LOGGER.error("")
    LOGGER.error("安装完成后重新运行转换。")
    LOGGER.error("详细环境信息已写入日志：%s", LOG_FILE_PATH)

    raise RuntimeError(
        "MathType公式解析依赖缺失。为避免把所有公式退化成图片，本次转换已中止。"
    )


NS = {
    "w": W_NS,
    "m": M_NS,
    "a": A_NS,
    "r": R_NS,
    "v": V_NS,
}

W_T = f"{{{W_NS}}}t"
W_R = f"{{{W_NS}}}r"
W_OBJECT = f"{{{W_NS}}}object"

# MathType 转成文本之后，常见为 \[...\] 或 \(...\)
TEXT_LATEX_RE = re.compile(
    r"\\\[(?P<display>.*?)\\\]|\\\((?P<inline>.*?)\\\)",
    re.DOTALL,
)

DISPLAY_MATH_RE = re.compile(r"\$\$(.*?)\$\$", re.DOTALL)
INLINE_MATH_RE = re.compile(r"(?<!\$)\$(?!\$)([^\n$]*?)(?<!\$)\$(?!\$)")

IMAGE_LINK_RE = re.compile(
    r"!\[[^\]]*\]\((?P<target><[^>]+>|[^)\s]+)(?:\s+[\"'][^)]*[\"'])?\)"
)
HTML_IMAGE_RE = re.compile(
    r"<img\b[^>]*\bsrc=[\"'](?P<target>[^\"']+)[\"']",
    re.IGNORECASE,
)


@dataclass
class FormulaRecord:
    placeholder: str
    kind: str
    raw_latex: str = ""
    paragraph_index: Optional[int] = None
    progid: str = ""
    note: str = ""
    ole_member: str = ""
    preview_member: str = ""
    preview_output: str = ""
    display_hint: bool = False
    mtef_error: str = ""


@dataclass
class ScanInfo:
    source_file: str
    text_latex_formulas: int = 0
    word_omml_formulas: int = 0
    equation_ole_objects: int = 0
    media_files: int = 0
    image_occurrences: int = 0
    word_tables: int = 0
    media_names: List[str] = None

    def __post_init__(self):
        if self.media_names is None:
            self.media_names = []


@dataclass
class ConversionInfo:
    restored_text_latex: int = 0
    unresolved_ole_formulas: int = 0
    duplicate_equation_numbers_fixed: int = 0
    equation_numbers_attached: int = 0
    ambiguous_equation_numbers: int = 0
    output_display_math: int = 0
    output_inline_math: int = 0
    markdown_image_references: int = 0
    missing_image_references: int = 0
    converted_vector_images: int = 0
    unconverted_vector_images: int = 0
    mtef_to_latex_success: int = 0
    mtef_to_latex_failed: int = 0
    ole_formula_preview_images: int = 0
    ole_formula_preview_failed: int = 0
    normalized_latex_formulas: int = 0
    converted_legacy_math_variables: int = 0
    converted_markdown_headings: int = 0
    normalized_table_cells: int = 0
    converted_table_math_to_native_html: int = 0
    centered_formula_only_table_cells: int = 0
    caption_placeholder_count: int = 0
    em_dash_count: int = 0
    display_formulas_without_tag: int = 0
    remaining_html_subscripts: int = 0
    unescaped_percent_in_math: int = 0
    math_brace_error_count: int = 0


def configure_console() -> None:
    """尽量让 Windows 中文命令行正常显示 UTF-8。"""
    try:
        if hasattr(sys.stdout, "reconfigure"):
            sys.stdout.reconfigure(encoding="utf-8")
        if hasattr(sys.stderr, "reconfigure"):
            sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass


def local_name(name: str) -> str:
    if "}" in name:
        return name.rsplit("}", 1)[-1]
    return name.split(":")[-1]


def attr_by_local_name(element, wanted: str) -> str:
    for key, value in element.attrib.items():
        if local_name(key).lower() == wanted.lower():
            return value
    return ""


def is_equation_ole_object(obj) -> Tuple[bool, str]:
    progid = ""
    for node in obj.iter():
        if local_name(node.tag).lower() == "oleobject":
            progid = attr_by_local_name(node, "ProgID") or attr_by_local_name(node, "Type")
            p = progid.lower()
            if any(token in p for token in ("mathtype", "equation", "dsmt")):
                return True, progid
    return False, progid


def make_placeholder(prefix: str, number: int) -> str:
    # 只使用字母和数字，降低 Pandoc 转义或改写的可能性。
    return f"THESIS{prefix}{number:06d}END"


def set_text(node, value: str) -> None:
    node.text = value
    if value.startswith(" ") or value.endswith(" "):
        node.set(f"{{{XML_NS}}}space", "preserve")
    else:
        node.attrib.pop(f"{{{XML_NS}}}space", None)


def protect_text_latex_in_paragraphs(root, records: List[FormulaRecord]) -> int:
    count = 0

    paragraphs = root.xpath(".//w:p", namespaces=NS)
    for p_index, paragraph in enumerate(paragraphs, start=1):
        text_nodes = paragraph.xpath(".//w:t", namespaces=NS)
        if not text_nodes:
            continue

        original_texts = [(node.text or "") for node in text_nodes]
        combined = "".join(original_texts)
        matches = list(TEXT_LATEX_RE.finditer(combined))
        if not matches:
            continue

        starts = []
        pos = 0
        for text in original_texts:
            starts.append(pos)
            pos += len(text)

        def locate(offset: int, end_offset: bool = False) -> Tuple[int, int]:
            # end_offset 为 True 时，offset 是右开区间的结束位置。
            if end_offset and offset == len(combined):
                i = len(original_texts) - 1
                return i, len(text_nodes[i].text or "")
            for i, start in enumerate(starts):
                length = len(original_texts[i])
                if start <= offset < start + length:
                    return i, offset - start
                if length == 0 and offset == start:
                    return i, 0
            i = len(original_texts) - 1
            return i, len(text_nodes[i].text or "")

        # 从后向前修改，保证同一文本节点中更早位置的偏移不受后面替换影响。
        for match in reversed(matches):
            count += 1
            placeholder = make_placeholder("FORMULA", count)

            if match.group("display") is not None:
                kind = "display"
                raw = match.group("display")
            else:
                kind = "inline"
                raw = match.group("inline")

            records.append(
                FormulaRecord(
                    placeholder=placeholder,
                    kind=kind,
                    raw_latex=raw,
                    paragraph_index=p_index,
                    note="Word 中已经存在的 LaTeX 文本公式",
                )
            )

            start, end = match.span()
            s_idx, s_local = locate(start)
            e_idx, e_local = locate(end, end_offset=True)

            if s_idx == e_idx:
                current = text_nodes[s_idx].text or ""
                set_text(
                    text_nodes[s_idx],
                    current[:s_local] + placeholder + current[e_local:],
                )
            else:
                start_text = text_nodes[s_idx].text or ""
                end_text = text_nodes[e_idx].text or ""

                set_text(text_nodes[s_idx], start_text[:s_local] + placeholder)

                for middle in range(s_idx + 1, e_idx):
                    set_text(text_nodes[middle], "")

                set_text(text_nodes[e_idx], end_text[e_local:])

    return count


def parse_document_relationships(zin: zipfile.ZipFile) -> Dict[str, str]:
    rels_path = "word/_rels/document.xml.rels"
    if rels_path not in zin.namelist():
        return {}

    root = etree.fromstring(zin.read(rels_path))
    mapping: Dict[str, str] = {}
    for rel in root:
        rid = rel.get("Id", "")
        target = rel.get("Target", "")
        target_mode = rel.get("TargetMode", "")
        if not rid or not target or target_mode.lower() == "external":
            continue

        # document.xml 位于 word/，关系Target通常形如 media/image1.wmf。
        joined = Path("word") / Path(target.replace("\\", "/"))
        normalized = joined.as_posix()
        # 清理可能出现的 ../
        parts = []
        for part in normalized.split("/"):
            if part == "..":
                if parts:
                    parts.pop()
            elif part not in ("", "."):
                parts.append(part)
        mapping[rid] = "/".join(parts)
    return mapping


def paragraph_is_display_formula(obj) -> bool:
    node = obj
    paragraph = None
    while node is not None:
        if local_name(node.tag) == "p":
            paragraph = node
            break
        node = node.getparent()

    if paragraph is None:
        return False

    visible_text = "".join(paragraph.xpath(".//w:t/text()", namespaces=NS)).strip()
    # 只有公式，或公式旁边只有形如(3-19)的编号时，视为独立公式。
    if not visible_text:
        return True
    if re.fullmatch(r"\(?\s*\d+(?:\s*-\s*\d+)?\s*\)?", visible_text):
        return True
    return False


def replace_equation_ole_with_markers(
    root,
    records: List[FormulaRecord],
    rel_map: Dict[str, str],
    start_number: int = 1,
) -> int:
    count = 0

    runs = root.xpath(".//w:r", namespaces=NS)
    for run in runs:
        # 使用 list() 固化，避免边遍历边修改造成遗漏。
        objects = list(run.xpath(".//w:object", namespaces=NS))
        for obj in objects:
            is_equation, progid = is_equation_ole_object(obj)
            if not is_equation:
                continue

            count += 1
            placeholder = make_placeholder("OLE", start_number + count - 1)

            preview_member = ""
            preview_nodes = obj.xpath(".//v:imagedata[@r:id]", namespaces=NS)
            if preview_nodes:
                rid = preview_nodes[0].get(f"{{{R_NS}}}id", "")
                preview_member = rel_map.get(rid, "")

            ole_member = ""
            for node in obj.iter():
                if local_name(node.tag).lower() == "oleobject":
                    ole_rid = node.get(f"{{{R_NS}}}id", "") or attr_by_local_name(node, "id")
                    if ole_rid:
                        ole_member = rel_map.get(ole_rid, "")
                    break

            records.append(
                FormulaRecord(
                    placeholder=placeholder,
                    kind="ole",
                    progid=progid,
                    note="MathType OLE对象：优先解析Equation Native/MTEF为LaTeX，失败时才使用预览图兜底",
                    ole_member=ole_member,
                    preview_member=preview_member,
                    display_hint=paragraph_is_display_formula(obj),
                )
            )

            # 删除OLE对象，但保留唯一占位符。后续若有预览图则恢复为图片，否则保留明确错误标记。
            parent = obj.getparent()
            if parent is not None:
                parent.remove(obj)

            text_node = etree.Element(W_T)
            text_node.text = placeholder
            text_node.set(f"{{{XML_NS}}}space", "preserve")
            run.append(text_node)

    return count


def scan_and_prepare_docx(source: Path, prepared: Path) -> Tuple[ScanInfo, List[FormulaRecord]]:
    records: List[FormulaRecord] = []

    with zipfile.ZipFile(source, "r") as zin:
        names = zin.namelist()
        if "word/document.xml" not in names:
            raise ValueError("该文件不是有效的 .docx，缺少 word/document.xml。")

        media_names = [n for n in names if n.startswith("word/media/") and not n.endswith("/")]
        xml_bytes = zin.read("word/document.xml")

        parser = etree.XMLParser(remove_blank_text=False, recover=False, huge_tree=True)
        root = etree.fromstring(xml_bytes, parser)

        # 在替换之前统计原始结构。
        word_omml = len(root.xpath(".//m:oMath", namespaces=NS))
        image_occurrences = len(root.xpath(".//a:blip[@r:embed]", namespaces=NS))
        image_occurrences += len(root.xpath(".//v:imagedata[@r:id]", namespaces=NS))
        word_tables = len(root.xpath(".//w:tbl", namespaces=NS))
        rel_map = parse_document_relationships(zin)

        # 先处理OLE，再处理文本公式。
        ole_count = replace_equation_ole_with_markers(root, records, rel_map)
        text_formula_count = protect_text_latex_in_paragraphs(root, records)

        new_xml = etree.tostring(
            root,
            xml_declaration=True,
            encoding="UTF-8",
            standalone=True,
        )

        with zipfile.ZipFile(prepared, "w") as zout:
            for info in zin.infolist():
                data = new_xml if info.filename == "word/document.xml" else zin.read(info.filename)
                zout.writestr(info, data)

    scan = ScanInfo(
        source_file=str(source),
        text_latex_formulas=text_formula_count,
        word_omml_formulas=word_omml,
        equation_ole_objects=ole_count,
        media_files=len(media_names),
        image_occurrences=image_occurrences,
        word_tables=word_tables,
        media_names=[Path(x).name for x in media_names],
    )
    return scan, records


def normalize_latex(latex: str) -> str:
    """统一调用学位论文LaTeX规范化器。"""
    return normalize_latex_thesis(latex)




CFB_MAGIC = bytes.fromhex("D0CF11E0A1B11AE1")
EQN_OLE_HEADER_SIZE = 28


def _normalize_ole_stream_name(parts) -> str:
    if isinstance(parts, (list, tuple)):
        name = "/".join(str(x) for x in parts)
    else:
        name = str(parts)
    return name.replace("\x00", "").strip()


def extract_equation_native_with_olefile(ole_bytes: bytes) -> Tuple[Optional[bytes], str]:
    """
    用成熟的olefile库读取MathType OLE中的Equation Native流。
    """
    if not ole_bytes.startswith(CFB_MAGIC):
        return None, "OLE文件头不是CFB复合文件魔数"

    try:
        import olefile
    except Exception as exc:
        return None, "未安装或无法导入olefile：" + str(exc)

    try:
        bio = io.BytesIO(ole_bytes)
        if not olefile.isOleFile(bio):
            return None, "olefile判断该对象不是有效OLE复合文件"

        bio.seek(0)
        ole = olefile.OleFileIO(bio)
        try:
            stream_paths = ole.listdir(streams=True, storages=False)
            target = None

            for parts in stream_paths:
                if parts and str(parts[-1]).replace("\x00", "").strip().lower() == "equation native":
                    target = parts
                    break

            if target is None:
                for parts in stream_paths:
                    name = _normalize_ole_stream_name(parts).lower()
                    if "equation native" in name:
                        target = parts
                        break

            if target is None:
                names = [_normalize_ole_stream_name(x) for x in stream_paths]
                preview = ", ".join(names[:12])
                return None, "OLE中未找到Equation Native流；已有流：" + preview

            data = ole.openstream(target).read()
            if not data:
                return None, "Equation Native流为空"

            return data, ""
        finally:
            ole.close()

    except Exception as exc:
        return None, "olefile读取Equation Native失败：" + repr(exc)


def extract_mtef_body_from_equation_native(stream_bytes: bytes) -> Tuple[Optional[bytes], dict, str]:
    """
    Equation Native流 = 28字节EQNOLEFILEHDR + MTEF正文。
    """
    meta = {}

    if len(stream_bytes) < EQN_OLE_HEADER_SIZE:
        return None, meta, f"Equation Native长度不足28字节：{len(stream_bytes)}"

    try:
        cb_hdr, version, cf, cb_object, r1, r2, r3, r4 = struct.unpack_from(
            "<HIHIIIII", stream_bytes, 0
        )
    except Exception as exc:
        return None, meta, "Equation Native头解析失败：" + repr(exc)

    meta.update(
        {
            "cbHdr": cb_hdr,
            "version": version,
            "clipboard_format": cf,
            "cbObject": cb_object,
            "stream_size": len(stream_bytes),
        }
    )

    if cb_hdr < EQN_OLE_HEADER_SIZE or cb_hdr > len(stream_bytes):
        return None, meta, f"异常cbHdr={cb_hdr}，流长度={len(stream_bytes)}"

    available = len(stream_bytes) - cb_hdr
    if cb_object <= 0:
        cb_object = available
        meta["cbObject_recovered"] = cb_object

    if cb_object > available:
        return None, meta, (
            f"cbObject={cb_object}超过Equation Native可用正文长度={available}"
        )

    body = stream_bytes[cb_hdr : cb_hdr + cb_object]
    if not body:
        return None, meta, "MTEF正文为空"

    meta["mtef_version_byte"] = body[0]
    return body, meta, ""


def translate_raw_mtef_body(body: bytes) -> Tuple[Optional[str], str]:
    """
    绕过mtef-py自带的OLE读取层，直接解析MTEF正文。
    """
    try:
        from mtef_py.mtef import MTEF
    except Exception as exc:
        return None, "无法导入mtef-py：" + str(exc)

    try:
        parser = MTEF()
        parser.reader = io.BytesIO(body)
        parser.readRecord()
        parser.makeAST()

        latex = parser.Translate()
        if isinstance(latex, tuple):
            latex = latex[0]
        latex = strip_outer_math_delimiters(str(latex or ""))
        latex = normalize_latex(latex)

        if not latex.strip():
            valid = getattr(parser, "Valid", None)
            return None, f"MTEF解析结果为空，parser.Valid={valid}"

        return latex, ""

    except Exception as exc:
        return None, "直接MTEF解析异常：" + repr(exc)


def decode_one_mathtype_ole(ole_bytes: bytes) -> Tuple[Optional[str], dict, List[str]]:
    """
    多策略解析一个MathType OLE。

    策略1：
      olefile -> Equation Native -> 28字节头 -> MTEF正文 -> mtef_py

    策略2：
      mtef_py.MTEF.OpenBytes兼容回退
    """
    diagnostics = {}
    errors: List[str] = []

    native, err = extract_equation_native_with_olefile(ole_bytes)
    if native is not None:
        diagnostics["equation_native_size"] = len(native)

        body, meta, err2 = extract_mtef_body_from_equation_native(native)
        diagnostics.update(meta)

        if body is not None:
            latex, err3 = translate_raw_mtef_body(body)
            if latex:
                diagnostics["strategy"] = "olefile+raw_mtef"
                return latex, diagnostics, errors
            if err3:
                errors.append(err3)
        elif err2:
            errors.append(err2)
    elif err:
        errors.append(err)

    try:
        from mtef_py.mtef import MTEF
        mtef, open_err = MTEF.OpenBytes(ole_bytes)
        if open_err is None and mtef is not None:
            latex = mtef.Translate()
            if isinstance(latex, tuple):
                latex = latex[0]
            latex = strip_outer_math_delimiters(str(latex or ""))
            latex = normalize_latex(latex)

            if latex.strip():
                diagnostics["strategy"] = "mtef_py.OpenBytes"
                return latex, diagnostics, errors

            errors.append("mtef_py.OpenBytes成功打开，但Translate返回空结果")
        else:
            errors.append("mtef_py.OpenBytes失败：" + str(open_err))
    except Exception as exc:
        errors.append("mtef_py.OpenBytes异常：" + repr(exc))

    return None, diagnostics, [x for x in errors if x]


def strip_outer_math_delimiters(latex: str) -> str:
    s = latex.strip()

    for left, right in [
        ("$$", "$$"),
        (r"\[", r"\]"),
        (r"\(", r"\)"),
    ]:
        if s.startswith(left) and s.endswith(right) and len(s) >= len(left) + len(right):
            return s[len(left):-len(right)].strip()

    if s.startswith("$") and s.endswith("$") and not s.startswith("$$") and len(s) >= 2:
        return s[1:-1].strip()

    return s


def decode_mtef_ole_formulas(
    source: Path,
    records: List[FormulaRecord],
    conv: ConversionInfo,
    warnings: List[str],
) -> None:
    """
    v0.4：
    1. 用olefile读取Equation Native；
    2. 自己解析28字节EQNOLEFILEHDR；
    3. 只把MTEF正文交给mtef-py；
    4. 失败时再尝试mtef-py.OpenBytes；
    5. 对失败原因做逐公式记录和汇总。
    """
    ole_records = [r for r in records if r.kind == "ole"]
    if not ole_records:
        return

    dependency_errors = []

    try:
        import olefile  # noqa: F401
    except Exception as exc:
        dependency_errors.append("olefile：" + str(exc))

    try:
        from mtef_py.mtef import MTEF  # noqa: F401
    except Exception as exc:
        dependency_errors.append("mtef-py：" + str(exc))

    if dependency_errors:
        msg = (
            "MathType解析依赖不可用：" + "；".join(dependency_errors)
            + "。请重新运行“安装Python依赖.bat”。"
        )
        warnings.append(msg)
        conv.mtef_to_latex_failed += len(ole_records)
        for record in ole_records:
            record.mtef_error = msg

        print("    失败原因：")
        print(f"      {len(ole_records)}个：{msg}")
        return

    error_counter = Counter()

    with zipfile.ZipFile(source, "r") as zin:
        names = set(zin.namelist())

        for record in ole_records:
            if not record.ole_member:
                record.mtef_error = "Word关系中未找到OLE embedding路径"
                conv.mtef_to_latex_failed += 1
                error_counter[record.mtef_error] += 1
                continue

            if record.ole_member not in names:
                record.mtef_error = f"DOCX中不存在OLE文件：{record.ole_member}"
                conv.mtef_to_latex_failed += 1
                error_counter[record.mtef_error] += 1
                continue

            try:
                LOGGER.debug(
                    "开始解析公式 %s | ProgID=%s | OLE=%s | preview=%s",
                    record.placeholder,
                    record.progid,
                    record.ole_member,
                    record.preview_member,
                )

                ole_bytes = zin.read(record.ole_member)

                LOGGER.debug(
                    "公式 %s | OLE字节数=%d | 前16字节=%s",
                    record.placeholder,
                    len(ole_bytes),
                    ole_bytes[:16].hex(" ").upper(),
                )

                latex, diagnostics, errors = decode_one_mathtype_ole(ole_bytes)

                LOGGER.debug(
                    "公式 %s | diagnostics=%s | errors=%s",
                    record.placeholder,
                    json.dumps(diagnostics, ensure_ascii=False),
                    json.dumps(errors, ensure_ascii=False),
                )

                if latex:
                    LOGGER.debug(
                        "公式 %s | LaTeX成功=%s",
                        record.placeholder,
                        latex,
                    )
                    record.raw_latex = latex
                    record.mtef_error = ""
                    conv.mtef_to_latex_success += 1
                else:
                    diag_text = json.dumps(diagnostics, ensure_ascii=False)
                    err_text = " | ".join(errors) if errors else "未知MTEF解析错误"
                    record.mtef_error = f"{err_text}；诊断={diag_text}"
                    conv.mtef_to_latex_failed += 1

                    key = errors[0] if errors else "未知MTEF解析错误"
                    error_counter[key] += 1

            except Exception as exc:
                record.mtef_error = "读取OLE对象异常：" + repr(exc)
                conv.mtef_to_latex_failed += 1
                error_counter[record.mtef_error] += 1
                LOGGER.exception(
                    "公式 %s 解析发生未捕获异常",
                    record.placeholder,
                )

    if error_counter:
        warnings.append("MathType解析失败原因汇总：")
        for reason, count in error_counter.most_common(10):
            warnings.append(f"{count}个：{reason}")

        print("    失败原因：")
        for reason, count in error_counter.most_common(5):
            print(f"      {count}个：{reason}")


def placeholder_inside_html_table(md: str, placeholder: str) -> bool:
    pos = md.find(placeholder)
    if pos < 0:
        return False

    before = md[:pos].lower()
    after = md[pos:].lower()
    last_open = before.rfind("<table")
    last_close = before.rfind("</table>")
    next_close = after.find("</table>")

    return last_open > last_close and next_close >= 0


def try_convert_vector_to_png(src: Path, dest: Path) -> bool:
    # 优先尝试 Pillow。在部分 Windows 环境中，Pillow 可以借助系统能力读取 WMF/EMF。
    try:
        from PIL import Image
        with Image.open(src) as image:
            image.load()
            # 给矢量图一个较高的栅格化目标尺寸，避免公式过糊。
            width, height = image.size
            if width and height:
                scale = max(1, min(6, int(1400 / max(width, height)) if max(width, height) else 1))
                if scale > 1:
                    image = image.resize((width * scale, height * scale))
            if image.mode not in ("RGB", "RGBA"):
                image = image.convert("RGBA")
            image.save(dest, "PNG")
        return dest.exists() and dest.stat().st_size > 0
    except Exception:
        pass

    magick = shutil.which("magick")
    if magick:
        result = subprocess.run(
            [magick, "-density", "300", str(src), str(dest)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if result.returncode == 0 and dest.exists() and dest.stat().st_size > 0:
            return True

    return False


def extract_ole_formula_previews(
    source: Path,
    output_dir: Path,
    records: List[FormulaRecord],
    conv: ConversionInfo,
    warnings: List[str],
) -> None:
    images_dir = output_dir / "images"
    images_dir.mkdir(parents=True, exist_ok=True)

    with zipfile.ZipFile(source, "r") as zin:
        names = set(zin.namelist())

        for record in records:
            if record.kind != "ole":
                continue

            if record.raw_latex:
                continue

            if not record.preview_member or record.preview_member not in names:
                conv.ole_formula_preview_failed += 1
                continue

            number_match = re.search(r"(\d+)", record.placeholder)
            number = int(number_match.group(1)) if number_match else conv.ole_formula_preview_images + 1

            suffix = Path(record.preview_member).suffix.lower() or ".bin"
            raw_dest = images_dir / f"formula_{number:06d}{suffix}"
            raw_dest.write_bytes(zin.read(record.preview_member))

            if suffix in {".emf", ".wmf"}:
                png_dest = images_dir / f"formula_{number:06d}.png"
                if try_convert_vector_to_png(raw_dest, png_dest):
                    record.preview_output = png_dest.relative_to(output_dir).as_posix()
                    conv.ole_formula_preview_images += 1
                else:
                    # 保留原始矢量预览，但多数Markdown阅读器不能直接显示。
                    record.preview_output = raw_dest.relative_to(output_dir).as_posix()
                    conv.ole_formula_preview_failed += 1
                    warnings.append(
                        f"公式 {record.placeholder} 找到了 {suffix.upper()} 预览图，但无法自动转成PNG。"
                        "已保留原始预览文件。若预览无法显示，请安装ImageMagick后重新转换，"
                        "或先在MathType中把公式批量转换为LaTeX文本。"
                    )
            elif suffix in {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"}:
                record.preview_output = raw_dest.relative_to(output_dir).as_posix()
                conv.ole_formula_preview_images += 1
            else:
                record.preview_output = raw_dest.relative_to(output_dir).as_posix()
                conv.ole_formula_preview_failed += 1
                warnings.append(
                    f"公式 {record.placeholder} 的预览格式为 {suffix or '未知'}，Markdown阅读器可能无法显示。"
                )


def restore_placeholders(md: str, records: List[FormulaRecord], conv: ConversionInfo) -> str:
    for record in records:
        if record.kind == "display":
            body = normalize_latex(record.raw_latex)
            replacement = f"$$\n{body}\n$$"
            conv.restored_text_latex += 1
        elif record.kind == "inline":
            body = normalize_latex(record.raw_latex)
            replacement = f"${body}$"
            conv.restored_text_latex += 1
        else:
            if record.raw_latex:
                body = normalize_latex(record.raw_latex)

                if record.display_hint:
                    replacement = f"$$\n{body}\n$$"
                else:
                    if placeholder_inside_html_table(md, record.placeholder):
                        replacement = (
                            '<span class="math inline">\\('
                            + body
                            + '\\)</span>'
                        )
                    else:
                        replacement = f"${body}$"
            else:
                conv.unresolved_ole_formulas += 1

                if record.preview_output:
                    escaped = record.preview_output.replace('"', "&quot;")
                    image_html = (
                        f'<img src="{escaped}" alt="MathType公式解析失败后的预览图" '
                        f'class="mathtype-formula-fallback" style="vertical-align:middle;" />'
                    )
                    if record.display_hint:
                        replacement = (
                            f"\n\n<div class=\"mathtype-display-formula-fallback\" "
                            f"style=\"text-align:center;\">{image_html}</div>\n\n"
                        )
                    else:
                        replacement = image_html
                else:
                    label = record.progid or "MathType/Equation OLE"
                    replacement = f"[[待转换公式：{record.placeholder}，类型：{label}]]"

        md = md.replace(record.placeholder, replacement)
    return md


def normalize_all_markdown_math(md: str) -> str:
    def display_sub(match):
        return "$$\n" + normalize_latex(match.group(1)) + "\n$$"

    md = DISPLAY_MATH_RE.sub(display_sub, md)

    def inline_sub(match):
        return "$" + normalize_latex(match.group(1)) + "$"

    md = INLINE_MATH_RE.sub(inline_sub, md)
    return md


def parse_number_tokens(text: str) -> List[str]:
    return [
        re.sub(r"\s+", "", x)
        for x in re.findall(r"\(\s*(\d+(?:\s*-\s*\d+)?)\s*\)", text)
    ]


def attach_equation_numbers(md: str, conv: ConversionInfo, number_actions: List[dict]) -> str:
    """
    处理独立公式后紧跟的编号。

    安全规则：
    1. 单一编号，例如 (3-19) 或 (35)，转成 \tag{...}。
    2. 两个编号中若恰好一个是章节式编号，例如 (35)(3-19)，保留章节式编号。
    3. 其他两套不同编号不猜，原样保留并写入报告。
    """
    pattern = re.compile(
        r"(?P<block>\$\$\s*(?P<body>.*?)\s*\$\$)"
        r"(?P<gap>[ \t]*(?:\r?\n[ \t]*)?)"
        r"(?P<numbers>(?:\(\s*\d+(?:\s*-\s*\d+)?\s*\)[ \t]*){1,2})"
        r"(?=\r?\n|$)",
        re.DOTALL,
    )

    def repl(match):
        body = normalize_latex(match.group("body"))
        nums_text = match.group("numbers")
        nums = parse_number_tokens(nums_text)

        if not nums:
            return match.group(0)

        if re.search(r"\\tag\s*\{", body):
            number_actions.append(
                {
                    "action": "保留",
                    "reason": "公式本身已经包含 tag，未自动处理公式后面的编号",
                    "numbers": nums,
                }
            )
            conv.ambiguous_equation_numbers += 1
            return match.group(0)

        chosen = None

        if len(nums) == 1:
            chosen = nums[0]
        elif len(nums) == 2:
            hyphenated = [x for x in nums if "-" in x]
            plain = [x for x in nums if "-" not in x]

            if nums[0] == nums[1]:
                chosen = nums[0]
                conv.duplicate_equation_numbers_fixed += 1
                number_actions.append(
                    {
                        "action": "去重",
                        "before": nums,
                        "after": chosen,
                        "reason": "两个编号完全相同",
                    }
                )
            elif len(hyphenated) == 1 and len(plain) == 1:
                chosen = hyphenated[0]
                conv.duplicate_equation_numbers_fixed += 1
                number_actions.append(
                    {
                        "action": "去重",
                        "before": nums,
                        "after": chosen,
                        "reason": "检测到一个全局顺序编号和一个章节式编号，优先保留章节式编号",
                    }
                )
            else:
                conv.ambiguous_equation_numbers += 1
                number_actions.append(
                    {
                        "action": "待人工确认",
                        "numbers": nums,
                        "reason": "检测到两套不同编号，但无法安全判断应保留哪一个",
                    }
                )
                return match.group(0)

        if chosen is None:
            return match.group(0)

        conv.equation_numbers_attached += 1
        return "$$\n" + body + f"\n\\tag{{{chosen}}}\n$$"

    return pattern.sub(repl, md)


def _rebase_asset_links(md: str, prefix: str) -> str:
    """
最终 md 与 docx 同级、附件在 <名>_md/ 子目录时，把 md 里
`images/x.png` 这类相对 output_dir 的引用补上目录前缀。
只改本地相对路径：http(s)、data:、绝对路径、已带前缀的都不动。
    """
    if not prefix:
        return md

    def fix_src(match: re.Match) -> str:
        quote, path = match.group(1), match.group(2)
        if re.match(r"(?:[a-zA-Z][a-zA-Z0-9+.-]*:|/|#|\.\./)", path):
            return match.group(0)
        if path.startswith(prefix + "/"):
            return match.group(0)
        return f'src={quote}{prefix}/{path}{quote}'

    md = re.sub(r'src=(["\'])([^"\']+)\1', fix_src, md)

    def fix_md(match: re.Match) -> str:
        path = match.group(2).strip()
        if re.match(r"(?:[a-zA-Z][a-zA-Z0-9+.-]*:|/|#|\.\./|mailto:)", path):
            return match.group(0)
        if path.startswith(prefix + "/"):
            return match.group(0)
        return f"{match.group(1)}]({prefix}/{path})"

    return re.sub(r"(!?\[[^\]]*\]\()([^)\s]+)\)", fix_md, md)

def flatten_images(output_dir: Path, md: str) -> Tuple[str, Dict[str, str]]:
    images_dir = output_dir / "images"
    media_dir = images_dir / "media"
    mapping: Dict[str, str] = {}

    if not media_dir.exists():
        return md, mapping

    files = sorted([p for p in media_dir.rglob("*") if p.is_file()])
    for src in files:
        base_name = src.name
        dest = images_dir / base_name

        if dest.exists():
            stem = dest.stem
            suffix = dest.suffix
            index = 2
            while True:
                candidate = images_dir / f"{stem}_{index}{suffix}"
                if not candidate.exists():
                    dest = candidate
                    break
                index += 1

        old_rel = src.relative_to(output_dir).as_posix()
        new_rel = dest.relative_to(output_dir).as_posix()
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dest))

        mapping[old_rel] = new_rel
        md = md.replace(old_rel, new_rel)

    try:
        shutil.rmtree(media_dir)
    except Exception:
        pass

    return md, mapping


def convert_vector_images(output_dir: Path, md: str, conv: ConversionInfo, warnings: List[str]) -> str:
    """
    如果系统存在 ImageMagick 的 magick 命令，则把 EMF/WMF 转成 PNG。
    没有 ImageMagick 时保留原始文件，并在报告中提示。
    """
    images_dir = output_dir / "images"
    if not images_dir.exists():
        return md

    vector_files = list(images_dir.glob("*.emf")) + list(images_dir.glob("*.wmf"))
    if not vector_files:
        return md

    magick = shutil.which("magick")
    for src in vector_files:
        if not magick:
            conv.unconverted_vector_images += 1
            warnings.append(
                f"检测到矢量图片 {src.name}，当前系统未找到 ImageMagick，已保留原文件但未转换为 PNG。"
            )
            continue

        dest = src.with_suffix(".png")
        cmd = [magick, str(src), str(dest)]
        result = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if result.returncode == 0 and dest.exists() and dest.stat().st_size > 0:
            old_rel = src.relative_to(output_dir).as_posix()
            new_rel = dest.relative_to(output_dir).as_posix()
            md = md.replace(old_rel, new_rel)
            conv.converted_vector_images += 1
        else:
            conv.unconverted_vector_images += 1
            warnings.append(
                f"矢量图片 {src.name} 转换 PNG 失败，已保留原始文件。"
            )

    return md


def collect_image_references(md: str, output_dir: Path) -> Tuple[List[str], List[str]]:
    refs: List[str] = []
    missing: List[str] = []

    targets: List[str] = []
    for match in IMAGE_LINK_RE.finditer(md):
        targets.append(match.group("target").strip())
    for match in HTML_IMAGE_RE.finditer(md):
        targets.append(match.group("target").strip())

    for target in targets:
        if target.startswith("<") and target.endswith(">"):
            target = target[1:-1]

        if re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://", target):
            continue

        target = target.replace("%20", " ")
        refs.append(target)

        path = (output_dir / target).resolve()
        if not path.exists():
            missing.append(target)

    return refs, missing


def count_output_math(md: str) -> Tuple[int, int]:
    display_count = len(DISPLAY_MATH_RE.findall(md))
    without_display = DISPLAY_MATH_RE.sub("", md)
    inline_count = len(INLINE_MATH_RE.findall(without_display))
    inline_count += len(HTML_MATH_INLINE_RE.findall(md))
    return display_count, inline_count


def find_pandoc() -> Optional[str]:
    env_path = os.environ.get("PANDOC_PATH")
    if env_path and Path(env_path).exists():
        return env_path
    return shutil.which("pandoc")


def run_pandoc(prepared_docx: Path, output_dir: Path, temp_md_name: str) -> Path:
    pandoc = find_pandoc()
    if not pandoc:
        raise RuntimeError(
            "未找到 Pandoc。请先安装 Pandoc，并确保命令行执行 pandoc --version 能正常返回。"
        )

    temp_md = output_dir / temp_md_name
    table_filter = Path(__file__).with_name("tables_to_html.lua")
    if not table_filter.exists():
        raise RuntimeError(f"缺少表格转换过滤器：{table_filter}")

    cmd = [
        pandoc,
        str(prepared_docx),
        "-f",
        "docx",
        "-t",
        "gfm+tex_math_dollars+raw_html",
        "--wrap=none",
        "--markdown-headings=atx",
        "--lua-filter",
        str(table_filter),
        "--extract-media=images",
        "-o",
        temp_md.name,
    ]

    result = run_command_logged(
        cmd,
        cwd=output_dir,
    )
    if result.returncode != 0:
        raise RuntimeError(
            "Pandoc 转换失败。\n"
            f"命令：{' '.join(cmd)}\n"
            f"错误信息：\n{result.stderr}"
        )

    if not temp_md.exists():
        raise RuntimeError("Pandoc 已结束，但没有生成 Markdown 临时文件。")

    return temp_md


def unique_output_dir(save_root: Path, source_stem: str) -> Path:
    base = save_root / f"{source_stem}_md"
    if not base.exists():
        return base

    index = 2
    while True:
        candidate = save_root / f"{source_stem}_md_{index}"
        if not candidate.exists():
            return candidate
        index += 1


def write_reports(
    output_dir: Path,
    source: Path,
    final_md: Path,
    scan: ScanInfo,
    conv: ConversionInfo,
    warnings: List[str],
    number_actions: List[dict],
    missing_images: List[str],
    records: List[FormulaRecord],
) -> Tuple[Path, Path]:

    unresolved = [
        {
            "placeholder": r.placeholder,
            "progid": r.progid,
            "note": r.note,
            "ole_member": r.ole_member,
            "preview_member": r.preview_member,
            "preview_output": r.preview_output,
            "mtef_error": r.mtef_error,
        }
        for r in records
        if r.kind == "ole" and not r.raw_latex
    ]

    report_data = {
        "程序版本": "0.8",
        "输入文件": str(source),
        "输出Markdown": str(final_md),
        "扫描结果": asdict(scan),
        "转换结果": asdict(conv),
        "公式编号处理": number_actions,
        "未转换OLE公式": unresolved,
        "缺失图片引用": missing_images,
        "警告": warnings,
    }

    json_path = output_dir / "转换报告.json"
    json_path.write_text(
        json.dumps(report_data, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    lines = [
        "# Word转Markdown转换报告",
        "",
        f"输入文件：`{source}`",
        "",
        f"输出文件：`{final_md}`",
        "",
        "## Word扫描结果",
        "",
        f"- 已识别的LaTeX文本公式：{scan.text_latex_formulas}",
        f"- Word原生OMML公式：{scan.word_omml_formulas}",
        f"- 仍为OLE的MathType或公式编辑器对象：{scan.equation_ole_objects}",
        f"- Word媒体文件数量：{scan.media_files}",
        f"- Word正文中的图片引用次数：{scan.image_occurrences}",
        f"- Word表格数量：{scan.word_tables}",
        "",
        "## 转换结果",
        "",
        f"- 已恢复的LaTeX文本公式：{conv.restored_text_latex}",
        f"- MTEF直接转LaTeX成功：{conv.mtef_to_latex_success}",
        f"- MTEF直接转LaTeX失败：{conv.mtef_to_latex_failed}",
        f"- 最终仍未转成LaTeX的OLE公式：{conv.unresolved_ole_formulas}",
        f"- 仅在解析失败后用预览图兜底的OLE公式：{conv.ole_formula_preview_images}",
        f"- 未能可靠生成预览图的OLE公式：{conv.ole_formula_preview_failed}",
        f"- 输出独立LaTeX公式数量：{conv.output_display_math}",
        f"- 输出行内公式数量：{conv.output_inline_math}",
        f"- 自动处理的公式编号：{conv.equation_numbers_attached}",
        f"- 自动修复的重复公式编号：{conv.duplicate_equation_numbers_fixed}",
        f"- 待人工确认的公式编号：{conv.ambiguous_equation_numbers}",
        f"- Markdown图片引用数量：{conv.markdown_image_references}",
        f"- 缺失图片引用数量：{conv.missing_image_references}",
        f"- 成功转为PNG的EMF/WMF图片：{conv.converted_vector_images}",
        f"- 尚未转为PNG的EMF/WMF图片：{conv.unconverted_vector_images}",
        "",
        "## Markdown规范化结果",
        "",
        f"- 已规范化的LaTeX公式次数：{conv.normalized_latex_formulas}",
        f"- 已统一为LaTeX的旧式变量标记：{conv.converted_legacy_math_variables}",
        f"- 已转换为Markdown标题的章节标题：{conv.converted_markdown_headings}",
        f"- 已清理的HTML表格单元格：{conv.normalized_table_cells}",
        f"- 已转为原生HTML的表格数学变量：{conv.converted_table_math_to_native_html}",
        f"- 已自动居中的纯公式表格单元格：{conv.centered_formula_only_table_cells}",
        f"- 图/表题中的“章号-X”占位编号：{conv.caption_placeholder_count}",
        f"- 正文中剩余破折号：{conv.em_dash_count}",
        f"- 未带tag编号的独立公式：{conv.display_formulas_without_tag}",
        f"- 最终剩余的<sub>标签：{conv.remaining_html_subscripts}",
        f"- 数学公式中的未转义百分号：{conv.unescaped_percent_in_math}",
        f"- 数学公式花括号异常：{conv.math_brace_error_count}",
        "",
    ]

    if unresolved:
        lines.extend(
            [
                "## 待处理的MathType或公式编辑器OLE对象",
                "",
                "以下对象是MTEF直接解析失败后仍未得到LaTeX的公式。v0.4先使用olefile直接读取Equation Native并解析MTEF；只有两条解析路径都失败的对象才使用Word缓存预览图兜底。",
                "",
            ]
        )
        for item in unresolved:
            preview = item.get("preview_output") or "无可用预览"
            mtef_error = item.get("mtef_error") or "未记录"
            lines.append(
                f"- `{item['placeholder']}`，对象类型：`{item['progid'] or '未知'}`，"
                f"MTEF错误：`{mtef_error}`，预览：`{preview}`"
            )
        lines.append("")

    if number_actions:
        lines.extend(["## 公式编号处理记录", ""])
        for i, action in enumerate(number_actions, start=1):
            lines.append(f"{i}. {json.dumps(action, ensure_ascii=False)}")
        lines.append("")

    if missing_images:
        lines.extend(["## 缺失图片引用", ""])
        for path in missing_images:
            lines.append(f"- `{path}`")
        lines.append("")

    if warnings:
        lines.extend(["## 警告", ""])
        for warning in warnings:
            lines.append(f"- {warning}")
        lines.append("")

    if (
        conv.unresolved_ole_formulas == 0
        and conv.missing_image_references == 0
        and conv.ambiguous_equation_numbers == 0
    ):
        lines.extend(
            [
                "## 自动检查结论",
                "",
                "未发现会导致图片静默丢失、OLE公式静默丢失或公式编号无法判定的问题。",
                "",
            ]
        )
    else:
        lines.extend(
            [
                "## 自动检查结论",
                "",
                "转换文件已经生成，但存在待人工确认项。请先查看本报告再继续编辑论文。",
                "",
            ]
        )

    md_report = output_dir / "转换报告.md"
    md_report.write_text("\n".join(lines), encoding="utf-8")

    return md_report, json_path


def convert(source: Path, save_root: Path) -> Path:
    source = source.expanduser().resolve()
    save_root = save_root.expanduser().resolve()

    if not source.exists():
        raise FileNotFoundError(f"输入文件不存在：{source}")
    if source.suffix.lower() != ".docx":
        raise ValueError("当前版本仅支持 .docx 文件。请先把旧版 .doc 另存为 .docx。")

    save_root.mkdir(parents=True, exist_ok=True)
    # 附件目录固定用 <名>_md；上一次的产物（含转换报告）直接复用，避免每跑一次
    # 就多出 _md_2、_md_3 一堆目录。
    canonical = save_root / f"{source.stem}_md"
    if canonical.is_dir() and (canonical / "转换报告.json").exists():
        output_dir = canonical
    else:
        output_dir = unique_output_dir(save_root, source.stem)
        output_dir.mkdir(parents=True, exist_ok=False)

    LOGGER.info("")
    LOGGER.info("开始转换")
    LOGGER.info("输入文件：%s", source)
    LOGGER.info("输出目录：%s", output_dir)
    LOGGER.info("")

    warnings: List[str] = []
    number_actions: List[dict] = []
    conv = ConversionInfo()

    with tempfile.TemporaryDirectory(prefix="word2md_") as tmp:
        tmp_dir = Path(tmp)
        prepared = tmp_dir / f"{source.stem}_已保护公式.docx"

        LOGGER.info("1/5 扫描Word结构并保护LaTeX公式...")
        scan, records = scan_and_prepare_docx(source, prepared)

        LOGGER.info(
            "    LaTeX文本公式：%s，Word原生公式：%s，OLE公式对象：%s",
            scan.text_latex_formulas,
            scan.word_omml_formulas,
            scan.equation_ole_objects,
        )

        if scan.equation_ole_objects > 0:
            validate_formula_dependencies_or_abort()

        LOGGER.info("2/5 使用Pandoc转换正文并提取图片...")
        temp_md = run_pandoc(prepared, output_dir, "_pandoc_temp.md")
        md = temp_md.read_text(encoding="utf-8")

        LOGGER.info("3/5 解析MathType MTEF并恢复公式...")
        decode_mtef_ole_formulas(source, records, conv, warnings)
        extract_ole_formula_previews(source, output_dir, records, conv, warnings)
        md = restore_placeholders(md, records, conv)
        md = normalize_all_markdown_math(md)
        md = attach_equation_numbers(md, conv, number_actions)

        md, post_stats, post_warnings = postprocess_thesis_markdown(md)
        warnings.extend(post_warnings)

        conv.normalized_latex_formulas = post_stats["normalized_latex_formulas"]
        conv.converted_legacy_math_variables = post_stats["converted_legacy_math_variables"]
        conv.converted_markdown_headings = post_stats["converted_markdown_headings"]
        conv.normalized_table_cells = post_stats["normalized_table_cells"]
        conv.converted_table_math_to_native_html = post_stats["converted_table_math_to_native_html"]
        conv.centered_formula_only_table_cells = post_stats["centered_formula_only_table_cells"]
        conv.caption_placeholder_count = post_stats["caption_placeholder_count"]
        conv.em_dash_count = post_stats["em_dash_count"]
        conv.display_formulas_without_tag = post_stats["display_formulas_without_tag"]
        conv.remaining_html_subscripts = post_stats["remaining_html_subscripts"]
        conv.unescaped_percent_in_math = post_stats["unescaped_percent_in_math"]
        conv.math_brace_error_count = post_stats["math_brace_error_count"]

        LOGGER.info(
            "    MathType MTEF→LaTeX：成功 %s，失败 %s",
            conv.mtef_to_latex_success,
            conv.mtef_to_latex_failed,
        )

        LOGGER.info("4/5 整理图片并检查路径...")
        md, _ = flatten_images(output_dir, md)
        md = convert_vector_images(output_dir, md, conv, warnings)

        refs, missing = collect_image_references(md, output_dir)

        # 转换已经成功，这时才清理上一轮残留的图片（本次没引用到的）；
        # 顺序很重要：先删再转，一旦中途失败就会留下「md 有引用、图没了」的坏状态。
        images_dir = output_dir / "images"
        if images_dir.is_dir():
            keep = {(images_dir / Path(r).name).resolve() for r in refs}
            for extra in images_dir.iterdir():
                try:
                    if extra.is_file() and extra.resolve() not in keep:
                        extra.unlink()
                except Exception:
                    pass
        conv.markdown_image_references = len(refs)
        conv.missing_image_references = len(missing)

        display_count, inline_count = count_output_math(md)
        conv.output_display_math = display_count
        conv.output_inline_math = inline_count

        # md 与 docx 同级，images / 报告留在 <名>_md/ 子目录里。
        # 图片引用原本相对 output_dir（images/x.png），移到上一级后要补上目录名。
        final_md = output_dir.parent / f"{source.stem}.md"
        asset_prefix = output_dir.name
        md = _rebase_asset_links(md, asset_prefix)

        # 同名 md 可能是用户自己的手改稿：只有确认它来自本转换器（引用了附件目录）才覆盖，
        # 否则改名写成 <名>_转换.md，绝不静默覆盖别人的文件。
        if final_md.exists():
            existing = ""
            try:
                existing = final_md.read_text(encoding="utf-8", errors="replace")
            except Exception:
                existing = ""
            ours = f"{asset_prefix}/images/" in existing or f"{asset_prefix}/formula_" in existing
            if not ours:
                alt = output_dir.parent / f"{source.stem}_转换.md"
                warnings.append(
                    f"目标 {final_md.name} 已存在且不是本转换器的产物，改写为 {alt.name}（原文件未动）"
                )
                LOGGER.warning("目标 %s 已存在且非本次产物，改写为 %s", final_md, alt)
                final_md = alt
        # 覆盖自家上一次的产物前，仍备份一份到附件目录。
        if final_md.exists():
            backup = output_dir / f"{source.stem}.md.bak"
            try:
                shutil.copy2(final_md, backup)
                warnings.append(
                    f"目标位置已存在 {final_md.name}，已先备份到 {backup.relative_to(output_dir.parent).as_posix()}"
                )
                LOGGER.warning("目标位置已存在 %s，已备份到 %s", final_md, backup)
            except Exception as exc:
                LOGGER.warning("备份已存在的 %s 失败：%s", final_md, exc)
        final_md.write_text(md, encoding="utf-8")

        try:
            temp_md.unlink()
        except Exception:
            pass

        LOGGER.info("5/5 生成转换报告并做完整性检查...")
        report_md, report_json = write_reports(
            output_dir=output_dir,
            source=source,
            final_md=final_md,
            scan=scan,
            conv=conv,
            warnings=warnings,
            number_actions=number_actions,
            missing_images=missing,
            records=records,
        )

    LOGGER.info("")
    LOGGER.info("转换完成。")
    LOGGER.info("Markdown：%s", final_md)
    LOGGER.info("图片目录：%s", output_dir / "images")
    LOGGER.info("转换报告：%s", report_md)
    if LOG_FILE_PATH:
        LOGGER.info("运行日志：%s", LOG_FILE_PATH)
    LOGGER.info("")

    if conv.unresolved_ole_formulas:
        print(
            f"注意：有 {conv.unresolved_ole_formulas} 个MathType公式未能从MTEF解析为LaTeX。"
            "只有这些失败公式使用了预览图或占位符，请查看转换报告中的MTEF错误。"
        )
    if conv.missing_image_references:
        print(
            f"注意：发现 {conv.missing_image_references} 个图片引用找不到对应文件，"
            "请查看转换报告。"
        )
    if conv.ambiguous_equation_numbers:
        print(
            f"注意：发现 {conv.ambiguous_equation_numbers} 处公式编号无法安全判断，"
            "请查看转换报告。"
        )

    return output_dir


def parse_args():
    parser = argparse.ArgumentParser(
        description="学位论文 Word 转 Markdown 转换器"
    )
    parser.add_argument("-i", "--input", help="输入 .docx 文件路径")
    parser.add_argument("-o", "--output", help="保存目录")
    parser.add_argument(
        "--debug",
        action="store_true",
        help="出错时显示完整Python异常堆栈",
    )
    return parser.parse_args()


def main() -> int:
    configure_console()

    script_dir = Path(__file__).resolve().parent
    setup_logging(script_dir)

    args = parse_args()
    log_environment_diagnostics(deep=bool(getattr(args, "debug", False)))

    try:
        input_value = args.input
        output_value = args.output

        if not input_value:
            input_value = input("请输入Word文档完整路径：").strip()
        if not output_value:
            output_value = input("请输入保存位置：").strip()

        input_value = input_value.strip().strip('"').strip("'")
        output_value = output_value.strip().strip('"').strip("'")

        if not input_value:
            print("没有输入Word文件路径。")
            return 2
        if not output_value:
            print("没有输入保存位置。")
            return 2

        convert(Path(input_value), Path(output_value))
        return 0

    except KeyboardInterrupt:
        LOGGER.warning("用户取消。")
        return 130
    except Exception as exc:
        LOGGER.error("")
        LOGGER.error("转换失败：%s", exc)
        LOGGER.exception("完整异常堆栈")

        if LOG_FILE_PATH:
            LOGGER.error("请把这个日志文件发给我：%s", LOG_FILE_PATH)

        if args.debug:
            print("")
            traceback.print_exc()

        return 1


if __name__ == "__main__":
    raise SystemExit(main())
