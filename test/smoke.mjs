// 浏览器半部的本地单测：注册契约 + Markdown 引擎 + 首屏渲染。
// 运行：node test/smoke.mjs
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

let captured = null
const sandbox = {
  window: { addEventListener() {}, removeEventListener() {}, __ModuleLoader__: { load: (def) => { captured = def } } },
  document: undefined,
  console: { log() {}, warn() {} },
  fetch: () => Promise.reject(new Error('no network in tests')),
  URL,
  URLSearchParams,
  setTimeout: () => 0,
  clearTimeout: () => {},
  setInterval: () => 0,
  clearInterval: () => {}
}
sandbox.globalThis = sandbox
createContext(sandbox)
runInContext(source, sandbox)

const assert = (cond, message) => {
  if (!cond) throw new Error('FAIL: ' + message)
  console.log('  ok  ' + message)
}

if (!captured) throw new Error('module loader never called')
assert(captured.id === 'dsh-research-studio', 'module id = dsh-research-studio')

const fakeReact = {
  useState: (v) => [v, () => {}],
  useRef: (v) => ({ current: v }),
  useEffect: () => {},
  createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat() })
}
const mod = captured.factory((name) => {
  if (name === 'react') return fakeReact
  throw new Error('unexpected require: ' + name)
})

assert(typeof mod.apply === 'function', 'exports.apply')
assert(mod.inject.includes('sidebarRightTabs') && mod.inject.includes('slots'), 'inject 声明 sidebarRightTabs / slots')

// ── 注册契约：一个 tab 类型 + 一个页签 body ─────────────────────────────
const types = []
const bodies = []
let bodyComponent = null
mod.apply({
  effect: (fn) => { fn() },
  sidebarRightTabs: { register: (def) => { types.push(def); return () => {} } },
  slots: {
    inject: (_name, cb) => cb(),
    register: (def, comp) => { bodies.push(def); if (def.key === 'dsh-research-studio') bodyComponent = comp; return () => {} }
  }
})

assert(types.length === 1, '注册了一个右侧栏 tab 类型')
const def = types[0]
assert(def.id === 'dsh-research-studio', 'tab id')
assert(def.kind === 'research-studio', 'tab kind（openTab 用它）')
assert(def.patterns === undefined, '没声明 patterns → 页类型，由 kind 打开（不抢占 .md 资源）')
assert(Array.isArray(def.guide) && def.guide.length === 1, '「开始」页贡献一张卡片')
assert(def.guide[0].title() === 'Research Studio', '卡片标题 Research Studio')
assert(typeof def.guide[0].order === 'number', '卡片有排序')
assert(typeof def.guide[0].icon === 'function', '卡片有图标组件')

const paneBodies = bodies.filter((b) => b.key === 'dsh-research-studio')
assert(paneBodies.length === 1, 'body 注册在 sidebar.right.pane.tab 的 id 键上')
assert(!bodies.some((b) => b.key === 'rs_revision_card'), '改稿卡片已移除：不再注册 toolview')
assert(typeof bodyComponent === 'function', 'body 是组件')

// ── Markdown 引擎 ───────────────────────────────────────────────────────
const t = mod.__test
const sample = [
  '# 3.2 讨论',
  '',
  '本研究发现，社交媒体使用时长与睡眠质量呈负相关。',
  '',
  '> 引用一段别人的话。',
  '',
  '- 第一点',
  '- 第二点',
  '',
  '```ts',
  'const x = 1',
  '',
  'const y = 2',
  '```',
  '',
  '| a | b |',
  '| - | - |',
  '',
  '---',
  ''
].join('\n')

const blocks = t.parseBlocks(sample)
assert(blocks.length === 7, 'block 数量 = 7')
assert(blocks[0].type === 'heading' && blocks[0].level === 1, '第一条是 h1')
assert(blocks[2].type === 'quote', '第三条是引用')
assert(blocks[3].type === 'list' && blocks[3].items.length === 2, '列表两项')
assert(blocks[4].type === 'code' && blocks[4].text.includes('const y = 2'), '代码块保留内容')
assert(blocks[6].type === 'hr', '分割线')

