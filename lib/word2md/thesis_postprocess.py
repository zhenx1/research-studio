# -*- coding: utf-8 -*-
from __future__ import annotations

import re
from html.parser import HTMLParser
from typing import Dict, List, Tuple

DISPLAY_MATH_RE = re.compile(r"\$\$(.*?)\$\$", re.DOTALL)
INLINE_MATH_RE = re.compile(r"(?<!\$)\$(?!\$)([^\n$]*?)(?<!\$)\$(?!\$)")
HTML_MATH_INLINE_RE = re.compile(
    r'<span class="math inline">\\\((?P<body>.*?)\\\)</span>',
    re.DOTALL,
)

GREEK_LATEX_MAP = {
    "α": r"\alpha",
    "β": r"\beta",
    "γ": r"\gamma",
    "δ": r"\delta",
    "ε": r"\varepsilon",
    "η": r"\eta",
    "θ": r"\theta",
    "λ": r"\lambda",
    "μ": r"\mu",
    "π": r"\pi",
    "ρ": r"\rho",
    "σ": r"\sigma",
    "τ": r"\tau",
    "φ": r"\phi",
    "ω": r"\omega",
    "Δ": r"\Delta",
    "Σ": r"\Sigma",
    "Ω": r"\Omega",
}


def _protect_text_commands(s: str):
    protected = {}

    def repl(match):
        key = f"THESISTEXTBLOCK{len(protected):04d}END"
        protected[key] = match.group(0)
        return key

    return re.sub(r"\\(?:text|mbox)\{[^{}]*\}", repl, s), protected


def _restore_text_commands(s: str, protected: Dict[str, str]) -> str:
    for key, value in protected.items():
        s = s.replace(key, value)
    return s


def _trim_brace_edges(s: str) -> str:
    value, protected = _protect_text_commands(s)

    for _ in range(12):
        new = re.sub(r"\{\s+", "{", value)
        new = re.sub(r"\s+\}", "}", new)

        if new == value:
            break

        value = new

    return _restore_text_commands(value, protected)


def _normalize_fraction_arguments(s: str) -> str:
    """
    通过配对花括号扫描整理frac参数。
    不能只用简单正则，因为分子中可能继续包含sum、上下标和嵌套花括号。
    """
    out = []
    i = 0

    def find_matching_brace(source: str, pos: int):
        depth = 0

        for j in range(pos, len(source)):
            if source[j] == "{":
                depth += 1
            elif source[j] == "}":
                depth -= 1

                if depth == 0:
                    return j

        return None

    while i < len(s):
        match = re.match(r"\\(frac|dfrac|tfrac)\s*\{", s[i:])

        if not match:
            out.append(s[i])
            i += 1
            continue

        command = match.group(1)
        first_open = i + match.end() - 1
        first_close = find_matching_brace(s, first_open)

        if first_close is None:
            out.append(s[i])
            i += 1
            continue

        j = first_close + 1

        while j < len(s) and s[j].isspace():
            j += 1

        if j >= len(s) or s[j] != "{":
            out.append(s[i])
            i += 1
            continue

        second_close = find_matching_brace(s, j)

        if second_close is None:
            out.append(s[i])
            i += 1
            continue

        numerator = s[first_open + 1:first_close].strip()
        denominator = s[j + 1:second_close].strip()

        out.append(
            f"\\{command}{{{numerator}}}{{{denominator}}}"
        )
        i = second_close + 1

    return "".join(out)


# MathType 的函数对象会是裸文本；这些名字要补回 LaTeX 函数命令。
_LATEX_FUNCTIONS = (
    "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh",
    "sin", "cos", "tan", "cot", "sec", "csc",
    "log", "ln", "lg", "exp", "lim", "max", "min", "sup", "inf", "det", "mod", "gcd",
)

