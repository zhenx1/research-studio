// Host 半部的本地单测：/research-studio 路由的读、写、越界拒绝与并发冲突。
// 运行：node test/host.mjs
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { apply } = await import('../lib/index.js')

const assert = (cond, message) => {
  if (!cond) throw new Error('FAIL: ' + message)
  console.log('  ok  ' + message)
}

// 临时工作区
const root = realpathSync(mkdtempSync(join(tmpdir(), 'rs-')))
mkdirSync(join(root, 'manuscript'), { recursive: true })
writeFileSync(join(root, 'manuscript', 'a.md'), '# 原始\n', 'utf8')
writeFileSync(join(root, 'secret.txt'), 'outside', 'utf8')

let route = null
const registeredSkills = []
const registeredSections = []
const ctx = {
  webServer: { register: (r) => { route = r; return () => {} } },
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
assert(route !== null, '注册了路由')
assert(route.kind === 'prefix' && route.path === '/research-studio', '路由前缀 /research-studio')

// 极简 req/res 桩
function invoke(method, pathname, body) {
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
    void route.handler(req, res)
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
assert(typeof thesisPolicy.order === 'number' && Number.isFinite(thesisPolicy.order), 'thesis 段落 order 有限数值')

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
const escape2 = await invoke('POST', '/research-studio/read', { sessionId: 's1', path: join(root, 'secret.txt') })
assert(escape2.status === 403, '绝对路径被拒绝')

const missing = await invoke('POST', '/research-studio/read', { sessionId: 's1', path: 'nope.md' })
assert(missing.status === 500, '不存在的文件报错而不是崩')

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

// 回归：Connection 一旦给出拒绝，路由在碰文件系统之前就停。
{
  let guardedRoute = null
  const guardedCtx = {
    webServer: { register: (r) => { guardedRoute = r; return () => {} } },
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
  const denied = await new Promise((resolvePromise) => {
    const req = { method: 'POST', url: '/research-studio/read', on() { return req }, destroy() {} }
    const res = {
      statusCode: 0,
      writeHead(code) { this.statusCode = code },
      end() { resolvePromise({ status: this.statusCode }) }
    }
    void guardedRoute.handler(req, res)
  })
  assert(denied.status === 403, 'Connection 拒绝时路由直接 403')
}

console.log('\n全部通过。')