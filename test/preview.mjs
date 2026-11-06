// 用真实稿件验证渲染结果：node test/preview.mjs [文件] [起始字节] [长度]
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
let captured = null
const sandbox = {
  window: { __ModuleLoader__: { load: (def) => { captured = def } } },
  document: undefined,
  console: { log() {}, warn() {} },
  fetch: () => Promise.reject(new Error('no network')),
  URL, URLSearchParams,
  setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {}
}
sandbox.globalThis = sandbox
createContext(sandbox)
runInContext(source, sandbox)

const mod = captured.factory((name) => {
  if (name === 'react') return { useState: (v) => [v, () => {}], useRef: (v) => ({ current: v }), useEffect: () => {}, createElement: () => null }
  throw new Error('unexpected require ' + name)
})

// 默认稿件在 testdata/（不入 git）；可用参数换成任意 md 的相对路径
const file = process.argv[2] || '../testdata/论文样本/第三章.md'
const text = readFileSync(new URL(file, import.meta.url), 'utf8')
const blocks = mod.__test.parseBlocks(text)

const kinds = {}
for (const b of blocks) kinds[b.type] = (kinds[b.type] || 0) + 1
console.log('块类型统计:', kinds)

function show(type, limit) {
  const found = blocks.filter((b) => b.type === type).slice(0, limit)
  for (const b of found) {
    const html = mod.__test.renderBlock(b, 0, (s) => '/asset/' + s)
    console.log('\n--- ' + type + ' ---\n' + html.slice(0, 700))
  }
}

show('math', 3)
show('table', 1)
console.log('\n--- 内联（含 <sup>/<img>/公式）---')
const withInline = blocks.find((b) => /<sup>|<img|\$/.test(b.text || ''))
if (withInline) {
  console.log(mod.__test.renderBlock(withInline, 0, (s) => '/asset/' + s).slice(0, 700))
}