# 已知命令表：用于把 "\timesM" 这类粘连拆成 "\times M"（按最长前缀匹配）。
_LATEX_COMMANDS = sorted(
    set(_LATEX_FUNCTIONS)
    | {
        "alpha", "beta", "gamma", "delta", "epsilon", "varepsilon", "zeta", "eta",
        "theta", "vartheta", "iota", "kappa", "lambda", "mu", "nu", "xi", "pi",
        "rho", "sigma", "tau", "upsilon", "phi", "varphi", "chi", "psi", "omega",
        "Gamma", "Delta", "Theta", "Lambda", "Xi", "Pi", "Sigma", "Phi", "Psi", "Omega",
        "times", "cdot", "pm", "mp", "div", "ast", "star", "circ", "bullet",
        "leq", "geq", "neq", "approx", "equiv", "sim", "propto", "ll", "gg",
        "leqslant", "geqslant", "leqq", "geqq", "nleq", "ngeq", "lesssim", "gtrsim",
        "partial", "nabla", "infty", "prime", "degree", "angle", "perp", "parallel",
        "sum", "prod", "int", "oint", "iint", "iiint", "sqrt", "frac", "dfrac", "tfrac",
        "left", "right", "big", "Big", "bigg", "Bigg", "middle",
        "mathrm", "mathbf", "mathit", "mathsf", "mathtt", "mathcal", "mathbb", "text", "textbf", "textit",
        "overline", "underline", "hat", "bar", "vec", "dot", "ddot", "tilde", "widehat", "widetilde",
        "quad", "qquad", "hspace", "vspace", "label", "tag", "notag", "nonumber",
        "begin", "end", "displaystyle", "scriptstyle", "limits", "mathrm",
        "to", "rightarrow", "leftarrow", "Rightarrow", "Leftarrow", "leftrightarrow",
        "in", "notin", "subset", "supset", "cup", "cap", "emptyset", "forall", "exists",
        "cdots", "ldots", "vdots", "ddots", "dots",
        "langle", "rangle", "lfloor", "rfloor", "lceil", "rceil",
        "log", "exp", "arcsin", "arccos", "arctan",
    },
    key=len,
    reverse=True,
)


def _restore_function_names(s: str) -> str:
    """把裸函数名（tan/arcsin…）补回 LaTeX 命令；已带反斜杠的不重复处理。"""
    # 1) 独立出现：两侧都不是字母
    for name in _LATEX_FUNCTIONS:
        s = re.sub(r"(?<![\\A-Za-z])" + name + r"(?![A-Za-z])", "\\\\" + name + " ", s)
    # 2) 紧贴系数、后面跟命令/上下标/花括号的（MathType 常见 2ccos\varphi）。
    #    但绝不能动已经在命令内部的同名片段（\arcsin 里的 sin、\leqslant 里的 leq）。
    def _glue_fix(match: re.Match, name: str) -> str:
        # 往前跳过连续字母，看这条字母串是不是从反斜杠开始的命令
        # （\arcsin 里的 sin 不能被当成裸函数名）
        j = match.start()
        while j > 0 and s[j - 1].isalpha():
            j -= 1
        if j > 0 and s[j - 1] == "\\":
            return match.group(0)
        return "\\" + name + " "

    for name in _LATEX_FUNCTIONS:
        s = re.sub(
            r"(?<=[A-Za-z0-9}\)])" + name + r"(?=[\\_^{ \t]|$)",
            lambda m, n=name: _glue_fix(m, n),
            s,
        )
    # 上一步在命令后留了空格，这里清掉多余的那个，保持紧凑输出
    return re.sub(r"(\\[A-Za-z]+)\s{2,}", r"\1 ", s)


def _split_command_glue(s: str) -> str:
    """\timesM -> \times M：按已知命令表做最长前缀切分，不用回溯正则。"""
    out = []
    last = 0
    for m in re.finditer(r"\\([A-Za-z]+)", s):
        out.append(s[last:m.start()])
        body = m.group(1)
        for cmd in _LATEX_COMMANDS:
            if body == cmd:
                break          # 本身就是完整命令，不能动（否则 \limits 会被 \lim 拆开）
            if body.startswith(cmd):
                body = cmd + " " + body[len(cmd):]
                break
        out.append("\\" + body)
        last = m.end()
    out.append(s[last:])
    return "".join(out)


