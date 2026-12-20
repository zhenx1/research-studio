// 30-markdown.js —— 由 scripts/build-client.mjs 拼进 lib/client.js
//
// 与入口共享同一工厂闭包：可以直接读写闭包里的 var / function，不要写成 ES module。
    // ────────────────────────────── Markdown ──────────────────────────────

    function esc(s) {
      return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    }

    // ─────────────────────────── 轻量 TeX 排版 ───────────────────────────
    // 没有打包器、KaTeX 进不来，这里做一个小而够用的转换器：
    // \frac{}{} → 上下分式，_{} / ^{} → sub/sup，希腊字母与常用符号 → Unicode。
    var TEX_GREEK = {
      alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
      zeta: 'ζ', eta: 'η', theta: 'θ', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν',
      xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ',
      chi: 'χ', psi: 'ψ', omega: 'ω',
      Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
      Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω'
    }
    var TEX_SYMBOLS = {
      times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', le: '≤', leq: '≤', ge: '≥', geq: '≥',
      ne: '≠', neq: '≠', approx: '≈', infty: '∞', partial: '∂', sum: '∑', int: '∫',
      to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', leftrightarrow: '↔',
      degree: '°', ldots: '…', cdots: '⋯', percent: '%'
    }
    var TEX_SPACING = { quad: '\u2003', qquad: '\u2003\u2003', ',': '\u2009', ';': '\u2009', ':': '\u2009', '!': '' }

    /** 读取一个 TeX 参数：{...} 整组，或单个 \cmd / 单字符。 */
    function readTexArg(str, index) {
      var i = index
      while (i < str.length && /\s/.test(str[i])) i++
      if (str[i] === '{') {
        var depth = 0
        var start = i + 1
        for (var j = i; j < str.length; j++) {
          if (str[j] === '{') depth++
          else if (str[j] === '}') {
            depth--
            if (depth === 0) return { value: str.slice(start, j), next: j + 1 }
          }
        }
        return { value: str.slice(start), next: str.length }
      }
      if (str[i] === '\\') {
        var m = /^\\([a-zA-Z]+|.)/.exec(str.slice(i))
        if (m) return { value: m[0], next: i + m[0].length }
      }
      return { value: str[i] || '', next: i + 1 }
    }

    /** TeX 片段 → 可读 HTML（不追求出版级排版，追求能读懂）。 */
    function renderTex(str) {
      var s = String(str || '')
      var out = ''
      var i = 0
      while (i < s.length) {
        var ch = s[i]

        if (ch === '\\') {
          var m = /^\\([a-zA-Z]+|.)/.exec(s.slice(i))
          if (!m) { out += esc(ch); i++; continue }
          i += m[0].length
          var name = m[1]

          if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
            var num = readTexArg(s, i); i = num.next
            var den = readTexArg(s, i); i = den.next
            out += '<span class="rs-frac"><span class="rs-num">' + renderTex(num.value) +
              '</span><span class="rs-den">' + renderTex(den.value) + '</span></span>'
            continue
          }
          if (name === 'text' || name === 'mathrm' || name === 'operatorname' || name === 'mathbf') {
            var arg = readTexArg(s, i); i = arg.next
            out += esc(arg.value)
            continue
          }
          if (name === 'left' || name === 'right' || name === 'displaystyle') continue
          if (TEX_GREEK[name]) { out += '<i>' + TEX_GREEK[name] + '</i>'; continue }
          if (TEX_SYMBOLS[name] !== undefined) { out += TEX_SYMBOLS[name]; continue }
          if (TEX_SPACING[name] !== undefined) { out += TEX_SPACING[name]; continue }
          out += esc(name)
          continue
        }

        if (ch === '_' || ch === '^') {
          var tag = ch === '_' ? 'sub' : 'sup'
          var group = readTexArg(s, i + 1)
          i = group.next
          out += '<' + tag + '>' + renderTex(group.value) + '</' + tag + '>'
          continue
        }

        if (ch === '{') {
          var brace = readTexArg(s, i)
          i = brace.next
          out += renderTex(brace.value)
          continue
        }
        if (ch === '}') { i++; continue }

        out += esc(ch)
        i++
      }
      return out
    }

    /** 内联图片标签：只保留地址与宽高，其余属性丢弃。 */
    function inlineImgTag(tag, resolveSrc) {
      var source = String(tag)
      var srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(source)
      var raw = srcMatch ? (srcMatch[1] || srcMatch[2] || srcMatch[3] || '') : ''
      var styleMatch = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(source)
      var style = styleMatch ? (styleMatch[1] || styleMatch[2] || '') : ''
      style = style.split(';')
        .filter(function (decl) { return /^\s*(width|height|max-width)\s*:/i.test(decl) })
        .join(';')
      return '<img src="' + esc(resolveSrc(raw)) + '"' + (style ? ' style="' + esc(style) + '"' : '')
        + ' data-md="' + esc(String(tag).trim()) + '">'
    }

    var INLINE_HTML_RE = /<\/?(?:sup|sub|b|i|u|em|strong|br|del|mark)\s*\/?>/gi
    var IMG_TAG_RE = /<img\b[^>]*\/?>/gi

    // ─────────────────── 原始 HTML 块（表格等）白名单清洗 ───────────────────
    var HTML_BLOCK_START = /^<\s*(table|div|figure|section|ul|ol|dl|blockquote|p|h[1-6]|pre)\b/i
    var HTML_ALLOWED = {}
    'table thead tbody tfoot tr th td caption colgroup col p div span br img sup sub b i u em strong del mark ul ol li h1 h2 h3 h4 h5 h6 a hr'.split(' ').forEach(function (tag) {
      HTML_ALLOWED[tag] = true
    })
    var HTML_ATTRS = {}
    'colspan rowspan style src href alt title width height align'.split(' ').forEach(function (name) {
      HTML_ATTRS[name] = true
    })
    var STYLE_ALLOWED = /^\s*(text-align|vertical-align|width|height|max-width|font-weight|font-style|border|padding)\s*:/i

    function filterStyle(value) {
      return String(value).split(';').filter(function (decl) {
        return decl && STYLE_ALLOWED.test(decl)
      }).map(function (decl) { return decl.trim() }).join(';')
    }

    /** 清洗一段 HTML：去掉脚本/事件属性/危险协议，只留白名单标签与属性。 */
    function sanitizeHtml(input, resolveSrc) {
      var html = String(input || '')
      html = html.replace(/<!--[\s\S]*?-->/g, '')
      html = html.replace(/<\s*(script|style|iframe|object|embed|link|meta)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
      html = html.replace(/<\s*(script|style|iframe|object|embed|link|meta)\b[^>]*>/gi, '')
      html = html.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      html = html.replace(/\s(href|src)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '')

      var cleanedTags = html.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g, function (whole, rawTag, rawAttrs) {
        var name = rawTag.toLowerCase()
        if (!HTML_ALLOWED[name]) return ''
        var closing = /^<\//.test(whole)
        if (closing) return '</' + name + '>'

        var cleaned = ''
        var attrRe = /([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g
        var match
        while ((match = attrRe.exec(rawAttrs)) !== null) {
          var key = match[1].toLowerCase()
          if (!HTML_ATTRS[key]) continue
          var value = match[2] !== undefined ? match[2] : (match[3] !== undefined ? match[3] : match[4])
          if (key === 'style') {
            value = filterStyle(value)
            if (!value) continue
          }
          if ((key === 'src' || key === 'href') && resolveSrc) value = resolveSrc(value)
          cleaned += ' ' + key + '="' + String(value).replace(/"/g, '&quot;') + '"'
        }
        if (name === 'br' || name === 'hr' || name === 'img') return '<' + name + cleaned + '>'
        return '<' + name + cleaned + '>'
      })

      // 原始 HTML 的文本节点里也可能有公式，一并渲染（标签本身不动）。
      return cleanedTags.replace(/(^|>)([^<]+)(?=<|$)/g, function (whole, lead, textNode) {
        return lead + textNode
          .replace(/\\\(([\s\S]+?)\\\)/g, function (_, math) { return renderMath(math, false, true) })
          .replace(/\$([^$\n]+)\$/g, function (_, math) { return renderMath(math, false, true) })
      })
    }

    function inline(text, resolveSrc) {
      var store = []
      function keep(html) {
        store.push(html)
        return '\u0000' + (store.length - 1) + '\u0000'
      }

      var out = String(text == null ? '' : text)
      out = out.replace(/`([^`]+)`/g, function (_, code) { return keep('<code>' + esc(code) + '</code>') })
      // data-tex 存 TeX 源码：编辑器回写时靠它把公式还原成 $...$，否则保存后公式只剩渲染出来的字形
      out = out.replace(/\\\(([\s\S]+?)\\\)/g, function (_, math) { return keep('<span class="rs-math" data-tex="' + esc(math) + '">' + renderMath(math, false, true) + '</span>') })
      out = out.replace(/\$([^$\n]+)\$/g, function (_, math) { return keep('<span class="rs-math" data-tex="' + esc(math) + '">' + renderMath(math, false, true) + '</span>') })
      out = out.replace(IMG_TAG_RE, function (tag) { return keep(inlineImgTag(tag, resolveSrc)) })
      out = out.replace(INLINE_HTML_RE, function (tag) { return keep(tag.toLowerCase()) })

      out = esc(out)
      out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>')
      // data-md / data-href 同样是为了回写：DOM 里的 src/href 已经换成了 /research-studio/asset 地址，
      // 直接读它们会把正文写成 asset URL。
      out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, function (_, alt, source) {
        return '<img alt="' + esc(alt) + '" src="' + esc(resolveSrc(source)) + '"'
          + ' data-md="' + esc('![' + alt + '](' + source + ')') + '">'
      })
      out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (_, label, href) {
        return '<a href="' + esc(resolveSrc(href)) + '" data-href="' + esc(href) + '" target="_blank" rel="noreferrer">' + label + '</a>'
      })
      out = out.replace(/\u0002/g, '<br>')
      // 正文里独立出现的小写希腊字母是数学变量，按 LaTeX 习惯排斜体
      // （占位符先于这一步注入，KaTeX 的产物不会被二次包裹）。
      out = out.replace(/[\u03b1-\u03c9]+/g, function (greek) {
        return '<i class="rs-var">' + greek + '</i>'
      })
      out = out.replace(/\u0000(\d+)\u0000/g, function (_, index) { return store[Number(index)] })
      return out
    }

    function isFence(line) {
      return /^\s*(`{3,}|~{3,})/.test(line)
    }

    function parseBlocks(src) {
      // 去掉零宽字符（U+200B/200C/200D/FEFF）——Word/WPS 转 Markdown 会塞一堆，
      // 它们不被 \s 匹配，会变成"看似空白"的独立段落。
      var lines = String(src)
        .replace(/[\u200B\u200C\u200D\uFEFF]/g, '')
        .replace(/\r\n?/g, '\n')
        .split('\n')

      // 与 lines 一一对应的源码行号：下面可能把一行拆成两行（见预处理），
      // 拆出来的两段都属于原行，所以行号数组要跟着 splice，否则全篇行号往下错位。
      var lno = []
      for (var nth = 0; nth < lines.length; nth++) lno.push(nth + 1)

      // 预处理：把「图注文字 + <table …>」这类同一行的写法拆成两行，
      // 否则整行会被当成段落，表格被转义成文字（真实稿件里很常见）。
      for (var split = 0; split < lines.length; split++) {
        var head = /^(.*?)(<\s*(?:table|figure|div|section)\b.*)$/i.exec(lines[split])
        if (head && head[1].trim() !== '') {
          var sameLine = lno[split]
          lines.splice(split, 1, head[1], head[2])
          lno.splice(split, 1, sameLine, sameLine)
          split++
        }
      }

      /**
       * 给块记上它在**磁盘原文**里的行号区间（1 起，含两端）。
       * from/to 是 lines 的下标区间 [from, to)，越界一律夹到合法范围：
       * 行号只用来定位，宁可夹边也不能给 NaN 或让后续行号整体跑偏。
       */
      function markBlock(block, from, to) {
        var start = Math.max(0, Math.min(from, lno.length - 1))
        var stop = Math.max(start, Math.min(to - 1, lno.length - 1))
        block.line = lno[start] || 1
        block.endLine = lno[stop] || block.line
        return block
      }

      var blocks = []
      var i = 0
      while (i < lines.length) {
        var line = lines[i]
        if (/^\s*$/.test(line)) { i++; continue }

        var fence = /^\s*(`{3,}|~{3,})\s*(.*)$/.exec(line)
        if (fence) {
          var mark = fence[1]
          var body = []
          var j = i + 1
          var closeRe = new RegExp('^\\s*' + mark[0] + '{' + mark.length + ',}\\s*$')
          while (j < lines.length && !closeRe.test(lines[j])) { body.push(lines[j]); j++ }
          blocks.push(markBlock({ type: 'code', lang: fence[2].trim(), text: body.join('\n'), md: lines.slice(i, Math.min(j + 1, lines.length)).join('\n') }, i, Math.min(j + 1, lines.length)))
          i = j + 1
          continue
        }

        // \[ ... \] 与 \begin{env} ... \end{env} 的独立公式块
        if (/^\s*\\\[/.test(line) || /^\s*\\begin\{/.test(line)) {
          var isEnv = /^\s*\\begin\{/.test(line)
          var envName = isEnv ? (/^\s*\\begin\{([^}]+)\}/.exec(line) || [])[1] : ''
          var terminator = isEnv ? new RegExp('\\\\end\\{' + String(envName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\}') : /\\\]/
          var chunk = [line]
          var cj = i + 1
          var singleLine = isEnv ? terminator.test(line.replace(/^\s*\\begin\{[^}]+\}/, '')) : /\\\]/.test(line.replace(/^\s*\\\[/, ''))
          while (!singleLine && cj < lines.length && chunk.length < 400) {
            chunk.push(lines[cj])
            if (terminator.test(lines[cj])) break
            cj++
          }
          var joined = chunk.join('\n')
          var inner = isEnv
            ? joined.replace(/^\s*\\begin\{[^}]+\}/, '').replace(new RegExp('\\\\end\\{' + String(envName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\}[\\s\\S]*$'), '')
            : joined.replace(/^\s*\\\[/, '').replace(/\\\][\s\S]*$/, '')
          blocks.push(markBlock({ type: 'math', text: inner, md: joined }, i, cj + 1))
          i = cj + 1
          continue
        }

        // 原始 HTML 块：<table> 整块吞到 </table>（内部空行不打断），其余块级标签到空行
        if (/^\s*</.test(line)) {
          if (/^\s*<\s*table\b/i.test(line)) {
            var htmlRows = []
            var hj = i
            while (hj < lines.length && htmlRows.length < 600) {
              htmlRows.push(lines[hj])
              var isEnd = /<\s*\/\s*table\s*>/i.test(lines[hj])
              hj++
              if (isEnd) break
            }
            blocks.push(markBlock({ type: 'html', text: htmlRows.join('\n'), md: htmlRows.join('\n') }, i, hj))
            i = hj
            continue
          }
          if (HTML_BLOCK_START.test(line.trim())) {
            var htmlBuf = []
            var hb = i
            while (hb < lines.length && !/^\s*$/.test(lines[hb]) && htmlBuf.length < 200) { htmlBuf.push(lines[hb]); hb++ }
            blocks.push(markBlock({ type: 'html', text: htmlBuf.join('\n'), md: htmlBuf.join('\n') }, i, hb))
            i = hb
            continue
          }
        }

        var head = /^(#{1,6})\s+(.*)$/.exec(line)
        if (head) { blocks.push(markBlock({ type: 'heading', level: head[1].length, text: head[2], md: line }, i, i + 1)); i++; continue }

        // $$ ... $$ 独立公式块（可跨行）
        if (/^\s*\$\$/.test(line)) {
          var firstLine = line.replace(/^\s*\$\$/, '')
          if (/\$\$\s*$/.test(firstLine)) {
            blocks.push(markBlock({ type: 'math', text: firstLine.replace(/\$\$\s*$/, ''), md: line }, i, i + 1))
            i++
            continue
          }
          var mathBody = [firstLine]
          var mj = i + 1
          while (mj < lines.length && !/\$\$/.test(lines[mj])) { mathBody.push(lines[mj]); mj++ }
          if (mj < lines.length) mathBody.push(lines[mj].replace(/\$\$.*$/, ''))
          blocks.push(markBlock({ type: 'math', text: mathBody.join('\n'), md: lines.slice(i, mj + 1).join('\n') }, i, mj + 1))
          i = mj + 1
          continue
        }

        if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push(markBlock({ type: 'hr', md: line }, i, i + 1)); i++; continue }

        if (/^\s*>/.test(line)) {
          var quote = []
          var qj = i
          while (qj < lines.length && /^\s*>/.test(lines[qj])) { quote.push(lines[qj].replace(/^\s*>\s?/, '')); qj++ }
          blocks.push(markBlock({ type: 'quote', text: quote.join('\n'), md: lines.slice(i, qj).join('\n') }, i, qj))
          i = qj
          continue
        }

        if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
          var ordered = /^\s*\d+[.)]/.test(line)
          var items = []
          var lj = i
          while (lj < lines.length) {
            if (/^\s*([-*+]|\d+[.)])\s+/.test(lines[lj])) {
              items.push(lines[lj].replace(/^\s*([-*+]|\d+[.)])\s+/, ''))
              lj++
            } else if (/^\s{2,}\S/.test(lines[lj]) && items.length) {
              items[items.length - 1] += '\n' + lines[lj].trim()
              lj++
            } else break
          }
          blocks.push(markBlock({ type: 'list', ordered: ordered, items: items, md: lines.slice(i, lj).join('\n') }, i, lj))
          i = lj
          continue
        }

        if (/^\s*\|/.test(line)) {
          var tbl = []
          var tj = i
          while (tj < lines.length && /^\s*\|/.test(lines[tj])) { tbl.push(lines[tj]); tj++ }
          blocks.push(markBlock({ type: 'table', text: tbl.join('\n'), md: tbl.join('\n') }, i, tj))
          i = tj
          continue
        }

        var para = []
        var pj = i
        while (
          pj < lines.length &&
          !/^\s*$/.test(lines[pj]) &&
          !/^(#{1,6}\s|\s*>|\s*([-*+]|\d+[.)])\s+)/.test(lines[pj]) &&
          !/^\s*</.test(lines[pj]) &&
          !isFence(lines[pj])
        ) { para.push(lines[pj]); pj++ }
        if (!para.length) { para.push(lines[pj] || ''); pj++ }
        // 标准 Markdown：段落内的换行只作软换行，不做任何"意图推测"。
        blocks.push(markBlock({ type: 'para', text: para.join('\n'), md: para.join('\n') }, i, pj))
        i = pj
      }
      return blocks
    }

    /**
     * 源码行号 → 块下标。块之间的空行没有对应的渲染结果，落到前面最近的那个块上
     * （"第 N 行"总要有个落点）；行号比第一个块还靠前、或根本不像行号时给 -1。
     */
    function blockIndexAtLine(blocks, line) {
      var want = Number(line)
      if (!isFinite(want) || want < 1) return -1
      var list = blocks || []
      var fallback = -1
      for (var i = 0; i < list.length; i++) {
        var block = list[i]
        var start = Number(block && block.line) || 0
        if (!start) continue
        if (want < start) break
        fallback = i
        var end = Number(block && block.endLine) || start
        if (want <= end) return i
      }
      return fallback
    }

    /**
     * 「3」「3-5」「第 3 行」「第三章.md:3」「第三章.md:3-5」→ { start, end }；
     * 解析不出来给 null。只认结尾那段行号，前面的文件名、冒号一概不参与。
     */
    function parseLineSpec(text) {
      var s = String(text == null ? '' : text).trim()
      if (!s) return null
      var m = /(\d+)\s*(?:[-–—~至到]\s*(\d+))?\s*行?\s*$/.exec(s)
      if (!m) return null
      var start = Number(m[1])
      if (!isFinite(start) || start < 1) return null
      var end = m[2] ? Number(m[2]) : start
      if (!isFinite(end) || end < start) end = start
      return { start: start, end: end }
    }

    /** 段内软换行：中文/希腊字母之间不留空格，拉丁文之间留一个。 */
    /**
     * 段内换行，按 CommonMark：
     *  - 行尾两个以上空格 或 反斜杠 → 硬换行（\u0002，由 inline() 换成 <br>）
     *  - 其余 → 软换行；中文/希腊字母之间不插空格，拉丁文之间插一个
     */
    function joinSoftBreaks(text) {
      var s = String(text == null ? '' : text)
      if (s.indexOf('\n') < 0) return s
      s = s.replace(/ {2,}\n|\\\n/g, '\u0002')
      var cjkOrGreek = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef\u0370-\u03ff]/
      return s.replace(/[ \t]*\n[ \t]*/g, function (match, offset) {
        var before = s.charAt(offset - 1)
        var after = s.charAt(offset + match.length)
        if (!before || !after) return ''
        return (cjkOrGreek.test(before) || cjkOrGreek.test(after)) ? '' : ' '
      })
    }

    /**
     * 块 → `data-line` 属性。行号来自 parseBlocks 记下的源码行区间，
     * 左侧行号栏与「跳到第 N 行」都靠它把渲染结果和磁盘原文对应起来。
     */
    function lineAttrs(b) {
      if (!b || !b.line) return ''
      var start = Number(b.line) || 0
      var end = Number(b.endLine) || start
      if (!start) return ''
      return ' data-line="' + start + '"' + (end > start ? ' data-line-end="' + end + '"' : '')
    }

    function renderBlock(b, index, resolveSrc) {
      var at = ' data-blk="' + index + '"' + lineAttrs(b)
      switch (b.type) {
        case 'heading': {
          var level = Math.min(6, b.level)
          return '<h' + level + at + '>' + inline(b.text, resolveSrc) + '</h' + level + '>'
        }
        case 'para':
          return '<p' + at + '>' + inline(joinSoftBreaks(b.text), resolveSrc) + '</p>'
        case 'quote':
          return '<blockquote' + at + '>' + b.text.split('\n').map(function (l) { return '<p>' + inline(l, resolveSrc) + '</p>' }).join('') + '</blockquote>'
        case 'list':
          return (b.ordered ? '<ol' : '<ul') + at + '>' + b.items.map(function (it) { return '<li>' + inline(it, resolveSrc) + '</li>' }).join('') + (b.ordered ? '</ol>' : '</ul>')
        case 'code':
          return '<pre' + at + '><code>' + esc(b.text) + '</code></pre>'
        case 'hr':
          return '<hr' + at + '>'
        case 'math':
          // contenteditable="false"：公式/HTML 块的正文没有可靠的 DOM→Markdown 反序列化，
          // 允许就地输入只会让「已保存」变成假话。要改公式请让 agent 改或用源码视图。
          return '<div class="rs-math-block" contenteditable="false"' + at + '>' + renderMath(b.text, true) + '</div>'
        case 'html':
          return '<div class="rs-html" contenteditable="false"' + at + '>' + sanitizeHtml(b.text, resolveSrc) + '</div>'
        case 'table':
          return renderTable(b, at, resolveSrc)
        default:
          return '<p' + at + '>' + inline(b.text || '', resolveSrc) + '</p>'
      }
    }

    /** Markdown 表格 → 真正的 <table>（首行表头，第二行是分隔行则丢弃）。 */
    function renderTable(b, at, resolveSrc) {
      var lines = String(b.text || '').split('\n').filter(function (line) { return line.trim() })
      if (!lines.length) return '<p' + at + '></p>'
      var rows = lines.map(function (line) {
        return line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(function (cell) { return cell.trim() })
      })
      if (rows.length > 1 && rows[1].every(function (cell) { return cell === '' || /^:?-{2,}:?$/.test(cell) })) rows.splice(1, 1)
      var html = '<table><thead><tr>'
      html += rows[0].map(function (cell) { return '<th>' + inline(cell, resolveSrc) + '</th>' }).join('')
      html += '</tr></thead><tbody>'
      for (var i = 1; i < rows.length; i++) {
        html += '<tr>' + rows[i].map(function (cell) { return '<td>' + inline(cell, resolveSrc) + '</td>' }).join('') + '</tr>'
      }
      return '<div class="rs-table-scroll"' + at + '>' + html + '</tbody></table></div>'
    }

    function textOf(el) {
      var t = el.innerText !== undefined ? el.innerText : el.textContent
      return String(t || '').replace(/\u00a0/g, ' ').replace(/\s+$/, '')
    }

    /**
     * 「用户到底改没改这一块」的比较用文本。
     *
     * 不能用 textOf：innerText 要按渲染结果重排文字（隐藏元素、折行、块间换行都得算），
     * 一页几百个块逐个读就是几百次布局查询，绘制与保存都会卡顿。
     * 这里只读 textContent（不触发布局），再把空白折叠掉——渲染前后两边用同一把尺子量，
     * 比较结论与 innerText 一致，代价却小一个量级。
     * 真正写回 Markdown 仍走 serializeBlock/textOf（那里需要块间换行语义）。
     */
    function renderedTextOf(el) {
      if (!el) return ''
      var t = el.textContent
      return String(t == null ? '' : t).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
    }

    /**
     * 粗判正文里有没有公式：`$…$`、`$$…$$`、`\(…\)`、`\[…\]` 命中任一即可。
     * KaTeX 是按需加载的，这个判断决定要不要为这份文档付 630 KB 的解析成本。
     */
    function hasMathMarkers(text) {
      var s = String(text == null ? '' : text)
      if (s.indexOf('\\(') >= 0 || s.indexOf('\\[') >= 0) return true
      var at = s.indexOf('$')
      if (at < 0) return false
      return s.indexOf('$', at + 1) > at + 1
    }

    /**
     * 行内 DOM → Markdown。
     *
     * 不能直接取 innerText：那样公式只剩字形（$\rho_T$ 变成 ρT）、图片与链接只剩 alt/文字，
     * 用户改动一个句号就会把整段的行内结构写坏。渲染时把原文记在 data-tex / data-md / data-href 上，
     * 这里按标签把 Markdown 语法拼回去。
     */
    function serializeInline(node) {
      if (!node) return ''
      var kids = node.childNodes
      // 测试用的假元素只有 innerText：没有子节点时退回文本读取，行为与改造前一致
      if (!kids || !kids.length) return textOf(node)
      var out = ''
      for (var i = 0; i < kids.length; i++) {
        var child = kids[i]
        if (child.nodeType === 3) { out += child.nodeValue || ''; continue }
        if (child.nodeType !== 1) continue
        var tag = String(child.tagName || '').toLowerCase()
        var attr = function (name) {
          return child.getAttribute ? child.getAttribute(name) : null
        }
        var tex = attr('data-tex')
        if (tex !== null && tex !== undefined) { out += '$' + tex + '$'; continue }
        if (tag === 'br') { out += '\n'; continue }
        if (tag === 'img') {
          var raw = attr('data-md')
          out += raw || ('<img src="' + (attr('src') || '') + '">')
          continue
        }
        var inner = serializeInline(child)
        if (tag === 'strong' || tag === 'b') out += '**' + inner + '**'
        else if (tag === 'em') out += '*' + inner + '*'
        else if (tag === 'i') out += (child.className && String(child.className).indexOf('rs-var') >= 0) ? inner : '*' + inner + '*'
        else if (tag === 'del' || tag === 's') out += '~~' + inner + '~~'
        else if (tag === 'code') out += inner.indexOf('`') >= 0 ? inner : '`' + inner + '`'
        else if (tag === 'a') out += '[' + inner + '](' + (attr('data-href') || attr('href') || '') + ')'
        else if (tag === 'sup' || tag === 'sub' || tag === 'u' || tag === 'mark' || tag === 'span') {
          // 正文里的原始行内 HTML（上标、下划线等）：原样写回标签，别把语义拍平
          out += (tag === 'span' && !attr('data-md')) ? inner : '<' + tag + '>' + inner + '</' + tag + '>'
        } else out += inner
      }
      return out.replace(/\u00a0/g, ' ')
    }

    /** 单元格文本：行内语法保留，竖线转义（否则会把表格拆散）。 */
    function cellText(node) {
      return serializeInline(node).replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim()
    }

    /** 把一行 Markdown 表格拆成单元格（只用于复用原分隔行的对齐写法）。 */
    function splitTableRow(line) {
      return String(line || '').trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim() })
    }

    /**
     * 表格：从 DOM 反序列化回 GFM 表格。
     *
     * 之前这里是 default → b.md：表格里改的字一个都进不了文件，但状态行照样显示"已保存"，
     * 点刷新又变回旧表格。表格是论文章节里的常客，必须真回写。
     */
    function serializeTable(el, b) {
      if (!el || typeof el.querySelectorAll !== 'function') return b.md
      var headCells = el.querySelectorAll('thead th')
      var bodyRows = el.querySelectorAll('tbody tr')
      if (!headCells.length && !bodyRows.length) return b.md
      var rows = []
      if (headCells.length) rows.push(Array.prototype.map.call(headCells, cellText))
      for (var i = 0; i < bodyRows.length; i++) {
        var cells = bodyRows[i].querySelectorAll('td')
        if (!cells.length) cells = bodyRows[i].querySelectorAll('th')
        rows.push(Array.prototype.map.call(cells, cellText))
      }
      if (!rows.length) return b.md
      var width = 0
      rows.forEach(function (row) { if (row.length > width) width = row.length })
      if (width < 1) return b.md
      // 分隔行：列数对得上就沿用原来的对齐写法（:-- / --:），否则给默认三横线
      var delim = null
      var origin = String(b.md || '').split('\n').filter(function (l) { return l.trim() })
      if (origin.length > 1) {
        var candidate = splitTableRow(origin[1])
        if (candidate.length === width && candidate.every(function (c) { return /^:?-{2,}:?$/.test(c) })) delim = candidate
      }
      if (!delim) { delim = []; for (var d = 0; d < width; d++) delim.push('---') }
      var line = function (row) {
        var padded = row.slice()
        while (padded.length < width) padded.push('')
        return '| ' + padded.join(' | ') + ' |'
      }
      var out = [line(rows[0]), line(delim)]
      for (var r = 1; r < rows.length; r++) out.push(line(rows[r]))
      return out.join('\n')
    }

    function serializeBlock(el, b) {
      switch (b.type) {
        case 'heading': {
          var head = serializeInline(el).replace(/\n+/g, ' ').replace(/[ \t\u00a0]+$/gm, '').trim()
          return new Array(b.level + 1).join('#') + ' ' + head
        }
        case 'para':
          return serializeInline(el).replace(/[ \t\u00a0]+$/gm, '')
        case 'quote':
          return serializeInline(el).replace(/[ \t\u00a0]+$/gm, '').split('\n').map(function (l) { return '> ' + l }).join('\n')
        case 'list': {
          var lis = el.querySelectorAll('li')
          var out = []
          for (var i = 0; i < lis.length; i++) {
            var item = serializeInline(lis[i]).replace(/\n+/g, ' ').trim()
            out.push((b.ordered ? (i + 1) + '. ' : '- ') + item)
          }
          return out.join('\n')
        }
        case 'code': {
          var codeEl = el.querySelector('code')
          var code = codeEl ? textOf(codeEl) : textOf(el)
          return '```' + (b.lang || '') + '\n' + code + '\n```'
        }
        case 'table':
          return serializeTable(el, b)
        case 'math':
        case 'html':
        case 'hr':
          // 这三类没有可靠的 DOM→Markdown 反序列化，只能原样回写（编辑态已禁止就地输入）
          return b.md
        default:
          return b.md
      }
    }

    function linesOf(source, selected) {
      var text = String(selected || '').replace(/\n$/, '')
      if (!text) return null
      var at = source.indexOf(text)
      if (at < 0) return null
      if (source.indexOf(text, at + 1) !== -1) return null
      var lineAt = function (index) {
        var n = 1
        for (var i = 0; i < index && i < source.length; i++) if (source[i] === '\n') n++
        return n
      }
      return { start: lineAt(at), end: lineAt(at + Math.max(text.length - 1, 0)) }
    }
