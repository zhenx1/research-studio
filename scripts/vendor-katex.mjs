// KaTeX 外置的守卫检查（R10）。
//
// 以前这个脚本把 vendor/katex 打进 lib/client.js；现在 KaTeX 由 Host 的
// `/research-studio/vendor/*` 路由懒加载，内联载荷必须**不存在**。
// 这个脚本保证三件事，任何一条不满足就退出 1：
//   1. vendor/katex 下 js / css / 字体齐全（Host 路由要读它们）；
//   2. lib/client.js 里没有内联载荷残留（标记区或 katex 源码）；
//   3. lib/client.js 体积仍在预算内（外置后应 < 240 KB）。
//
// 预算是「有没有把 KaTeX 又塞回来」的粗筛，不是给业务代码量下指标：
// 内联 KaTeX 会让单文件从 ~200 KB 直接跳到 600 KB 以上，240 KB 这条线足够拦住它。
//
// 运行：node scripts/vendor-katex.mjs

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const katexDir = join(root, 'vendor', 'katex')
const clientFile = join(root, 'lib', 'client.js')
const SIZE_BUDGET_KB = 240

const problems = []
const notes = []

for (const name of ['katex.min.js', 'katex.min.css']) {
  const file = join(katexDir, name)
  if (!existsSync(file)) problems.push('缺少 ' + name)
  else notes.push(name + ' = ' + Math.round(statSync(file).size / 1024) + ' KB')
}

const fontDir = join(katexDir, 'fonts')
const fonts = existsSync(fontDir) ? readdirSync(fontDir).filter((f) => f.endsWith('.woff2')) : []
if (fonts.length === 0) problems.push('缺少 vendor/katex/fonts/*.woff2')
else notes.push('字体 ' + fonts.length + ' 个')

const source = readFileSync(clientFile, 'utf8')
if (source.includes('<<<KATEX_JS>>>') || source.includes('<<<KATEX_CSS>>>')) {
  problems.push('lib/client.js 里仍有内联标记区（<<<KATEX_JS>>> / <<<KATEX_CSS>>>）')
}
if (/var katex = \(function \(\) \{[\s\S]{0,4000}?renderToString/.test(source)) {
  problems.push('lib/client.js 里仍有内联的 KaTeX 源码')
}
if (/base64,d09GMgABAAAA/.test(source)) {
  problems.push('lib/client.js 里仍有 base64 字体（KaTeX CSS 内联）')
}

const sizeKb = Math.round(statSync(clientFile).size / 1024)
notes.push('lib/client.js = ' + sizeKb + ' KB')
if (sizeKb > SIZE_BUDGET_KB) problems.push('lib/client.js 超过预算 ' + SIZE_BUDGET_KB + ' KB（当前 ' + sizeKb + ' KB）')

console.log('[katex-guard] ' + notes.join(' · '))
if (problems.length) {
  for (const p of problems) console.error('  ✗ ' + p)
  process.exitCode = 1
} else {
  console.log('[katex-guard] 通过：KaTeX 已外置，载荷由 Host 的 /research-studio/vendor/* 提供')
}