def normalize_latex_thesis(latex: str) -> str:
    """
    学位论文LaTeX规范化器。

    只做等价语法整理，不重新推导公式，不改变量含义。
    """
    s = latex.strip().replace("\r\n", "\n").replace("\r", "\n")

    if not s:
        return s

    # MTEF 把 MathType 的“函数对象”翻译成裸文本（sin/cos/tan/arcsin…），
    # 不加反斜杠会被当成变量连乘；这里补回 LaTeX 函数命令。
    s = _restore_function_names(s)

    # 命令后紧跟字母会造成未定义命令（\timesM），按已知命令表断开。
    s = _split_command_glue(s)

    # MathType 的 \sqrt[] 空可选参数：去掉空方括号。
    s = re.sub(r"\\sqrt\s*\[\s*\]", r"\\sqrt", s)

    # MTEF 有时把「上标是一个关系式」的结构压平：\sum_{n=1}^n\le i
    # 正确写法应是 \sum_{n=1}^{n\le i}，否则整条公式含义变了。
    s = re.sub(
        r"\^([A-Za-z0-9])\s*(\\(?:le|leq|leqslant|ge|geq|geqslant)\s*[A-Za-z0-9])",
        r"^{\1\2}",
        s,
    )
    # 旧式rm语法。
    s = re.sub(r"\\rm\s*\{", r"\\mathrm{", s)

    # \bar F -> \bar{F}
    s = re.sub(
        r"\\(bar|hat|tilde|vec|dot|ddot)\s+((?:\\[A-Za-z]+)|[A-Za-z])",
        r"\\\1{\2}",
        s,
    )

    # 命令和参数花括号之间的无意义空格。
    s = re.sub(
        r"\\(frac|dfrac|tfrac|sqrt|mathrm|mathbf|mathit|operatorname)\s+\{",
        r"\\\1{",
        s,
    )

    # 上下标前后的空格。
    s = re.sub(r"\s*_\s*", "_", s)
    s = re.sub(r"\s*\^\s*", "^", s)

    # _{ C } -> _{C}
    s = _trim_brace_edges(s)

    # display math下sum/prod默认就会把上下限放在上下方。
    s = re.sub(r"\\(sum|prod)\s*\\limits", r"\\\1", s)

    # MTEF常见错误形态：
    # ^N_{T} -> ^{N_T}
    # 否则标准TeX可能出现double subscript错误。
    s = re.sub(
        r"\^([A-Za-z])_\{([^{}]+)\}",
        lambda m: "^{" + m.group(1) + "_" + m.group(2) + "}",
        s,
    )
    s = re.sub(
        r"\^(\\[A-Za-z]+)_\{([^{}]+)\}",
        lambda m: "^{" + m.group(1) + "_" + m.group(2) + "}",
        s,
    )

    # {\Delta}t -> \Delta t。
    # 必须保留控制词和后续字母之间的分隔。
    s = re.sub(
        r"\{(\\[A-Za-z]+)\}([A-Za-z])",
        r"\1 \2",
        s,
    )
    s = re.sub(
        r"\{(\\[A-Za-z]+)\}",
        r"\1",
        s,
    )

    # T_{{\mathrm{t}}{\mathrm{h}}} -> T_{\mathrm{th}}
    for _ in range(6):
        new = re.sub(
            r"\{\{\\mathrm\{([A-Za-z])\}\}\{\\mathrm\{([A-Za-z]+)\}\}\}",
            r"{\\mathrm{\1\2}}",
            s,
        )

        if new == s:
            break

        s = new

    s = re.sub(
        r"\{\\mathrm\{([A-Za-z])\}\\mathrm\{([A-Za-z]+)\}\}",
        r"{\\mathrm{\1\2}}",
        s,
    )

    # _{C} -> _C；^{2} -> ^2
    for _ in range(6):
        new = re.sub(
            r"_\{([A-Za-z0-9])\}",
            r"_\1",
            s,
        )
        new = re.sub(
            r"\^\{([A-Za-z0-9])\}",
            r"^\1",
            new,
        )

        if new == s:
            break

        s = new

    # \frac { ... } { ... } -> \frac{...}{...}
    s = _normalize_fraction_arguments(s)

    # 公式内部逗号不保留人为空格。
    s = re.sub(r"\s*,\s*", ",", s)

    # 下标中的k = 1 -> k=1
    for _ in range(4):
        new = re.sub(
            r"_\{([^{}]*?)\s*=\s*([^{}]*?)\}",
            lambda m: "_{" + m.group(1).strip() + "=" + m.group(2).strip() + "}",
            s,
        )

        if new == s:
            break

        s = new

    # TeX中百分号是注释符，数学百分号必须转义。
    s = re.sub(
        r"(?<!\\)%",
        r"\%",
        s,
    )

    # 源代码紧凑化。数学渲染不依赖这些空格。
    s = re.sub(r"\s*=\s*", "=", s)
    s = re.sub(r"\s*>\s*", ">", s)
    s = re.sub(r"\s*<\s*", "<", s)
    s = re.sub(r"\s*\+\s*", "+", s)
    s = re.sub(r"\s*-\s*", "-", s)

    # \times 100 -> \times100（只在后面是数字或括号时收紧；后面是字母时
    # 必须保留空格，否则 \times M 会粘成未定义命令 \timesM）
    s = re.sub(
        r"(\\(?:times|cdot))\s+(?=[0-9(\[{])",
        r"\1",
        s,
    )

    # } \Delta -> }\Delta
    s = re.sub(
        r"\}\s+(?=\\(?:Delta|Sigma|eta|tau|phi|sigma|sum|prod|frac)\b)",
        "}",
        s,
    )

    # 普通横向空格压缩。
    s = re.sub(r"[ \t]+", " ", s)
    s = re.sub(r" +\n", "\n", s)
    s = re.sub(r"\n +", "\n", s)

    return s.strip()


