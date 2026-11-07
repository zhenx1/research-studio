// 校验打包白名单：测试、脚本、文档、样本、缓存一律不许进包。
// 用法：node scripts/check-package.mjs
import { execFileSync } from 'node:child_process'

const raw = execFileSync('npm', ['pack', '--dry-run', '--json'], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'ignore'],
  shell: process.platform === 'win32'
})
const files = JSON.parse(raw)[0].files.map((f) => f.path)

/** 不该出现在发布包里的路径。 */
const FORBIDDEN = [
  /^(test|scripts|docs|testdata|tools)\//,
  /^docx-precise-edit\//,
  /^thesis-writing\.zip$/,
  /^node_modules\//,
  /__pycache__/,
  /\.pyc$/,
  /\.log$/,
  /\.bak$/,
  /\.png$/,
  /\.zip$/
]

const bad = files.filter((path) => FORBIDDEN.some((re) => re.test(path)))

/** 必须在包里的关键文件。 */
const REQUIRED = [
  'package.json',
  'cordis.patch.yml',
  'lib/index.js',
  'lib/client.js',
  'lib/ooxml.js',
  'lib/cards/revision.html',
  'lib/skills/thesis-writing/SKILL.md',
  'lib/skills/docx-precise-edit/SKILL.md',
  'lib/word2md/word_to_md.py'
]
const missing = REQUIRED.filter((path) => !files.includes(path))

const ok = bad.length === 0 && missing.length === 0
if (bad.length) console.error('[check-package] 不该进包：\n  ' + bad.join('\n  '))
if (missing.length) console.error('[check-package] 缺少必需文件：\n  ' + missing.join('\n  '))
if (ok) console.log('[check-package] 通过：' + files.length + ' 个文件，白名单干净，关键文件齐全')
process.exit(ok ? 0 : 1)