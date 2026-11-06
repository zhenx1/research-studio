// 渲染性能基准：解析 + 生成 HTML 的耗时随文档体积怎么变。
//   node scripts/bench-render.mjs [额外体积(MB)...]
// 用真实稿件做基数，再按倍数拼出大文档，观察块数与耗时。
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = readFileSync(join(root, 'lib', 'client.js'), 'utf8')

let captured = null
const sandbox = {
  window: { addEventListener() {}, removeEventListener() {}, __ModuleLoader__: { load: (d) => { captured = d } } },
  document: undefined,
  console: { log() {}, warn() {} },
  fetch: () => Promise.reject(new Error('no network in bench')),
  URL, URLSearchParams, setTimeout: () => 0, clearTimeout() {},
  setInterval: () => 0, clearInterval() {}
}
sandbox.globalThis = sandbox
createContext(sandbox)
runInContext(source, sandbox)
const React = { useState: (v) => [v, () => {}], useRef: (v) => ({ current: v }), useEffect() {}, createElement: () => null }
const t = captured.factory(() => React).__test

// 真实稿件放在 testdata/（测试样本不入 git，见 testdata/README.md）
const SAMPLE = join(root, 'testdata', '论文样本', '第三章.md')
const real = readFileSync(SAMPLE, 'utf8')
const realKB = Math.round(Buffer.byteLength(real, 'utf8') / 1024)
console.log(`基准稿件 ${realKB} KB，${real.length} 字符`)

function renderAll(blocks) {
  let html = ''
  for (let i = 0; i < blocks.length; i++) html += t.renderBlock(blocks[i], i, (s) => s)
  return html
}

function bench(label, text) {
  const bytes = Buffer.byteLength(text, 'utf8')
  const t0 = performance.now()
  const blocks = t.parseBlocks(text)
  const t1 = performance.now()
  const html = renderAll(blocks)
  const t2 = performance.now()
  const html2 = renderAll(blocks)          // 第二次：公式缓存应命中
  const t3 = performance.now()
  console.log(
    String(label).padEnd(8),
    (bytes / 1024).toFixed(0).padStart(5) + 'KB',
    String(blocks.length).padStart(5) + '块',
    '解析 ' + (t1 - t0).toFixed(1).padStart(5),
    '首绘 ' + (t2 - t1).toFixed(1).padStart(6),
    '重绘 ' + (t3 - t2).toFixed(1).padStart(5),
    'HTML ' + (html.length / 1024).toFixed(0).padStart(5) + 'KB',
    html === html2 ? '' : '⚠ 两次结果不一致'
  )
}

bench('真实', real)
const extra = process.argv.slice(2).map(Number).filter((n) => n > 0)
for (const mb of extra.length ? extra : [0.5, 1, 2, 4]) {
  const copies = Math.max(1, Math.round((mb * 1024 * 1024) / Buffer.byteLength(real, 'utf8')))
  bench('×' + copies, Array.from({ length: copies }, () => real).join('\n\n'))
}