// 把官方文档站镜像到本地：docs/official/<lang>/<path>.md
//
//   node scripts/fetch-docs.mjs                # 中英全量
//   node scripts/fetch-docs.mjs --lang=zh      # 只下中文
//   node scripts/fetch-docs.mjs --force        # 覆盖已有文件（默认增量跳过）
//
// 入口是站点的 llms.txt（全部页面的精确地址清单），所以站点加页面后重跑即可同步。

import { mkdir, readFile, writeFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const BASE = 'https://deepseek-harness.github.io/deepseek-harness'
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'docs', 'official')

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v = 'true'] = a.replace(/^--/, '').split('=')
    return [k, v]
  })
)
const LANGS = (args.get('lang') || 'zh,en').split(',')
const FORCE = args.get('force') === 'true'
const CONCURRENCY = Number(args.get('concurrency') || 6)

const LABEL = { zh: '简体中文', en: 'English' }

async function fetchText(url, attempt = 1) {
  try {
    const res = await fetch(url, { headers: { 'cache-control': 'no-cache' } })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    return await res.text()
  } catch (error) {
    if (attempt >= 3) throw error
    await new Promise((r) => setTimeout(r, 400 * attempt))
    return fetchText(url, attempt + 1)
  }
}

/** llms.txt → [{ lang, title, url, local }] */
function parseIndex(text) {
  const rows = []
  let lang = null
  for (const line of text.split(/\r?\n/)) {
    const head = /^##\s+(.+?)\s*$/.exec(line)
    if (head) {
      lang = Object.entries(LABEL).find(([, v]) => v === head[1])?.[0] ?? null
      continue
    }
    if (!lang) continue
    const link = /^\s*-\s*\[(.+?)\]\((.+?\.md)\)/.exec(line)
    if (!link) continue
    const filled = link[2].replace('DEEPSEEK_HARNESS_RELEASE', 'dev')
    const url = BASE + filled.replace(/^\/deepseek-harness/, '')
    const rel = filled.replace(/^\/deepseek-harness\/?/, '')
    rows.push({ lang, title: link[1], url, local: join(OUT, lang, rel.split('/').join('/')) })
  }
  return rows
}

async function exists(p) {
  try {
    const s = await stat(p)
    return s.size > 0
  } catch {
    return false
  }
}

async function main() {
  console.log('[docs] 读取索引 ' + BASE + '/llms.txt')
  const indexText = await fetchText(BASE + '/llms.txt')
  await mkdir(OUT, { recursive: true })
  await writeFile(join(OUT, 'llms.txt'), indexText, 'utf8')

  const rows = parseIndex(indexText).filter((r) => LANGS.includes(r.lang))
  if (rows.length === 0) throw new Error('索引里没解析出任何页面')

  let done = 0
  let skipped = 0
  const failed = []
  const queue = [...rows]

  async function worker() {
    for (;;) {
      const row = queue.shift()
      if (!row) return
      try {
        if (!FORCE && (await exists(row.local))) {
          skipped++
          continue
        }
        const text = await fetchText(row.url)
        await mkdir(dirname(row.local), { recursive: true })
        // 顶部加一行来源，离线阅读时知道出自哪一版
        await writeFile(row.local, '<!-- source: ' + row.url + ' -->\n\n' + text, 'utf8')
        done++
        if (done % 20 === 0) console.log(`[docs] ${done}/${rows.length}`)
      } catch (error) {
        failed.push({ url: row.url, error: String(error.message || error) })
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker))

  console.log(`[docs] 完成：新增 ${done}，跳过 ${skipped}，失败 ${failed.length}`)
  if (failed.length) {
    for (const f of failed.slice(0, 10)) console.log('  ✗ ' + f.url + ' — ' + f.error)
    process.exitCode = 1
  }
  console.log('[docs] 落地目录：' + OUT)
}

main().catch((error) => {
  console.error('[docs] 失败：', error)
  process.exitCode = 1
})