def _plain_math_token_to_latex(token: str) -> str:
    token = token.strip()

    # q + Unicode combining macron
    if len(token) == 2 and token[1] == "\u0304":
        base = GREEK_LATEX_MAP.get(token[0], token[0])
        return f"\\bar{{{base}}}"

    return "".join(
        GREEK_LATEX_MAP.get(ch, ch)
        for ch in token
    )


def _variable_with_subscript_to_latex(
    base: str,
    subscript: str,
) -> str:
    base_tex = _plain_math_token_to_latex(base)

    sub_tex = "".join(
        GREEK_LATEX_MAP.get(ch, ch)
        for ch in subscript.strip()
    )

    return normalize_latex_thesis(
        f"{base_tex}_{{{sub_tex}}}"
    )


def convert_legacy_math_variables(
    md: str,
) -> Tuple[str, int]:
    """
    统一Pandoc遗留的变量写法。

    *f<sub>r</sub>* -> $f_r$
    *Y*<sub>0</sub> -> $Y_0$
    <em>R<sub>F</sub></em> -> 表格内MathJax文本
    *ω* -> $\omega$
    """
    count = 0

    wrapped = re.compile(
        r"(?<!\*)\*([A-Za-zΑ-Ωα-ω](?:\u0304)?|[A-Z]{2,})"
        r"<sub>([^<>]+)</sub>\*(?!\*)"
    )

    def wrapped_sub(match):
        nonlocal count
        count += 1

        return (
            "$"
            + _variable_with_subscript_to_latex(
                match.group(1),
                match.group(2),
            )
            + "$"
        )

    md = wrapped.sub(
        wrapped_sub,
        md,
    )

    split = re.compile(
        r"(?<!\*)\*([A-Za-zΑ-Ωα-ω](?:\u0304)?)\*"
        r"<sub>([^<>]+)</sub>"
    )

    def split_sub(match):
        nonlocal count
        count += 1

        return (
            "$"
            + _variable_with_subscript_to_latex(
                match.group(1),
                match.group(2),
            )
            + "$"
        )

    md = split.sub(
        split_sub,
        md,
    )

    html_variable = re.compile(
        r"<em>([A-Za-zΑ-Ωα-ω](?:\u0304)?|[A-Z]{2,})"
        r"<sub>([^<>]+)</sub></em>"
    )

    def html_sub(match):
        nonlocal count
        count += 1

        body = _variable_with_subscript_to_latex(
            match.group(1),
            match.group(2),
        )

        return (
            '<span class="math inline">\\('
            + body
            + '\\)</span>'
        )

    md = html_variable.sub(
        html_sub,
        md,
    )

    single_variable = re.compile(
        r"(?<!\*)\*([A-Za-zΑ-Ωα-ω])\*(?!\*)"
    )

    def single_sub(match):
        nonlocal count
        count += 1

        return (
            "$"
            + _plain_math_token_to_latex(
                match.group(1)
            )
            + "$"
        )

    md = single_variable.sub(
        single_sub,
        md,
    )

    return md, count