// ── 行号：块 ⇄ 磁盘原文的行区间（左侧行号栏与「跳到第 N 行」都靠它）─────
assert(blocks[1].line === 3 && blocks[1].endLine === 3, '段落记下所在行（第 3 行）')
assert(blocks[3].line === 7 && blocks[3].endLine === 8, '列表是 7–8 行的区间')
assert(blocks[4].line === 10 && blocks[4].endLine === 14, '代码块含围栏起止行')
assert(blocks[6].line === 19, '最后一条分割线在第 19 行')
const splitLine = t.parseBlocks('图 2-1 曲线<table><tr><td>1</td></tr></table>')
assert(splitLine.length === 2 && splitLine[0].line === 1 && splitLine[1].line === 1, '同行拆成图注+表格后行号不错位')
assert(t.blockIndexAtLine(blocks, 12) === 4, '行号 12 → 代码块')
assert(t.blockIndexAtLine(blocks, 6) === 2, '空行落到前一个块')
assert(t.blockIndexAtLine(blocks, 0) === -1, '行号 0 无效')
assert(t.blockIndexAtLine(blocks, 999) === blocks.length - 1, '超出末尾落到最后一个块')
const spec = t.parseLineSpec('第三章.md:3-5')
assert(spec && spec.start === 3 && spec.end === 5, '文件:起-止 → 行区间')
assert(t.parseLineSpec('第 3 行').start === 3, '「第 3 行」也认')
assert(t.parseLineSpec('随便什么') === null, '解析不出行号给 null')
assert(t.renderBlock(blocks[3], 3, (s) => s).includes('data-line="7" data-line-end="8"'), '多行块的 HTML 带行区间')

const html = blocks.map((b, i) => t.renderBlock(b, i, (s) => s)).join('')
assert(html.includes('<h1 data-blk="0" data-line="1">3.2 讨论</h1>'), 'heading 渲染带 block 下标与源码行号')
const escaped = t.renderBlock(t.parseBlocks('<img src=x onerror=alert(1)>')[0], 0, (s) => s)
assert(!escaped.includes('<img src=x'), '原始 HTML 被转义')

const inlineHtml = t.inline('这是**加粗**和`code`以及[链接](https://a.b)', (s) => s)
assert(inlineHtml.includes('<strong>加粗</strong>') && inlineHtml.includes('<code>code</code>'), '行内语法')

const fakeEl = (innerText, extra = {}) => ({ innerText, querySelector: () => null, querySelectorAll: () => [], ...extra })
assert(t.serializeBlock(fakeEl('新标题'), blocks[0]) === '# 新标题', '标题回写')
assert(t.serializeBlock(fakeEl('改过的段落'), blocks[1]) === '改过的段落', '段落回写')
assert(t.serializeBlock(fakeEl('', { querySelector: () => fakeEl('const z = 3') }), blocks[4]) === '```ts\nconst z = 3\n```', '代码块回写')
assert(t.serializeBlock(fakeEl('x'), blocks[6]) === blocks[6].md, '未编辑块原样保留')
// ── 回归：表格 / 行内公式必须真能写回（否则「已保存」是假话，刷新就回滚） ─────
const fakeNode = (tagName, value, attrs = {}, extra = {}) => ({
  nodeType: 1,
  tagName,
  getAttribute: (name) => (name in attrs ? attrs[name] : null),
  childNodes: [{ nodeType: 3, nodeValue: value }],
  ...extra
})
const fakeText = (value) => ({ nodeType: 3, nodeValue: value })
const mathSpan = fakeNode('SPAN', 'ρT', { 'data-tex': '\\rho_T', class: 'rs-math' })
const mathPara = { nodeType: 1, tagName: 'P', getAttribute: () => null, childNodes: [fakeText('含公式 '), mathSpan, fakeText(' 与关键词')] }
assert(t.serializeInline(mathPara) === '含公式 $\\rho_T$ 与关键词', '行内公式回写成 TeX，不退化成字形')

