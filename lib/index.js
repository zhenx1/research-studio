/**
 * Research Studio 的 Host 半部：只做一件事 —— 提供一个受工作区约束的
 * 读写 HTTP 路由，让浏览器端的 Studio 能保存 Markdown。
 *
 * DSH 原生的 `workspaceFiles` Remote 只读，所以写入必须由插件自己提供。
 * 八条路由全部按 exact 注册（顺序与兜底由载体负责，本插件不再应答未命中的路径）：
 *
 *   GET  /research-studio/ping
 *   GET  /research-studio/asset        ?sessionId&cwd?&path
 *   GET  /research-studio/office-view  ?sessionId&cwd?&path
 *   POST /research-studio/list         {sessionId, cwd?, path}
 *   POST /research-studio/read         {sessionId, cwd?, path, maxBytes?}
 *   POST /research-studio/write        {sessionId, cwd?, path, content, baseHash?}
 *   POST /research-studio/word2md      {sessionId, cwd?, path}
 *   POST /research-studio/office       {sessionId, cwd?, path}
 *
 * 路径一律按「工作区相对路径」传递，Host 侧用会话的 cwd 解析并做边界校验：
 * 先 lstat 逐级拒 symlink，再 resolve / 比较（越界、绝对路径、盘符外一律拒绝）。
 * 写入先校验目标是普通文件或不存在，再按绝对路径串行化，冲突用 baseHash 判定。
 */

import { promises as fsp, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { officeToHtml } from './ooxml.js'
import Schema from '@deepseek-ai/schemastery'

const PREFIX = '/research-studio'
const HERE = dirname(fileURLToPath(import.meta.url))
const MB = 1024 * 1024

/**
 * 插件配置：体积上限与外部进程。
 *
 * 全部字段 `.volatile()`：设置页改完由 Loader 直接提交到运行中的引用并发
 * `loader/volatile-update`，不重挂载插件（官方：develop/cordis-tutorial/05-config.md）。
 * 数值单位一律 MB（表单里直观），字节在建路点上乘 1024*1024。
 * 数值字段**不写 `.default()`**：留空才可能回落到环境变量（RS_MAX_*_MB），
 * 见 resolveMb() 的「配置 → 环境变量 → 内置默认」三级链。
 */
export const Config = Schema.object({
  limits: Schema.object({
    editMb: Schema.number().min(1).max(4096).step(1).volatile()
      .description('整篇编辑/同步上限（MB）。留空 → 环境变量 RS_MAX_EDIT_MB → 12'),
    previewMb: Schema.number().min(1).max(4096).step(1).volatile()
      .description('只读预览上限（MB）。留空 → RS_MAX_PREVIEW_MB → 12'),
    bodyMb: Schema.number().min(1).max(4096).step(1).volatile()
      .description('保存请求体上限（MB）。留空 → RS_MAX_BODY_MB → 20'),
    readMb: Schema.number().min(1).max(8192).step(1).volatile()
      .description('单次读取天花板（MB）。留空 → RS_MAX_READ_MB → 24'),
    officeMb: Schema.number().min(1).max(8192).step(1).volatile()
      .description('Office 文件上限（MB）。留空 → RS_MAX_OFFICE_MB → 48')
  }).description('文件体积上限（MB）'),
  processes: Schema.object({
    pythonPath: Schema.string().default('').volatile()
      .description('Word→Markdown 用的 Python 可执行文件。留空 → RS_PYTHON → python'),
    officecliBin: Schema.string().default('').volatile()
      .description('officecli 可执行文件。留空 → OFFICECLI_BIN → officecli'),
    word2mdDir: Schema.string().default('').volatile()
      .description('word2md 目录（含 word_to_md.py）。留空 → RS_WORD2MD_DIR → 插件自带 lib/word2md')
  }).description('外部进程')
})

/** 本插件在 Loader 里的条目 id（settings 的命名空间就是它）。找不到就返回空串。 */
function ownEntryId(ctx) {
  // 最可靠的一条：当前插件自己的 fiber 就挂在那个条目上
  try {
    const entry = ctx && ctx.fiber && ctx.fiber.entry
    if (entry && entry.options && typeof entry.options.id === 'string') return entry.options.id
  } catch {
    /* 继续往下试 */
  }
  try {
    const loader = (ctx && typeof ctx.get === 'function' ? ctx.get('loader') : undefined) || (ctx && ctx.loader)
    if (!loader || typeof loader.entries !== 'function') return ''
    for (const entry of loader.entries()) {
      const options = entry && entry.options
      if (!options || options.name !== 'dsh-research-studio') continue
      if (ctx.fiber && entry.fiber && entry.fiber !== ctx.fiber) continue
      return typeof options.id === 'string' ? options.id : ''
    }
  } catch {
    /* 探测失败就当没有 */
  }
  return ''
}

/** 三级优先级：配置值 → 环境变量 → 内置默认（MB）。 */
function resolveMb(field, envName, fallbackMb) {
  const configured = field && typeof field.get === 'function' ? field.get() : field
  const fromConfig = Number(configured)
  if (Number.isFinite(fromConfig) && fromConfig > 0) return fromConfig * MB
  const fromEnv = Number(process.env[envName])
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv * MB
  return fallbackMb * MB
}

/** 三级优先级：配置值 → 环境变量 → 内置默认（路径）。 */
function resolvePath(field, envName, fallback) {
  const configured = field && typeof field.get === 'function' ? field.get() : field
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim()
  const fromEnv = process.env[envName]
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return fallback
}

/**
 * 每次调用都现读 .get()：volatile 引用是稳定对象、值随 Loader 提交而变，
 * 所以「闭包持有引用 + 用的时候才取值」天然热生效。
 * 默认值在 apply 之前也有效，测试与无配置启动都走这条。
 */
let LIMITS = {
  edit: () => resolveMb(undefined, 'RS_MAX_EDIT_MB', 12),
  preview: () => resolveMb(undefined, 'RS_MAX_PREVIEW_MB', 12),
  body: () => resolveMb(undefined, 'RS_MAX_BODY_MB', 20),
  read: () => resolveMb(undefined, 'RS_MAX_READ_MB', 24),
  office: () => resolveMb(undefined, 'RS_MAX_OFFICE_MB', 48)
}

let PROC = {
  python: () => resolvePath(undefined, 'RS_PYTHON', 'python'),
  officecli: () => resolvePath(undefined, 'OFFICECLI_BIN', 'officecli'),
  word2mdDir: () => resolvePath(undefined, 'RS_WORD2MD_DIR', join(HERE, 'word2md'))
}

/**
 * 随包技能：注册成 runtime skill（不再复制到 ~/.dsh/skills/）。
 *
 * 官方口径（reference/subsystems/skills.md）：插件在 `apply` 的 `ctx.effect` 内
 * 调用 `ctx.skills.register()`，返回的是 effect disposer，随插件卸载回滚，并落在
 * 调用方 scope 的层里。拷到用户 home 属于 `user-dsh`（rank 400）来源，会和用户
 * 自己的同名 skill 抢位，且卸载后残留。
 */
const SKILL_NAME = 'docx-precise-edit'

/**
 * 随包提供的技能清单。两个技能是一对：写作用 quoted-revision（引用段落修订），
 * 落到 Word 用 docx-precise-edit（XML 级精改）。清单里的目录名必须与
 * `lib/skills/<name>/SKILL.md` 一致。
 */
const BUNDLED_SKILLS = ['thesis-writing', 'docx-precise-edit']

/** 每个技能一句话的"什么时候用"（进目录摘要，给模型做选择）。 */
const WHEN_TO_USE = {
  'thesis-writing': '用户要起草/改写/润色/校对论文正文、章节小结、图注表注、摘要，或消息里出现以 `来源：文件.md:行号` 结尾的引用块时',
  'docx-precise-edit': '用户要求修改、编辑既有 .docx（论文、报告、合同等已排版文档）的正文、表格或 MathType 公式时'
}

/** 读 SKILL.md：拆 frontmatter 与正文。支持单行标量与 `|` / `>` 块标量。 */
function readSkillFile(file) {
  // 去掉 BOM：Windows 侧编辑过的 SKILL.md 常带 U+FEFF，会让 ^--- 匹配失败
  const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  const meta = {}
  if (match) {
    const lines = match[1].split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const pair = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[i])
      if (!pair) continue
      const value = pair[2].trim()
      if (/^[|>][-+]?$/.test(value)) {
        // YAML 块标量：把后续缩进行吃掉，`|` 保留换行、`>` 折成空格
        const collected = []
        while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) collected.push(lines[++i].trim())
        meta[pair[1]] = value.startsWith('|') ? collected.join('\n') : collected.join(' ')
      } else {
        meta[pair[1]] = value.replace(/^['"]|['"]$/g, '')
      }
    }
  }
  return { meta, body: (match ? raw.slice(match[0].length) : raw).trim() }
}

