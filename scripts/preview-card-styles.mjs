// 生成卡片风格预览页：用 lib/client.js 里真实发货的 .rs-card CSS + 与组件一致的标记
//   node scripts/preview-card-styles.mjs          → test/card-style-preview.html（浅色）
//   node scripts/preview-card-styles.mjs --dark   → test/card-style-preview-dark.html（深色）
import { readFileSync, writeFileSync } from 'node:fs'

const dark = process.argv.includes('--dark')
const styles = readFileSync('src/client/20-styles.js', 'utf8')
// 从 CSS 数组里抽出所有 .rs-card 规则（发货样式，不手抄）
const rules = [...styles.matchAll(/'(\.rs-card[^']*)'/g)].map((m) => m[1]).join('\n')

const tokens = dark
  ? `color-scheme: dark;
     --dsw-alias-bg-base:#16181d; --dsw-alias-bg-layer-1:#16181d;
     --dsw-alias-border-l1:rgba(255,255,255,.14); --dsw-alias-border-l2:rgba(255,255,255,.2);
     --dsw-alias-label-primary:#e8eaee; --dsw-alias-label-secondary:#9aa2b1;
     --dsw-alias-state-error-primary:#e05c4b; --dsw-alias-brand-primary:#e8eaee;
     --foreground:#e8eaee; --background:#16181d; --muted-foreground:#9aa2b1;`
  : `color-scheme: light;
     --dsw-alias-bg-base:#ffffff; --dsw-alias-bg-layer-1:#ffffff;
     --dsw-alias-border-l1:rgba(15,23,42,.1); --dsw-alias-border-l2:rgba(15,23,42,.16);
     --dsw-alias-label-primary:#0f1115; --dsw-alias-label-secondary:#6b7280;
     --dsw-alias-state-error-primary:#c0392b; --dsw-alias-brand-primary:#0f1115;
     --foreground:#0f1115; --background:#ffffff; --muted-foreground:#6b7280;`

const card = (style, label, body, variant = '') => `
  <section class="demo">
    <h3>style="${style}"${variant ? ` · variant="${variant}"` : ''}</h3>
    <div class="${style === 'whale' ? 'rs-card' : 'rs-card rs-card--' + style}">
      <div class="rs-card-head"><b>修改内容</b><span class="rs-card-src">${label}${variant ? ' · 方案 ' + variant : ''}</span></div>
      <div class="rs-card-body rs-card-editable" contenteditable="true">${body}</div>
      <div class="rs-card-foot">
        <span class="rs-card-actions">
          <button type="button" class="rs-card-btn rs-card-primary">确定并修改</button>
          <button type="button" class="rs-card-btn">弃用</button>
          <button type="button" class="rs-card-btn rs-card-ghost">还原</button>
          <span class="rs-card-note">正文可直接改 · 未落盘</span>
        </span>
      </div>
    </div>
  </section>`

const body = '受载含瓦斯煤岩钻孔过程中，孔周煤体的破坏并非瞬时完成：钻头切削首先在孔壁形成应力集中带，随后瓦斯压力梯度驱动裂隙扩展，最终表现为孔口涌出速率的阶跃上升。'

// 多方案卡片：顶部标签页 + 每个方案各自的正文（切标签保留改动）
const multi = (label, variants) => `
  <section class="demo">
    <h3>多方案（variants）· 一次调用出一张带标签页的卡</h3>
    <div class="rs-card">
      <div class="rs-card-head"><b>修改内容</b><span class="rs-card-src">${label} · ${variants[0].label}</span></div>
      <div class="rs-card-tabs" role="tablist">
        ${variants.map((v, i) => `<button type="button" role="tab" aria-selected="${i === 0}" class="rs-card-tab${i === 0 ? ' rs-card-tab-active' : ''}">${v.label}</button>`).join('')}
      </div>
      <div class="rs-card-body rs-card-editable" contenteditable="true">${variants[0].after}</div>
      <div class="rs-card-foot">
        <span class="rs-card-actions">
          <button type="button" class="rs-card-btn rs-card-primary">确定并修改</button>
          <button type="button" class="rs-card-btn">弃用</button>
          <button type="button" class="rs-card-btn rs-card-ghost">还原</button>
          <span class="rs-card-note">正文可直接改 · 未落盘</span>
        </span>
      </div>
    </div>
  </section>`

const multiVariants = [
  { label: 'A · 保守润色', after: '受载含瓦斯煤岩钻孔过程中，孔周煤体的破坏并非瞬时完成：钻头切削先在孔壁形成应力集中带，随后瓦斯压力梯度驱动裂隙扩展，孔口涌出速率随之阶跃上升。' },
  { label: 'B · 结构重排（推荐）', after: '孔周煤体的破坏是分阶段完成的。钻头切削首先在孔壁形成应力集中带，裂隙在瓦斯压力梯度下扩展，最终表现为孔口涌出速率的阶跃上升；三个阶段在时间上并不重叠。' },
  { label: 'C · 换论述角度', after: '若把孔周煤体视为承压结构，则钻孔相当于一次局部卸压：应力集中、裂隙扩展与瓦斯解吸依次发生，孔口涌出速率的阶跃正是这一过程的宏观表现。' }
]

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>Research Studio · 卡片风格预览</title>
<style>
  :root{
    color-scheme: light dark;
    ${tokens}
  }
  body{margin:0;padding:22px 26px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);
       font:14px/1.7 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;max-width:760px}
  h1{font-size:16px;font-weight:500;margin:0 0 4px}
  .sub{color:var(--dsw-alias-label-secondary);font-size:13px;margin:0 0 20px}
  .demo{margin:0 0 22px}
  .demo h3{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary);margin:0 0 6px}
  ${rules}
</style></head>
<body>
  <h1>改稿卡片 · 三种预置观感</h1>
  <p class="sub">样式取自 lib/client.js 发货的 .rs-card 规则；颜色走 DSH 主题 token，深浅色随系统。</p>
  ${card('whale', '第三章.md:11', body)}
  ${card('paper', '第三章.md:11', body)}
  ${card('terminal', '第三章.md:11', body, 'A')}
  ${multi('第三章.md:11', multiVariants)}
</body></html>`

writeFileSync(dark ? 'test/card-style-preview-dark.html' : 'test/card-style-preview.html', html, 'utf8')
console.log('written', dark ? 'dark' : 'light', 'preview; rules:', rules.split('\n').length)