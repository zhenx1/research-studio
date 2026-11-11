// Host 半部的本地单测：/research-studio 的八条 exact 路由 + vendor 静态资源、读写、边界拒绝与并发冲突。
// 运行：node test/host.mjs
import {
  copyFileSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, symlinkSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const { apply } = await import('../lib/index.js')
const { sanitizeHtml } = await import('../lib/ooxml.js')

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')

const assert = (cond, message) => {
  if (!cond) throw new Error('FAIL: ' + message)
  console.log('  ok  ' + message)
}

// 临时工作区
const root = realpathSync(mkdtempSync(join(tmpdir(), 'rs-')))
mkdirSync(join(root, 'manuscript'), { recursive: true })
writeFileSync(join(root, 'manuscript', 'a.md'), '# 原始\n', 'utf8')
writeFileSync(join(root, 'secret.txt'), 'outside', 'utf8')

const routes = []
const registeredSkills = []
const registeredSections = []
const ctx = {
  webServer: { register: (r) => { routes.push(r); return () => {} } },
  effect: (fn) => { fn() },
  get: (name) => (name === 'agents'
    ? { get: (id) => (id === 's1' ? { session: { id: 's1' } } : undefined) }
    : name === 'workingDirectory'
      ? { get: () => root }
      : name === 'skills'
        ? { register: (skill) => { registeredSkills.push(skill); return () => {} } }
        : name === 'systemPrompt'
          ? { section: (section) => { registeredSections.push(section); return () => {} } }
          : undefined)
}
apply(ctx)

// ── R11-1：八条 exact 路由 + 一条 vendor 前缀路由 ──────────────────────
const exactRoutes = routes.filter((r) => r.kind === 'exact')
const vendorRoutes = routes.filter((r) => r.kind === 'prefix')
assert(routes.length === 10, '注册了十条路由（八条业务 exact + card exact + vendor 前缀）')
assert(exactRoutes.length === 9, '其中九条是 kind: exact（八条业务 + card）')
assert(vendorRoutes.length === 1 && vendorRoutes[0].path === '/research-studio/vendor', '唯一的前缀路由是 /research-studio/vendor')
const EXPECTED_PATHS = [
  '/research-studio/ping',
  '/research-studio/asset',
  '/research-studio/office-view',
  '/research-studio/list',
  '/research-studio/read',
  '/research-studio/word2md',
  '/research-studio/office',
  '/research-studio/write'
]
const paths = exactRoutes.map((r) => r.path)
assert(EXPECTED_PATHS.every((p) => paths.includes(p)), '八条 exact 对外 URL 与拆分前完全一致')
assert(new Set(paths).size === paths.length, '路径互不重复（重复注册会让载体抛错）')
assert(routes.every((r) => typeof r.handler === 'function'), '每条路由都带 handler')

// 极简载体：先查 exact 表，再取最长前缀，最后落到回退（与官方匹配顺序一致）。
function dispatch(pathname, table = routes) {
  const path = new URL(pathname, 'http://localhost').pathname
  for (const r of table) if (r.kind === 'exact' && r.path === path) return r
  let best = null
  for (const r of table) {
    if (r.kind !== 'prefix') continue
    if (path === r.path || path.startsWith(r.path + '/')) {
      if (!best || r.path.length > best.path.length) best = r
    }
  }
  return best
}

// 极简 req/res 桩
function invoke(method, pathname, body, table = routes) {
  const matched = dispatch(pathname, table)
  if (!matched) {
    // 本插件没有认领这条路径：由载体的回退应答（这里用一个可识别的标记模拟）。
    return Promise.resolve({ status: 404, headers: { 'x-served-by': 'fallback' }, body: '' })
  }
  return new Promise((resolvePromise) => {
    const payload = body === undefined ? '' : JSON.stringify(body)
    const req = {
      method,
      url: pathname,
      on(event, cb) {
        if (event === 'data' && payload) cb(Buffer.from(payload))
        if (event === 'end') cb()
        return req
      },
      destroy() {}
    }
    const chunks = []
    const res = {
      statusCode: 0,
      headers: null,
      writeHead(code, headers) { this.statusCode = code; this.headers = headers },
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
        const text = Buffer.concat(chunks).toString('utf8')
        let parsed
        try { parsed = JSON.parse(text) } catch { parsed = text }
        resolvePromise({ status: this.statusCode, headers: this.headers, body: parsed })
      }
    }
    void matched.handler(req, res)
  })
}