def normalize_all_math(
    md: str,
) -> Tuple[str, int]:
    count = 0

    def clean(body: str) -> str:
        nonlocal count

        result = normalize_latex_thesis(body)

        if result != body.strip():
            count += 1

        return result

    md = DISPLAY_MATH_RE.sub(
        lambda m: "$$\n" + clean(m.group(1)) + "\n$$",
        md,
    )

    md = INLINE_MATH_RE.sub(
        lambda m: "$" + clean(m.group(1)) + "$",
        md,
    )

    md = HTML_MATH_INLINE_RE.sub(
        lambda m: (
            '<span class="math inline">\\('
            + clean(m.group("body"))
            + '\\)</span>'
        ),
        md,
    )

    return md, count



HTML_GREEK_MAP = {
    "alpha": "α",
    "beta": "β",
    "gamma": "γ",
    "delta": "δ",
    "varepsilon": "ε",
    "epsilon": "ε",
    "eta": "η",
    "theta": "θ",
    "lambda": "λ",
    "mu": "μ",
    "pi": "π",
    "rho": "ρ",
    "sigma": "σ",
    "tau": "τ",
    "phi": "φ",
    "omega": "ω",
    "Delta": "Δ",
    "Sigma": "Σ",
    "Omega": "Ω",
}

HTML_SIMPLE_COMMANDS = {
    "times": "×",
    "cdot": "·",
    "pm": "±",
    "le": "≤",
    "ge": "≥",
}


def _html_escape_char(ch: str) -> str:
    return (
        ch.replace("&", "&amp;")
          .replace("<", "&lt;")
          .replace(">", "&gt;")
          .replace('"', "&quot;")
    )