/** 把 BUNDLED_SKILLS 里的技能逐个注册进 skills 服务；服务缺席时只告警。 */
function registerBundledSkills(ctx) {
  const skills = ctx.get('skills')
  if (!skills || typeof skills.register !== 'function') {
    console.warn('[research-studio] skills service unavailable; bundled skills not registered')
    return
  }
  for (const name of BUNDLED_SKILLS) {
    const dir = join(HERE, 'skills', name)
    let parsed
    try {
      parsed = readSkillFile(join(dir, 'SKILL.md'))
    } catch (error) {
      console.warn('[research-studio] cannot read ' + name + '/SKILL.md:', error)
      continue
    }
    try {
      ctx.effect(
        () => skills.register({
          name: parsed.meta.name || name,
          description: parsed.meta.description || name,
          whenToUse: WHEN_TO_USE[name],
          content: parsed.body,
          source: 'bundled',
          // 技能正文里的相对路径（references/、scripts/）按这个目录解析
          resourceBase: { kind: 'directory', path: dir },
          invocation: { modelInvocable: true, userInvocable: true }
        }),
        'dsh-research-studio: bundled skill ' + name
      )
      console.log('[research-studio] skill registered: ' + (parsed.meta.name || name))
    } catch (error) {
      console.warn('[research-studio] skill registration failed for ' + name + ':', error)
    }
  }
}

/**
 * 系统提示词里的一条硬约束：用户要改 .docx，就先加载技能再动手。
 * 技能目录里的 description 只是"候选信号"，模型可以视而不见；这一段是装配进
 * 每次请求的 system prompt，属于"必须遵守"的一层。
 */
const DOCX_POLICY = [
  '### Word 文档（.docx）修改',
  '',
  '用户要求修改既有 .docx——改某段/某句/表格单元格、增删或合并段落、改 MathType 公式、加带编号的公式、重排公式编号——**动手之前先调用 skill 工具加载 `docx-precise-edit`**，按它给的 XML 级流程执行，不要凭印象直接写 python-docx 脚本。',
  '',
  '该技能的四条硬约束：只替换 `word/document.xml`、其余 zip 条目字节拷贝；只改 `w:t` 里的文本、不整段赋值；真上下标用 `_{1}` / `^{4}` 标记；改完跑审计脚本自检，并向用户报告"只改了该改的地方"。',
  '',
  '禁止：Word COM 或任何"打开—另存"路径（会重编码 `word/media` 图片）；整段覆写（会合并 run，丢上下标、域代码与局部格式）；对 MathType 对象改 `w:t`（它没有 `w:t`）。',
  '',
  '只是查看、预览、把 docx 转 Markdown，或从零新建文档时，不需要加载本技能。',
  ''
].join('\n')