const tableBlock = t.parseBlocks('| 指标 | 说明 |\n| --- | --- |\n| 行1 | 单元格甲 |')[0]
assert(tableBlock.type === 'table', '表格块被识别')
const tdCell = (value) => fakeNode('TD', value)
const thCell = (value) => fakeNode('TH', value)
const tableEl = {
  nodeType: 1,
  tagName: 'DIV',
  getAttribute: () => null,
  childNodes: [],
  querySelectorAll: (sel) => {
    if (sel === 'thead th') return [thCell('指标'), thCell('说明')]
    if (sel === 'tbody tr') return [{ querySelectorAll: (s) => (s === 'td' ? [tdCell('行1'), tdCell('单元格甲-改')] : []) }]
    return []
  }
}
const tableOut = t.serializeBlock(tableEl, tableBlock)
assert(tableOut === '| 指标 | 说明 |\n| --- | --- |\n| 行1 | 单元格甲-改 |', '表格单元格的改动会写回 Markdown（不再原样吐 b.md）')
assert(tableOut !== tableBlock.md, '改了表格 ≠ 原文，保存不会退化成空操作')
assert(t.serializeBlock(tableEl, Object.assign({}, tableBlock, { md: '| a | b |\n| --- | --- |\n| 1 | 2 |' })).indexOf('单元格甲-改') > 0, '表格回写不依赖原来的 b.md')

const mathBlk = t.parseBlocks('\\[\nE = mc^2\n\\]')[0]
assert(mathBlk.type === 'math', '公式块被识别')
assert(t.renderBlock(mathBlk, 0, (s) => s).includes('contenteditable="false"'), '公式块在编辑态禁止就地输入（没有可靠反序列化）')
assert(t.serializeBlock(fakeEl('乱改'), mathBlk) === mathBlk.md, '公式块只按原文回写')

const htmlBlk = t.parseBlocks('<table><tr><td>a</td></tr></table>')[0]
assert(t.renderBlock(htmlBlk, 0, (s) => s).includes('contenteditable="false"'), 'HTML 块同样禁止就地输入')


const lines = t.linesOf(sample, '本研究发现，社交媒体使用时长与睡眠质量呈负相关。')
assert(lines && lines.start === 3 && lines.end === 3, '选区映射到第 3 行')
assert(t.linesOf('a\na', 'a') === null, '重复内容不给行号')

// ── 引用 chip 插入 ─────────────────────────────────────────────────────
let draft = ''
let chip = null
const fakeInput = {
  state: { getSnapshot: () => ({ draft, draftRev: 1, occurrences: [], phase: 'idle' }) },
  setDraft: (v) => { draft = v },
  insertQuote: (text) => { chip = { kind: 'quote', text }; return true },
  focus: () => { chip.focused = true },
  insertReference: (payload, span) => { chip = { kind: 'chip', payload, span }; return true }
}
const ctxForInput = (input) => ({
  sessions: { scope: () => ({ emit: () => {} }) },
  get: (n) => (n === 'conversation' ? { input: { for: () => input } } : undefined)
})
const quote = t.insertQuoteToComposer(ctxForInput(fakeInput), 'sid', { text: '正文内容', label: '第三章.md:5', ref: '```第三章.md:5\n正文内容\n```' })
assert(quote.ok === true && quote.mode === 'quote', '走原生 insertQuote 通道')
assert(chip && chip.kind === 'quote', '传给宿主的是原生引用')
assert(chip.text.startsWith('> 正文内容'), '引用正文以 Markdown 引用块形式在前')
assert(chip.text.endsWith('来源：第三章.md:5'), '引用块末尾补了来源行')
assert(/^> 来源：/.test(chip.text.split('\n\n')[0].split('\n').slice(-1)[0]) || chip.text.includes('\n>\n> 来源：'), '来源行本身也在引用块里')
assert(chip.focused === true, '插入后焦点交还输入框')

// 老宿主：没有 insertQuote，退回 reference chip
let chip2 = null
const chipInput = {
  state: { getSnapshot: () => ({ draft: '', draftRev: 1, occurrences: [], phase: 'idle' }) },
  setDraft: () => {},
  insertReference: (payload, span) => { chip2 = { payload, span }; return true }
}
const chipResult = t.insertQuoteToComposer(ctxForInput(chipInput), 'sid', { text: '正文', label: 'a.md:3', ref: '```a.md:3\n正文\n```' })
assert(chipResult.ok === true && chipResult.mode === 'chip', '无 insertQuote 时退回 chip 通道')
assert(chip2.payload.source === 'reference' && chip2.payload.label === 'a.md:3', 'chip 携带 label 与 ref')