def simple_latex_math_to_html(latex: str):
    """
    把“简单变量型LaTeX”转换为浏览器原生HTML。

    目标不是替代完整TeX引擎，只处理Word论文表格中常见的变量：
      \bar{q}_g
      q_{g,max}
      V_{g,\Sigma}
      CV_{F,C}
      f_r
      R_p

    遇到frac、sum、矩阵等复杂结构时返回None，由原MathJax写法兜底。
    """
    s = normalize_latex_thesis(latex)

    unsupported = re.search(
        r"\\(?:frac|dfrac|tfrac|sum|prod|int|sqrt|left|right|begin|end)\b",
        s,
    )

    if unsupported:
        return None

    def parse_group(pos: int, stop_at_brace: bool = False):
        out = []

        while pos < len(s):
            ch = s[pos]

            if stop_at_brace and ch == "}":
                return "".join(out), pos + 1

            if ch.isspace():
                pos += 1
                continue

            if ch == "{":
                inner, pos = parse_group(pos + 1, True)
                out.append(inner)
                continue

            if ch in "_^":
                tag = "sub" if ch == "_" else "sup"
                pos += 1

                if pos >= len(s):
                    return None, pos

                if s[pos] == "{":
                    inner, pos = parse_group(pos + 1, True)
                else:
                    inner, pos = parse_atom(pos)

                if inner is None:
                    return None, pos

                out.append(f"<{tag}>{inner}</{tag}>")
                continue

            atom, new_pos = parse_atom(pos)

            if atom is None:
                return None, new_pos

            out.append(atom)
            pos = new_pos

        if stop_at_brace:
            return None, pos

        return "".join(out), pos

    def parse_atom(pos: int):
        ch = s[pos]

        if ch == "\\":
            match = re.match(r"\\([A-Za-z]+)", s[pos:])

            if not match:
                if pos + 1 < len(s):
                    return _html_escape_char(s[pos + 1]), pos + 2

                return None, pos + 1

            command = match.group(1)
            pos += len(match.group(0))

            if command in {"bar", "hat", "tilde"}:
                if pos >= len(s):
                    return None, pos

                if s[pos] == "{":
                    inner, pos = parse_group(pos + 1, True)
                else:
                    inner, pos = parse_atom(pos)

                if inner is None:
                    return None, pos

                if command == "bar":
                    return (
                        '<span style="text-decoration: overline; '
                        'text-decoration-thickness: 1px;">'
                        + inner
                        + "</span>",
                        pos,
                    )

                if command == "hat":
                    return (
                        '<span style="position: relative;">'
                        + inner
                        + '<span style="position:absolute;left:50%;'
                          'transform:translateX(-50%);top:-0.55em;">^</span>'
                        + "</span>",
                        pos,
                    )

                return inner, pos

            if command == "mathrm":
                if pos >= len(s) or s[pos] != "{":
                    return None, pos

                # Roman text in this converter is intentionally restricted
                # to simple ASCII letters/digits.
                end = s.find("}", pos + 1)

                if end < 0:
                    return None, pos

                raw = s[pos + 1:end]

                if not re.fullmatch(r"[A-Za-z0-9]+", raw):
                    return None, end + 1

                return (
                    '<span style="font-style: normal;">'
                    + raw
                    + "</span>",
                    end + 1,
                )

            if command in HTML_GREEK_MAP:
                return (
                    "<var>"
                    + HTML_GREEK_MAP[command]
                    + "</var>",
                    pos,
                )

            if command in HTML_SIMPLE_COMMANDS:
                return (
                    HTML_SIMPLE_COMMANDS[command],
                    pos,
                )

            if command == "%":
                return "%", pos

            return None, pos

        if ch.isalpha():
            end = pos + 1

            while end < len(s) and s[end].isalpha():
                end += 1

            token = s[pos:end]

            return (
                "<var>"
                + _html_escape_char(token)
                + "</var>",
                end,
            )

        if ch.isdigit():
            end = pos + 1

            while end < len(s) and (s[end].isdigit() or s[end] == "."):
                end += 1

            return (
                _html_escape_char(s[pos:end]),
                end,
            )

        if ch in ",=+-()/[]%":
            return _html_escape_char(ch), pos + 1

        return None, pos + 1

    rendered, pos = parse_group(0, False)

    if rendered is None or pos != len(s):
        return None

    return (
        '<span class="math-inline-native">'
        + rendered
        + "</span>"
    )


def convert_html_table_math_to_native(
    md: str,
) -> Tuple[str, int, int]:
    """
    修复HTML表格内部数学公式的兼容性。

    原来：
      <td><span class="math inline">\(V_{g,d}\)</span></td>

    某些Markdown渲染器不会在raw HTML table内部再次运行MathJax。

    现在：
      <td style="text-align: center;">
        <span class="math-inline-native">
          <var>V</var><sub><var>g</var>,<var>d</var></sub>
        </span>
      </td>

    这是纯HTML，浏览器可以直接渲染。
    """
    converted = 0
    centered = 0

    table_re = re.compile(
        r"<table\b.*?</table>",
        re.IGNORECASE | re.DOTALL,
    )

    math_re = re.compile(
        r'<span class="math inline">\\\((?P<body>.*?)\\\)</span>',
        re.DOTALL,
    )

    cell_re = re.compile(
        r"<td(?P<attrs>[^>]*)>(?P<body>\s*"
        r'<span class="math-inline-native">.*?</span>\s*)</td>',
        re.IGNORECASE | re.DOTALL,
    )

    def process_table(table_match):
        nonlocal converted, centered

        table = table_match.group(0)

        def math_sub(match):
            nonlocal converted

            body = match.group("body")
            native = simple_latex_math_to_html(body)

            if native is None:
                return match.group(0)

            converted += 1
            return native

        table = math_re.sub(
            math_sub,
            table,
        )

        # Formula-only first-column cells often had no alignment attribute
        # while all numeric cells were centered. Add center alignment only
        # to formula-only cells that do not already specify text-align.
        def cell_sub(match):
            nonlocal centered

            attrs = match.group("attrs")
            body = match.group("body")

            if re.search(
                r"text-align\s*:",
                attrs,
                re.IGNORECASE,
            ):
                return match.group(0)

            centered += 1

            if "style=" in attrs.lower():
                # Extremely uncommon in the affected cells. Keep safe fallback.
                return (
                    "<td"
                    + attrs
                    + ' style="text-align: center;">'
                    + body
                    + "</td>"
                )

            return (
                '<td style="text-align: center;"'
                + attrs
                + ">"
                + body
                + "</td>"
            )

        table = cell_re.sub(
            cell_sub,
            table,
        )

        return table

    md = table_re.sub(
        process_table,
        md,
    )

    return md, converted, centered