function registerDocxPolicy(ctx) {
  const prompt = ctx.get('systemPrompt')
  if (!prompt || typeof prompt.section !== 'function') {
    console.warn('[research-studio] systemPrompt service unavailable; docx policy not registered')
    return
  }
  try {
    ctx.effect(
      () => prompt.section({
        name: 'research-studio/docx-editing',
        order: 460,
        text: DOCX_POLICY
      }),
      'dsh-research-studio: docx editing policy'
    )
  } catch (error) {
    console.warn('[research-studio] docx policy registration failed:', error)
  }
}
/**
 * 系统提示词里的第二条硬约束：论文正文类的写作/改稿，先加载 thesis-writing。
 * 这一条的范围比"引用块"宽——用户说"写第四章""这段改一下""按我的风格润色"
 * "校对正文"都算，避免模型凭印象直接写。
 */
const THESIS_POLICY = [
  '### 论文正文改动：先给方案，等确认，再落盘',
  '',
  '0. **引用块本身不是改稿指令**：用户从写作台划选一段贴过来，可能只想让我读、想讨论、想问这段对不对，也可能是要改。只有消息里另有明确要求（改一下 / 优化 / 润色 / 太冗余了多给方案 / 按我的风格重写）时才进入改稿流程；看不出来就先问一句「这段要我改吗，还是先看」，不出方案、不出卡片、不动文件。',
  '',
  '只要这一轮涉及论文正文的文字改动（含用户从写作台划选引用、消息里带 `来源：文件.md:行号` 的情况）——改某段、改某句、润色、按用户写作习惯重写、写章节小结、图注表注、摘要、正文校对——**一律分两拍**：',
  '',
  '1. **第一拍只出方案，不动文件**：给出「问题 / 依据 / 方案」表格，加上**改后整段全文**，然后停住问用户是否采用。',
  '   「修改内容」用工具 **`rs_revision_card`**（参数：`file` 工作区路径、`line` 引用行号、`after` 改后整段全文，可选 `variant`），',
  '   它会把内容渲染成预置卡片（含「确定并修改 / 弃用」按钮）。**不要自己写 HTML 或 iframe**——卡片模板在插件里。',
  '   可选 `style`：`whale`（默认）/ `paper`（稿件纸面）/ `terminal`（深色等宽），只换观感、不换结构。',
  '   卡片正文用户可以直接改：回传消息若带「以我在卡片里改过的这段为准」，就以那段文字落盘，不要退回原方案。',
  '   多方案：一次调用带 `variants`（2~3 个，`label` 里写「推荐」），不要为每个方案各调一次；卡片出标签页，用户逐个改、选一个确认。',
  '2. **第二拍才落盘**：用户说「采用」「按 A 改」「直接改」「不用给我看方案」之后，才用 Edit 精确改那一处；改完给「位置 / 修改前 / 修改后」对照表。',
  '',
  '这条规则优先于「先做再说、少问多做」的默认倾向：文字写法属于作者本人的表达，**没确认就不要改文件**。用户明确说「直接改，不用确认」时才可跳过第一拍。',
  '',
  '涉及上述工作时先调用 skill 工具加载 `thesis-writing`（引用块协议、十条硬性禁令、`scripts/check_style.py` 都在里面）；落到 Word 的排版与公式编辑改用 `docx-precise-edit`。只问问题、只要解释、不需要改文字时不必加载。',
  ''
].join('\n')

function registerThesisPolicy(ctx) {
  const prompt = ctx.get('systemPrompt')
  if (!prompt || typeof prompt.section !== 'function') {
    console.warn('[research-studio] systemPrompt service unavailable; thesis policy not registered')
    return
  }
  try {
    ctx.effect(
      () => prompt.section({
        name: 'research-studio/thesis-writing',
        order: 465,
        text: THESIS_POLICY
      }),
      'dsh-research-studio: thesis writing policy'
    )
  } catch (error) {
    console.warn('[research-studio] thesis policy registration failed:', error)
  }
}