// 宿主没有 chip 通道 → 退回纯文本
let plain = ''
const plainInput = {
  state: { getSnapshot: () => ({ draft: plain, draftRev: 1, occurrences: [], phase: 'idle' }) },
  setDraft: (v) => { plain = v }
}
const fallback = t.insertQuoteToComposer(ctxForInput(plainInput), 'sid', { text: '引用内容', label: 'a.md:3', ref: '```a.md:3\n引用内容\n```' })
assert(fallback.ok === true && plain.startsWith('```a.md:3'), '无 chip 通道时退回纯文本')

assert(t.foldOffset('abcd', [], 4) === 4, '无 chip 时偏移不折叠')
assert(t.foldOffset('abXXXXXX', [{ offset: 2, length: 6 }], 8) === 3, 'chip 折算成一个字符（ab + 1）')

// ── 文件类型分派：决定走写作台还是只读预览 ─────────────────────────────
const kinds = {
  '第三章.md': 'doc',
  '第三章.docx': 'office',
  '第三章.pdf': 'pdf',
  '图3-1_试样.png': 'image',
  'package.json': 'text',
  'a.html': 'html',
  'unknown.bin': 'unknown'
}
for (const [name, expected] of Object.entries(kinds)) {
  assert(t.kindOf(name) === expected, `类型分派 ${name} → ${expected}`)
}
assert(t.kindOf('dir/子目录/稿子.txt') === 'doc', '带路径的 txt 仍走写作台')
assert(t.kindOf('') === 'unknown', '空路径不崩')

