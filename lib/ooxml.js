// 最小 OOXML（docx / xlsx / pptx）文本抽取：不引依赖，用 node:zlib 解 zip，
// 再用正则从 XML 里取段落与表格。目的是「在面板里读得懂」，不追求版式还原。
//
// 支持：
//   .docx → 标题（HeadingN）/ 段落 / 粗体 / 表格单元格（按段输出）
//   .xlsx → 每个工作表一张表（共享字符串 + 内联字符串）
//   .pptx → 每页一段，按 slide 顺序
import { inflateRawSync } from 'node:zlib'

/** 读 zip 中央目录，返回 name → 解压后的 Buffer。 */
export function readZip(buffer) {
  const files = new Map()
  let eocd = -1
  for (let i = buffer.length - 22; i >= 0 && i > buffer.length - 66000; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) return files
  const entries = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  for (let n = 0; n < entries; n++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) break
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const nameLen = buffer.readUInt16LE(offset + 28)
    const extraLen = buffer.readUInt16LE(offset + 30)
    const commentLen = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')
    offset += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/')) continue
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) continue
    const localNameLen = buffer.readUInt16LE(localOffset + 26)
    const localExtraLen = buffer.readUInt16LE(localOffset + 28)
    const start = localOffset + 30 + localNameLen + localExtraLen
    const raw = buffer.subarray(start, start + compressedSize)
    try {
      files.set(name, method === 0 ? Buffer.from(raw) : inflateRawSync(raw))
    } catch {
      /* 单个条目坏了就跳过，不影响其它部分 */
    }
  }
  return files
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ESC[c])
const decodeEnt = (s) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

/**
 * 把生成的 HTML 过一遍白名单清洗。
 *
 * 面板（客户端）拿到 `html` 之后是直接插进 DOM 渲染的，等于把 docx 里的字节当页面
 * 执行：脚本、iframe、对象嵌入、内联事件、`javascript:` 与 `data:text/html` 全都
 * 是一条通往插件 Host 路由的跳板。生成器本身只吐 h1-h6 / p / table，这里再兜一层
 * 底，谁改生成器都不会把危险标记漏到面板里。
 */