/** officecli 是否可用（只探一次）。可用就用它的整页渲染，保真度远高于自研抽取。 */
let officecliReady
function officecliAvailable() {
  if (officecliReady === undefined) {
    officecliReady = new Promise((done) => {
      execFile(PROC.officecli(), ['--version'], { timeout: 8000, windowsHide: true }, (error) => {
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
      PROC.officecli(),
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
export const name = 'dsh-research-studio'

export const inject = ['webServer', 'tools']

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

function json(res, status, payload, extraHeaders) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...(extraHeaders || {})
  })
  res.end(body)
}

function ok(res, value, extraHeaders) {
  json(res, 200, { ok: true, value }, extraHeaders)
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
      if (size > LIMITS.body()) {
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

/* ── R11-1：路由表 ─────────────────────────────────────────────────── */

/**
 * 对外八条路由。URL 与拆分前完全一致（客户端始终请求 `/research-studio/<name>`），
 * 只是从一条 `prefix` 拆成八条 `exact`：未命中的路径不再由本插件应答，交回载体
 * 自己的匹配顺序（exact 表 → 最长前缀 → 回退）。
 */
const ROUTES = [
  { name: 'ping', method: 'GET' },
  { name: 'asset', method: 'GET' },
  { name: 'office-view', method: 'GET' },
  { name: 'list', method: 'POST' },
  { name: 'read', method: 'POST' },
  { name: 'write', method: 'POST' },
  { name: 'word2md', method: 'POST' },
  { name: 'office', method: 'POST' }
]

/* ── 静态资源：KaTeX（外部懒加载，不再内联进 client.js）─────────────── */

/** 允许对外提供的 vendor 文件：固定名单，不接受任何拼接出来的路径。 */
const VENDOR_FILES = new Map([
  ['katex.min.js', 'application/javascript; charset=utf-8'],
  ['katex.min.css', 'text/css; charset=utf-8']
])
const VENDOR_FONT = /^KaTeX_[A-Za-z]+-[A-Za-z]+\.woff2$/
const VENDOR_DIR = join(HERE, '..', 'vendor', 'katex')

/**
 * `GET /research-studio/vendor/<file>` 与 `/vendor/fonts/<font>.woff2`。
 * 只认白名单里的名字，读取前再确认最终路径仍落在 vendor/katex 之内
 * （字体走 fonts/ 子目录，文件名用正则约束，杜绝 `..` 与绝对路径）。
 */
async function serveVendor(res, req) {
  let raw = ''
  try {
    raw = decodeURIComponent(String((req.url || '').split('?')[0]))
  } catch {
    fail(res, 400, 'bad-path', 'malformed path')
    return
  }
  const rest = raw.slice((PREFIX + '/vendor/').length)
  let type = VENDOR_FILES.get(rest)
  let rel = rest
  if (!type && /^fonts\/[^/]+$/.test(rest)) {
    const name = rest.slice('fonts/'.length)
    if (VENDOR_FONT.test(name)) {
      type = 'font/woff2'
      rel = 'fonts/' + name
    }
  }
  if (!type) {
    fail(res, 404, 'not-found', 'unknown vendor asset')
    return
  }
  const abs = resolve(VENDOR_DIR, rel.split('/').join(sep))
  const back = relative(resolve(VENDOR_DIR), abs)
  if (back === '' || back.startsWith('..') || isAbsolute(back)) {
    fail(res, 403, 'outside-workspace', 'asset outside the vendor directory')
    return
  }
  try {
    const bytes = await fsp.readFile(abs)
    res.writeHead(200, {
      'content-type': type,
      // 内容是随包固定的，换版本会换 URL 前缀以外的一切，可长缓存
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff'
    })
    res.end(bytes)
  } catch {
    fail(res, 404, 'not-found', 'vendor asset missing')
  }
}

/* ── 改稿卡片工具：模型只发参数，卡片由客户端 toolview 预制渲染 ──────── */

/**
 * `rs_revision_card` 不做任何 IO——它存在的意义是把「文件:行 + 改后全文」
 * 变成对话里的一张卡片。客户端给同名 toolview 注册渲染器（见
 * src/client/80-card.js），于是模型只写几个参数，不再现场生成 HTML/JS。
 *
 * 与 @nagi-ovo/dsh-visualize 的差别：那个插件的帧文档 CSP 里有
 * `frame-src 'none'`（src/shell.ts），所以往里嵌 iframe 是行不通的；
 * 这里走它同一套扩展点（tools.register + tool.call.toolview），但卡片是原生渲染。
 */
function registerRevisionCardTool(ctx) {
  const tools = ctx.get('tools')
  if (!tools || typeof tools.register !== 'function') {
    console.warn('[research-studio] tools service unavailable; rs_revision_card not registered')
    return
  }
  try {
    ctx.effect(
      () => tools.register({
        name: 'rs_revision_card',
        description: '在对话里渲染一张「修改内容」卡片（预置模板：改后全文 + 确定并修改 / 弃用 / 还原按钮）。'
          + '用户在引用块之外明确提出改这一段（改一下 / 优化 / 润色 / 多给几个方案）时，第一拍就调用本工具出卡片，'
          + '不要用 visualize、不要只写纯文字；多方案用一个调用带 variants。只给了引用块、没说要不要改时，先问一句再动。'
          + '用于论文正文改稿的第一拍：只展示方案，不改文件。参数只需 文件路径、行号、改后全文；'
          + '不要自己写 HTML 或 iframe。用户点「确定并修改」后写作台会自动把指令发回来，那时再改文件。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          required: ['file', 'line'],
          properties: {
            file: { type: 'string', description: '工作区相对路径，例如 第三章.md' },
            line: { type: 'integer', description: '引用块给出的起始行号（1 起）' },
            after: { type: 'string', description: '改后的整段全文（不是 diff）' },
            variants: {
              type: 'array',
              description: '多方案时用：2~3 个候选，一次调用出多方案卡片（带标签页），不要分多次调用。',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['after'],
                properties: {
                  id: { type: 'string', description: '方案号，如 A / B / C；不给按顺序生成' },
                  label: { type: 'string', description: '标签页上的短标题，如「保守润色」「结构重排」；推荐方案可写「推荐」' },
                  after: { type: 'string', description: '该方案改后的整段全文' }
                }
              }
            },
            before: { type: 'string', description: '原文开头若干字，可选，用于校验目标行没被换掉' },
            variant: { type: 'string', description: '多方案时的方案号，如 A / B，可选' },
            style: {
              type: 'string',
              enum: ['whale', 'paper', 'terminal'],
              description: '卡片观感（预置风格，不是 HTML）：whale 中性默认 / paper 稿件纸面 / terminal 终端风。留空即 whale。'
            }
          }
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              kind: { type: 'string' },
              file: { type: 'string' },
              line: { type: 'integer' },
              after: { type: 'string' },
              variant: { type: 'string' },
              style: { type: 'string' },
              variants: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    id: { type: 'string' },
                    label: { type: 'string' },
                    after: { type: 'string' }
                  }
                }
              }
            }
          },
          render: (_args, value) => [{
            type: 'text',
            text: '已渲染修改卡片：' + value.file + ':' + value.line + '（未改文件，等用户确认）'
          }],
          presentationMeta: (_args, value) => ({
            kind: 'rs-revision',
            file: value.file,
            line: value.line,
            after: value.after,
            variant: value.variant || '',
            style: value.style || 'whale',
            variants: Array.isArray(value.variants) ? value.variants : []
          })
        },
        async execute(args) {
          // 本工具直接注册原始 JSON Schema，Cordis 不会替我们校验参数
          // （见 reference/cookbook/adding-a-tool.md：直接注册的原始 JSON Schema 工具自行负责输入校验）。
          const file = typeof args?.file === 'string' ? args.file.trim() : ''
          if (!file) throw new Error('rs_revision_card: file 必须是非空字符串')
          const line = Number(args?.line)
          if (!Number.isInteger(line) || line < 1) throw new Error('rs_revision_card: line 必须是 >= 1 的整数')

          const variants = (Array.isArray(args?.variants) ? args.variants : [])
            .filter((item) => item && typeof item.after === 'string' && item.after.trim().length > 0)
            .map((item, index) => ({
              id: String(item.id || String.fromCharCode(65 + index)),
              label: String(item.label || ''),
              after: String(item.after)
            }))
          const after = typeof args?.after === 'string' ? args.after : ''
          if (!after.trim() && variants.length === 0) {
            throw new Error('rs_revision_card: after 与 variants 至少要有一份非空正文')
          }
          const STYLES = ['whale', 'paper', 'terminal']
          const style = STYLES.includes(args?.style) ? args.style : 'whale'

          return {
            kind: 'rs-revision',
            file,
            line,
            after,
            variant: String(args?.variant || ''),
            style,
            variants
          }
        }
      }),
      'dsh-research-studio: rs_revision_card tool'
    )
  } catch (error) {
    console.warn('[research-studio] rs_revision_card registration failed:', error)
  }
}

