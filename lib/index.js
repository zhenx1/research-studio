/**
 * Research Studio 的 Host 半部：只做一件事 —— 提供一个受工作区约束的
 * 读写 HTTP 路由，让浏览器端的 Studio 能保存 Markdown。
 *
 * DSH 原生的 `workspaceFiles` Remote 只读，所以写入必须由插件自己提供：
 *
 *   GET  /research-studio/ping
 *   POST /research-studio/read   {sessionId, cwd?, path}
 *   POST /research-studio/write  {sessionId, cwd?, path, content, expectedMtimeMs?}
 *
 * 路径一律按「工作区相对路径」传递，Host 侧用会话的 cwd 解析并做包含性校验，
 * 越界（..、绝对路径、盘符外）直接拒绝。写入带 expectedMtimeMs 乐观并发。
 */

import { promises as fsp } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { officeToHtml } from './ooxml.js'

const PREFIX = '/research-studio'
const HERE = dirname(fileURLToPath(import.meta.url))

/** 环境变量覆盖上限（MB）；留空即用默认值。改完重启 Harness 生效。 */
function mb(name, fallbackMb) {
  const raw = Number(process.env[name])
  return (Number.isFinite(raw) && raw > 0 ? raw : fallbackMb) * 1024 * 1024
}

const LIMITS = {
  edit: mb('RS_MAX_EDIT_MB', 12),      // 整篇编辑/同步上限
  preview: mb('RS_MAX_PREVIEW_MB', 12), // 只读预览上限
  body: mb('RS_MAX_BODY_MB', 20),      // 保存请求体上限
  read: mb('RS_MAX_READ_MB', 24),      // 单次读取天花板
  office: mb('RS_MAX_OFFICE_MB', 48)   // Office 文件上限
}

const MAX_BODY = LIMITS.body
const MAX_FILE = LIMITS.edit
const MAX_OFFICE = LIMITS.office
const MAX_READ_BYTES = LIMITS.read

/**
 * 把随插件附带的 skill 同步到 ~/.dsh/skills/，让它成为插件的「内置技能」。
 * 用内容指纹判断是否需要重写，避免每次启动都覆盖用户可能的本地修改。
 */
const SKILL_NAME = 'docx-precise-edit'

async function syncBundledSkill() {
  try {
    const src = join(HERE, 'skills', SKILL_NAME)
    const home = process.env.USERPROFILE || process.env.HOME || ''
    if (!home) return null
    const dst = join(home, '.dsh', 'skills', SKILL_NAME)
    const marker = join(dst, '.bundle-version')

    const files = []
    const walk = async (dir) => {
      for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) await walk(full)
        else files.push([full, relative(src, full).split(sep).join('/')])
      }
    }
    await walk(src)

    const hash = createHash('sha256')
    for (const [full, rel] of files.sort((a, b) => a[1].localeCompare(b[1]))) {
      hash.update(rel + '\u0000' + (await fsp.readFile(full)) + '\u0000')
    }
    const version = hash.digest('hex').slice(0, 16)

    let current = ''
    try {
      current = (await fsp.readFile(marker, 'utf8')).trim()
    } catch {
      current = ''
    }
    if (current === version) return dst

    for (const [full, rel] of files) {
      const target = join(dst, rel.split('/').join(sep))
      await fsp.mkdir(dirname(target), { recursive: true })
      await fsp.copyFile(full, target)
    }
    await fsp.writeFile(marker, version + '\n', 'utf8')
    return dst
  } catch (error) {
    console.warn('[research-studio] bundled skill sync failed:', error)
    return null
  }
}
/** officecli 是否可用（只探一次）。可用就用它的整页渲染，保真度远高于自研抽取。 */
let officecliReady
function officecliAvailable() {
  if (officecliReady === undefined) {
    officecliReady = new Promise((done) => {
      execFile(process.env.OFFICECLI_BIN || 'officecli', ['--version'], { timeout: 8000, windowsHide: true }, (error) => {
        done(!error)
      })
    })
  }
  return officecliReady
}

/** officecli 渲染结果的缓存：同一文件同一版本只渲染一次（首次约 3.6s，之后 <1s）。 */
const officeViewCache = new Map()
function cacheSet(key, html) {
  officeViewCache.set(key, html)
  if (officeViewCache.size > 3) officeViewCache.delete(officeViewCache.keys().next().value)
}