// ── @ 提及写法（与宿主 formatFileMention 同一套规则） ─────────────────
assert(t.mentionFor('第三章.md', false) === '@第三章.md', '@ 文件提及无空格')
assert(t.mentionFor('新章节图像', true) === '@新章节图像/', '@ 文件夹提及带结尾斜杠')
assert(t.mentionFor('my notes/a b.md', false) === '@"my notes/a b.md"', '@ 含空格加引号')
assert(t.mentionFor('dir\\sub\\x.md', false) === '@dir/sub/x.md', '@ 反斜杠转正斜杠')
assert(t.mentionFor('bad"name.md', false) === '', '@ 含引号无法表达时返回空串')
// ── @ 引用插入（假 ctx 走真实 referenceInChat） ────────────────────────
function makeDraftCtx(options = {}) {
  const { draft = '', phase = 'idle', noScope = false, noConv = false, noEmit = false } = options
  const emitted = []
  const actx = { emit: (name, payload) => emitted.push({ name, payload }) }
  if (noEmit) delete actx.emit
  return {
    emitted,
    ctx: {
      sessions: { scope: () => (noScope ? undefined : actx) },
      get: (name) => {
        if (name !== 'conversation' || noConv) return undefined
        return { input: { for: () => ({ state: { getSnapshot: () => ({ draft, draftRev: 7, phase }) } }) } }
      }
    }
  }
}
{
  // 同步回 Word 的指令
  const sync = t.buildSyncPrompt('D:/ws/第三章.md', 'D:/ws')
  assert(sync.includes('第三章.docx'), '同步指令点名同名 docx')
  assert(sync.includes('版式'), '同步指令要求保持版式')
  assert(sync.includes('docx-precise-edit'), '同步指令要求用该技能')
  assert(sync.includes('--expect-changed') && sync.includes('--baseline'), '同步指令要求审计参数')
  assert(sync.includes('PASS/FAIL'), '同步指令要求给审计结论')
  assert(!sync.includes('D:/ws'), '同步指令不写绝对路径')
  const h = makeDraftCtx({ draft: '' })
  assert(t.referenceInChat(h.ctx, 's1', '第三章.md', false) === true, '@ 插入返回 true')
  assert(h.emitted.length === 1, '@ 只发一次事件')
  assert(h.emitted[0].name === 'slash/input-insert-text', '@ 走宿主插入通道')
  assert(h.emitted[0].payload.text === '@第三章.md ', '@ 空草稿不加前导空格')
  assert(h.emitted[0].payload.span.start === 0 && h.emitted[0].payload.span.draftRev === 7, '@ span 锚在草稿末尾')

  const h2 = makeDraftCtx({ draft: '看看这个' })
  t.referenceInChat(h2.ctx, 's1', '第三章.md', false)
  assert(h2.emitted[0].payload.text === ' @第三章.md ', '@ 有文字时自动补前导空格')
  assert(h2.emitted[0].payload.span.start === 4, '@ span 落在草稿末尾')

  const h3 = makeDraftCtx({ draft: '已有空格 ' })
  t.referenceInChat(h3.ctx, 's1', 'a.md', false)
  assert(h3.emitted[0].payload.text === '@a.md ', '@ 末尾已有空格不重复补')

  const h4 = makeDraftCtx({ draft: '' })
  t.referenceInChat(h4.ctx, 's1', '新章节图像', true)
  assert(h4.emitted[0].payload.text === '@新章节图像/ ', '@ 文件夹带结尾斜杠')

  assert(t.referenceInChat(makeDraftCtx({ noScope: true }).ctx, 's1', 'a.md', false) === false, '@ 无会话作用域时拒绝')
  assert(t.referenceInChat(makeDraftCtx({ noConv: true }).ctx, 's1', 'a.md', false) === false, '@ 无 conversation 时拒绝')
  assert(t.referenceInChat(makeDraftCtx({ noEmit: true }).ctx, 's1', 'a.md', false) === false, '@ 无 emit 时拒绝')
  assert(t.referenceInChat(makeDraftCtx({ phase: 'submitting' }).ctx, 's1', 'a.md', false) === false, '@ 提交中拒绝')
  assert(t.referenceInChat(makeDraftCtx({ phase: 'adjudicating' }).ctx, 's1', 'a.md', false) === false, '@ 裁决中拒绝')
// ── 「转 MD」按钮插入的指令 ───────────────────────────────────────────
{
  const prompt = t.buildConvertPrompt('D:/ws/第三章.docx', 'D:/ws')
  assert(/word_to_md\.py/.test(prompt), '指令点明用哪个脚本')
  assert(prompt.includes('同名文件') && prompt.includes('第三章_md/'), '指令说明 md 与附件位置')
  assert(prompt.includes('第三章_转换.md'), '指令写明同名冲突时的改名规则')
  assert(prompt.includes('docx-precise-edit'), '指令要求加载该技能')
  assert(prompt.includes('snapshot') && prompt.includes('captions') && prompt.includes('mathtype_ops'), '指令点名三个核对脚本作基准')
  assert(prompt.includes('不要自己数'), '指令禁止手数数量')
  assert(prompt.includes('重跑一遍核对'), '指令要求修完复验')
  assert(prompt.includes('对照表'), '指令要求给出对照表')
  assert(!prompt.includes('D:/ws'), '指令里用相对路径，不写绝对路径')
  assert(!prompt.includes('第三章.docx'), '文件名由 @ 引用承担，指令里不重复')
  assert(t.relTo('D:/ws', 'D:/ws/lib/word2md/word_to_md.py') === 'lib/word2md/word_to_md.py', '工作区内路径相对化')
  assert(t.relTo('D:/ws', 'E:/other/x.py') === 'E:/other/x.py', '工作区外保留绝对路径')

  // 换工作区：脚本路径按该工作区相对化
  const originalTools = { ...t.TOOLS }
  t.TOOLS.word2md = 'E:/other/ws/lib/word2md/word_to_md.py'
  const elsewhere = t.buildConvertPrompt('E:/other/ws/第五章.docx', 'E:/other/ws')
  assert(elsewhere.includes('lib/word2md/word_to_md.py'), '脚本路径按工作区相对化')
  assert(elsewhere.includes('第五章_转换.md') && elsewhere.includes('第五章_md/'), '文件名随 docx 变化')
  assert(!elsewhere.includes('D:/boshi'), '不残留上一次的目录')
  Object.assign(t.TOOLS, originalTools)

  // 同步回 Word 的指令
  const sync = t.buildSyncPrompt('D:/ws/第三章.md', 'D:/ws')
  assert(sync.includes('第三章.docx'), '同步指令点名同名 docx')
  assert(sync.includes('版式'), '同步指令要求保持版式')
  assert(sync.includes('docx-precise-edit'), '同步指令要求用该技能')
  assert(sync.includes('--expect-changed') && sync.includes('--baseline'), '同步指令要求审计参数')
  assert(sync.includes('PASS/FAIL'), '同步指令要求给审计结论')
  assert(!sync.includes('D:/ws'), '同步指令不写绝对路径')
  const h = makeDraftCtx({ draft: '' })
  assert(t.insertDraftText(h.ctx, 's1', 'hello') === true, '插入文本返回 true')
  assert(h.emitted[0].payload.text === 'hello', '空草稿原样写入')

  const h2 = makeDraftCtx({ draft: '已有内容' })
  t.insertDraftText(h2.ctx, 's1', 'next')
  assert(h2.emitted[0].payload.text === '\nnext', '已有内容时自动换行')

  const h3 = makeDraftCtx({ draft: '结尾换行\n' })
  t.insertDraftText(h3.ctx, 's1', 'next')
  assert(h3.emitted[0].payload.text === 'next', '已换行则不重复换行')

  assert(t.insertDraftText(makeDraftCtx({ noConv: true }).ctx, 's1', 'x') === false, '无 conversation 时拒绝')
  assert(t.insertDraftText(makeDraftCtx({ phase: 'submitting' }).ctx, 's1', 'x') === false, '提交中拒绝')
}
}