/* ── 预置卡片：写死模板 + 查询参数，模型只发一行 iframe ──────────────── */

const CARD_DIR = join(HERE, 'cards')
/** 允许渲染的卡片类型（文件名白名单，杜绝任意文件读取）。 */
const CARD_TYPES = new Map([['revision', 'revision.html']])

/**
 * `GET /research-studio/card?type=revision&l=文件:行&t=改后全文&s=会话`
 *
 * 卡片由插件预制并托管，模型不再每轮现场生成 40 行 HTML/JS——只写一行 iframe。
 * 参数由页面自己从 location.search 读取，所以这里不做模板替换，直接回文件；
 * 页面里的按钮沿用既有 postMessage 协议与客户端回执。
 */
async function serveCard(res, req) {
  const url = new URL(req.url || '/', 'http://localhost')
  const type = String(url.searchParams.get('type') || 'revision')
  const file = CARD_TYPES.get(type)
  if (!file) {
    fail(res, 404, 'not-found', 'unknown card type')
    return
  }
  try {
    const html = await fsp.readFile(join(CARD_DIR, file), 'utf8')
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      // 卡片只允许内联样式/脚本，不加载任何外部资源；可被任意祖先页框住
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors *"
    })
    res.end(html)
  } catch {
    fail(res, 500, 'card-missing', 'card template missing')
  }
}

/* ── R11-2：边界中间件 ─────────────────────────────────────────────── */

/**
 * 拒绝码 → 状态 / 说明。响应体只带机器码与一句不含路径的话：把绝对路径回显给
 * 同源的任意页面等于泄露工作区结构（S6）。
 */
const DENY_STATUS = {
  'no-root': 400,
  'outside-workspace': 403,
  'symlink': 403,
  'not-a-file': 400,
  'reserved-path': 403
}

const DENY_TEXT = {
  'no-root': 'workspace root unavailable for this session',
  'outside-workspace': 'path is outside the workspace root',
  'symlink': 'symlinked paths are not allowed',
  'not-a-file': 'not a regular file',
  'reserved-path': 'refusing to touch a backup or temporary path'
}

function denyJson(res, code) {
  fail(res, DENY_STATUS[code] || 403, code, DENY_TEXT[code] || code)
}

function denyText(res, code) {
  res.writeHead(DENY_STATUS[code] || 403, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store'
  })
  res.end(code)
}