const ping = await invoke('GET', '/research-studio/ping')
assert(ping.status === 200 && ping.body.value.ready === true, 'ping 就绪')

// 技能注册：两个随包技能都必须是 runtime skill（不是拷到 ~/.dsh/skills）
assert(registeredSkills.length === 2, '注册了两个随包技能')
const byName = Object.fromEntries(registeredSkills.map((s) => [s.name, s]))
const skill = byName['docx-precise-edit']
assert(!!skill, '技能 docx-precise-edit')
assert(typeof skill.description === 'string' && skill.description.length > 50, 'docx 描述来自 SKILL.md frontmatter')
assert(typeof skill.content === 'string' && skill.content.length > 1000, 'docx 正文已加载')
assert(skill.resourceBase && skill.resourceBase.kind === 'directory' && /skills[\\/]docx-precise-edit$/.test(skill.resourceBase.path), 'docx resourceBase 指向包内技能目录')
assert(skill.invocation && skill.invocation.modelInvocable === true, 'docx 模型可调用')

const thesis = byName['thesis-writing']
assert(!!thesis, '技能 thesis-writing')
assert(/来源/.test(thesis.description) && /润色|改稿/.test(thesis.description), 'thesis 描述同时覆盖引用改稿与正文写作')
assert(typeof thesis.content === 'string' && thesis.content.length > 4000, 'thesis 正文已加载（含并入的引用修订协议）')
assert(/06-quote-revision/.test(thesis.content), 'thesis 正文指向合并进来的引用修订细则')
assert(/skills[\\/]thesis-writing$/.test(thesis.resourceBase.path), 'thesis resourceBase 指向包内技能目录')

// 系统提示词段落：两个技能各有一条"先加载"的硬约束
const policy = registeredSections.find((s) => s.name === 'research-studio/docx-editing')
assert(!!policy, '注册了 docx 提示词段落')
assert(/docx-precise-edit/.test(policy.text), 'docx 提示词点名了技能')
assert(/skill/.test(policy.text) && /先调用/.test(policy.text), 'docx 提示词要求先加载技能')
assert(typeof policy.order === 'number' && Number.isFinite(policy.order), 'docx 段落 order 有限数值')

const thesisPolicy = registeredSections.find((s) => s.name === 'research-studio/thesis-writing')
assert(!!thesisPolicy, '注册了 thesis-writing 提示词段落')
assert(/thesis-writing/.test(thesisPolicy.text), 'thesis 提示词点名了技能')
assert(/来源/.test(thesisPolicy.text) && /润色|章节小结/.test(thesisPolicy.text), 'thesis 提示词覆盖引用改稿与正文写作两类触发')
// 这条是用户反馈"太积极、直接改不给方案"后的硬约束，必须出现在提示词里
assert(/先给方案/.test(thesisPolicy.text) && /等确认|没确认就不要改文件/.test(thesisPolicy.text), 'thesis 提示词要求先给方案再落盘')
assert(/第一拍/.test(thesisPolicy.text) && /第二拍/.test(thesisPolicy.text), 'thesis 提示词写明两拍节奏')
assert(/优先于/.test(thesisPolicy.text) && /先做再说|少问多做/.test(thesisPolicy.text), 'thesis 提示词声明该规则优先于"少问多做"')
assert(typeof thesisPolicy.order === 'number' && Number.isFinite(thesisPolicy.order), 'thesis 段落 order 有限数值')

// ── R11-1：未命中的路径不由本插件应答，方法不匹配给 405 ─────────────────
assert(dispatch('/research-studio/nope') === null, '未注册路径在精确表里没有对应项')
assert(dispatch('/research-studio') === null, '前缀本身也不再被认领（没有 prefix 路由）')
const nope = await invoke('GET', '/research-studio/nope')
assert(nope.status === 404 && nope.headers['x-served-by'] === 'fallback', '未注册路径落到载体回退，不是本插件答的 404')
assert(!/not-found.*unknown research-studio route/s.test(readFileSync(join(REPO, 'lib', 'index.js'), 'utf8')), '路由兜底的 not-found 分支已删除')