// ── 首屏渲染（假 React 走一遍 render） ─────────────────────────────────
const walk = (node, out = []) => {
  if (!node || typeof node !== 'object') return out
  if (typeof node.type === 'function') return walk(node.type(node.props), out)
  out.push(node)
  for (const c of node.children || []) walk(c, out)
  return out
}
const fakeCtx = {
  remote: { workspaceFiles: { list: () => Promise.resolve({ entries: [] }) } },
  sessions: { scope: () => ({}) },
  get: () => undefined
}
const Body = bodyComponent
const tree = Body({
  ctx: fakeCtx,
  sessionId: 's1',
  visible: true,
  useTabInfo: () => ({ tab: { id: 'dsh-research-studio', kind: 'research-studio' } })
})
const nodes = walk(tree)
assert(nodes.some((n) => n.props.className === 'rs-root'), '首屏渲染出 rs-root')
assert(nodes.some((n) => n.children && n.children[0] === '文件'), '首屏标签行有「文件」')
assert(nodes.some((n) => n.props && n.props.className === 'rs-icon' && n.props['aria-label'] === '刷新文件列表'), '首屏标签行右侧有刷新')

// 工具条按钮必须真正带上事件（曾经因数组子节点导致点击无效）
const toolButtons = nodes.filter((n) => n.type === 'button' && n.props && typeof n.props.onClick === 'function')
assert(toolButtons.length >= 1, '标签行里的按钮挂上了 onClick')
const refreshBtn = nodes.find((n) => n.props && n.props.className === 'rs-icon')
assert(refreshBtn && typeof refreshBtn.props.onClick === 'function', '刷新按钮有 onClick')

// ── 渲染升级：公式 / 表格 / 内联 HTML ─────────────────────────────────
const mathBlock = t.parseBlocks('$$\nE_{50}=\\frac{0.5\\sigma_1-\\sigma_0}{\\varepsilon_{a50}-\\varepsilon_{a0}}\n$$')
assert(mathBlock.length === 1 && mathBlock[0].type === 'math', '$$ 块被识别为公式')
// KaTeX 现在外部懒加载：未到达前公式必须由内置排版器兜底，且不出现空占位
assert(t.hasKatex() === false, '启动时 KaTeX 未加载（外置，不再内联）')
const mathHtml = t.renderBlock(mathBlock[0], 0, (s) => s)
assert(mathHtml.includes('rs-math-block'), '公式块有容器 class')
assert(mathHtml.includes('rs-tex') && !mathHtml.includes('katex'), 'KaTeX 未就绪时走内置排版器')
assert(t.renderTex('\\frac{a}{b}').includes('rs-frac'), '回退排版器仍能画分式')
assert(t.renderTex('\\varepsilon_{50}').includes('ε'), '回退排版器映射希腊字母')
assert(t.renderTex('\\tau_u').includes('τ'), '回退排版器映射 \\tau')
assert(t.vendorUrl('katex.min.js') === '/research-studio/vendor/katex.min.js', 'vendorUrl 指向 Host 的 vendor 路由')
assert(t.vendorUrl('fonts/KaTeX_Main-Regular.woff2') === '/research-studio/vendor/fonts/KaTeX_Main-Regular.woff2', 'vendorUrl 支持 fonts 子目录')

