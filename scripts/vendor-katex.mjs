// 把 vendor/katex 打进 lib/client.js 的标记区。
// 运行：node scripts/vendor-katex.mjs
//
// lib/client.js 里有两处标记：
//   // <<<KATEX_JS>>>   ... 生成物 ...
//   // <<<END_KATEX_JS>>>
//   // <<<KATEX_CSS>>>  ... 生成物（含 base64 字体）...
//   // <<<END_KATEX_CSS>>>
// 本脚本只重写标记之间的内容，其余代码保持手写不动。
import { readFileSync, writeFileSync, statSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const katexDir = join(root, 'vendor', 'katex')

// ── 1. JS：包进独立作用域，避免污染我们自己的 module/exports ──
const katexJs = readFileSync(join(katexDir, 'katex.min.js'), 'utf8')
const jsBlock = [
  '// <<<KATEX_JS>>>',
  '// 生成物，勿手改（scripts/vendor-katex.mjs）。',
  'var katex = (function () {',
  '  var module = { exports: {} }',
  '  var exports = module.exports',
  katexJs,
  '  return module.exports && module.exports.renderToString ? module.exports : (module.exports.default || module.exports)',
  '})()',
  '// <<<END_KATEX_JS>>>'
].join('\n')

// ── 2. CSS：把 @font-face 的 src 换成 base64 woff2，丢掉 woff/ttf 回退 ──
const fontDir = join(katexDir, 'fonts')
const fontCache = new Map()
function dataUri(name) {
  if (fontCache.has(name)) return fontCache.get(name)
  const buf = readFileSync(join(fontDir, name))
  const uri = 'data:font/woff2;base64,' + buf.toString('base64')
  fontCache.set(name, uri)
  return uri
}

let css = readFileSync(join(katexDir, 'katex.min.css'), 'utf8')
let replaced = 0
css = css.replace(/src:(url\([^)]*\))([^;]*)(;?)/g, (whole) => {
  const match = /url\(([^)]*\.woff2)\)/.exec(whole)
  if (!match) return whole
  const name = match[1].replace(/^["']?fonts\//, '').replace(/["']?\)?$/, '').replace(/^["']|["']$/g, '')
  try {
    replaced += 1
    return 'src:url(' + dataUri(name) + ') format("woff2")'
  } catch {
    return whole
  }
})

const cssBlock = [
  '// <<<KATEX_CSS>>>',
  '// 生成物，勿手改（scripts/vendor-katex.mjs）。',
  'var KATEX_CSS = ' + JSON.stringify(css),
  '// <<<END_KATEX_CSS>>>'
].join('\n')

// ── 3. 写回 ──
const target = join(root, 'lib', 'client.js')
let source = readFileSync(target, 'utf8')
const before = source.length

function replaceRegion(text, startMark, endMark, block) {
  const start = text.indexOf(startMark)
  const end = text.indexOf(endMark)
  if (start < 0 || end < 0) throw new Error('标记缺失: ' + startMark)
  return text.slice(0, start) + block + text.slice(end + endMark.length)
}

source = replaceRegion(source, '// <<<KATEX_JS>>>', '// <<<END_KATEX_JS>>>', jsBlock)
source = replaceRegion(source, '// <<<KATEX_CSS>>>', '// <<<END_KATEX_CSS>>>', cssBlock)
writeFileSync(target, source, 'utf8')

console.log('katex.js 注入:', Math.round(katexJs.length / 1024), 'KB')
console.log('字体内联:', replaced, '个 @font-face')
console.log('css 体积:', Math.round(css.length / 1024), 'KB（base64 后）')
console.log('lib/client.js:', Math.round(before / 1024), 'KB →', Math.round(statSync(target).size / 1024), 'KB')
console.log('字体文件数:', readdirSync(fontDir).filter((f) => f.endsWith('.woff2')).length)