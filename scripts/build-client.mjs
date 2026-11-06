// 客户端构建：把 src/client/*.js 按 `// @include <file>` 顺序拼成 lib/client.js。
//
// 为什么不用打包器：DSH 的浏览器模块表只提供基线模块（`react`），一个包只注册
// 一个 `window.__ModuleLoader__.load({ id, factory })`。既然最终产物必须是
// 「一个文件 + 一个工厂闭包」，拆分 source 与拼接产物就是同一件事——用一个
// 零依赖的拼接器即可，不需要 esbuild/rollup。
//
// 约定：
//   - src/client/index.js 是入口，里面用 `// @include 10-katex.js` 声明插入点；
//   - 被 include 的文件与其余代码共享同一闭包，因此**不要**写 import/export；
//   - 每条 include 只能出现一次；找不到文件或循环引用直接失败。
//
// 运行：node scripts/build-client.mjs

import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const srcDir = join(root, 'src', 'client')
const entry = join(srcDir, 'index.js')
const outFile = join(root, 'lib', 'client.js')
const INCLUDE = /^\s*\/\/ @include\s+(\S+)\s*$/

const used = new Set()

function expand(file, stack = []) {
  if (stack.includes(file)) throw new Error('循环 include: ' + stack.concat(file).join(' → '))
  const text = readFileSync(file, 'utf8')
  const out = []
  for (const line of text.split('\n')) {
    const m = INCLUDE.exec(line)
    if (!m) { out.push(line); continue }
    const name = m[1]
    if (used.has(name)) throw new Error('重复 include: ' + name)
    used.add(name)
    const target = join(srcDir, name)
    if (!existsSync(target)) throw new Error('include 目标不存在: ' + name)
    // 被 include 的文件末尾保留一个空行，避免与后续代码粘连
    out.push(expand(target, stack.concat(file)).replace(/\s+$/, ''))
    out.push('')
  }
  return out.join('\n')
}

const built = expand(entry)
writeFileSync(outFile, built, 'utf8')

const kb = Math.round(statSync(outFile).size / 1024)
console.log('[build-client] src/client → lib/client.js：' + kb + ' KB，include ' + used.size + ' 个模块')

// 守卫：产物必须仍然是一个模块注册 + 一个工厂闭包
const source = readFileSync(outFile, 'utf8')
const loads = (source.match(/__ModuleLoader__\.load\(/g) || []).length
if (loads !== 1) {
  console.error('[build-client] 产物里 __ModuleLoader__.load 出现 ' + loads + ' 次（应为 1）')
  process.exitCode = 1
}
if (!/exports\.apply\s*=/.test(source)) {
  console.error('[build-client] 产物里没有 exports.apply')
  process.exitCode = 1
}