// 生成一个纯静态的布局预览页：把 lib/client.js 里的 CSS 抽出来，配一份与真实
// 文档视图一致的骨架标记，再用窄/宽两种宽度并排渲染。
// 用途：改头部/标签行/工具条样式后，先在 test/layout.html 里量几何数据，别靠肉眼。
//
//   node scripts/layout-harness.mjs   →  test/layout.html
//
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = readFileSync(join(root, 'lib', 'client.js'), 'utf8')

const cssBlock = /var CSS = \[([\s\S]*?)\]\.join\('\\n'\)/.exec(source)
if (!cssBlock) {
  console.error('找不到 CSS 数组，client.js 结构可能变了')
  process.exit(1)
}
const css = [...cssBlock[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)]
  .map((entry) => entry[1])
  .join('\n')
  .replace(/\\'/g, "'")

const ICON = (path) =>
  `<button class="rs-icon"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg></button>`

const PENCIL = ICON('M11.5 2.5 13.5 4.5 6 12H4v-2z M9.5 4.5 11.5 6.5')
const CHECK = ICON('M3 8.5 6.2 11.7 13 4.9')
const RELOAD = ICON('M13 8a5 5 0 1 1-1.6-3.7 M13 2.5V5h-2.5')

const tabsHtml = (names) => names.map((name, i) =>
  `<span class="rs-tab" aria-selected="${i === names.length - 1 ? 'true' : 'false'}"><span class="rs-tab-name">${name}</span><button class="rs-tab-x">×</button></span>`
).join('')

const frame = ({ cls = '', tabs = ['第三章.md'], status, tools }) => `
<div class="frame ${cls}"><div class="rs-root">
  <div class="rs-bar">
    <div class="rs-tabs" role="tablist">
      <span class="rs-tab rs-tab-fixed" aria-selected="false">文件</span>
      ${tabsHtml(tabs)}
    </div>
    <span class="rs-tools">${tools}</span>
  </div>
  <div class="rs-status-row">${status}</div>
  <div class="rs-body"><div class="rs-doc">
    <h1>3 受载含瓦斯煤基本特性与钻进响应机制数值分析</h1>
    <p>第二章已建成受载含瓦斯煤岩钻进的物理模拟实验系统，并以量纲分析核定了系统对井下工况的模拟能力……</p>
  </div></div>
</div></div>`

const page = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<title>Research Studio 布局预览</title>
<style>
:root{
  --background:#fff;--foreground:#1b1c1f;--card:#fff;--border:#e3e6ec;
  --muted-foreground:#8a8f98;--primary:#3b6ef5;--primary-foreground:#fff;
  --dsw-alias-border-l3:#e3e6ec;--dsw-alias-label-tertiary:#8a8f98;
  --dsw-alias-state-business-primary:#3b6ef5;--dsw-alias-label-primary:#1b1c1f;
  --dsw-alias-button-floating-fill:#fff;--dsw-elevation-panel:0 6px 20px rgba(0,0,0,.12);
  --dsw-font-xs-13:500 13px/1.4 sans-serif;--font-sans:system-ui,sans-serif;--font-display:system-ui;
}
body{margin:0;padding:10px;background:#fff;font-family:system-ui,sans-serif;display:flex;gap:12px;align-items:flex-start}
.frame{width:456px;height:190px;border:1px solid #ccc;overflow:hidden}
.frame.narrow{width:296px}
</style>
<style>${css}</style></head><body>
${frame({ tabs: ['第三章.md'], status: '已保存 15:41:23', tools: PENCIL + CHECK + RELOAD })}
${frame({ cls: 'narrow', tabs: ['图3-1_实验用煤样与岩样制备试件.png', '图3-2_三轴压缩试验系统及示意图.png', '图3-3_峰值强度与围压的线性拟合结果.png', '第三章.md'], status: '已保存 15:41:23', tools: PENCIL + CHECK + RELOAD })}
</body></html>`

writeFileSync(join(root, 'test', 'layout.html'), page, 'utf8')
console.log('已生成 test/layout.html（宽 456px / 窄 296px 两栏）')

// 预览容器：把 renderViewer() 产出的真实结构复刻出来（PDF 按宽自适应 / Office 等比缩放），
// 用来检查 iframe 是否被裁、内边距是否串味。
const sessionId = process.env.RS_SESSION || 'session'
const asset = (p) =>
  'http://127.0.0.1:3080/research-studio/asset?sessionId=' + sessionId + '&path=' + encodeURIComponent(p)
const officeView = (p) =>
  'http://127.0.0.1:3080/research-studio/office-view?sessionId=' + sessionId + '&path=' + encodeURIComponent(p)
const samplePdf = process.env.RS_PDF || 'sample.pdf'
const sampleDocx = process.env.RS_DOCX || 'sample.docx'
const scale = 0.42
const panel = (title, bodyHtml) => `
<div class="panel"><div class="rs-root">
  <div class="rs-bar"><div class="rs-tabs"><span class="rs-tab rs-tab-fixed">文件</span><span class="rs-tab" aria-selected="true"><span class="rs-tab-name">${title}</span><button class="rs-tab-x">×</button></span></div><span class="rs-tools"><button class="rs-icon">✎</button></span></div>
  <div class="rs-status-row">已保存 00:00:00</div>
  ${bodyHtml}
</div></div>`
const viewerPage = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<title>Research Studio 预览容器预览</title>
<style>
:root{--background:#fff;--foreground:#1b1c1f;--muted-foreground:#8a8f98;--border:#e3e6ec;--primary:#3b6ef5;--dsw-alias-label-secondary:#8a8f98;--dsw-alias-label-primary:#1b1c1f;--dsw-alias-border-l3:#e3e6ec;--dsw-alias-bg-module-platform:rgba(15,23,42,.06);--font-sans:system-ui,sans-serif}
body{margin:0;padding:10px;background:#ddd;display:flex;gap:10px;font-family:system-ui,sans-serif}
.panel{width:452px;height:620px;background:#fff;border:1px solid #bbb;overflow:hidden;display:flex}
.panel .rs-root{height:100%;width:100%}
</style><style>${css}</style></head><body>
${panel(samplePdf, `<div class="rs-viewer"><iframe class="rs-view-frame" src="${asset(samplePdf)}#zoom=page-width&view=FitH"></iframe></div>`)}
${panel(sampleDocx, `<div class="rs-viewer"><iframe class="rs-view-frame rs-view-scaled" sandbox="allow-scripts" src="${officeView(sampleDocx)}" style="width:${100 / scale}%;height:${100 / scale}%;transform:scale(${scale});transform-origin:top left"></iframe></div>`)}
</body></html>`
writeFileSync(join(root, 'test', 'viewer.html'), viewerPage, 'utf8')
console.log('已生成 test/viewer.html（PDF 自适应 / Office 缩放 两栏）')