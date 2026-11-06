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
      return '<img src="' + esc(resolveSrc(raw)) + '"' + (style ? ' style="' + esc(style) + '"' : '') + '>'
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
      out = out.replace(/\\\(([\s\S]+?)\\\)/g, function (_, math) { return keep('<span class="rs-math">' + renderMath(math, false, true) + '</span>') })
      out = out.replace(/\$([^$\n]+)\$/g, function (_, math) { return keep('<span class="rs-math">' + renderMath(math, false, true) + '</span>') })
      out = out.replace(IMG_TAG_RE, function (tag) { return keep(inlineImgTag(tag, resolveSrc)) })
      out = out.replace(INLINE_HTML_RE, function (tag) { return keep(tag.toLowerCase()) })

      out = esc(out)
      out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>')
      out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, function (_, alt, source) {
        return '<img alt="' + esc(alt) + '" src="' + esc(resolveSrc(source)) + '">'
      })
      out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (_, label, href) {
        return '<a href="' + esc(resolveSrc(href)) + '" target="_blank" rel="noreferrer">' + label + '</a>'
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

      // 预处理：把「图注文字 + <table …>」这类同一行的写法拆成两行，
      // 否则整行会被当成段落，表格被转义成文字（真实稿件里很常见）。
      for (var split = 0; split < lines.length; split++) {
        var head = /^(.*?)(<\s*(?:table|figure|div|section)\b.*)$/i.exec(lines[split])
        if (head && head[1].trim() !== '') {
          lines.splice(split, 1, head[1], head[2])
          split++
        }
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
          blocks.push({ type: 'code', lang: fence[2].trim(), text: body.join('\n'), md: lines.slice(i, Math.min(j + 1, lines.length)).join('\n') })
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
          blocks.push({ type: 'math', text: inner, md: joined })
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
            blocks.push({ type: 'html', text: htmlRows.join('\n'), md: htmlRows.join('\n') })
            i = hj
            continue
          }
          if (HTML_BLOCK_START.test(line.trim())) {
            var htmlBuf = []
            var hb = i
            while (hb < lines.length && !/^\s*$/.test(lines[hb]) && htmlBuf.length < 200) { htmlBuf.push(lines[hb]); hb++ }
            blocks.push({ type: 'html', text: htmlBuf.join('\n'), md: htmlBuf.join('\n') })
            i = hb
            continue
          }
        }

        var head = /^(#{1,6})\s+(.*)$/.exec(line)
        if (head) { blocks.push({ type: 'heading', level: head[1].length, text: head[2], md: line }); i++; continue }

        // $$ ... $$ 独立公式块（可跨行）
        if (/^\s*\$\$/.test(line)) {
          var firstLine = line.replace(/^\s*\$\$/, '')
          if (/\$\$\s*$/.test(firstLine)) {
            blocks.push({ type: 'math', text: firstLine.replace(/\$\$\s*$/, ''), md: line })
            i++
            continue
          }
          var mathBody = [firstLine]
          var mj = i + 1
          while (mj < lines.length && !/\$\$/.test(lines[mj])) { mathBody.push(lines[mj]); mj++ }
          if (mj < lines.length) mathBody.push(lines[mj].replace(/\$\$.*$/, ''))
          blocks.push({ type: 'math', text: mathBody.join('\n'), md: lines.slice(i, mj + 1).join('\n') })
          i = mj + 1
          continue
        }

        if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ type: 'hr', md: line }); i++; continue }

        if (/^\s*>/.test(line)) {
          var quote = []
          var qj = i
          while (qj < lines.length && /^\s*>/.test(lines[qj])) { quote.push(lines[qj].replace(/^\s*>\s?/, '')); qj++ }
          blocks.push({ type: 'quote', text: quote.join('\n'), md: lines.slice(i, qj).join('\n') })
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
          blocks.push({ type: 'list', ordered: ordered, items: items, md: lines.slice(i, lj).join('\n') })
          i = lj
          continue
        }

        if (/^\s*\|/.test(line)) {
          var tbl = []
          var tj = i
          while (tj < lines.length && /^\s*\|/.test(lines[tj])) { tbl.push(lines[tj]); tj++ }
          blocks.push({ type: 'table', text: tbl.join('\n'), md: tbl.join('\n') })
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
        blocks.push({ type: 'para', text: para.join('\n'), md: para.join('\n') })
        i = pj
      }
      return blocks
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

    function renderBlock(b, index, resolveSrc) {
      var at = ' data-blk="' + index + '"'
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
          return '<div class="rs-math-block"' + at + '>' + renderMath(b.text, true) + '</div>'
        case 'html':
          return '<div class="rs-html"' + at + '>' + sanitizeHtml(b.text, resolveSrc) + '</div>'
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

    function serializeBlock(el, b) {
      switch (b.type) {
        case 'heading': {
          var head = textOf(el).replace(/\n+/g, ' ').trim()
          return new Array(b.level + 1).join('#') + ' ' + head
        }
        case 'para':
          return textOf(el)
        case 'quote':
          return textOf(el).split('\n').map(function (l) { return '> ' + l }).join('\n')
        case 'list': {
          var lis = el.querySelectorAll('li')
          var out = []
          for (var i = 0; i < lis.length; i++) out.push((b.ordered ? (i + 1) + '. ' : '- ') + textOf(lis[i]).replace(/\n+/g, ' ').trim())
          return out.join('\n')
        }
        case 'code': {
          var codeEl = el.querySelector('code')
          var code = codeEl ? textOf(codeEl) : textOf(el)
          return '```' + (b.lang || '') + '\n' + code + '\n```'
        }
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