// 模拟脚本加载完成：注入一个假 KaTeX，公式应改走 KaTeX 分支
t.setKatex({ renderToString: (src) => '<span class="katex">' + src + '</span>' })
assert(t.hasKatex() === true, 'KaTeX 到达后标记为已加载')
assert(t.renderMath('x', true).includes('katex'), 'renderMath 走 KaTeX 分支')
assert(t.renderBlock(mathBlock[0], 0, (s) => s).includes('katex'), '重绘后公式块用 KaTeX')
t.setKatex(null)
assert(t.renderMath('x', true).includes('rs-tex'), 'KaTeX 撤走后回到内置排版器')

const tbl = t.parseBlocks('| 名称 | 水分 |\n| --- | --- |\n| 无烟煤 | 10.51 |')
assert(tbl[0].type === 'table', '表格被识别')
const tblHtml = t.renderBlock(tbl[0], 0, (s) => s)
assert(tblHtml.includes('<table') && tblHtml.includes('<th>名称</th>'), '表头渲染为 th')
assert(tblHtml.includes('<td>无烟煤</td>'), '表体渲染为 td')

const htmlInline = t.inline('应力<sup>191</sup>，见[图](a.png)', (s) => '/asset/' + s)
assert(htmlInline.includes('<sup>191</sup>'), '内联 <sup> 保留')
assert(htmlInline.includes('/asset/a.png'), '相对链接改写到 asset 路由')

const imgTag = t.inline('<img src="图/a.png" style="width:4.33in;height:1.8in"/>', (s) => '/asset/' + s)
assert(imgTag.includes('<img src="/asset/图/a.png"'), '内联 <img> 的 src 被改写')
assert(imgTag.includes('width:4.33in'), '内联 <img> 保留宽高')

const inlineMath = t.inline('其中 $\\tau_u=c+\\sigma\\tan\\varphi$ 成立', (s) => s)
assert(inlineMath.includes('rs-math'), '行内 $...$ 被识别')
assert(inlineMath.includes('τ'), '\\tau 映射')

// ── 原始 HTML 块（表格）白名单清洗 ─────────────────────────────────────
const rawTable = '<table style="width:100%;">\n<tr><td rowspan="4" style="text-align:center">无烟煤</td><td>0</td></tr>\n</table>'
const htmlBlocks = t.parseBlocks(rawTable)
assert(htmlBlocks.length === 1 && htmlBlocks[0].type === 'html', '原始 HTML 表格识别为 html 块')
const htmlOut = t.renderBlock(htmlBlocks[0], 0, (s) => '/asset/' + s)
assert(htmlOut.includes('<table') && htmlOut.includes('rowspan="4"'), '表格与合并单元格保留')
assert(htmlOut.includes('text-align:center'), '对齐样式保留')

const dirty = t.parseBlocks('<table><tr><td onclick="alert(1)" onerror="x">a</td><td><a href="javascript:alert(1)">b</a></td></tr><script>alert(2)</script></table>')
const dirtyOut = t.renderBlock(dirty[0], 0, (s) => s)
assert(!/onclick|onerror/i.test(dirtyOut), '事件属性被剔除')
assert(!/javascript:/i.test(dirtyOut), 'javascript: 协议被剔除')
assert(!/<script/i.test(dirtyOut), 'script 标签被剔除')

// ── 回归：图片块必须保留原文（防止保存时吞掉 <img>） ─────────────────
const imgDoc = '前置文字。\n\n<img src="a.png" style="width:1in">\n\n后文。'
const imgBlock = t.parseBlocks(imgDoc).find((b) => String(b.md || '').includes('<img'))
assert(!!imgBlock, '含图片的块被解析出来')
assert(String(imgBlock.md).includes('<img src="a.png"'), '图片块的 md 原文完整保留（未编辑时按原样回写）')
assert(!t.serializeBlock({ innerText: '', querySelector: () => null, querySelectorAll: () => [] }, imgBlock).includes('<img'), '纯文本序列化会丢图（这正是需要 renderedText 守卫的原因）')