export function sanitizeHtml(html) {
  let out = String(html === undefined || html === null ? '' : html)
  // 注释里可以藏标签（`<!--<script>-->`）
  out = out.replace(/<!--[\s\S]*?-->/g, '')
  // 成对的危险元素整块删掉，连内容一起，免得留下裸文本被拼回页面
  out = out.replace(
    /<\s*(script|style|iframe|object|embed|template|noscript|frameset|svg|math)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
    ''
  )
  // 落单的危险标签（自闭合、未闭合、外来命名空间）
  out = out.replace(
    /<\s*\/?\s*(script|style|iframe|object|embed|template|noscript|frameset|svg|math|link|meta|base|form|input|button|textarea|select|frame|applet)\b[^>]*>/gi,
    ''
  )
  // on* 事件属性
  out = out.replace(/\son[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
  // srcdoc 等于内联一整页
  out = out.replace(/\ssrcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
  // 链接与资源属性：javascript: / vbscript: / data:text/html 一律摘掉（data:image 保留）
  out = out.replace(
    /\s(?:href|src|xlink:href|action|formaction|poster|srcset|background)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    (attr) => {
      const raw = attr.slice(attr.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '').toLowerCase()
      const danger = /^(?:javascript|vbscript|file)\s*:/.test(raw)
        || (/^data\s*:/.test(raw) && !/^data\s*:\s*image\//.test(raw))
      return danger ? '' : attr
    }
  )
  return out
}

/** 从一个 XML 片段里取纯文本（<w:t> / <a:t> / <t>）。 */
function xmlText(fragment) {
  const parts = []
  const re = /<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g
  let m
  while ((m = re.exec(fragment))) parts.push(decodeEnt(m[1]))
  return parts.join('')
}

/** .docx → 简单 HTML */
export function docxToHtml(buffer) {
  const zip = readZip(buffer)
  const doc = zip.get('word/document.xml')
  if (!doc) return { ok: false, reason: '不是有效的 docx（缺少 word/document.xml）' }
  const xml = doc.toString('utf8')
  const body = /<w:body>([\s\S]*)<\/w:body>/.exec(xml)
  const inner = body ? body[1] : xml
  const blocks = []
  const blockRe = /<w:(p|tbl)\b[\s\S]*?<\/w:\1>/g
  let m
  while ((m = blockRe.exec(inner))) {
    const chunk = m[0]
    if (m[1] === 'tbl') {
      const rows = []
      const rowRe = /<w:tr\b[\s\S]*?<\/w:tr>/g
      let r
      while ((r = rowRe.exec(chunk))) {
        const cells = []
        const cellRe = /<w:tc\b[\s\S]*?<\/w:tc>/g
        let c
        while ((c = cellRe.exec(r[0]))) cells.push(xmlText(c[0]).trim())
        if (cells.length) rows.push(cells)
      }
      if (rows.length) {
        blocks.push(
          '<table>' +
            rows.map((cells, i) => {
              const tag = i === 0 ? 'th' : 'td'
              return '<tr>' + cells.map((cell) => `<${tag}>${esc(cell)}</${tag}>`).join('') + '</tr>'
            }).join('') +
          '</table>'
        )
      }
      continue
    }
    const text = xmlText(chunk).trim()
    if (!text) continue
    const style = /<w:pStyle\s+w:val="([^"]+)"/.exec(chunk)
    const level = style && /^(?:Heading|标题)\s*(\d)/i.exec(style[1])
    // 很多论文的 Word 文件用直接格式而不是 Heading 样式：按字号 + 加粗推断层级
    const sizes = [...chunk.matchAll(/<w:sz\s+w:val="(\d+)"/g)].map((s) => Number(s[1]))
    const maxSize = sizes.length ? Math.max(...sizes) : 0
    const looksLikeTitle = text.length <= 60 && !/[。；，、：]/.test(text)
    let tag = 0
    if (level) tag = Math.min(6, Number(level[1]))
    else if (maxSize >= 32) tag = 1
    else if (maxSize >= 28) tag = 2
    else if (maxSize >= 24 && looksLikeTitle) tag = 3
    // 纯靠编号识别的三级标题（3.1 / 3.1.1），排除带句读的正文
    else if (/^\d+(?:\.\d+)*\s*\S/.test(text) && looksLikeTitle) tag = 3
    if (tag) blocks.push(`<h${tag}>${esc(text)}</h${tag}>`)
    else blocks.push(`<p>${esc(text)}</p>`)
  }
  return { ok: true, html: sanitizeHtml(blocks.join('\n')), paragraphs: blocks.length }
}

/** .xlsx → 每个工作表一张表 */
export function xlsxToHtml(buffer) {
  const zip = readZip(buffer)
  const shared = []
  const sharedXml = zip.get('xl/sharedStrings.xml')
  if (sharedXml) {
    const re = /<si\b[\s\S]*?<\/si>/g
    let m
    while ((m = re.exec(sharedXml.toString('utf8')))) shared.push(xmlText(m[0]))
  }
  const sheets = [...zip.keys()].filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).sort()
  if (!sheets.length) return { ok: false, reason: '不是有效的 xlsx' }
  const out = []
  for (const name of sheets) {
    const xml = zip.get(name).toString('utf8')
    const rows = []
    const rowRe = /<row\b[\s\S]*?<\/row>/g
    let r
    while ((r = rowRe.exec(xml))) {
      const cells = []
      const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g
      let c
      while ((c = cellRe.exec(r[0]))) {
        const attrs = c[1] || ''
        const type = /t="([^"]+)"/.exec(attrs)
        let value = ''
        const v = /<v>([\s\S]*?)<\/v>/.exec(c[2])
        if (type && type[1] === 's' && v) value = shared[Number(v[1])] || ''
        else if (type && type[1] === 'inlineStr') value = xmlText(c[2])
        else if (v) value = decodeEnt(v[1])
        cells.push(value)
      }
      if (cells.some((cell) => cell !== '')) rows.push(cells)
    }
    if (rows.length) {
      out.push(
        `<h3>${esc(name.replace(/^xl\/worksheets\//, '').replace(/\.xml$/, ''))}</h3>` +
        '<table>' +
        rows.map((cells, i) => {
          const tag = i === 0 ? 'th' : 'td'
          return '<tr>' + cells.map((cell) => `<${tag}>${esc(cell)}</${tag}>`).join('') + '</tr>'
        }).join('') +
        '</table>'
      )
    }
  }
  return { ok: true, html: sanitizeHtml(out.join('\n')) }
}

/** .pptx → 每页文本 */
export function pptxToHtml(buffer) {
  const zip = readZip(buffer)
  const slides = [...zip.keys()]
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => Number(/(\d+)/.exec(a)[1]) - Number(/(\d+)/.exec(b)[1]))
  if (!slides.length) return { ok: false, reason: '不是有效的 pptx' }
  const out = []
  slides.forEach((name, index) => {
    const xml = zip.get(name).toString('utf8')
    const lines = []
    const re = /<a:p\b[\s\S]*?<\/a:p>/g
    let m
    while ((m = re.exec(xml))) {
      const text = xmlText(m[0]).trim()
      if (text) lines.push(text)
    }
    out.push(`<h3>第 ${index + 1} 页</h3>` + lines.map((line) => `<p>${esc(line)}</p>`).join(''))
  })
  return { ok: true, html: sanitizeHtml(out.join('\n')) }
}

/** 按扩展名分发。 */
export function officeToHtml(buffer, path) {
  const lower = String(path).toLowerCase()
  let converted
  if (lower.endsWith('.docx')) converted = docxToHtml(buffer)
  else if (lower.endsWith('.xlsx')) converted = xlsxToHtml(buffer)
  else if (lower.endsWith('.pptx')) converted = pptxToHtml(buffer)
  else return { ok: false, reason: '不支持的 Office 格式：' + path }
  // 各转换器已经清洗过（幂等）；这里再走一遍，防止以后有人绕过单条通路。
  if (converted.ok) converted.html = sanitizeHtml(converted.html)
  return converted
}