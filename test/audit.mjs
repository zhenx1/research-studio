// 渲染审计：把稿件的每个块渲染出来，扫描输出里"本该被处理却漏下来"的字面量。
// 运行：node test/audit.mjs [文件...]
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext } from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))

function loadStudio() {
  const source = readFileSync(join(here, '..', 'lib', 'client.js'), 'utf8')
  let captured = null
  const sandbox = {
    window: { __ModuleLoader__: { load: (def) => { captured = def } } },
    document: undefined,
    console: { log() {}, warn() {} },
    fetch: () => Promise.reject(new Error('no network')),
    URL, URLSearchParams,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {}
  }
  sandbox.globalThis = sandbox
  createContext(sandbox)
  runInContext(source, sandbox)
  return captured.factory((name) => {
    if (name === 'react') {
      return { useState: (v) => [v, () => {}], useRef: (v) => ({ current: v }), useEffect() {}, createElement: () => null }
    }
    throw new Error('unexpected require: ' + name)
  })
}

const CHECKS = [
  { id: 'inline-math', re: /\$[^$\n]{1,120}\$/g, hint: '行内公式没被识别' },
  { id: 'block-math', re: /\$\$/g, hint: '块级公式没被识别' },
  { id: 'tex-command', re: /\\[a-zA-Z]{2,}\s*[{[]/g, hint: 'TeX 命令漏成字面量' },
  { id: 'bold', re: /\*\*[^*\n]{1,80}\*\*/g, hint: '加粗标记没被处理' },
  { id: 'table-pipe', re: /(^|\n)\s*\|[^\n]*\|/g, hint: '表格仍是管道文本' },
  { id: 'escaped-html', re: /&lt;\/?(table|tr|td|th|img|sup|sub|div|span)\b/gi, hint: 'HTML 被转义成文本' },
  { id: 'code-fence', re: /```/g, hint: '代码围栏漏出' },
  { id: 'heading', re: /(^|\n)#{1,6}\s/g, hint: '标题标记漏出' },
  { id: 'list-marker', re: /(^|\n)\s*[-*+]\s+\S/g, hint: '列表标记漏出' }
]

const mod = loadStudio()
const t = mod.__test

const args = process.argv.slice(2)
const files = args.length
  ? args
  : readdirSync(join(here, '..')).filter((f) => f.toLowerCase().endsWith('.md')).map((f) => join(here, '..', f))

let totalIssues = 0

for (const file of files) {
  const text = readFileSync(file, 'utf8')
  const blocks = t.parseBlocks(text)
  const counts = {}
  for (const b of blocks) counts[b.type] = (counts[b.type] || 0) + 1

  console.log('\n==== ' + file.split(/[\\/]/).pop() + ' ====')
  console.log('块统计:', counts)

  const hits = {}
  blocks.forEach((block, index) => {
    const html = t.renderBlock(block, index, (s) => '/asset/' + s)
    // 只看文本部分：剥掉标签后扫描；原始 HTML 块的标签内文本也算
    const textOnly = html.replace(/<[^>]+>/g, '\u0001')
    for (const check of CHECKS) {
      check.re.lastIndex = 0
      const found = textOnly.match(check.re)
      if (!found) continue
      if (!hits[check.id]) hits[check.id] = { hint: check.hint, total: 0, samples: [] }
      hits[check.id].total += found.length
      if (hits[check.id].samples.length < 3) {
        hits[check.id].samples.push({
          block: block.type,
          snippet: String(block.text || block.md || '').replace(/\s+/g, ' ').slice(0, 90)
        })
      }
    }
  })

  const ids = Object.keys(hits)
  if (!ids.length) {
    console.log('✓ 没有发现漏渲染的字面量')
  } else {
    for (const id of ids) {
      const hit = hits[id]
      totalIssues += hit.total
      console.log('\n✗ ' + id + '（' + hit.hint + '）× ' + hit.total)
      for (const sample of hit.samples) {
        console.log('   [' + sample.block + '] ' + sample.snippet)
      }
    }
  }
}

console.log('\n合计问题条目: ' + totalIssues)