const wrongRead = await invoke('GET', '/research-studio/read')
assert(wrongRead.status === 405, 'GET /read → 405')
assert(wrongRead.headers && wrongRead.headers.allow === 'POST', '405 带 allow: POST')
const wrongPing = await invoke('POST', '/research-studio/ping', {})
assert(wrongPing.status === 405 && wrongPing.headers.allow === 'GET', 'POST /ping → 405 且 allow: GET')

// ── 读写主流程 ─────────────────────────────────────────────────────────
const read = await invoke('POST', '/research-studio/read', { sessionId: 's1', path: 'manuscript/a.md' })
assert(read.status === 200 && read.body.value.text === '# 原始\n', '读取正文')
const hash = read.body.value.hash
assert(typeof hash === 'string' && hash.length === 64, '读回内容哈希（sha256）')
const { createHash } = await import('node:crypto')
assert(hash === createHash('sha256').update('# 原始\n', 'utf8').digest('hex'), '哈希与内容一致')

const write = await invoke('POST', '/research-studio/write', {
  sessionId: 's1', path: 'manuscript/a.md', content: '# 改过\n', baseHash: hash
})
assert(write.status === 200, '写入成功')
assert(write.body.value.hash === createHash('sha256').update('# 改过\n', 'utf8').digest('hex'), '写回新哈希')
assert(readFileSync(join(root, 'manuscript', 'a.md'), 'utf8') === '# 改过\n', '文件真的落盘了')
assert(readFileSync(join(root, 'manuscript', 'a.md.bak'), 'utf8') === '# 原始\n', '写前留了上一版备份')

const stale = await invoke('POST', '/research-studio/write', {
  sessionId: 's1', path: 'manuscript/a.md', content: '覆盖', baseHash: hash
})
assert(stale.status === 409 && stale.body.error.code === 'conflict', '哈希过期 → 409 冲突')
assert(typeof stale.body.text === 'string' && stale.body.text === '# 改过\n', '冲突响应带回磁盘内容')
assert(readFileSync(join(root, 'manuscript', 'a.md'), 'utf8') === '# 改过\n', '冲突时没有覆盖')

const fresh = await invoke('POST', '/research-studio/read', { sessionId: 's1', path: 'manuscript/a.md' })
const retry = await invoke('POST', '/research-studio/write', {
  sessionId: 's1', path: 'manuscript/a.md', content: '# 再改\n', baseHash: fresh.body.value.hash
})
assert(retry.status === 200, '以新哈希为基可以写入（客户端自动重试用例）')
assert(readFileSync(join(root, 'manuscript', 'a.md'), 'utf8') === '# 再改\n', '重试后内容正确')

const escape1 = await invoke('POST', '/research-studio/read', { sessionId: 's1', path: '../outside.md' })
assert(escape1.status === 403, '../ 越界被拒绝')
assert(!JSON.stringify(escape1.body).includes(root), '越界拒绝不回显工作区绝对路径（S6）')
const escape2 = await invoke('POST', '/research-studio/read', { sessionId: 's1', path: join(root, 'secret.txt') })
assert(escape2.status === 403, '绝对路径被拒绝')

const missing = await invoke('POST', '/research-studio/read', { sessionId: 's1', path: 'nope.md' })
assert(missing.status === 500, '不存在的文件报错而不是崩')
assert(!JSON.stringify(missing.body).includes(root), '内部错误也不回显工作区绝对路径（S6）')

const noRoot = await invoke('POST', '/research-studio/read', { sessionId: 'unknown', path: 'a.md' })
assert(noRoot.status === 400 && noRoot.body.error.code === 'no-root', '无根目录的会话被拒绝')

// 回归 S1：客户端上报的 cwd 是不可信输入。曾经伪造一个不存在的 sessionId +
// 绝对路径 cwd，就能把路由的根换到任意目录（读 / 写都通）。
const forged = await invoke('POST', '/research-studio/read', {
  sessionId: 'no-such-session', cwd: realpathSync(process.cwd()), path: 'package.json'
})
assert(forged.status === 400 && forged.body.error.code === 'no-root', '伪造 sessionId + 绝对 cwd 不被采信')