def convert_numbered_headings(
    md: str,
) -> Tuple[str, int]:
    """
    **5.1 标题** -> ## 5.1 标题
    **5.1.1 标题** -> ### 5.1.1 标题
    """
    count = 0

    pattern = re.compile(
        r"(?m)^\*\*(\d+(?:\.\d+)*)\s+([^\n]+?)\*\*$"
    )

    def repl(match):
        nonlocal count
        count += 1

        number = match.group(1)
        title = match.group(2).strip()
        level = min(
            6,
            number.count(".") + 1,
        )

        return (
            "#" * level
            + " "
            + number
            + " "
            + title
        )

    return pattern.sub(repl, md), count


def normalize_html_table_cells(
    md: str,
) -> Tuple[str, int]:
    """
    仅清理没有显式块级结构的th/td。

    f_r =0.50
    mm/r

    ->

    f_r=0.50 mm/r
    """
    count = 0

    pattern = re.compile(
        r"(?P<open><(?P<tag>th|td)\b[^>]*>)"
        r"(?P<body>.*?)"
        r"(?P<close></(?P=tag)>)",
        re.IGNORECASE | re.DOTALL,
    )

    def repl(match):
        nonlocal count

        body = match.group("body")

        if re.search(
            r"<(?:br|p|div|ul|ol|table)\b",
            body,
            re.IGNORECASE,
        ):
            return match.group(0)

        original = body

        body = re.sub(
            r"\s*\n\s*",
            " ",
            body,
        )

        body = re.sub(
            r"[ \t]+",
            " ",
            body,
        )

        # 数学变量和等号之间不引入可见空格。
        body = re.sub(
            r"</span>\s*=\s*",
            "</span>=",
            body,
        )

        # 变量后紧接括号单位。
        body = re.sub(
            r"</span>\s+\(",
            "</span>(",
            body,
        )

        if body != original:
            count += 1

        return (
            match.group("open")
            + body.strip()
            + match.group("close")
        )

    return pattern.sub(repl, md), count



class _LegacySubCounter(HTMLParser):
    """
    统计真正遗留的<sub>，忽略v0.8主动生成的
    <span class="math-inline-native">...</span>内部的下标。
    """
    def __init__(self):
        super().__init__()
        self.native_math_depth = 0
        self.legacy_sub_count = 0
        self._stack = []

    def handle_starttag(self, tag, attrs):
        attrs_dict = dict(attrs)
        is_native = (
            tag.lower() == "span"
            and "math-inline-native" in attrs_dict.get("class", "").split()
        )

        self._stack.append(is_native)

        if is_native:
            self.native_math_depth += 1

        if tag.lower() == "sub" and self.native_math_depth == 0:
            self.legacy_sub_count += 1

    def handle_endtag(self, tag):
        if not self._stack:
            return

        is_native = self._stack.pop()

        if is_native and self.native_math_depth > 0:
            self.native_math_depth -= 1


def count_legacy_html_subscripts(md: str) -> int:
    parser = _LegacySubCounter()

    try:
        parser.feed(md)
        parser.close()
        return parser.legacy_sub_count
    except Exception:
        # 极端情况下退回总计数，宁可多报也不漏报。
        return len(
            re.findall(
                r"<sub>",
                md,
                re.IGNORECASE,
            )
        )