/** 用 officecli 把 Office 文件渲染成自包含 HTML。 */
function renderWithOfficecli(abs, key) {
  return new Promise((done) => {
    execFile(
      process.env.OFFICECLI_BIN || 'officecli',
      ['view', abs, 'html'],
      { timeout: 120000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, encoding: 'utf8' },
      (error, stdout) => {
        if (error || !stdout) { done(null); return }
        cacheSet(key, stdout)
        done(stdout)
      }
    )
  })
}

/** Only the web server is mandatory; the rest are read lazily. */
export const inject = ['webServer']

/**
 * Resolve the workspace root for one session.
 * Prefers the Host's own working-directory owner; falls back to the client's
 * reported cwd (our own client code) so the route still works on hosts that do
 * not expose it.
 */
function resolveRoot(ctx, sessionId, provided) {
  try {
    const agents = ctx.get('agents')
    const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
    const session = agent && (agent.session || agent)
    const wd = ctx.get('workingDirectory')
    if (session && wd && typeof wd.get === 'function') {
      const cwd = wd.get(session)
      if (typeof cwd === 'string' && cwd.length) return resolve(cwd)
    }
  } catch {
    /* fall through */
  }
  // 客户端上报的 cwd 是**不可信输入**：任何人构造一个不存在的 sessionId +
  // 绝对路径 cwd 就能把路由的根换到 C:/Windows。默认拒绝；只有显式打开
  // RS_TRUST_CLIENT_CWD=1（给拿不到 workingDirectory 服务的宿主用）才采信。
  if (process.env.RS_TRUST_CLIENT_CWD === '1' && typeof provided === 'string' && provided.length && isAbsolute(provided)) {
    console.warn('[research-studio] trusting client-provided cwd: ' + provided)
    return resolve(provided)
  }
  return undefined
}

/** Absolute path for a workspace-relative path, or undefined when it escapes. */
function inside(root, relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0) return undefined
  if (isAbsolute(relPath)) return undefined
  const abs = resolve(root, relPath)
  const rel = relative(root, abs)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..')) return undefined
  return abs
}

/** 预览用的 MIME：浏览器能直接显示的类型要给对，否则 iframe 会变成下载。 */
function mimeOf(file) {
  const lower = file.toLowerCase()
  const images = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.ico': 'image/x-icon',
    '.avif': 'image/avif',
    '.svg': 'image/svg+xml'
  }
  for (const [ext, mime] of Object.entries(images)) if (lower.endsWith(ext)) return mime
  if (lower.endsWith('.pdf')) return 'application/pdf'
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html; charset=utf-8'
  const textExts = ['.txt', '.md', '.markdown', '.json', '.jsonl', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
    '.css', '.scss', '.csv', '.tsv', '.log', '.py', '.sh', '.ps1', '.yml', '.yaml', '.xml', '.ini', '.toml', '.rs', '.go', '.java', '.c', '.h', '.cpp']
  for (const ext of textExts) if (lower.endsWith(ext)) return 'text/plain; charset=utf-8'
  return 'application/octet-stream'
}

/** 内容指纹：版本判定一律用它，不用 mtime。 */
function hashText(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex')
}

function json(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  })
  res.end(body)
}

function ok(res, value) {
  json(res, 200, { ok: true, value })
}

function fail(res, status, code, message) {
  json(res, status, { ok: false, error: { code, message } })
}

function readBody(req) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        const tooLarge = new Error('request body too large')
        tooLarge.code = 'too-large'
        rejectPromise(tooLarge)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')))
    req.on('error', rejectPromise)
  })
}

/**
 * Host/Origin 与浏览器会话校验。
 *
 * 官方口径：Web 服务器载体本身不拥有认证或 Origin 策略，认证属于 Connection。
 * 自建路由必须自己问一次 `connection.requestRejection(headers)`，任何文件系统
 * 调用之前拒绝。服务缺席时（例如无 Connection 的部署）退化为「不额外校验」，
 * 与改造前行为一致，不把插件整体拖挂。
 * @returns {number} 需要拒绝时返回 HTTP 状态码，放行返回 0。
 */