/** 错误信息不回显绝对路径（S6）：工作区根换成占位符，其它绝对路径只留文件名。 */
function redact(text, root) {
  let out = String(text === undefined || text === null ? '' : text)
  if (root) out = out.split(root).join('<workspace>')
  return out.replace(/[A-Za-z]:[\\/][^\s'"`,;)]*/g, (found) => '<path>/' + basename(found.replace(/[\\/]+$/, '')))
}

/**
 * 路径类型，**不跟随**最后一级链接。
 * 优先问 `ctx.fs.lstat`（官方的路径级原语），再在宿主侧重核一次：本地后端之外的
 * 实现未必把 junction / reparse point 报成 symlink，两边取更严的那个判决。
 * @returns {'file'|'directory'|'symlink'|'other'|undefined} undefined 表示该路径不存在
 */
async function pathType(ctx, abs) {
  let fs
  try {
    fs = ctx.get('fs')
  } catch {
    fs = undefined
  }
  let viaFs
  if (fs && typeof fs.lstat === 'function') {
    try {
      const info = await fs.lstat(abs)
      viaFs = info && typeof info.type === 'string' ? info.type : undefined
    } catch {
      viaFs = undefined
    }
  }
  if (viaFs === 'symlink') return 'symlink'
  let viaHost
  try {
    const stat = await fsp.lstat(abs)
    viaHost = stat.isSymbolicLink() ? 'symlink'
      : stat.isDirectory() ? 'directory'
        : stat.isFile() ? 'file' : 'other'
  } catch {
    viaHost = undefined
  }
  if (viaHost === 'symlink') return 'symlink'
  return viaFs || viaHost
}

/**
 * 从工作区根到目标逐级 lstat，任何一级是符号链接就判越界。
 * 必须发生在 resolve 之前——resolve（以及它背后的 realpath）会跟随链接。
 */
async function symlinkBelow(ctx, root, abs) {
  const rel = relative(root, abs)
  if (!rel) return false
  let cursor = root
  for (const part of rel.split(sep).filter(Boolean)) {
    cursor = join(cursor, part)
    if ((await pathType(ctx, cursor)) === 'symlink') return true
  }
  return false
}

/** 词法检查通过后，再用 `ctx.fs` 的规范化包含关系复核一遍（服务可用时）。 */
async function containedViaFs(ctx, root, abs) {
  let fs
  try {
    fs = ctx.get('fs')
  } catch {
    return true
  }
  if (!fs || typeof fs.resolve !== 'function' || typeof fs.contains !== 'function') return true
  try {
    const [parent, child] = await Promise.all([fs.resolve(root), fs.resolve(abs)])
    return fs.contains(parent, child)
  } catch {
    // 目标可能还不存在（写新文件）时 resolve 会失败；词法与 symlink 检查已判过，不额外收紧。
    return true
  }
}

/**
 * 工作区相对路径 → 绝对路径。顺序固定：词法越界 → 逐级 symlink → 规范化包含。
 * @returns {{abs: string, code?: undefined}|{abs?: undefined, code: string}}
 */
async function targetOf(ctx, root, relPath) {
  // 根目录本身用空串 / '.' 表示。
  if (relPath === undefined || relPath === null || relPath === '' || relPath === '.') return { abs: root }
  const abs = inside(root, relPath)
  if (!abs) return { code: 'outside-workspace' }
  // Windows 的 `名字::$DATA` 是同一份内容的别名：换个写法就能绕过按路径串行化的写闸，
  // 而 NTFS 上文件名本来就不许出现 ':'，这里直接当越界。
  if (process.platform === 'win32' && relative(root, abs).includes(':')) return { code: 'outside-workspace' }
  if (await symlinkBelow(ctx, root, abs)) return { code: 'symlink' }
  if (!(await containedViaFs(ctx, root, abs))) return { code: 'outside-workspace' }
  return { abs }
}

/* ── R11-3：同一绝对路径的写串行化 ─────────────────────────────────── */

/** abs → 该路径上最后一次写操作的尾巴。队列排空即回收，不会长期驻留。 */
const writeQueues = new Map()

/**
 * 串行化同一路径的写：读内容 → 比哈希 → 备份 → 临时文件 → rename 全在临界区内，
 * 否则两次并发写会同时通过 baseHash 判定并互相覆盖。
 */
function withWriteLock(key, task) {
  const previous = writeQueues.get(key) || Promise.resolve()
  const run = previous.then(task, task)
  const tail = run.then(() => {}, () => {})
  writeQueues.set(key, tail)
  tail.then(() => {
    if (writeQueues.get(key) === tail) writeQueues.delete(key)
  })
  return run
}

/** 备份（`.bak` 结尾）与临时文件（`.tmp-…`）不允许成为写目标，否则一次保存就能毁掉回滚点。 */
const RESERVED_NAME = /\.bak$|\.tmp-/i

/* ── 统一入口 ──────────────────────────────────────────────────────── */

/**
 * 一条路由的完整生命周期：Connection 策略 → 方法 → 工作区根 → 路径边界 → 业务分支。
 * 路由名由 exact 路由表决定，不再靠 pathname 前缀猜。
 */
async function handle(ctx, req, res, spec) {
  const url = new URL(req.url || '/', 'http://localhost')

  // 1. Connection 策略：任何文件系统调用之前就拒绝。
  const denied = rejectionOf(ctx, req)
  if (denied) {
    res.writeHead(denied, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    res.end('rejected by connection policy')
    return
  }

  // 2. 方法：每条路由只接受自己的方法，其余一律 405 并给出 allow。
  if (req.method !== spec.method) {
    res.writeHead(405, {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      allow: spec.method
    })
    res.end('method not allowed')
    return
  }

  let root
  try {
    if (spec.method === 'GET') {
      // 3. 工作区根只从会话解析；客户端上报的 cwd 仅在 RS_TRUST_CLIENT_CWD=1 时采信。
      root = resolveRoot(ctx, url.searchParams.get('sessionId'), url.searchParams.get('cwd'))
      const run = GET_ROUTES[spec.name]
      if (!run) throw new Error('no handler for route: ' + spec.name)
      await run(ctx, res, url, root)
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
    root = resolveRoot(ctx, payload && payload.sessionId, payload && payload.cwd)
    const run = POST_ROUTES[spec.name]
    if (!run) throw new Error('no handler for route: ' + spec.name)
    await run(ctx, res, url, root, payload)
  } catch (error) {
    if (error && error.code === 'too-large') {
      fail(res, 413, 'too-large', 'request body too large')
      return
    }
    fail(res, 500, 'internal', redact(error instanceof Error ? error.message : String(error), root))
  }
}

/* ── GET 路由 ──────────────────────────────────────────────────────── */

const GET_ROUTES = {
  ping: getPing,
  asset: getAsset,
  'office-view': getOfficeView
}

async function getPing(ctx, res, url, root) {
  // 工具链的绝对路径：客户端拼指令时用，避免换工作区后相对路径失效。
  // 先看工作区里有没有（用户可能自己放了一份脚本），没有就指向包内副本——
  // 仓库根的同名目录已删除，包内这份是唯一随附来源。
  const auditRel = 'scripts/docx_audit.py'
  const auditCandidates = [
    root ? join(root, 'docx-precise-edit', auditRel.split('/').join(sep)) : '',
    join(HERE, 'skills', SKILL_NAME, auditRel.split('/').join(sep))
  ].filter(Boolean)
  let auditPath = ''
  for (const candidate of auditCandidates) {
    try {
      await fsp.access(candidate)
      auditPath = candidate
      break
    } catch { /* 换下一个候选 */ }
  }
  ok(res, {
    ready: true,
    version: 1,
    // 设置页的命名空间就是 Loader 条目 id：从 Host 递出去，客户端不必硬编码两处
    entryId: ownEntryId(ctx),
    paths: {
      word2md: join(PROC.word2mdDir(), 'word_to_md.py'),
      docxAudit: auditPath,
      // 技能随包提供并按 runtime 注册，这里给出包内目录，不再报 ~/.dsh/skills 的副本
      skills: BUNDLED_SKILLS.map((name) => join(HERE, 'skills', name))
    },
    limits: {
      editBytes: LIMITS.edit(),
      previewBytes: LIMITS.preview(),
      bodyBytes: LIMITS.body(),
      readBytes: LIMITS.read(),
      officeBytes: LIMITS.office()
    }
  })
}

/** 图片等相对资源：GET /research-studio/asset?sessionId=..&path=<工作区相对路径> */
async function getAsset(ctx, res, url, root) {
  if (!root) {
    denyJson(res, 'no-root')
    return
  }
  const target = await targetOf(ctx, root, url.searchParams.get('path'))
  if (target.code) {
    denyJson(res, target.code)
    return
  }
  const abs = target.abs
  const stat = await fsp.stat(abs)
  if (!stat.isFile()) {
    denyJson(res, 'not-a-file')
    return
  }
  // 上限：不允许把任意大文件整个读进堆。
  if (stat.size > LIMITS.read()) {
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
}

/** officecli 整页渲染：作为 iframe 文档返回，样式与脚本被 iframe 隔离，不污染面板。 */
async function getOfficeView(ctx, res, url, root) {
  if (!root) {
    denyText(res, 'no-root')
    return
  }
  const target = await targetOf(ctx, root, String(url.searchParams.get('path') || ''))
  if (target.code) {
    denyText(res, target.code)
    return
  }
  const abs = target.abs
  if (!(await officecliAvailable())) {
    res.writeHead(501, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('officecli not available')
    return
  }
  let key = ''
  try {
    const stat = await fsp.stat(abs)
    if (!stat.isFile()) {
      denyText(res, 'not-a-file')
      return
    }
    key = abs + '|' + stat.mtimeMs + '|' + stat.size
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not-found')
    return
  }
  let html = officeViewCache.get(key)
  if (!html) html = await renderWithOfficecli(abs, key)
  if (!html) {
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('render-failed')
    return
  }
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    // 它需要在 iframe 里跑 officecli 自带的脚本，但不给 allow-same-origin：没有自己的源。
    'content-security-policy': 'sandbox allow-scripts',
    'x-content-type-options': 'nosniff'
  })
  res.end(html)
}

/* ── POST 路由 ─────────────────────────────────────────────────────── */

const POST_ROUTES = {
  list: postList,
  read: postRead,
  write: postWrite,
  word2md: postWord2md,
  office: postOffice
}

async function postList(ctx, res, url, root, payload) {
  if (!root) {
    denyJson(res, 'no-root')
    return
  }
  const relPath = payload && payload.path
  const target = await targetOf(ctx, root, relPath)
  if (target.code) {
    denyJson(res, target.code)
    return
  }
  const dir = await fsp.readdir(target.abs, { withFileTypes: true })
  ok(res, {
    path: relPath,
    entries: dir.map((entry) => ({
      name: entry.name,
      type: entry.isDirectory() ? 'directory' : 'file'
    }))
  })
}

async function postRead(ctx, res, url, root, payload) {
  if (!root) {
    denyJson(res, 'no-root')
    return
  }
  const target = await targetOf(ctx, root, payload && payload.path)
  if (target.code) {
    denyJson(res, target.code)
    return
  }
  const abs = target.abs
  const stat = await fsp.stat(abs)
  if (!stat.isFile()) {
    denyJson(res, 'not-a-file')
    return
  }
  // maxBytes 让客户端可以主动要求"截断读"（大文件只读预览），
  // 不传则沿用 MAX_FILE；超限时返回前 N 字节并标记 truncated，不再直接 413。
  const wanted = Number(payload && payload.maxBytes)
  const cap = Number.isFinite(wanted) && wanted > 0
    ? Math.min(Math.max(wanted, 1024), LIMITS.read())
    : LIMITS.edit()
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
}

// Word → Markdown：调用随插件附带的转换器（word_to_md.py），产物落在 .docx 同级的 <名>_md/
async function postWord2md(ctx, res, url, root, payload) {
  if (!root) {
    denyJson(res, 'no-root')
    return
  }
  const target = await targetOf(ctx, root, payload && payload.path)
  if (target.code) {
    denyJson(res, target.code)
    return
  }
  const abs = target.abs
  if (!/\.docx$/i.test(abs)) {
    fail(res, 400, 'not-docx', 'only .docx can be converted')
    return
  }
  const stat = await fsp.stat(abs)
  if (!stat.isFile()) {
    denyJson(res, 'not-a-file')
    return
  }
  if (stat.size > LIMITS.office()) {
    fail(res, 413, 'too-large', 'docx exceeds the office limit')
    return
  }
  const toolDir = PROC.word2mdDir()
  const script = join(toolDir, 'word_to_md.py')
  try {
    await fsp.access(script)
  } catch {
    fail(res, 501, 'no-converter', 'word_to_md.py not found at ' + script)
    return
  }
  const python = PROC.python()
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
    markdownPath: relative(root, mdPath).split(sep).join('/'),
    outputDir: relative(root, outDir).split(sep).join('/'),
    ms: Date.now() - started,
    tail: run.stdout.split('\n').filter((line) => line.trim()).slice(-6)
  })
}

/**
 * 面板会把返回的 `html` 直接插进 DOM 渲染：除了 ooxml.js 的清洗，响应本身再带上
 * CSP 与 nosniff，任何漏网的标记都拿不到执行面（R11-4）。
 */
const OFFICE_HEADERS = {
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
  'x-content-type-options': 'nosniff'
}

// Office 预览：docx / xlsx / pptx 在 Host 侧解包转成简单 HTML（不引第三方库）
async function postOffice(ctx, res, url, root, payload) {
  if (!root) {
    denyJson(res, 'no-root')
    return
  }
  const relPath = payload && payload.path
  const target = await targetOf(ctx, root, relPath)
  if (target.code) {
    denyJson(res, target.code)
    return
  }
  const abs = target.abs
  const stat = await fsp.stat(abs)
  if (!stat.isFile()) {
    denyJson(res, 'not-a-file')
    return
  }
  if (stat.size > LIMITS.office()) {
    fail(res, 413, 'too-large', 'office file exceeds ' + Math.round(LIMITS.office() / MB) + ' MB')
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
    ? PREFIX + '/office-view?sessionId=' + encodeURIComponent((payload && payload.sessionId) || '')
      + '&cwd=' + encodeURIComponent((payload && payload.cwd) || '')
      + '&path=' + encodeURIComponent(relPath)
    : ''
  ok(res, { html: converted.html, paragraphs: converted.paragraphs || 0, size: stat.size, viewer: viewer }, OFFICE_HEADERS)
}

/**
 * 保存。目标必须是普通文件或不存在；目录、symlink、备份/临时名字一律拒绝。
 * 同一绝对路径串行化，版本判定仍用内容哈希（mtime 分辨率可能是 1 秒）。
 */
async function postWrite(ctx, res, url, root, payload) {
  if (!root) {
    denyJson(res, 'no-root')
    return
  }
  const content = payload && payload.content
  if (typeof content !== 'string') {
    fail(res, 400, 'bad-content', 'content must be a string')
    return
  }
  const target = await targetOf(ctx, root, payload && payload.path)
  if (target.code) {
    denyJson(res, target.code)
    return
  }
  const abs = target.abs
  if (abs === root) {
    denyJson(res, 'not-a-file')
    return
  }
  if (RESERVED_NAME.test(basename(abs))) {
    denyJson(res, 'reserved-path')
    return
  }
  const kind = await pathType(ctx, abs)
  if (kind === 'symlink') {
    denyJson(res, 'symlink')
    return
  }
  if (kind !== undefined && kind !== 'file') {
    denyJson(res, 'not-a-file')
    return
  }

  const baseHash = payload && payload.baseHash
  const outcome = await withWriteLock(abs, async () => {
    // 入队后重判一次类型：等锁期间目标可能被换成目录或链接。
    const again = await pathType(ctx, abs)
    if (again === 'symlink') return { deny: 'symlink' }
    if (again !== undefined && again !== 'file') return { deny: 'not-a-file' }

    let before
    let current
    try {
      before = await fsp.stat(abs)
      current = await fsp.readFile(abs, 'utf8')
    } catch {
      before = undefined
      current = undefined
    }
    const currentHash = typeof current === 'string' ? hashText(current) : null
    if (typeof baseHash === 'string' && currentHash !== null && baseHash !== currentHash) {
      return { conflict: { hash: currentHash, text: current } }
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
    const tmp = abs + '.tmp-' + process.pid + '-' + Date.now() + '-' + writeSeq++
    await fsp.writeFile(tmp, content, 'utf8')
    try {
      await fsp.rename(tmp, abs)
    } catch (renameError) {
      await fsp.rm(tmp, { force: true }).catch(() => {})
      throw renameError
    }
    const after = await fsp.stat(abs)
    return { value: { hash: hashText(content), mtimeMs: after.mtimeMs, size: after.size } }
  })

  if (outcome.deny) {
    denyJson(res, outcome.deny)
    return
  }
  if (outcome.conflict) {
    json(res, 409, {
      ok: false,
      error: { code: 'conflict', message: 'file changed on disk since it was loaded' },
      hash: outcome.conflict.hash,
      text: outcome.conflict.text
    })
    return
  }
  ok(res, outcome.value)
}

/** 同一毫秒内的两次写也要拿到不同的临时文件名。 */
let writeSeq = 0

/**
 * Host plugin body.
 * @param ctx - Host context carrying the web server.
 * @param config - Loader-validated Config (volatile fields are stable references; read via `.get()`).
 */
export function apply(ctx, config) {
  const configLimits = (config && config.limits) || {}
  const configProcs = (config && config.processes) || {}

  // 每次取值都现读：volatile 字段的值随 Loader 提交而变，闭包持有引用即可热生效。
  LIMITS = {
    edit: () => resolveMb(configLimits.editMb, 'RS_MAX_EDIT_MB', 12),
    preview: () => resolveMb(configLimits.previewMb, 'RS_MAX_PREVIEW_MB', 12),
    body: () => resolveMb(configLimits.bodyMb, 'RS_MAX_BODY_MB', 20),
    read: () => resolveMb(configLimits.readMb, 'RS_MAX_READ_MB', 24),
    office: () => resolveMb(configLimits.officeMb, 'RS_MAX_OFFICE_MB', 48)
  }
  PROC = {
    python: () => resolvePath(configProcs.pythonPath, 'RS_PYTHON', 'python'),
    officecli: () => resolvePath(configProcs.officecliBin, 'OFFICECLI_BIN', 'officecli'),
    word2mdDir: () => resolvePath(configProcs.word2mdDir, 'RS_WORD2MD_DIR', join(HERE, 'word2md'))
  }

  // officecli 的探测结果是记忆化的、渲染缓存键里也没有 bin 维度：
  // bin 一改必须让两者失效，否则「设置页改了等于没改」。
  ctx.on?.('loader/volatile-update', (paths) => {
    const touched = (paths || []).some((path) => Array.isArray(path) && path[0] === 'processes' && path[1] === 'officecliBin')
    if (touched) {
      officecliReady = undefined
      officeViewCache.clear()
    }
  })

  // 技能与提示词不依赖 Web 服务器：先注册，保证 Harness 有两个入口都拿到它们。
  registerBundledSkills(ctx)
  registerDocxPolicy(ctx)
  registerThesisPolicy(ctx)
  registerRevisionCardTool(ctx)

  const server = ctx.webServer
  if (!server || typeof server.register !== 'function') {
    console.warn('[research-studio] webServer unavailable; file routes not registered')
    return
  }
  // R11-1：八条 exact 路由，URL 与拆分前一致；未命中的路径交给载体的回退。
  for (const spec of ROUTES) {
    const path = PREFIX + '/' + spec.name
    ctx.effect(
      () => server.register({
        kind: 'exact',
        path,
        handler: (req, res) => handle(ctx, req, res, spec)
      }),
      'dsh-research-studio: ' + spec.method + ' ' + path
    )
  }
  // KaTeX 静态资源：唯一的前缀路由，只服务 vendor/katex 里白名单内的文件
  // （字体在 fonts/ 子目录，所以这里必须是 prefix）。不碰工作区，因此不经过
  // Connection 策略，也不接受调用方拼接出的任意路径。
  ctx.effect(
    () => server.register({ kind: 'prefix', path: PREFIX + '/vendor', handler: (req, res) => serveVendor(res, req) }),
    'dsh-research-studio: GET /research-studio/vendor/*'
  )
  // 预置卡片页：模型只发一行 iframe 指向这里，卡片本体（模板 + 按钮逻辑）随插件发布
  ctx.effect(
    () => server.register({ kind: 'exact', path: PREFIX + '/card', handler: (req, res) => serveCard(res, req) }),
    'dsh-research-studio: GET /research-studio/card'
  )
  console.log('[research-studio] host routes ready: ' + ROUTES.length + ' exact routes + vendor + card under ' + PREFIX)
}
