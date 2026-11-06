// 编码守卫：仓库里的文本文件不允许带 UTF-8 BOM。
//
// 为什么要有这条：DSH 的 Loader 用 JSON.parse 读包的 package.json，
// 带 BOM 会抛 `SyntaxError: Unexpected token`，结果是 **整个 bundle 被静默跳过**——
// 表现就是「插件重启后消失」。这一条踩过一次（见 162fd0e），因此固化进 verify。
//
// 运行：node scripts/check-encoding.mjs

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, extname, relative } from 'node:path'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SKIP_DIRS = new Set(['node_modules', '.git', 'testdata', 'vendor', '_archive', 'official'])
const EXTS = new Set(['.json', '.js', '.mjs', '.cjs', '.ts', '.md', '.yml', '.yaml', '.py', '.txt', '.html', '.css'])
const BOM = [0xef, 0xbb, 0xbf]

const offenders = []
let scanned = 0

function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue
    const full = join(dir, name)
    const info = statSync(full)
    if (info.isDirectory()) { walk(full); continue }
    if (!EXTS.has(extname(name).toLowerCase())) continue
    scanned++
    const head = readFileSync(full).subarray(0, 3)
    if (head.length === 3 && head[0] === BOM[0] && head[1] === BOM[1] && head[2] === BOM[2]) {
      offenders.push(relative(root, full))
    }
  }
}

walk(root)

if (offenders.length) {
  console.error('[encoding] 以下文件带 UTF-8 BOM，必须去掉（package.json 带 BOM 会让 Loader 跳过整个 bundle）：')
  for (const f of offenders) console.error('  ✗ ' + f)
  process.exitCode = 1
} else {
  console.log('[encoding] 通过：扫描 ' + scanned + ' 个文本文件，无 BOM')
}