def audit_markdown(
    md: str,
) -> Dict[str, int]:
    caption_placeholders = re.findall(
        r"(?m)^\*\*(?:图|表)\d+-X\s+.+?\*\*$",
        md,
    )

    display_formulas = [
        body.strip()
        for body in DISPLAY_MATH_RE.findall(md)
    ]

    display_without_tag = sum(
        1
        for body in display_formulas
        if not re.search(
            r"\\tag\s*\{",
            body,
        )
    )

    math_bodies = list(display_formulas)

    math_bodies.extend(
        INLINE_MATH_RE.findall(
            DISPLAY_MATH_RE.sub("", md)
        )
    )

    math_bodies.extend(
        match.group("body")
        for match in HTML_MATH_INLINE_RE.finditer(md)
    )

    unescaped_percent = sum(
        len(
            re.findall(
                r"(?<!\\)%",
                body,
            )
        )
        for body in math_bodies
    )

    brace_errors = 0

    for body in math_bodies:
        depth = 0
        escaped = False
        invalid = False

        for ch in body:
            if escaped:
                escaped = False
                continue

            if ch == "\\":
                escaped = True
                continue

            if ch == "{":
                depth += 1

            elif ch == "}":
                depth -= 1

                if depth < 0:
                    invalid = True
                    break

        if invalid or depth != 0:
            brace_errors += 1

    return {
        "caption_placeholder_count": len(caption_placeholders),
        "em_dash_count": md.count("—"),
        "display_formulas_without_tag": display_without_tag,
        "remaining_html_subscripts": count_legacy_html_subscripts(md),
        "unescaped_percent_in_math": unescaped_percent,
        "math_brace_error_count": brace_errors,
    }


def postprocess_thesis_markdown(
    md: str,
) -> Tuple[str, Dict[str, int], List[str]]:
    """
    学位论文Markdown统一后处理。

    只自动修改可确定等价的格式问题。
    涉及论文语义、图表编号和公式编号推断的事项只报告。
    """
    stats = {
        "normalized_latex_formulas": 0,
        "converted_legacy_math_variables": 0,
        "converted_markdown_headings": 0,
        "normalized_table_cells": 0,
        "converted_table_math_to_native_html": 0,
        "centered_formula_only_table_cells": 0,
    }

    warnings: List[str] = []

    md, count = convert_legacy_math_variables(md)
    stats["converted_legacy_math_variables"] += count

    md, count = normalize_all_math(md)
    stats["normalized_latex_formulas"] += count

    md, count = convert_numbered_headings(md)
    stats["converted_markdown_headings"] += count

    md, count = normalize_html_table_cells(md)
    stats["normalized_table_cells"] += count

    # 表格变量转换后再统一清理一遍数学语法。
    md, count = normalize_all_math(md)
    stats["normalized_latex_formulas"] += count

    # raw HTML表格内部不再依赖MathJax二次解析。
    md, converted, centered = convert_html_table_math_to_native(md)
    stats["converted_table_math_to_native_html"] += converted
    stats["centered_formula_only_table_cells"] += centered

    audit = audit_markdown(md)
    stats.update(audit)

    if audit["caption_placeholder_count"]:
        warnings.append(
            f"检测到{audit['caption_placeholder_count']}个中文图/表题仍使用“章号-X”占位编号。"
            "程序不根据上下文猜测编号。"
        )

    if audit["em_dash_count"]:
        warnings.append(
            f"正文仍检测到{audit['em_dash_count']}个破折号“—”。"
            "根据论文规则不建议保留，但机械替换可能改变语义，因此只报告。"
        )

    if audit["display_formulas_without_tag"]:
        warnings.append(
            f"检测到{audit['display_formulas_without_tag']}个独立公式没有\\tag{{...}}编号。"
            "若源Word本来没有编号可忽略。"
        )

    if audit["remaining_html_subscripts"]:
        warnings.append(
            f"最终Markdown仍有{audit['remaining_html_subscripts']}个<sub>标签。"
            "需要人工确认它们是否属于数学变量。"
        )

    if audit["unescaped_percent_in_math"]:
        warnings.append(
            f"数学公式中仍有{audit['unescaped_percent_in_math']}个未转义百分号。"
        )

    if audit["math_brace_error_count"]:
        warnings.append(
            f"有{audit['math_brace_error_count']}个公式花括号可能不配对。"
        )

    return md, stats, warnings