// 回归 S4：/asset 必须带 CSP sandbox，否则工作区里的 SVG/HTML 在同源直接打开
// 就能执行脚本，反过来调用 /write 改任意文件。
writeFileSync(join(root, 'shape.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8')
const asset = await invoke('GET', '/research-studio/asset?sessionId=s1&path=shape.svg')
assert(asset.status === 200, '/asset 能取工作区资源')
assert(/sandbox/.test((asset.headers && asset.headers['content-security-policy']) || ''), '/asset 带 CSP sandbox')
assert((asset.headers && asset.headers['x-content-type-options']) === 'nosniff', '/asset 带 nosniff')

// ── R11-3：写目标校验 ──────────────────────────────────────────────────
const writeDir = await invoke('POST', '/research-studio/write', { sessionId: 's1', path: 'manuscript', content: 'x' })
assert(writeDir.status === 400 || writeDir.status === 403, '/write 写目录被拒绝（400/403）')
assert(writeDir.body && writeDir.body.error && writeDir.body.error.code === 'not-a-file', '写目录的机器码是 not-a-file')

const writeRoot = await invoke('POST', '/research-studio/write', { sessionId: 's1', path: '', content: 'x' })
assert(writeRoot.status === 400 || writeRoot.status === 403, '/write 写工作区根被拒绝')

const writeBak = await invoke('POST', '/research-studio/write', {
  sessionId: 's1', path: 'manuscript/a.md.bak', content: 'x'
})
assert(writeBak.status === 403 && writeBak.body.error.code === 'reserved-path', '不许把 .bak 当写目标')

const writeTmp = await invoke('POST', '/research-studio/write', {
  sessionId: 's1', path: 'manuscript/a.md.tmp-1', content: 'x'
})
assert(writeTmp.status === 403 && writeTmp.body.error.code === 'reserved-path', '不许把 .tmp- 当写目标')

if (process.platform === 'win32') {
  // NTFS 备用数据流是同一份内容的别名：换写法不能绕过写闸。
  const ads = await invoke('POST', '/research-studio/write', {
    sessionId: 's1', path: 'manuscript/a.md::$DATA', content: '# pwn\n'
  })
  assert(ads.status === 403, 'Windows 的 a.md::$DATA 别名被拒绝')
  assert(readFileSync(join(root, 'manuscript', 'a.md'), 'utf8') === '# 再改\n', '内容没有被 ADS 改写')
} else {
  console.log('  SKIP ADS 用例（仅 Windows）')
}

// ── R11-2：symlink 越界（Windows 用 junction，做不到就 SKIP） ───────────
const outside = realpathSync(mkdtempSync(join(tmpdir(), 'rs-out-')))
writeFileSync(join(outside, 'leak.md'), '# leak\n', 'utf8')

let dirLink = true
try {
  symlinkSync(outside, join(root, 'link'), 'junction')
} catch {
  dirLink = false
}
if (dirLink) {
  const viaLink = await invoke('POST', '/research-studio/read', { sessionId: 's1', path: 'link/leak.md' })
  assert(viaLink.status === 403 && viaLink.body.error.code === 'symlink', 'symlink 目录越界 → 403 symlink')
  assert(!JSON.stringify(viaLink.body).includes(outside), 'symlink 拒绝不回显目标绝对路径（S6）')
  const assetViaLink = await invoke('GET', '/research-studio/asset?sessionId=s1&path=' + encodeURIComponent('link/leak.md'))
  assert(assetViaLink.status === 403, '/asset 走同一道边界，链接同样被拒')
} else {
  console.log('  SKIP symlink 目录越界用例（本机不允许创建 junction）')
}

let fileLink = true
try {
  symlinkSync(join(outside, 'leak.md'), join(root, 'ghost.md'), 'file')
} catch {
  fileLink = false
}
if (fileLink) {
  const ghostRead = await invoke('POST', '/research-studio/read', { sessionId: 's1', path: 'ghost.md' })
  assert(ghostRead.status === 403 && ghostRead.body.error.code === 'symlink', '文件本身是 symlink → 403')
  const ghostWrite = await invoke('POST', '/research-studio/write', {
    sessionId: 's1', path: 'ghost.md', content: '# overwrite\n'
  })
  assert(ghostWrite.status === 403 && ghostWrite.body.error.code === 'symlink', '/write 拒绝经由 symlink 落盘')
  assert(readFileSync(join(outside, 'leak.md'), 'utf8') === '# leak\n', '链接目标没有被改写')
} else {
  console.log('  SKIP symlink 文件用例（本机不允许创建文件符号链接）')
}

// ── R11-3：同一路径并发写，只有一个成功 ─────────────────────────────────
writeFileSync(join(root, 'manuscript', 'race.md'), '# v1\n', 'utf8')
const raceRead = await invoke('POST', '/research-studio/read', { sessionId: 's1', path: 'manuscript/race.md' })
const raceBase = raceRead.body.value.hash
const [raceA, raceB] = await Promise.all([
  invoke('POST', '/research-studio/write', {
    sessionId: 's1', path: 'manuscript/race.md', content: '# v2\n', baseHash: raceBase
  }),
  invoke('POST', '/research-studio/write', {
    sessionId: 's1', path: 'manuscript/race.md', content: '# v3\n', baseHash: raceBase
  })
])
const raceCodes = [raceA.status, raceB.status].sort()
assert(raceCodes[0] === 200 && raceCodes[1] === 409, '并发两次写同一文件：一个 200、一个 409')
assert(/(# v2\n|# v3\n)/.test(readFileSync(join(root, 'manuscript', 'race.md'), 'utf8')), '落盘内容来自成功的那一次')

// ── R11-4：Office 预览隔离 ────────────────────────────────────────────
const dirty = [
  '<p onclick="alert(1)">a</p>',
  '<script>alert(1)</script>',
  '<iframe src="https://evil.example/x"></iframe>',
  '<object data="x.swf"></object>',
  '<a href="javascript:alert(1)">b</a>',
  '<img src="data:text/html,<script>1</script>">'
].join('')
const clean = sanitizeHtml(dirty)
assert(!/<script/i.test(clean), '清洗掉 <script>')
assert(!/<iframe/i.test(clean), '清洗掉 <iframe>')
assert(!/<object/i.test(clean), '清洗掉 <object>')
assert(!/onclick/i.test(clean), '清洗掉 on* 事件属性')
assert(!/javascript:/i.test(clean), '清洗掉 javascript: 链接')
assert(!/data:text\/html/i.test(clean), '清洗掉 data:text/html 链接')
assert(/<p>a<\/p>/.test(clean), '正常文本保留')

copyFileSync(join(REPO, 'testdata', 'legacy-word-to-md', '文件', '5.1测试.docx'), join(root, 'manuscript', 'sample.docx'))
const office = await invoke('POST', '/research-studio/office', { sessionId: 's1', path: 'manuscript/sample.docx' })
assert(office.status === 200, '/office 能把 docx 转成 HTML')
const officeCsp = (office.headers && office.headers['content-security-policy']) || ''
assert(officeCsp.length > 0 && /default-src 'none'/.test(officeCsp), '/office 响应带 CSP（default-src none）')
assert((office.headers && office.headers['x-content-type-options']) === 'nosniff', '/office 响应带 nosniff')
assert(typeof office.body.value.html === 'string' && office.body.value.html.length > 0, '/office 返回非空 html')
assert(/<(p|h[1-6])\b/.test(office.body.value.html), '清洗后段落/标题仍在（不是把内容一起删掉）')
assert(!/<script/i.test(office.body.value.html), '/office 返回的 html 不含 <script')

// ── R11-2：ctx.fs 可用时优先用它的 lstat / contains（不依赖 OS 能否建链接） ──
{
  const fsRoutes = []
  const ghostPath = join(root, 'ghost.md')
  const fsCtx = (overrides = {}) => ({
    webServer: { register: (r) => { fsRoutes.push(r); return () => {} } },
    effect: (fn) => { fn() },
    get: (name) => (name === 'agents'
      ? { get: () => ({ session: { id: 's1' } }) }
      : name === 'workingDirectory'
        ? { get: () => root }
        : name === 'fs'
          ? {
              lstat: async (p) => (p === ghostPath ? { type: 'symlink' } : { type: 'file' }),
              resolve: async (p) => ({ targetKey: p, displayPath: p }),
              contains: () => true,
              ...overrides
            }
          : name === 'skills'
            ? { register: () => () => {} }
            : name === 'systemPrompt'
              ? { section: () => () => {} }
              : undefined)
  })
  apply(fsCtx())
  const writeViaFs = await invoke('POST', '/research-studio/write', {
    sessionId: 's1', path: 'ghost.md', content: 'x'
  }, fsRoutes)
  assert(writeViaFs.status === 403 && writeViaFs.body.error.code === 'symlink', 'ctx.fs 报 symlink 时 /write 直接拒绝')
  const readViaFs = await invoke('POST', '/research-studio/read', { sessionId: 's1', path: 'ghost.md' }, fsRoutes)
  assert(readViaFs.status === 403 && readViaFs.body.error.code === 'symlink', 'ctx.fs 报 symlink 时 /read 同样拒绝')

  const containedRoutes = []
  const containedCtx = fsCtx({ contains: () => false, lstat: async () => ({ type: 'file' }) })
  containedCtx.webServer = { register: (r) => { containedRoutes.push(r); return () => {} } }
  apply(containedCtx)
  const notContained = await invoke('POST', '/research-studio/read', {
    sessionId: 's1', path: 'manuscript/a.md'
  }, containedRoutes)
  assert(notContained.status === 403 && notContained.body.error.code === 'outside-workspace', 'ctx.fs.contains 判假时按越界拒绝')
}

// ── R11-4：/office-view 是 iframe 文档，CSP 只给 allow-scripts ──────────
const viewEscape = await invoke('GET', '/research-studio/office-view?sessionId=s1&path=' + encodeURIComponent('../secret.txt'))
assert(viewEscape.status === 403, '/office-view 的路径边界同样生效')
const view = await invoke('GET', '/research-studio/office-view?sessionId=s1&path=' + encodeURIComponent('manuscript/sample.docx'))
if (view.status === 200) {
  assert(view.headers['content-security-policy'] === 'sandbox allow-scripts', '/office-view 带 CSP sandbox allow-scripts（没有 allow-same-origin）')
  assert(view.headers['x-content-type-options'] === 'nosniff', '/office-view 带 nosniff')
} else {
  console.log('  SKIP /office-view 渲染用例（officecli 不可用，status=' + view.status + '）')
}

// ── Connection 策略：一旦拒绝，路由在碰文件系统之前就停 ─────────────────
{
  const guardedRoutes = []
  const guardedCtx = {
    webServer: { register: (r) => { guardedRoutes.push(r); return () => {} } },
    effect: (fn) => { fn() },
    get: (name) => (name === 'agents'
      ? { get: (id) => (id === 's1' ? { session: { id: 's1' } } : undefined) }
      : name === 'workingDirectory'
        ? { get: () => root }
        : name === 'connection'
          ? { requestRejection: () => 403 }
          : name === 'skills'
            ? { register: () => () => {} }
            : name === 'systemPrompt'
              ? { section: () => () => {} }
              : undefined)
  }
  apply(guardedCtx)
  assert(guardedRoutes.filter((r) => r.kind === 'exact').length === 9 && guardedRoutes.length === 10, '第二套宿主同样注册九条 exact + vendor 前缀')
  const denied = await invoke('POST', '/research-studio/read', {}, guardedRoutes)
  assert(denied.status === 403, 'Connection 拒绝时路由直接 403')
  const deniedGet = await invoke('GET', '/research-studio/ping', undefined, guardedRoutes)
  assert(deniedGet.status === 403, 'GET 路由同样先过 Connection 策略')
}

// ── Config：限额走「配置 → 环境变量 → 内置默认」三级链，且改值即时生效 ──
{
  // volatile 字段是稳定引用，值由 Loader 提交；这里用可变 holder 模拟一次热更新
  let readMb = 5
  const readField = { get: () => readMb }
  let editMb = 7
  const editField = { get: () => editMb }

  const cfgRoutes = []
  const cfgCtx = {
    webServer: { register: (r) => { cfgRoutes.push(r); return () => {} } },
    effect: (fn) => { fn() },
    on: () => () => {},
    get: (name) => (name === 'agents'
      ? { get: (id) => (id === 's1' ? { session: { id: 's1' } } : undefined) }
      : name === 'workingDirectory'
        ? { get: () => root }
        : name === 'loader'
          ? { entries: () => [{ options: { id: 'dsh-research-studio', name: 'dsh-research-studio' } }] }
          : name === 'skills'
          ? { register: () => () => {} }
          : name === 'systemPrompt'
            ? { section: () => () => {} }
            : undefined)
  }
  apply(cfgCtx, { limits: { readMb: readField, editMb: editField }, processes: {} })

  const pingCfg = await invoke('GET', '/research-studio/ping', undefined, cfgRoutes)
  assert(pingCfg.status === 200, '带 Config 的宿主 ping 正常')
  const MB = 1024 * 1024
  assert(pingCfg.body.value.limits.readBytes === 5 * MB, 'Config.readMb 生效（5 MB）')
  assert(pingCfg.body.value.limits.editBytes === 7 * MB, 'Config.editMb 生效（7 MB）')
  assert(pingCfg.body.value.limits.bodyBytes === 20 * MB, '未配置的字段回落内置默认（20 MB）')
  assert(pingCfg.body.value.entryId === 'dsh-research-studio', 'ping 递出 Loader 条目 id（设置页命名空间）')

  // 模拟 loader/volatile-update 之后的第二次读取：不重启插件也应该看到新值
  readMb = 9
  editMb = 11
  const pingAgain = await invoke('GET', '/research-studio/ping', undefined, cfgRoutes)
  assert(pingAgain.body.value.limits.readBytes === 9 * MB, 'volatile 改值后立即生效（readMb 9 MB）')
  assert(pingAgain.body.value.limits.editBytes === 11 * MB, 'volatile 改值后立即生效（editMb 11 MB）')

  // 环境变量优先级低于 Config、高于内置默认
  process.env.RS_MAX_PREVIEW_MB = '3'
  const pingEnv = await invoke('GET', '/research-studio/ping', undefined, cfgRoutes)
  assert(pingEnv.body.value.limits.previewBytes === 3 * MB, '未配置时回落到环境变量（RS_MAX_PREVIEW_MB=3）')
  delete process.env.RS_MAX_PREVIEW_MB
}

// ── vendor 静态资源：KaTeX 外部懒加载（R10）────────────────────────────
{
  const js = await invoke('GET', '/research-studio/vendor/katex.min.js')
  assert(js.status === 200, 'vendor 提供 katex.min.js')
  assert(/javascript/.test(String(js.headers['content-type'])), 'katex.min.js 的 content-type 正确')
  assert(/immutable/.test(String(js.headers['cache-control'])), 'vendor 资源可长缓存（immutable）')
  assert(String(js.body).length > 100000, 'katex.min.js 内容是完整库（>100 KB）')

  const css = await invoke('GET', '/research-studio/vendor/katex.min.css')
  assert(css.status === 200 && /text\/css/.test(String(css.headers['content-type'])), 'vendor 提供 katex.min.css')

  const font = await invoke('GET', '/research-studio/vendor/fonts/KaTeX_Main-Regular.woff2')
  assert(font.status === 200 && /woff2/.test(String(font.headers['content-type'])), 'vendor 提供 woff2 字体')

  const missing = await invoke('GET', '/research-studio/vendor/nope.js')
  assert(missing.status === 404, '白名单外的文件 404')

  const badFont = await invoke('GET', '/research-studio/vendor/fonts/evil.js')
  assert(badFont.status === 404, 'fonts/ 下非 woff2 被拒绝')

  const traversal = await invoke('GET', '/research-studio/vendor/%2e%2e%2flib%2findex.js')
  assert(traversal.status === 404 || traversal.status === 403, '编码后的路径穿越被拒绝')
}

// ── 预置卡片：模型只发一行 iframe，卡片本体由插件托管 ─────────────────
{
  const card = await invoke('GET', '/research-studio/card?type=revision&l=a.md:3&t=%E6%94%B9%E5%90%8E&s=s1')
  assert(card.status === 200, 'card 路由可用')
  assert(/text\/html/.test(String(card.headers['content-type'])), 'card 返回 HTML')
  assert(/frame-ancestors/.test(String(card.headers['content-security-policy'])), 'card 允许被框住（frame-ancestors）')
  assert(/确定并修改/.test(String(card.body)), '卡片模板里带「确定并修改」按钮')
  assert(/postMessage/.test(String(card.body)), '卡片模板带 postMessage 回传逻辑')
  assert(!/https?:\/\//.test(String(card.body).replace(/http:\/\/www\.w3\.org[^"']*/g, '')), '卡片模板不引用外部资源')
}

// ── /ping 的 docxAudit：包内副本必须能被探测到（仓库根同名目录已删除） ──
{
  const ping = await invoke('GET', '/research-studio/ping')
  const value = ping.body.value
  assert(
    typeof value.paths.docxAudit === 'string' && value.paths.docxAudit.endsWith('docx_audit.py'),
    'docxAudit 指向真实文件：' + value.paths.docxAudit
  )

  const unknown = await invoke('GET', '/research-studio/card?type=../lib/index.js')
  assert(unknown.status === 404, '非白名单卡片类型被拒绝')
}


// ── 改稿卡片工具：注册了 rs_revision_card，且 schema 带 style 预设 ────────
{
  const captured = []
  const toolCtx = {
    webServer: { register: () => () => {} },
    effect: (fn) => { fn() },
    on: () => () => {},
    get: (name) => (name === 'tools'
      ? { register: (def) => { captured.push(def); return () => {} } }
      : name === 'skills' ? { register: () => () => {} }
        : name === 'systemPrompt' ? { section: () => () => {} }
          : undefined)
  }
  apply(toolCtx, {})
  const card = captured.find((d) => d.name === 'rs_revision_card')
  assert(!!card, '注册了 rs_revision_card 工具')
  assert(!!card.parameters && !!card.parameters.properties && !!card.parameters.properties.after, '工具参数含 after')
  const style = card.parameters.properties.style
  assert(style && Array.isArray(style.enum) && style.enum.join(',') === 'whale,paper,terminal', 'style 参数是三种预设的枚举')
  assert(!!card.parameters.properties.variants && card.parameters.properties.variants.type === 'array', 'variants 参数存在（多方案）')
  assert(!card.parameters.required.includes('after'), 'after 不再是必填（多方案时用 variants）')
  // 裸 JSON Schema 注册的工具自行负责校验（官方 adding-a-tool.md）
  const rejects = async (args) => {
    try { await card.execute(args); return false } catch { return true }
  }
  assert(await rejects({ line: 3, after: 'x' }), '缺 file 被拒绝')
  assert(await rejects({ file: '   ', line: 3, after: 'x' }), '空 file 被拒绝')
  assert(await rejects({ file: 'a.md', line: 0, after: 'x' }), 'line=0 被拒绝')
  assert(await rejects({ file: 'a.md', after: 'x' }), '缺 line 被拒绝')
  assert(await rejects({ file: 'a.md', line: 3 }), '空 after 且无 variants 被拒绝')
  assert(await rejects({ file: 'a.md', line: 3, after: '   ' }), '空白 after 被拒绝')
  const normalized = await card.execute({ file: ' a.md ', line: 3, after: 'x', style: 'bogus' })
  assert(normalized.file === 'a.md', 'file 去空白')
  assert(normalized.style === 'whale', '未知 style 回落 whale')
  const dropped = await card.execute({ file: 'a.md', line: 3, variants: [{ id: 'A', after: '  ' }, { id: 'B', after: 'ok' }] })
  assert(dropped.variants.length === 1 && dropped.variants[0].id === 'B', '空正文的 variant 被过滤')

  const multi = card.output.presentationMeta({}, { file: 'a.md', line: 3, variants: [{ id: 'A', after: 'x' }] })
  assert(Array.isArray(multi.variants) && multi.variants.length === 1, 'meta 里带 variants')
  assert(typeof card.output.presentationMeta === 'function', 'output.presentationMeta 存在（卡片数据来源）')
  const meta = card.output.presentationMeta({}, { file: 'a.md', line: 3, after: 'x', style: 'paper' })
  assert(meta.kind === 'rs-revision' && meta.style === 'paper', 'meta 里带 kind 与 style')
  // 输出校验开了 additionalProperties: false，返回对象里多一个没声明的字段就会整次调用失败
  const value = await card.execute({ file: 'a.md', line: 3, after: 'x', style: 'paper', variants: [{ id: 'A', after: 'y' }] })
  const declared = Object.keys(card.output.schema.properties)
  const extra = Object.keys(value).filter((k) => !declared.includes(k))
  assert(extra.length === 0, 'output.schema 声明了所有返回字段（多出：' + extra.join(',') + '）')
  assert(Object.keys(card.output.presentationMeta({}, value)).every((k) => declared.includes(k)), 'presentationMeta 的字段也都在 schema 里')
}

console.log('\n全部通过。')