// ── 按会话的界面状态（切走再切回来不能丢）──────────────────────────────
t.uiSave('sess-a', { openPath: 'D:/ws/第三章.md', expanded: { 'D:/ws/lib': true }, mode: 'edit', tabs: ['a.md'] })
t.uiSave('sess-a', { mode: 'preview' })
const uiA = t.uiLoad('sess-a')
assert(uiA.openPath === 'D:/ws/第三章.md', '界面状态：打开的文件被记住')
assert(uiA.expanded['D:/ws/lib'] === true, '界面状态：展开的目录被记住')
assert(uiA.mode === 'preview', '界面状态：后续 patch 覆盖同字段')
assert(uiA.tabs.length === 1, '界面状态：标签列表被记住')
assert(t.uiLoad('sess-b') === null, '界面状态：不同会话互不串味')

// ── 设置页：注册到 settings.section，能从 configForms 读写 ────────────────
assert(mod.inject.includes('configForms'), 'inject 声明 configForms')
{
  const registered = []
  const fakeForm = {
    getSnapshot: () => ({ status: 'ready', value: { limits: { readMb: 5 }, processes: {} }, revision: 3, writable: true }),
    subscribe: () => () => {},
    mutate: () => Promise.resolve(true)
  }
  const settingsCtx = {
    slots: { register: (opts, Comp) => { registered.push({ opts, Comp }); return () => {} }, inject: (name, fn) => fn() },
    configForms: { get: () => fakeForm, whileServed: (ns, fn) => fn() },
    effect: (fn) => { fn() }
  }
  t.installSettingsSection(settingsCtx)
  assert(registered.length === 1, '注册了一个设置页')
  assert(registered[0].opts.name === 'settings.section', '设置页挂在 settings.section')
  assert(registered[0].opts.id === 'research-studio' && typeof registered[0].opts.order === 'number', '设置页 id 与 order 合法')
  // 渲染成元素树：unwrap 函数组件（假 React 只造元素，不执行组件）
  let tree = registered[0].Comp()
  let guard = 0
  while (tree && typeof tree === 'object' && typeof tree.type === 'function' && guard++ < 10) {
    tree = tree.type(tree.props || {})
  }
  const inputs = []
  const buttons = []
  const walk = (node) => {
    if (!node) return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (typeof node !== 'object') return
    if (node.type === 'input') inputs.push(node)
    if (node.type === 'button') buttons.push(node)
    walk(node.children)
  }
  walk(tree)
  assert(inputs.length === 8, '设置页渲染出 8 个输入框')
  assert(inputs.filter((i) => i.props.type === 'number').length === 5, '其中 5 个是数值上限')
  assert(buttons.length === 2, '有「保存」与「恢复默认」两个按钮')
  assert(buttons.some((b) => /保存/.test(String(b.children))), '其中一个是「保存」')
  assert(buttons.some((b) => /恢复默认/.test(String(b.children))), '其中一个是「恢复默认」')
  // 数值框必须预填"当前生效值"：已配置的显示配置值，未配置的显示内置默认
  const numberValues = inputs.filter((i) => i.props.type === 'number').map((i) => String(i.props.value))
  assert(JSON.stringify(numberValues) === JSON.stringify(['12', '12', '20', '5', '48']), '数值框预填生效值（fake 配置 readMb=5，其余默认）' + JSON.stringify(numberValues))
  assert(inputs.every((i) => i.props.disabled === false), 'writable 时输入框可编辑')
}

// 没有 configForms 的部署：安静跳过，不注册空页
{
  const skipped = []
  t.installSettingsSection({
    slots: { register: (o) => { skipped.push(o); return () => {} }, inject: (n, fn) => fn() },
    effect: (fn) => { fn() }
  })
  assert(skipped.length === 0, '没有 configForms 时不注册设置页')
}


// ── 大纲：标题树来自 parseBlocks，跳转按块下标 ────────────────────────
{
  const blocks = t.parseBlocks('# 一\n\n正文\n\n## 二\n\n### 三\n\n#### 四')
  const heads = blocks
    .map((b, i) => ({ i, b }))
    .filter((x) => x.b && x.b.type === 'heading')
    .map((x) => ({ index: x.i, level: x.b.level, text: x.b.text }))
  assert(heads.length === 4, '标题树识别出 4 个标题')
  assert(heads.map((h) => h.level).join(',') === '1,2,3,4', '层级与 # 数量一致')
  assert(heads[1].text === '二', '标题文本去掉 #')
  assert(heads[0].index === 0, '块下标可用于跳转')
}

console.log('\n全部通过。')