function rejectionOf(ctx, req) {
  try {
    const connection = ctx.get('connection')
    if (!connection || typeof connection.requestRejection !== 'function') return 0
    const rejection = connection.requestRejection(req.headers)
    return typeof rejection === 'number' ? rejection : 0
  } catch {
    return 0
  }
}

async function handle(ctx, req, res) {
  const url = new URL(req.url || '/', 'http://localhost')
  const route = url.pathname.slice(PREFIX.length).replace(/^\/+/, '')

  const denied = rejectionOf(ctx, req)
  if (denied) {
    res.writeHead(denied, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    res.end('rejected by connection policy')
    return
  }

  try {
    if (route === 'ping' && req.method === 'GET') {
      // 工具链的绝对路径：客户端拼指令时用，避免换工作区后相对路径失效
      const pingRoot = await resolveRoot(ctx, url.searchParams.get('sessionId'), url.searchParams.get('cwd'))
      const auditRel = 'docx-precise-edit/scripts/docx_audit.py'
      let auditPath = ''
      if (pingRoot) {
        try {
          await fsp.access(join(pingRoot, auditRel.split('/').join(sep)))
          auditPath = join(pingRoot, auditRel.split('/').join(sep))
        } catch {
          auditPath = ''
        }
      }
      ok(res, {
        ready: true,
        version: 1,
        paths: {
          word2md: join(process.env.RS_WORD2MD_DIR || join(HERE, 'word2md'), 'word_to_md.py'),
          docxAudit: auditPath,
          skill: join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'skills', SKILL_NAME)
        },
        limits: {
          editBytes: LIMITS.edit,
          previewBytes: LIMITS.preview,
          bodyBytes: LIMITS.body,
          readBytes: LIMITS.read,
          officeBytes: LIMITS.office
        }
      })
      return
    }
    // 图片等相对资源：GET /research-studio/asset?sessionId=..&path=<工作区相对路径>
    if (route === 'asset' && req.method === 'GET') {
      const root = resolveRoot(ctx, url.searchParams.get('sessionId'), url.searchParams.get('cwd'))
      const abs = root ? inside(root, url.searchParams.get('path')) : undefined
      if (!abs) {
        fail(res, 403, 'outside-workspace', 'path is outside the workspace root')
        return
      }
      // 上限：不允许把任意大文件整个读进堆。
      const size = (await fsp.stat(abs)).size
      if (size > MAX_READ_BYTES) {
        fail(res, 413, 'too-large', 'asset exceeds the read limit')
        return
      }
      const bytes = await fsp.readFile(abs)
      res.writeHead(200, {
        'content-type': mimeOf(abs),
        'cache-control': 'no-store',
        // SVG/HTML 直接在同源打开就会执行脚本（同源可调 /write）：降级为不透明源。
        'content-security-policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
        'x-content-type-options': 'nosniff'
      })
      res.end(bytes)
      return
    }
    // officecli 整页渲染：作为 iframe 文档返回，样式与脚本被 iframe 隔离，不污染面板
    if (route === 'office-view' && req.method === 'GET') {
      const url = new URL(req.url || '/', 'http://localhost')
      const relPath = String(url.searchParams.get('path') || '')
      const sessionId = String(url.searchParams.get('sessionId') || '')
      const providedCwd = url.searchParams.get('cwd') || undefined
      const root = await resolveRoot(ctx, sessionId, providedCwd)
      if (!root) {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('no workspace root for this session')
        return
      }
      const abs = inside(root, relPath)
      if (!abs) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('path escapes the workspace')
        return
      }
      if (!(await officecliAvailable())) {
        res.writeHead(501, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('officecli not available')
        return
      }
      let key = ''
      try {
        const stat = await fsp.stat(abs)
        key = abs + '|' + stat.mtimeMs + '|' + stat.size
      } catch {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('file not found')
        return
      }
      let html = officeViewCache.get(key)
      if (!html) html = await renderWithOfficecli(abs, key)
      if (!html) {
        res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('officecli render failed')
        return
      }
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      })
      res.end(html)
      return
    }

    if (req.method !== 'POST') {
      fail(res, 405, 'method', 'POST only')
      return
    }
    const raw = await readBody(req)
    let payload
    try {
      payload = JSON.parse(raw)
    } catch {
      fail(res, 400, 'bad-json', 'body must be JSON')
      return
    }
    const sessionId = payload && payload.sessionId
    const relPath = payload && payload.path
    const root = resolveRoot(ctx, sessionId, payload && payload.cwd)
    if (!root) {
      fail(res, 400, 'no-root', 'workspace root unavailable for this session')
      return
    }
    // 根目录本身用空串 / '.' 表示。
    const isRoot = relPath === undefined || relPath === null || relPath === '' || relPath === '.'
    const abs = isRoot ? root : inside(root, relPath)
    if (!abs) {
      fail(res, 403, 'outside-workspace', 'path is outside the workspace root')
      return
    }

    if (route === 'list') {
      const dir = await fsp.readdir(abs, { withFileTypes: true })
      ok(res, {
        path: relPath,
        entries: dir.map((entry) => ({
          name: entry.name,
          type: entry.isDirectory() ? 'directory' : 'file'
        }))
      })
      return
    }

    if (route === 'read') {
      const stat = await fsp.stat(abs)
      if (!stat.isFile()) {
        fail(res, 400, 'not-a-file', 'not a regular file')
        return
      }
      // maxBytes 让客户端可以主动要求"截断读"（大文件只读预览），
      // 不传则沿用 MAX_FILE；超限时返回前 N 字节并标记 truncated，不再直接 413。
      const wanted = Number(payload && payload.maxBytes)
      const cap = Number.isFinite(wanted) && wanted > 0
        ? Math.min(Math.max(wanted, 1024), MAX_READ_BYTES)
        : MAX_FILE
      if (stat.size > cap) {
        const handle = await fsp.open(abs, 'r')
        try {
          const buffer = Buffer.alloc(cap)
          const { bytesRead } = await handle.read(buffer, 0, cap, 0)
          const text = buffer.subarray(0, bytesRead).toString('utf8')
          ok(res, {
            text,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            hash: hashText(text),
            truncated: true,
            limit: cap
          })
          return
        } finally {
          await handle.close()
        }
      }
      const text = await fsp.readFile(abs, 'utf8')
      ok(res, { text, mtimeMs: stat.mtimeMs, size: stat.size, hash: hashText(text), truncated: false })
      return
    }

    // Word → Markdown：调用随插件附带的转换器（word_to_md.py），产物落在 .docx 同级的 <名>_md/
    if (route === 'word2md') {
      if (!/\.docx$/i.test(abs)) {
        fail(res, 400, 'not-docx', 'only .docx can be converted')
        return
      }
      const stat = await fsp.stat(abs)
      if (!stat.isFile()) {
        fail(res, 400, 'not-a-file', 'not a regular file')
        return
      }
      if (stat.size > MAX_OFFICE) {
        fail(res, 413, 'too-large', 'docx exceeds the office limit')
        return
      }
      const toolDir = process.env.RS_WORD2MD_DIR || join(HERE, 'word2md')
      const script = join(toolDir, 'word_to_md.py')
      try {
        await fsp.access(script)
      } catch {
        fail(res, 501, 'no-converter', 'word_to_md.py not found at ' + script)
        return
      }
      const python = process.env.RS_PYTHON || 'python'
      const outRoot = dirname(abs)
      const started = Date.now()
      const run = await new Promise((done) => {
        execFile(
          python,
          ['-X', 'utf8', script, '-i', abs, '-o', outRoot],
          { cwd: toolDir, timeout: 300000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, encoding: 'utf8' },
          (error, stdout, stderr) => done({ error, stdout: stdout || '', stderr: stderr || '' })
        )
      })
      const stem = abs.slice(abs.lastIndexOf(sep) + 1).replace(/\.docx$/i, '')
      const outDir = join(outRoot, stem + '_md')   // 附件目录（图片、报告）
      const mdPath = join(outRoot, stem + '.md')   // md 与 docx 同级
      let produced = false
      try {
        await fsp.access(mdPath)
        produced = true
      } catch {
        produced = false
      }
      if (!produced) {
        fail(res, 502, 'convert-failed', (run.stderr || run.stdout || String(run.error || '')).slice(-800))
        return
      }
      ok(res, {
        markdownPath: relative(await resolveRoot(ctx, payload.sessionId, payload.cwd), mdPath).split(sep).join('/'),
        outputDir: relative(await resolveRoot(ctx, payload.sessionId, payload.cwd), outDir).split(sep).join('/'),
        ms: Date.now() - started,
        tail: run.stdout.split('\n').filter((line) => line.trim()).slice(-6)
      })
      return
    }
    // Office 预览：docx / xlsx / pptx 在 Host 侧解包转成简单 HTML（不引第三方库）
    if (route === 'office') {
      const stat = await fsp.stat(abs)
      if (!stat.isFile()) {
        fail(res, 400, 'not-a-file', 'not a regular file')
        return
      }
      if (stat.size > MAX_OFFICE) {
        fail(res, 413, 'too-large', 'office file exceeds 48 MB')
        return
      }
      const buffer = await fsp.readFile(abs)
      const converted = officeToHtml(buffer, abs)
      if (!converted.ok) {
        fail(res, 415, 'unsupported', converted.reason || 'unsupported office format')
        return
      }
      // officecli 可用时，同时给出整页渲染的 iframe 地址；否则客户端用内联 HTML 兜底
      const viewer = (await officecliAvailable())
        ? PREFIX + '/office-view?sessionId=' + encodeURIComponent(payload.sessionId || '')
          + '&cwd=' + encodeURIComponent(payload.cwd || '')
          + '&path=' + encodeURIComponent(relPath)
        : ''
      ok(res, { html: converted.html, paragraphs: converted.paragraphs || 0, size: stat.size, viewer: viewer })
      return
    }

    if (route === 'write') {
      const content = payload && payload.content
      if (typeof content !== 'string') {
        fail(res, 400, 'bad-content', 'content must be a string')
        return
      }
      let before
      let current
      try {
        before = await fsp.stat(abs)
        current = await fsp.readFile(abs, 'utf8')
      } catch {
        before = undefined
        current = undefined
      }
      // 版本判定用内容哈希：mtime 分辨率可能是 1 秒，同一毫秒多次写入分不清。
      const currentHash = typeof current === 'string' ? hashText(current) : null
      const baseHash = payload && payload.baseHash
      if (typeof baseHash === 'string' && currentHash !== null && baseHash !== currentHash) {
        json(res, 409, {
          ok: false,
          error: { code: 'conflict', message: 'file changed on disk since it was loaded' },
          hash: currentHash,
          text: current
        })
        return
      }
      // 写前留一份上一版；任何一次保存都可以回退。
      if (before) {
        try {
          await fsp.copyFile(abs, abs + '.bak')
        } catch {
          /* 备份失败不阻断保存 */
        }
      }
      // 原子写：先写临时文件再改名，避免外部读取到半截内容。
      const tmp = abs + '.tmp-' + process.pid + '-' + Date.now()
      await fsp.writeFile(tmp, content, 'utf8')
      try {
        await fsp.rename(tmp, abs)
      } catch (renameError) {
        await fsp.rm(tmp, { force: true }).catch(() => {})
        throw renameError
      }
      const after = await fsp.stat(abs)
      ok(res, { hash: hashText(content), mtimeMs: after.mtimeMs, size: after.size })
      return
    }

    fail(res, 404, 'not-found', 'unknown research-studio route: ' + route)
  } catch (error) {
    fail(res, 500, 'internal', error instanceof Error ? error.message : String(error))
  }
}

/**
 * Host plugin body.
 * @param ctx - Host context carrying the web server.
 */
export function apply(ctx) {
  const server = ctx.webServer
  if (!server || typeof server.register !== 'function') {
    console.warn('[research-studio] webServer unavailable; file routes not registered')
    return
  }
  ctx.effect(
    () => server.register({ kind: 'prefix', path: PREFIX, handler: (req, res) => handle(ctx, req, res) }),
    'dsh-research-studio: /research-studio routes'
  )
  // 随插件附带的 docx-precise-edit 技能装进 ~/.dsh/skills/，成为内置技能
  ctx.effect(() => {
    void syncBundledSkill().then((dir) => {
      if (dir) console.log('[research-studio] bundled skill ready at ' + dir)
    })
    return () => {}
  }, 'dsh-research-studio: bundled skill')
  console.log('[research-studio] host routes ready at ' + PREFIX)
}