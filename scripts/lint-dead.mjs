// 死代码扫描：找出定义了却没人用的函数、以及没被引用的 CSS 类。
// 运行：node scripts/lint-dead.mjs
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
let source = readFileSync(join(root, 'lib', 'client.js'), 'utf8')

// 跳过内置 KaTeX（生成物，不是我们的代码）
const katexStart = source.indexOf('// <<<KATEX_JS>>>')
const katexEnd = source.indexOf('// <<<END_KATEX_CSS>>>')
if (katexStart > 0 && katexEnd > katexStart) {
  source = source.slice(0, katexStart) + '\n/* KATEX */\n' + source.slice(katexEnd)
}

// ── 函数 ────────────────────────────────────────────────────────────
const defs = [...source.matchAll(/(?:function\s+|return\s+function\s+)([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1])
const uniqueDefs = [...new Set(defs)]
const unusedFunctions = []
for (const name of uniqueDefs) {
  const uses = (source.match(new RegExp('\\b' + name + '\\b', 'g')) || []).length
  const isReturned = source.includes('return function ' + name)
  if (uses <= 1 && !isReturned) unusedFunctions.push(name)
}

// ── 变量：const/let/var 声明只出现一次 ───────────────────────────────
const decls = [...source.matchAll(/\b(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=/g)].map((m) => m[1])
const unusedVars = []
for (const name of new Set(decls)) {
  const uses = (source.match(new RegExp('\\b' + name + '\\b', 'g')) || []).length
  if (uses <= 1) unusedVars.push(name)
}

// ── CSS 类 ──────────────────────────────────────────────────────────
const cssStart = source.indexOf('var CSS = [')
const cssEnd = source.indexOf("].join('\\n')", cssStart)
const cssBlock = source.slice(cssStart, cssEnd)
const cssClasses = new Set()
for (const m of cssBlock.matchAll(/\.([a-zA-Z][\w-]*)/g)) cssClasses.add(m[1])

const jsPart = source.slice(cssStart + cssBlock.length)
const usedClasses = new Set()
for (const m of jsPart.matchAll(/className:\s*'([^']+)'/g)) {
  m[1].split(/\s+/).forEach((c) => c && usedClasses.add(c))
}
for (const m of jsPart.matchAll(/class="([^"]+)"/g)) {
  m[1].split(/\s+/).forEach((c) => c && usedClasses.add(c))
}
for (const m of jsPart.matchAll(/' ?(rs-[\w-]+)'/g)) usedClasses.add(m[1])
for (const m of jsPart.matchAll(/' ([a-z][\w -]*)'/g)) m[1].split(/\s+/).forEach((c) => c && usedClasses.add(c))

const unusedClasses = [...cssClasses].filter((c) => !usedClasses.has(c) && c.startsWith('rs-'))

console.log('函数总数:', uniqueDefs.length)
console.log('未引用的函数:', unusedFunctions.length ? unusedFunctions.join(', ') : '（无）')
console.log('未引用的变量:', unusedVars.length ? unusedVars.join(', ') : '（无）')
console.log('CSS 类总数:', cssClasses.size)
console.log('未引用的 CSS 类:', unusedClasses.length ? unusedClasses.join(', ') : '（无）')