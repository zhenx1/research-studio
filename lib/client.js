/**
 * Research Studio —— DSH 右侧栏的一个独立标签页（不依赖 better-sidebar）。
 *
 * 两段式注册：
 *   1) `ctx.sidebarRightTabs.register({ id, kind, title, guide })`
 *      → 「开始」页多一张卡片，点开即一个页签。
 *   2) `ctx.slots.register({ name: 'sidebar.right.pane.tab', key: id }, Body)`
 *      → 页签内容：文件树（DSH 原生树组件）+ Markdown 预览/编辑/写作 Studio。
 *
 * 数据：列目录与读写正文走本插件自己的 Host 路由（见 lib/index.js）；
 *       `remote.workspaceFiles` 只作兜底。
 */

window.__ModuleLoader__.load({
  id: 'dsh-research-studio',
  factory: function (require) {
    var module = { exports: {} }
    var exports = module.exports

    var ReactMod = require('react')
    var React = ReactMod && ReactMod.createElement
      ? ReactMod
      : (ReactMod && ReactMod.default && ReactMod.default.createElement ? ReactMod.default : ReactMod)
    var h = React && React.createElement

    // ── KaTeX（由 scripts/vendor-katex.mjs 注入；缺失时自动回退到内置排版器）──
// 10-katex.js —— KaTeX 外部懒加载（由 scripts/build-client.mjs 拼进 lib/client.js）
//
// 这段代码与其余模块共享同一个工厂闭包：可以声明/读取顶层 var，不要写成 ES module。
    // ── KaTeX：外部懒加载 ──────────────────────────────────────────────
    // 不再内联（内联时约 630 KB，占单文件 82%）。由 Host 的 /research-studio/vendor/
    // 提供 katex.min.js、katex.min.css 与 woff2 字体；加载完成前公式用内置排版器兜底，
    // 加载完成后清空公式缓存并通知已挂载的页签重绘。
    var KATEX_STYLE_ID = 'rs-katex-css'
    var katex = null
    var katexState = { loading: false, loaded: false, failed: false }
    var katexListeners = []

    function vendorUrl(name) {
      return '/research-studio/vendor/' + String(name).split('/').map(encodeURIComponent).join('/')
    }

    /** 公式库就绪后回调；已就绪时立即同步调用。返回取消订阅函数。 */
    function katexReady(fn) {
      if (katex) { fn(katex); return function () {} }
      katexListeners.push(fn)
      return function () {
        var i = katexListeners.indexOf(fn)
        if (i >= 0) katexListeners.splice(i, 1)
      }
    }

    function ensureKatexStyle() {
      if (typeof document === 'undefined' || !document.head) return
      if (document.getElementById(KATEX_STYLE_ID)) return
      var link = document.createElement('link')
      link.id = KATEX_STYLE_ID
      link.rel = 'stylesheet'
      link.href = vendorUrl('katex.min.css')
      document.head.appendChild(link)
    }

    /** 拉取 KaTeX（幂等）。失败时保持 katex = null，公式继续走内置排版器。 */
    function loadKatex() {
      if (katexState.loaded || katexState.loading) return
      if (typeof document === 'undefined' || !document.head) return
      katexState.loading = true
      ensureKatexStyle()
      var script = document.createElement('script')
      script.id = 'rs-katex-js'
      script.src = vendorUrl('katex.min.js')
      script.async = true
      script.onload = function () {
        katexState.loading = false
        var lib = typeof window !== 'undefined' ? window.katex : null
        if (!lib || typeof lib.renderToString !== 'function') {
          katexState.failed = true
          console.warn('[research-studio] katex 已加载但没有 renderToString，继续用内置排版器')
          return
        }
        katex = lib
        katexState.loaded = true
        try { mathCache.clear() } catch (e) { /* 缓存还没建好也无所谓 */ }
        var waiters = katexListeners.slice()
        katexListeners.length = 0
        for (var i = 0; i < waiters.length; i++) {
          try { waiters[i](katex) } catch (error) { console.warn('[research-studio] katex listener failed:', error) }
        }
      }
      script.onerror = function () {
        katexState.loading = false
        katexState.failed = true
        console.warn('[research-studio] katex 脚本加载失败，继续用内置排版器')
      }
      document.head.appendChild(script)
    }

    // 结构：样式 → Markdown 解析/渲染 → 数据通道 → 引用与卡片桥 → 组件 → 注册
    // 只读磁盘时走 call()；写入一律经 Host 的 /research-studio/write（带 baseHash 校验与 .bak）
    var TAB_ID = 'dsh-research-studio'
    var TAB_KIND = 'research-studio'
    var STYLE_ID = 'dsh-research-studio-style'
    var POLL_MS = 2000          // 变更流不可用时的兜底轮询
    var SAVE_DELAY = 400        // 停止输入后多久落盘
    var WATCH_DEBOUNCE = 300    // 文件事件去抖
    var MD_EXTS = ['.md', '.markdown', '.mdx', '.txt']
    var IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.avif', '.svg']
    var OFFICE_EXTS = ['.docx', '.xlsx', '.pptx']
    // 体积上限：Host 通过 /ping 下发（可用 RS_MAX_*_MB 环境变量调整），这里是兜底默认值。
    // 工具链路径：默认用工作区相对路径，Host 下发后替换为绝对路径
    var TOOLS = { word2md: 'lib/word2md/word_to_md.py', docxAudit: 'docx-precise-edit/scripts/docx_audit.py' }
    var LIMITS = {
      editBytes: 12 * 1024 * 1024,
      previewBytes: 12 * 1024 * 1024,
      bodyBytes: 20 * 1024 * 1024
    }
    /** 拉一次 Host 的上限配置，让两侧始终一致（失败就沿用默认值）。 */
    var pingSessionId = ''
    var pingCwd = ''
    function syncLimits(sessionId, cwd) {
      if (sessionId) pingSessionId = sessionId
      if (cwd !== undefined) pingCwd = cwd
      var request
      // 环境不完整（无 location / 无 web 服务）时静默跳过，绝不阻塞插件加载
      try { request = call('ping', { sessionId: pingSessionId || '', cwd: pingCwd || '' }) } catch (error) { return Promise.resolve(LIMITS) }
      return request
        .then(function (value) {
          // 配置命名空间 = Loader 条目 id；设置页要用它去 configForms.get(ns)
          if (value && value.entryId) bridge.entryId = String(value.entryId)
          var l = value && value.limits
          var p = value && value.paths
          if (p) {
            // 统一成正斜杠：Windows 的 python 也认，指令里不会混用两种分隔符
            if (p.word2md) TOOLS.word2md = String(p.word2md).replace(/\\\\/g, '/')
            if (p.docxAudit) TOOLS.docxAudit = String(p.docxAudit).replace(/\\\\/g, '/')
          }
          if (!l) return LIMITS
          if (l.editBytes > 0) LIMITS.editBytes = l.editBytes
          if (l.previewBytes > 0) LIMITS.previewBytes = l.previewBytes
          if (l.bodyBytes > 0) LIMITS.bodyBytes = l.bodyBytes
          return LIMITS
        })
        .catch(function () { return LIMITS })
    }
    var PAINT_CHUNK = 180                      // 分块渲染：每帧最多画多少个块
    var TEXT_EXTS = ['.json', '.jsonl', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.scss', '.csv', '.tsv', '.log', '.py', '.sh', '.ps1', '.yml', '.yaml', '.xml', '.ini', '.toml', '.rs', '.go', '.java', '.c', '.h', '.cpp']

    /** DSH 原生树工厂的稳定 options（模块级，避免每次渲染重建整棵树）。 */

// 20-styles.js —— 由 scripts/build-client.mjs 拼进 lib/client.js
//
// 与入口共享同一工厂闭包：可以直接读写闭包里的 var / function，不要写成 ES module。
    // ────────────────────────────── 样式 ──────────────────────────────

    var CSS = [
      '.rs-root{display:flex;flex-direction:column;box-sizing:border-box;height:100%;min-height:220px;background:var(--background);color:var(--foreground);font-size:13px;--rs-table-line:color-mix(in srgb, var(--foreground) 26%, transparent);--rs-table-head:color-mix(in srgb, var(--foreground) 6%, transparent)}',
      '.rs-error{margin:10px;padding:12px;border-radius:8px;border:1px solid var(--border);font-size:12px;line-height:1.6}',
      '.rs-error pre{margin:8px 0 0;padding:8px;border-radius:6px;border:1px solid var(--border);overflow:auto;font-size:11px;line-height:1.5;white-space:pre-wrap}',
      '.rs-spacer{flex:1 1 auto}',
      // 多文档标签条：照 DSH 自带的标签胶囊——活动项一块浅底，无下划线、无边框
      '.rs-bar{display:flex;align-items:center;gap:8px;padding:5px 8px 5px 10px;flex:0 0 auto;min-width:0;border-bottom:.5px solid var(--dsw-alias-border-l3,var(--border))}',
      '.rs-tabs{display:flex;align-items:center;gap:6px;overflow-x:auto;scrollbar-width:none;flex:1 1 auto;min-width:0}',
      '.rs-tabs::-webkit-scrollbar{display:none}',
      '.rs-tab{position:relative;display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;min-width:56px;max-width:132px;padding:3px 6px 3px 8px;border:0;border-radius:6px;background:0 0;color:var(--dsw-alias-label-secondary,var(--muted-foreground));font-size:12.5px;font-weight:400;line-height:18px;cursor:pointer;white-space:nowrap;transition:background .12s ease,color .12s ease}',
      '.rs-tab:hover{background:light-dark(rgba(15,23,42,.05),rgba(255,255,255,.07))}',
      '.rs-tab[aria-selected="true"]{background:var(--dsw-alias-bg-module-platform,light-dark(rgba(15,23,42,.06),rgba(255,255,255,.09)));color:var(--dsw-alias-label-primary,var(--foreground));font-weight:500}',
      '.rs-tab-name{min-width:0;flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rs-tab-x{border:0;background:0 0;color:inherit;opacity:0;font-size:13px;line-height:1;padding:0 2px;cursor:pointer;transition:opacity .12s ease}',
      '.rs-tab:hover .rs-tab-x,.rs-tab[aria-selected="true"] .rs-tab-x{opacity:.5}',
      '.rs-tab-x:hover{opacity:1}',
      '.rs-tools{display:flex;align-items:center;gap:6px;flex:0 0 auto}',
      // 图标按钮：无边框，悬停浅底，激活态用主题色（照 DSH 顶栏图标）
      // 逐项照抄 DSH 原生 Tooltip.module.css 的 .bubble：13px/20px、3px 7px、
      // radius-sm、tooltip-bg / neutral-bluish-00、max-width 50vw、150ms 淡入。
      // 原生默认 delayMs=0，所以不做延迟；位置取 bottom + end（工具栏靠右）。
      // 自造 tooltip。修正点只有一个：hover 态必须写 opacity:1。
      // 只给 animation 的话，150ms 播完 opacity 回落到基础值 0，表现就是「弹出后自己消失」。
      '[data-tip]{position:relative}',
      '[data-tip]::after{content:attr(data-tip);position:absolute;top:calc(100% + 8px);right:0;z-index:1100;display:inline-flex;align-items:safe center;gap:8px;width:max-content;box-sizing:border-box;max-width:min(50vw,calc(100vw - 24px));max-height:calc(100vh - 24px);overflow:auto;padding:3px 7px;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-tooltip-bg,#2c2c2e);color:var(--dsw-static-neutral-bluish-00,#fff);font-size:13px;line-height:20px;white-space:pre-line;overflow-wrap:break-word;pointer-events:none;opacity:0;visibility:hidden}',
      '[data-tip]:hover::after,[data-tip]:focus-visible::after{opacity:1;visibility:visible;animation:rs-tip-in 150ms var(--ds-ease-in-out,ease) both}',
      '@keyframes rs-tip-in{from{opacity:0}to{opacity:1}}',
      '@media (prefers-reduced-motion: reduce){[data-tip]:hover::after,[data-tip]:focus-visible::after{animation:none;opacity:1}}',      '.rs-toc-bar{position:relative;display:inline-flex;align-items:center}',
      '.rs-toc-panel{position:absolute;right:0;top:calc(100% + 6px);z-index:80;min-width:200px;max-width:340px;max-height:50vh;overflow:auto;padding:6px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1,color-mix(in srgb,var(--foreground) 12%,transparent));background:var(--dsw-alias-bg-layer-1,var(--background));box-shadow:0 8px 24px rgba(0,0,0,.12)}',
      '.rs-toc-item{display:flex;align-items:baseline;gap:8px;width:100%;text-align:left;border:0;background:transparent;color:var(--dsw-alias-label-secondary,var(--foreground));font:inherit;font-size:12.5px;line-height:1.5;padding:5px 8px;border-radius:6px;cursor:pointer}',
      '.rs-toc-item:hover{background:color-mix(in srgb,var(--foreground) 6%,transparent);color:var(--foreground)}',
      '.rs-toc-item-active{background:color-mix(in srgb,var(--primary) 12%,transparent);color:var(--dsw-alias-label-primary,var(--foreground));font-weight:500}',
      '.rs-toc-level{flex:0 0 auto;font-size:11px;opacity:.65;font-variant-numeric:tabular-nums}',
      '.rs-toc-text{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rs-toc-item[data-level="1"]{font-weight:600}',
      '.rs-toc-item[data-level="2"]{padding-left:14px}',
      '.rs-toc-item[data-level="3"]{padding-left:22px}',
      '.rs-toc-item[data-level="4"]{padding-left:30px}',
      '.rs-toc-item[data-level="5"]{padding-left:38px}',
      '.rs-toc-item[data-level="6"]{padding-left:46px}',
      '.rs-icon{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;background:0 0;color:var(--dsw-alias-label-tertiary,var(--muted-foreground));border-radius:6px;cursor:pointer;flex:none;transition:background .12s ease,color .12s ease}',
      '.rs-icon:hover{background:color-mix(in srgb,var(--foreground) 7%,transparent);color:var(--foreground)}',
      '.rs-icon[aria-pressed="true"]{color:var(--dsw-alias-state-business-primary,var(--primary))}',
      '.rs-icon[aria-pressed="true"]:hover{background:color-mix(in srgb,var(--primary) 12%,transparent)}',
      '.rs-icon:focus-visible{outline:2px solid var(--primary);outline-offset:1px}',
      '.rs-icon svg{transform-origin:50% 50%;transform-box:view-box}',
      // 明显的加速→减速：起步慢、中段快、收尾缓，像原生下拉刷新的手感
      '.rs-spin{animation:rs-spin var(--rs-spin-duration,.9s) cubic-bezier(.66,0,.34,1) both;will-change:transform}',
      '@keyframes rs-spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}',
      '@media (prefers-reduced-motion: reduce){.rs-spin{animation:none}}',
      // 只读预览：图片居中、PDF/HTML 铺满、代码等宽
      '.rs-viewer{flex:1 1 auto;min-height:0;display:block;padding:8px;overflow:hidden;background:var(--background)}',
      '.rs-viewer.rs-viewer-img{display:flex;align-items:flex-start;justify-content:center;overflow:auto}',
      '.rs-view-img{max-width:100%;height:auto;display:block;margin:0 auto;border-radius:6px}',
      '.rs-view-frame{display:block;width:100%;height:100%;border:0;border-radius:6px;background:#fff}',
      '.rs-view-scaled{border-radius:0}',
      '.rs-office{max-width:74ch;margin:0 auto;padding:18px 20px 40px;font-size:13.5px;line-height:1.85}',
      '.rs-office h1,.rs-office h2,.rs-office h3{line-height:1.4;margin:1.4em 0 .5em;font-weight:600}',
      '.rs-office h1{font-size:1.35em}.rs-office h2{font-size:1.2em}.rs-office h3{font-size:1.05em}',
      '.rs-office p{margin:0 0 .75em;text-align:justify}',
      '.rs-office table{width:100%;border-collapse:collapse;margin:.6em 0 1em;font-size:12.5px}',
      '.rs-office th,.rs-office td{border:1px solid var(--border);padding:4px 7px;text-align:left;vertical-align:top}',
      '.rs-office th{background:color-mix(in srgb,var(--foreground) 6%,transparent);font-weight:600}',
      '.rs-viewer-text{display:block;overflow:auto}',
      '.rs-view-note{position:sticky;top:0;margin:0 0 6px;padding:5px 9px;border-radius:6px;background:light-dark(rgba(217,119,6,.12),rgba(255,196,80,.16));color:var(--muted-foreground);font-size:11.5px;line-height:1.6}',      '.rs-view-text{margin:0;width:100%;font-family:var(--font-mono,monospace);font-size:11.5px;line-height:1.6;white-space:pre-wrap;word-break:break-word;color:var(--foreground)}',
      '.rs-status-row{flex:0 0 auto;font-size:11px;line-height:1.6;color:var(--muted-foreground);padding:4px 10px 6px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.rs-tab-fixed{gap:5px}',
      '.rs-tab-fixed:before{content:"☰";font-size:11px;opacity:.75}',
      // 写作 Studio 开关的颜色由内联样式给出（见 studioChipStyle），
      // 这里只补内联表达不了的伪状态。
      '.rs-act{font:inherit;font-size:11px;padding:1px 8px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--foreground);cursor:pointer;flex:0 0 auto}',
      '.rs-act:hover{border-color:var(--primary);color:var(--primary)}',
      '.rs-act[disabled]{opacity:.45;cursor:default}',
      '.rs-warn{margin:8px 10px 0;padding:7px 10px;border-radius:8px;border:1px solid var(--border);border-left:2px solid #d97706;font-size:11.5px;line-height:1.6;color:var(--muted-foreground)}',
      '.rs-banner{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:8px 10px 0;padding:7px 10px;border-radius:8px;font-size:12px;border:1px solid var(--border);border-left:2px solid var(--primary)}',
      '.rs-doc [data-outline-hit="1"]{animation:rs-outline-flash 900ms ease-out}',
      '@keyframes rs-outline-flash{0%{background:color-mix(in srgb,var(--primary) 16%,transparent)}100%{background:transparent}}',
      '.rs-body{flex:1 1 auto;min-height:0;overflow:auto;padding-bottom:30vh}',
      '.rs-native{min-height:240px;display:flex;flex-direction:column}',
      '.rs-native>*{flex:1 1 auto;min-height:0}',
      '.rs-doc{max-width:74ch;margin:0 auto;padding:22px 22px 40px;font-size:14px;line-height:1.85;outline:none}',
      '.rs-doc:focus{outline:none}',
      '.rs-doc h1,.rs-doc h2,.rs-doc h3,.rs-doc h4,.rs-doc h5,.rs-doc h6{line-height:1.4;margin:1.3em 0 .5em;font-weight:600}',
      '.rs-doc h1{font-size:1.5em}.rs-doc h2{font-size:1.26em}.rs-doc h3{font-size:1.1em}',
      '.rs-doc p{margin:0 0 .8em}',
      '.rs-doc ul,.rs-doc ol{margin:0 0 .9em;padding-left:1.45em}',
      '.rs-doc li{margin:.18em 0}',
      '.rs-doc blockquote{margin:0 0 1em;padding:.1em 0 .1em .9em;border-left:2px solid var(--border);color:var(--muted-foreground)}',
      '.rs-doc pre{margin:0 0 1em;padding:9px 11px;border-radius:7px;border:1px solid var(--border);overflow:auto;font-family:var(--font-mono,monospace);font-size:12px;line-height:1.55}',
      '.rs-doc code{font-family:var(--font-mono,monospace);font-size:.92em}',
      '.rs-doc :not(pre)>code{padding:1px 4px;border-radius:4px;border:1px solid var(--border)}',
      '.rs-doc a{color:var(--primary);text-decoration:none}',
      '.rs-doc img{max-width:100%;border-radius:5px}',
      '.rs-doc hr{border:0;border-top:1px solid var(--border);margin:1.5em 0}',
      '.rs-table-scroll{margin:0 0 1.1em}',
      '.rs-doc table{border-collapse:collapse;border-spacing:0;margin:0;font-size:.92em;width:max-content;min-width:100%;table-layout:auto;border:1px solid var(--rs-table-line)}',
      '.rs-doc th,.rs-doc td{border:1px solid var(--rs-table-line);padding:5px 9px;text-align:left;vertical-align:top;white-space:nowrap}',
      '.rs-doc thead th,.rs-doc tbody th{background:var(--rs-table-head);font-weight:600}',
      '.rs-html{margin:0 0 1.1em}',
      '.rs-html table{width:max-content;min-width:100%;margin:0}',
      '.rs-html img{max-width:100%}',
      '.rs-math{white-space:nowrap}',
      '.rs-var{font-style:italic}',
      '.rs-math .katex{font-size:1.12em}',
      '.rs-math-block .katex{font-size:1.12em}',
      '.rs-math-block{margin:0 0 1em;padding:10px 12px;border-radius:7px;background:color-mix(in srgb, var(--primary) 5%, transparent);text-align:center;line-height:2}',
      // 所有横向滚动区（公式、管道表格、HTML 表格）共用一套滚动条外观
      '.rs-math-block,.rs-table-scroll,.rs-html{overflow-x:auto;overflow-y:hidden;max-width:100%;scrollbar-width:thin;scrollbar-color:rgba(128,128,128,.45) transparent}',
      '.rs-math-block::-webkit-scrollbar,.rs-table-scroll::-webkit-scrollbar,.rs-html::-webkit-scrollbar{height:8px}',
      '.rs-math-block::-webkit-scrollbar-track,.rs-table-scroll::-webkit-scrollbar-track,.rs-html::-webkit-scrollbar-track{background:transparent}',
      '.rs-math-block::-webkit-scrollbar-thumb,.rs-table-scroll::-webkit-scrollbar-thumb,.rs-html::-webkit-scrollbar-thumb{background:rgba(128,128,128,.45);border-radius:4px}',
      '.rs-math-block::-webkit-scrollbar-thumb:hover,.rs-table-scroll::-webkit-scrollbar-thumb:hover,.rs-html::-webkit-scrollbar-thumb:hover{background:rgba(128,128,128,.7)}',
      '.rs-math-block .katex-display{margin:0}',
      '.rs-tex{font-family:"Cambria Math","Latin Modern Math",Cambria,serif;font-size:1.05em}',
      '.rs-tex i{font-style:italic}',
      '.rs-frac{display:inline-flex;flex-direction:column;vertical-align:-0.55em;text-align:center;margin:0 .18em;font-size:.94em;line-height:1.25}',
      '.rs-frac .rs-num{border-bottom:1px solid currentColor;padding:0 .22em}',
      '.rs-frac .rs-den{padding:0 .22em}',
      '.rs-editable:focus-within{box-shadow:inset 2px 0 0 var(--primary)}',
      // 划选小条：与 DSH 原生 message-quotes 的 QuoteSelection 逐条对齐
      '.rs-selbar{position:fixed;z-index:70;corner-shape:round;background:var(--dsw-alias-button-floating-fill,#ffffff);--dsw-elevation-stroke-color:var(--dsw-alias-border-l3,#d7dbe3);box-shadow:var(--dsw-elevation-panel,0 4px 14px rgba(0,0,0,.18));color:var(--dsw-alias-label-primary,#1f2023);font:var(--dsw-font-xs-13,500 13px/1.4 inherit);cursor:pointer;border:none;border-radius:999px;padding:5px 10px}',
      '.rs-selbar:hover{background:var(--dsw-alias-button-floating-hover,#eef1f6)}',
      '.rs-selbar:focus-visible{background:var(--dsw-alias-button-floating-hover,#eef1f6);outline:2px solid var(--primary,#2f6fed);outline-offset:2px}',
      '.rs-toast{position:fixed;right:14px;bottom:14px;z-index:70;font-size:12px;padding:6px 11px;border-radius:8px;background:var(--foreground);color:var(--background);opacity:.94;max-width:70%}',
      '.rs-tree{padding:6px 4px 24px}',
      '.rs-row{display:flex;align-items:center;gap:5px;padding:3px 6px;border-radius:6px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:12.5px}',
      '.rs-row:hover{background:color-mix(in srgb, var(--primary) 9%, transparent)}',
      '.rs-row[data-active="1"]{background:color-mix(in srgb, var(--primary) 14%, transparent);color:var(--primary)}',
      '.rs-row[data-dim="1"]{opacity:.55}',
      '.rs-row .rs-caret{width:11px;flex:0 0 11px;text-align:center;color:var(--muted-foreground);font-size:10px}',
      '.rs-row .rs-k{width:14px;flex:0 0 14px;text-align:center;opacity:.75;font-size:11px}',
      '.rs-row .rs-n{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}',
      // @ 按钮要同时适配「自己的行」和「原生树的行」（原生行是 li，类名是哈希的，不能写死）
      // 逐项照抄 better-sidebar 的 .explorerRef：20px 高、0 8px 内距、1px 边框、999px 全圆角
      '.rs-at-group{display:none;align-items:center;gap:4px;margin-left:auto}',
      // 照 better-sidebar 的 .explorerRow:hover .explorerRef：
      // hover 绑在「行」这个 div 上（它只装本行的名字与按钮，子级列表是兄弟节点），
      // 不能绑在 li 上——li 包着子级，:hover/:focus-within 会向上传播，一点文件夹整棵子树都亮。
      // 只认 hover：DSH 的行是 <button>，点了会留焦点，:focus-within 会让那一行的胶囊
      // 在鼠标移走后继续亮着（此时再看别的行，就会出现两个胶囊）。
      'div:hover > div > .rs-at-group{display:inline-flex}',
      '.rs-row:hover > .rs-at-group{display:inline-flex}',
      // 键盘可达性：胶囊自身被聚焦时也显示（Tab 到不了，但读屏/脚本聚焦时不会消失）
      '.rs-at-group:focus-within{display:inline-flex}',
      '.rs-at{flex:none;display:inline-flex;align-items:center;height:20px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1,var(--border));border-radius:999px;background:var(--dsw-alias-bg-layer-2,light-dark(rgba(15,23,42,.04),rgba(255,255,255,.06)));color:var(--dsw-alias-label-tertiary,var(--muted-foreground));font:var(--dsw-font-xxxs-strong-11,600 11px/1.2 var(--font-sans,system-ui));cursor:pointer;white-space:nowrap}',

      '.rs-at:hover{background:var(--dsw-alias-interactive-bg-hover,light-dark(rgba(15,23,42,.09),rgba(255,255,255,.12)));color:var(--dsw-alias-label-primary,var(--foreground))}',
      '.rs-row-ph{cursor:default;color:var(--dsw-alias-label-secondary,var(--muted-foreground))}',
      '.rs-row-ph .rs-n{font-style:italic}',
      '.rs-card.rs-card--paper{background:light-dark(#fbf8f1,#26221b);border-color:light-dark(rgba(120,90,40,.22),rgba(214,186,140,.24));border-radius:10px}',
      '.rs-card.rs-card--paper .rs-card-head{border-color:light-dark(rgba(120,90,40,.18),rgba(214,186,140,.2));color:light-dark(#7a6a52,#c8b795)}',
      '.rs-card.rs-card--paper .rs-card-head b{color:light-dark(#2b2317,#f0e7d6)}',
      '.rs-card.rs-card--paper .rs-card-body{font-family:Georgia,"Songti SC","Times New Roman",serif;line-height:2;color:light-dark(#2b2317,#efe6d5)}',
      '.rs-card.rs-card--paper .rs-card-primary{background:light-dark(#7a4f1f,#c8a15e);color:#fff;border-color:transparent}',
      '.rs-card.rs-card--paper .rs-card-btn{border-color:light-dark(rgba(120,90,40,.26),rgba(214,186,140,.3))}',
      '.rs-card.rs-card--paper .rs-card-foot{border-color:light-dark(rgba(120,90,40,.18),rgba(214,186,140,.2))}',
      '.rs-card.rs-card--terminal{background:#0f1419;border-color:#22303a;border-radius:6px}',
      '.rs-card.rs-card--terminal .rs-card-head{border-color:#22303a;color:#7f9a8b}',
      '.rs-card.rs-card--terminal .rs-card-head b{color:#d7efe1}',
      '.rs-card.rs-card--terminal .rs-card-body{font-family:var(--font-mono,ui-monospace,Consolas,monospace);font-size:13px;line-height:1.8;color:#c9e3d4}',
      '.rs-card.rs-card--terminal .rs-card-foot{border-color:#22303a}',
      '.rs-card.rs-card--terminal .rs-card-btn{border-radius:4px;border-color:#22303a;color:#c9e3d4;font-family:var(--font-mono,ui-monospace,monospace)}',
      '.rs-card.rs-card--terminal .rs-card-primary{background:#1f6f43;color:#e8fff2;border-color:transparent}',
      '.rs-card.rs-card--terminal .rs-card-note{color:#7f9a8b}',
      '.rs-card{margin:8px 0;border:1px solid var(--dsw-alias-border-l1,light-dark(rgba(15,23,42,.1),rgba(255,255,255,.12)));border-radius:12px;background:var(--dsw-alias-bg-layer-1,transparent);overflow:hidden;font-size:13.5px;line-height:1.85}',
      '.rs-card-head{display:flex;align-items:baseline;gap:8px;padding:10px 14px;border-bottom:1px solid var(--dsw-alias-border-l1,light-dark(rgba(15,23,42,.08),rgba(255,255,255,.09)));font-size:12px;color:var(--dsw-alias-label-secondary,var(--muted-foreground))}',
      '.rs-card-head b{color:var(--dsw-alias-label-primary,inherit);font-size:13px;font-weight:600}',
      '.rs-card-src{color:var(--dsw-alias-label-secondary,var(--muted-foreground))}',
      '.rs-card-editable{cursor:text;outline:none;transition:box-shadow .15s,background .15s}',
      '.rs-card-editable:hover{background:light-dark(rgba(15,23,42,.03),rgba(255,255,255,.04))}',
      '.rs-card-editable:focus{box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary,var(--foreground))}',
      '.rs-card-ghost{opacity:.75}',
      '.rs-card-tabs{display:flex;gap:4px;padding:8px 10px 0;flex-wrap:wrap}',
      '.rs-card-tab{height:28px;padding:0 10px;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary,var(--muted-foreground));font:inherit;font-size:12.5px;cursor:pointer}',
      '.rs-card-tab:hover{background:light-dark(rgba(15,23,42,.05),rgba(255,255,255,.06))}',
      '.rs-card-tab-active{color:var(--dsw-alias-label-primary,inherit);background:light-dark(rgba(15,23,42,.07),rgba(255,255,255,.1));border-color:var(--dsw-alias-border-l1,rgba(15,23,42,.08))}',
      '.rs-card-body{padding:10px 14px;white-space:pre-wrap;word-break:break-word;max-height:320px;overflow:auto}',
      '.rs-card-foot{display:flex;align-items:center;gap:8px;padding:10px 14px;border-top:1px solid var(--dsw-alias-border-l1,light-dark(rgba(15,23,42,.08),rgba(255,255,255,.09)))}',
      '.rs-card-actions{display:flex;align-items:center;gap:8px}',
      '.rs-card-btn{height:30px;padding:0 12px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,light-dark(rgba(15,23,42,.16),rgba(255,255,255,.2)));background:transparent;color:inherit;font:inherit;font-size:13px;cursor:pointer}',
      '.rs-card-primary{background:var(--dsw-alias-label-primary,var(--foreground));color:var(--dsw-alias-bg-base,var(--background));border-color:transparent}',
      '.rs-card-note{font-size:12px;color:var(--dsw-alias-label-secondary,var(--muted-foreground))}',
      '.rs-card-note-bad{color:var(--dsw-alias-state-error-primary,#c0392b)}',
      '.rs-card-wait{padding:10px 14px;font-size:12.5px;color:var(--dsw-alias-label-secondary,var(--muted-foreground))}',
      '.rs-empty{padding:22px 14px;color:var(--muted-foreground);font-size:12.5px;line-height:1.7}',
      '.rs-empty code{font-family:var(--font-mono,monospace);font-size:11.5px;word-break:break-all}',

      // ── 设置页：对齐 DSH 原生设置面板（14px 正文、12px 圆角、48px 行高、分组卡片）──
      '.rs-set{max-width:760px;color:var(--dsw-alias-label-primary,var(--foreground));font-size:14px}',
      '.rs-set-head{margin:0 0 18px}',
      '.rs-set-title{margin:0;font-size:16px;font-weight:500;line-height:24px}',
      '.rs-set-sub{margin:6px 0 0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary,var(--muted-foreground))}',
      '.rs-set-card-demo{display:flex;flex-direction:column;gap:10px}',
      '.rs-set-card-item{display:flex;flex-direction:column;gap:6px}',
      '.rs-set-card-tag{font-size:11.5px;letter-spacing:.02em;color:var(--dsw-alias-label-secondary,var(--muted-foreground))}',
      '.rs-set-group{margin:0 0 16px;border:1px solid var(--dsw-alias-border-l1,light-dark(rgba(15,23,42,.1),rgba(255,255,255,.12)));border-radius:12px;background:var(--dsw-alias-bg-layer-1,transparent);overflow:hidden}',
      '.rs-set-group-title{padding:14px 16px 6px;font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-secondary,var(--muted-foreground))}',
      '.rs-set-row{display:flex;align-items:center;gap:16px;min-height:48px;padding:10px 16px;border-top:1px solid var(--dsw-alias-border-l1,light-dark(rgba(15,23,42,.07),rgba(255,255,255,.08)))}',
      '.rs-set-text{flex:1 1 auto;min-width:0}',
      '.rs-set-label{display:block;font-size:14px;line-height:22px}',
      '.rs-set-hint{margin-top:2px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,var(--muted-foreground))}',
      '.rs-set-control{display:flex;align-items:center;gap:8px;flex:0 0 auto}',
      '.rs-set-input{box-sizing:border-box;height:36px;padding:0 12px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2,light-dark(rgba(15,23,42,.16),rgba(255,255,255,.2)));background:var(--dsw-alias-bg-base,var(--background));color:inherit;font:inherit;font-size:14px;outline:none;transition:border-color .15s,box-shadow .15s}',
      '.rs-set-input:focus{border-color:var(--dsw-alias-brand-primary,var(--foreground));box-shadow:0 0 0 3px var(--dsw-alias-brand-primary-soft,light-dark(rgba(15,23,42,.1),rgba(255,255,255,.16)))}',
      '.rs-set-input:disabled{opacity:.55;cursor:not-allowed}',
      '.rs-set-input-num{width:96px;text-align:right;font-variant-numeric:tabular-nums}',
      '.rs-set-input-path{width:272px;font-family:var(--font-mono,monospace);font-size:13px}',
      '.rs-set-unit{font-size:12px;color:var(--dsw-alias-label-secondary,var(--muted-foreground))}',
      '.rs-set-foot{display:flex;align-items:center;gap:12px;margin-top:18px}',
      '.rs-set-btn{height:36px;padding:0 16px;border-radius:12px;border:1px solid transparent;font:inherit;font-size:14px;line-height:34px;cursor:pointer}',
      '.rs-set-btn:disabled{opacity:.5;cursor:not-allowed}',
      '.rs-set-btn-primary{background:var(--dsw-alias-label-primary,var(--foreground));color:var(--dsw-alias-bg-base,var(--background))}',
      '.rs-set-btn-ghost{background:transparent;color:inherit;border-color:var(--dsw-alias-border-l2,light-dark(rgba(15,23,42,.16),rgba(255,255,255,.2)))}',
      '.rs-set-note{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,var(--muted-foreground))}',
      '.rs-set-note-error{color:var(--dsw-alias-state-error-primary,#c0392b)}'
    ].join('\n')

    function ensureStyle() {
      if (typeof document === 'undefined') return
      // KaTeX 的样式表是外链（vendor/katex.min.css），这里只保证它被挂上
      ensureKatexStyle()
      if (document.getElementById(STYLE_ID)) return
      var el = document.createElement('style')
      el.id = STYLE_ID
      el.textContent = CSS
      document.head.appendChild(el)
    }

    /**
     * 公式：有 KaTeX 就用 KaTeX，没有就退回内置排版器。
     * @param {string} tex - TeX 源
     * @param {boolean} displayMode - 独占一行（true）还是行内（false）
     * @param {boolean} [forceDisplayStyle] - 行内时也按 display 样式排版（分数不缩号）
     */
    /**
     * 公式渲染结果缓存：KaTeX 占整篇渲染耗时的一半以上，同一份文档反复重绘
     * （切换模式、外部更新、来回切标签）时全部命中。键里带上排版模式，互不污染。
     */
    var mathCache = new Map()
    function renderMath(tex, displayMode, forceDisplayStyle) {
      var source = String(tex == null ? '' : tex)
      var cacheKey = (displayMode ? 'D' : 'I') + (forceDisplayStyle ? '1' : '0') + '\u0000' + source
      var hit = mathCache.get(cacheKey)
      if (hit !== undefined) return hit
      // 先落到 rendered 再统一写缓存：提前 return 会让下面的兜底分支引用未声明变量
      // （ReferenceError），也让 mathCache 永远不命中。
      var rendered = null
      if (katex && typeof katex.renderToString === 'function') {
        try {
          rendered = katex.renderToString(
            forceDisplayStyle && !displayMode ? '\\displaystyle ' + source : source,
            {
              displayMode: !!displayMode,
              throwOnError: false,
              strict: 'ignore',
              trust: false,
              output: 'html'
            }
          )
        } catch (error) {
          console.warn('[research-studio] katex failed, falling back:', error)
          rendered = null
        }
      }
      if (rendered === null) rendered = '<span class="rs-tex">' + renderTex(source) + '</span>'
      if (mathCache.size > 1200) mathCache.clear()
      mathCache.set(cacheKey, rendered)
      return rendered
    }

    /** 渲染兜底：组件里任何异常都显示在页签内，而不是整片空白。 */
    function safeRender(fn) {
      try {
        return fn()
      } catch (error) {
        console.error('[research-studio] render failed', error)
        return h('div', { className: 'rs-error' },
          h('div', null, 'Research Studio 渲染出错：'),
          h('pre', null, String((error && (error.stack || error.message)) || error))
        )
      }
    }

    /** 子组件错误边界：原生树崩了只降级那一块，不拖垮整个页签。 */
    var ChildBoundary = null
    if (React && React.Component) {
      ChildBoundary = class ChildBoundary extends React.Component {
        constructor(props) {
          super(props)
          this.state = { failed: false }
        }
        static getDerivedStateFromError() {
          return { failed: true }
        }
        componentDidCatch(error) {
          console.warn('[research-studio] child crashed', error)
        }
        render() {
          if (this.state.failed) return this.props.fallback || null
          return this.props.children
        }
      }
    }

// 30-markdown.js —— 由 scripts/build-client.mjs 拼进 lib/client.js
//
// 与入口共享同一工厂闭包：可以直接读写闭包里的 var / function，不要写成 ES module。
    // ────────────────────────────── Markdown ──────────────────────────────

    function esc(s) {
      return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    }

    // ─────────────────────────── 轻量 TeX 排版 ───────────────────────────
    // 没有打包器、KaTeX 进不来，这里做一个小而够用的转换器：
    // \frac{}{} → 上下分式，_{} / ^{} → sub/sup，希腊字母与常用符号 → Unicode。
    var TEX_GREEK = {
      alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
      zeta: 'ζ', eta: 'η', theta: 'θ', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν',
      xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ',
      chi: 'χ', psi: 'ψ', omega: 'ω',
      Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
      Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω'
    }
    var TEX_SYMBOLS = {
      times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', le: '≤', leq: '≤', ge: '≥', geq: '≥',
      ne: '≠', neq: '≠', approx: '≈', infty: '∞', partial: '∂', sum: '∑', int: '∫',
      to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', leftrightarrow: '↔',
      degree: '°', ldots: '…', cdots: '⋯', percent: '%'
    }
    var TEX_SPACING = { quad: '\u2003', qquad: '\u2003\u2003', ',': '\u2009', ';': '\u2009', ':': '\u2009', '!': '' }

    /** 读取一个 TeX 参数：{...} 整组，或单个 \cmd / 单字符。 */
    function readTexArg(str, index) {
      var i = index
      while (i < str.length && /\s/.test(str[i])) i++
      if (str[i] === '{') {
        var depth = 0
        var start = i + 1
        for (var j = i; j < str.length; j++) {
          if (str[j] === '{') depth++
          else if (str[j] === '}') {
            depth--
            if (depth === 0) return { value: str.slice(start, j), next: j + 1 }
          }
        }
        return { value: str.slice(start), next: str.length }
      }
      if (str[i] === '\\') {
        var m = /^\\([a-zA-Z]+|.)/.exec(str.slice(i))
        if (m) return { value: m[0], next: i + m[0].length }
      }
      return { value: str[i] || '', next: i + 1 }
    }

    /** TeX 片段 → 可读 HTML（不追求出版级排版，追求能读懂）。 */
    function renderTex(str) {
      var s = String(str || '')
      var out = ''
      var i = 0
      while (i < s.length) {
        var ch = s[i]

        if (ch === '\\') {
          var m = /^\\([a-zA-Z]+|.)/.exec(s.slice(i))
          if (!m) { out += esc(ch); i++; continue }
          i += m[0].length
          var name = m[1]

          if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
            var num = readTexArg(s, i); i = num.next
            var den = readTexArg(s, i); i = den.next
            out += '<span class="rs-frac"><span class="rs-num">' + renderTex(num.value) +
              '</span><span class="rs-den">' + renderTex(den.value) + '</span></span>'
            continue
          }
          if (name === 'text' || name === 'mathrm' || name === 'operatorname' || name === 'mathbf') {
            var arg = readTexArg(s, i); i = arg.next
            out += esc(arg.value)
            continue
          }
          if (name === 'left' || name === 'right' || name === 'displaystyle') continue
          if (TEX_GREEK[name]) { out += '<i>' + TEX_GREEK[name] + '</i>'; continue }
          if (TEX_SYMBOLS[name] !== undefined) { out += TEX_SYMBOLS[name]; continue }
          if (TEX_SPACING[name] !== undefined) { out += TEX_SPACING[name]; continue }
          out += esc(name)
          continue
        }

        if (ch === '_' || ch === '^') {
          var tag = ch === '_' ? 'sub' : 'sup'
          var group = readTexArg(s, i + 1)
          i = group.next
          out += '<' + tag + '>' + renderTex(group.value) + '</' + tag + '>'
          continue
        }

        if (ch === '{') {
          var brace = readTexArg(s, i)
          i = brace.next
          out += renderTex(brace.value)
          continue
        }
        if (ch === '}') { i++; continue }

        out += esc(ch)
        i++
      }
      return out
    }

    /** 内联图片标签：只保留地址与宽高，其余属性丢弃。 */
    function inlineImgTag(tag, resolveSrc) {
      var source = String(tag)
      var srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(source)
      var raw = srcMatch ? (srcMatch[1] || srcMatch[2] || srcMatch[3] || '') : ''
      var styleMatch = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(source)
      var style = styleMatch ? (styleMatch[1] || styleMatch[2] || '') : ''
      style = style.split(';')
        .filter(function (decl) { return /^\s*(width|height|max-width)\s*:/i.test(decl) })
        .join(';')
      return '<img src="' + esc(resolveSrc(raw)) + '"' + (style ? ' style="' + esc(style) + '"' : '') + '>'
    }

    var INLINE_HTML_RE = /<\/?(?:sup|sub|b|i|u|em|strong|br|del|mark)\s*\/?>/gi
    var IMG_TAG_RE = /<img\b[^>]*\/?>/gi

    // ─────────────────── 原始 HTML 块（表格等）白名单清洗 ───────────────────
    var HTML_BLOCK_START = /^<\s*(table|div|figure|section|ul|ol|dl|blockquote|p|h[1-6]|pre)\b/i
    var HTML_ALLOWED = {}
    'table thead tbody tfoot tr th td caption colgroup col p div span br img sup sub b i u em strong del mark ul ol li h1 h2 h3 h4 h5 h6 a hr'.split(' ').forEach(function (tag) {
      HTML_ALLOWED[tag] = true
    })
    var HTML_ATTRS = {}
    'colspan rowspan style src href alt title width height align'.split(' ').forEach(function (name) {
      HTML_ATTRS[name] = true
    })
    var STYLE_ALLOWED = /^\s*(text-align|vertical-align|width|height|max-width|font-weight|font-style|border|padding)\s*:/i

    function filterStyle(value) {
      return String(value).split(';').filter(function (decl) {
        return decl && STYLE_ALLOWED.test(decl)
      }).map(function (decl) { return decl.trim() }).join(';')
    }

    /** 清洗一段 HTML：去掉脚本/事件属性/危险协议，只留白名单标签与属性。 */
    function sanitizeHtml(input, resolveSrc) {
      var html = String(input || '')
      html = html.replace(/<!--[\s\S]*?-->/g, '')
      html = html.replace(/<\s*(script|style|iframe|object|embed|link|meta)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
      html = html.replace(/<\s*(script|style|iframe|object|embed|link|meta)\b[^>]*>/gi, '')
      html = html.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      html = html.replace(/\s(href|src)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '')

      var cleanedTags = html.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g, function (whole, rawTag, rawAttrs) {
        var name = rawTag.toLowerCase()
        if (!HTML_ALLOWED[name]) return ''
        var closing = /^<\//.test(whole)
        if (closing) return '</' + name + '>'

        var cleaned = ''
        var attrRe = /([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g
        var match
        while ((match = attrRe.exec(rawAttrs)) !== null) {
          var key = match[1].toLowerCase()
          if (!HTML_ATTRS[key]) continue
          var value = match[2] !== undefined ? match[2] : (match[3] !== undefined ? match[3] : match[4])
          if (key === 'style') {
            value = filterStyle(value)
            if (!value) continue
          }
          if ((key === 'src' || key === 'href') && resolveSrc) value = resolveSrc(value)
          cleaned += ' ' + key + '="' + String(value).replace(/"/g, '&quot;') + '"'
        }
        if (name === 'br' || name === 'hr' || name === 'img') return '<' + name + cleaned + '>'
        return '<' + name + cleaned + '>'
      })

      // 原始 HTML 的文本节点里也可能有公式，一并渲染（标签本身不动）。
      return cleanedTags.replace(/(^|>)([^<]+)(?=<|$)/g, function (whole, lead, textNode) {
        return lead + textNode
          .replace(/\\\(([\s\S]+?)\\\)/g, function (_, math) { return renderMath(math, false, true) })
          .replace(/\$([^$\n]+)\$/g, function (_, math) { return renderMath(math, false, true) })
      })
    }

    function inline(text, resolveSrc) {
      var store = []
      function keep(html) {
        store.push(html)
        return '\u0000' + (store.length - 1) + '\u0000'
      }

      var out = String(text == null ? '' : text)
      out = out.replace(/`([^`]+)`/g, function (_, code) { return keep('<code>' + esc(code) + '</code>') })
      out = out.replace(/\\\(([\s\S]+?)\\\)/g, function (_, math) { return keep('<span class="rs-math">' + renderMath(math, false, true) + '</span>') })
      out = out.replace(/\$([^$\n]+)\$/g, function (_, math) { return keep('<span class="rs-math">' + renderMath(math, false, true) + '</span>') })
      out = out.replace(IMG_TAG_RE, function (tag) { return keep(inlineImgTag(tag, resolveSrc)) })
      out = out.replace(INLINE_HTML_RE, function (tag) { return keep(tag.toLowerCase()) })

      out = esc(out)
      out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>')
      out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, function (_, alt, source) {
        return '<img alt="' + esc(alt) + '" src="' + esc(resolveSrc(source)) + '">'
      })
      out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (_, label, href) {
        return '<a href="' + esc(resolveSrc(href)) + '" target="_blank" rel="noreferrer">' + label + '</a>'
      })
      out = out.replace(/\u0002/g, '<br>')
      // 正文里独立出现的小写希腊字母是数学变量，按 LaTeX 习惯排斜体
      // （占位符先于这一步注入，KaTeX 的产物不会被二次包裹）。
      out = out.replace(/[\u03b1-\u03c9]+/g, function (greek) {
        return '<i class="rs-var">' + greek + '</i>'
      })
      out = out.replace(/\u0000(\d+)\u0000/g, function (_, index) { return store[Number(index)] })
      return out
    }

    function isFence(line) {
      return /^\s*(`{3,}|~{3,})/.test(line)
    }

    function parseBlocks(src) {
      // 去掉零宽字符（U+200B/200C/200D/FEFF）——Word/WPS 转 Markdown 会塞一堆，
      // 它们不被 \s 匹配，会变成"看似空白"的独立段落。
      var lines = String(src)
        .replace(/[\u200B\u200C\u200D\uFEFF]/g, '')
        .replace(/\r\n?/g, '\n')
        .split('\n')

      // 预处理：把「图注文字 + <table …>」这类同一行的写法拆成两行，
      // 否则整行会被当成段落，表格被转义成文字（真实稿件里很常见）。
      for (var split = 0; split < lines.length; split++) {
        var head = /^(.*?)(<\s*(?:table|figure|div|section)\b.*)$/i.exec(lines[split])
        if (head && head[1].trim() !== '') {
          lines.splice(split, 1, head[1], head[2])
          split++
        }
      }

      var blocks = []
      var i = 0
      while (i < lines.length) {
        var line = lines[i]
        if (/^\s*$/.test(line)) { i++; continue }

        var fence = /^\s*(`{3,}|~{3,})\s*(.*)$/.exec(line)
        if (fence) {
          var mark = fence[1]
          var body = []
          var j = i + 1
          var closeRe = new RegExp('^\\s*' + mark[0] + '{' + mark.length + ',}\\s*$')
          while (j < lines.length && !closeRe.test(lines[j])) { body.push(lines[j]); j++ }
          blocks.push({ type: 'code', lang: fence[2].trim(), text: body.join('\n'), md: lines.slice(i, Math.min(j + 1, lines.length)).join('\n') })
          i = j + 1
          continue
        }

        // \[ ... \] 与 \begin{env} ... \end{env} 的独立公式块
        if (/^\s*\\\[/.test(line) || /^\s*\\begin\{/.test(line)) {
          var isEnv = /^\s*\\begin\{/.test(line)
          var envName = isEnv ? (/^\s*\\begin\{([^}]+)\}/.exec(line) || [])[1] : ''
          var terminator = isEnv ? new RegExp('\\\\end\\{' + String(envName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\}') : /\\\]/
          var chunk = [line]
          var cj = i + 1
          var singleLine = isEnv ? terminator.test(line.replace(/^\s*\\begin\{[^}]+\}/, '')) : /\\\]/.test(line.replace(/^\s*\\\[/, ''))
          while (!singleLine && cj < lines.length && chunk.length < 400) {
            chunk.push(lines[cj])
            if (terminator.test(lines[cj])) break
            cj++
          }
          var joined = chunk.join('\n')
          var inner = isEnv
            ? joined.replace(/^\s*\\begin\{[^}]+\}/, '').replace(new RegExp('\\\\end\\{' + String(envName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\}[\\s\\S]*$'), '')
            : joined.replace(/^\s*\\\[/, '').replace(/\\\][\s\S]*$/, '')
          blocks.push({ type: 'math', text: inner, md: joined })
          i = cj + 1
          continue
        }

        // 原始 HTML 块：<table> 整块吞到 </table>（内部空行不打断），其余块级标签到空行
        if (/^\s*</.test(line)) {
          if (/^\s*<\s*table\b/i.test(line)) {
            var htmlRows = []
            var hj = i
            while (hj < lines.length && htmlRows.length < 600) {
              htmlRows.push(lines[hj])
              var isEnd = /<\s*\/\s*table\s*>/i.test(lines[hj])
              hj++
              if (isEnd) break
            }
            blocks.push({ type: 'html', text: htmlRows.join('\n'), md: htmlRows.join('\n') })
            i = hj
            continue
          }
          if (HTML_BLOCK_START.test(line.trim())) {
            var htmlBuf = []
            var hb = i
            while (hb < lines.length && !/^\s*$/.test(lines[hb]) && htmlBuf.length < 200) { htmlBuf.push(lines[hb]); hb++ }
            blocks.push({ type: 'html', text: htmlBuf.join('\n'), md: htmlBuf.join('\n') })
            i = hb
            continue
          }
        }

        var head = /^(#{1,6})\s+(.*)$/.exec(line)
        if (head) { blocks.push({ type: 'heading', level: head[1].length, text: head[2], md: line }); i++; continue }

        // $$ ... $$ 独立公式块（可跨行）
        if (/^\s*\$\$/.test(line)) {
          var firstLine = line.replace(/^\s*\$\$/, '')
          if (/\$\$\s*$/.test(firstLine)) {
            blocks.push({ type: 'math', text: firstLine.replace(/\$\$\s*$/, ''), md: line })
            i++
            continue
          }
          var mathBody = [firstLine]
          var mj = i + 1
          while (mj < lines.length && !/\$\$/.test(lines[mj])) { mathBody.push(lines[mj]); mj++ }
          if (mj < lines.length) mathBody.push(lines[mj].replace(/\$\$.*$/, ''))
          blocks.push({ type: 'math', text: mathBody.join('\n'), md: lines.slice(i, mj + 1).join('\n') })
          i = mj + 1
          continue
        }

        if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ type: 'hr', md: line }); i++; continue }

        if (/^\s*>/.test(line)) {
          var quote = []
          var qj = i
          while (qj < lines.length && /^\s*>/.test(lines[qj])) { quote.push(lines[qj].replace(/^\s*>\s?/, '')); qj++ }
          blocks.push({ type: 'quote', text: quote.join('\n'), md: lines.slice(i, qj).join('\n') })
          i = qj
          continue
        }

        if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
          var ordered = /^\s*\d+[.)]/.test(line)
          var items = []
          var lj = i
          while (lj < lines.length) {
            if (/^\s*([-*+]|\d+[.)])\s+/.test(lines[lj])) {
              items.push(lines[lj].replace(/^\s*([-*+]|\d+[.)])\s+/, ''))
              lj++
            } else if (/^\s{2,}\S/.test(lines[lj]) && items.length) {
              items[items.length - 1] += '\n' + lines[lj].trim()
              lj++
            } else break
          }
          blocks.push({ type: 'list', ordered: ordered, items: items, md: lines.slice(i, lj).join('\n') })
          i = lj
          continue
        }

        if (/^\s*\|/.test(line)) {
          var tbl = []
          var tj = i
          while (tj < lines.length && /^\s*\|/.test(lines[tj])) { tbl.push(lines[tj]); tj++ }
          blocks.push({ type: 'table', text: tbl.join('\n'), md: tbl.join('\n') })
          i = tj
          continue
        }

        var para = []
        var pj = i
        while (
          pj < lines.length &&
          !/^\s*$/.test(lines[pj]) &&
          !/^(#{1,6}\s|\s*>|\s*([-*+]|\d+[.)])\s+)/.test(lines[pj]) &&
          !/^\s*</.test(lines[pj]) &&
          !isFence(lines[pj])
        ) { para.push(lines[pj]); pj++ }
        if (!para.length) { para.push(lines[pj] || ''); pj++ }
        // 标准 Markdown：段落内的换行只作软换行，不做任何"意图推测"。
        blocks.push({ type: 'para', text: para.join('\n'), md: para.join('\n') })
        i = pj
      }
      return blocks
    }

    /** 段内软换行：中文/希腊字母之间不留空格，拉丁文之间留一个。 */
    /**
     * 段内换行，按 CommonMark：
     *  - 行尾两个以上空格 或 反斜杠 → 硬换行（\u0002，由 inline() 换成 <br>）
     *  - 其余 → 软换行；中文/希腊字母之间不插空格，拉丁文之间插一个
     */
    function joinSoftBreaks(text) {
      var s = String(text == null ? '' : text)
      if (s.indexOf('\n') < 0) return s
      s = s.replace(/ {2,}\n|\\\n/g, '\u0002')
      var cjkOrGreek = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef\u0370-\u03ff]/
      return s.replace(/[ \t]*\n[ \t]*/g, function (match, offset) {
        var before = s.charAt(offset - 1)
        var after = s.charAt(offset + match.length)
        if (!before || !after) return ''
        return (cjkOrGreek.test(before) || cjkOrGreek.test(after)) ? '' : ' '
      })
    }

    function renderBlock(b, index, resolveSrc) {
      var at = ' data-blk="' + index + '"'
      switch (b.type) {
        case 'heading': {
          var level = Math.min(6, b.level)
          return '<h' + level + at + '>' + inline(b.text, resolveSrc) + '</h' + level + '>'
        }
        case 'para':
          return '<p' + at + '>' + inline(joinSoftBreaks(b.text), resolveSrc) + '</p>'
        case 'quote':
          return '<blockquote' + at + '>' + b.text.split('\n').map(function (l) { return '<p>' + inline(l, resolveSrc) + '</p>' }).join('') + '</blockquote>'
        case 'list':
          return (b.ordered ? '<ol' : '<ul') + at + '>' + b.items.map(function (it) { return '<li>' + inline(it, resolveSrc) + '</li>' }).join('') + (b.ordered ? '</ol>' : '</ul>')
        case 'code':
          return '<pre' + at + '><code>' + esc(b.text) + '</code></pre>'
        case 'hr':
          return '<hr' + at + '>'
        case 'math':
          return '<div class="rs-math-block"' + at + '>' + renderMath(b.text, true) + '</div>'
        case 'html':
          return '<div class="rs-html"' + at + '>' + sanitizeHtml(b.text, resolveSrc) + '</div>'
        case 'table':
          return renderTable(b, at, resolveSrc)
        default:
          return '<p' + at + '>' + inline(b.text || '', resolveSrc) + '</p>'
      }
    }

    /** Markdown 表格 → 真正的 <table>（首行表头，第二行是分隔行则丢弃）。 */
    function renderTable(b, at, resolveSrc) {
      var lines = String(b.text || '').split('\n').filter(function (line) { return line.trim() })
      if (!lines.length) return '<p' + at + '></p>'
      var rows = lines.map(function (line) {
        return line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(function (cell) { return cell.trim() })
      })
      if (rows.length > 1 && rows[1].every(function (cell) { return cell === '' || /^:?-{2,}:?$/.test(cell) })) rows.splice(1, 1)
      var html = '<table><thead><tr>'
      html += rows[0].map(function (cell) { return '<th>' + inline(cell, resolveSrc) + '</th>' }).join('')
      html += '</tr></thead><tbody>'
      for (var i = 1; i < rows.length; i++) {
        html += '<tr>' + rows[i].map(function (cell) { return '<td>' + inline(cell, resolveSrc) + '</td>' }).join('') + '</tr>'
      }
      return '<div class="rs-table-scroll"' + at + '>' + html + '</tbody></table></div>'
    }

    function textOf(el) {
      var t = el.innerText !== undefined ? el.innerText : el.textContent
      return String(t || '').replace(/\u00a0/g, ' ').replace(/\s+$/, '')
    }

    function serializeBlock(el, b) {
      switch (b.type) {
        case 'heading': {
          var head = textOf(el).replace(/\n+/g, ' ').trim()
          return new Array(b.level + 1).join('#') + ' ' + head
        }
        case 'para':
          return textOf(el)
        case 'quote':
          return textOf(el).split('\n').map(function (l) { return '> ' + l }).join('\n')
        case 'list': {
          var lis = el.querySelectorAll('li')
          var out = []
          for (var i = 0; i < lis.length; i++) out.push((b.ordered ? (i + 1) + '. ' : '- ') + textOf(lis[i]).replace(/\n+/g, ' ').trim())
          return out.join('\n')
        }
        case 'code': {
          var codeEl = el.querySelector('code')
          var code = codeEl ? textOf(codeEl) : textOf(el)
          return '```' + (b.lang || '') + '\n' + code + '\n```'
        }
        default:
          return b.md
      }
    }

    function linesOf(source, selected) {
      var text = String(selected || '').replace(/\n$/, '')
      if (!text) return null
      var at = source.indexOf(text)
      if (at < 0) return null
      if (source.indexOf(text, at + 1) !== -1) return null
      var lineAt = function (index) {
        var n = 1
        for (var i = 0; i < index && i < source.length; i++) if (source[i] === '\n') n++
        return n
      }
      return { start: lineAt(at), end: lineAt(at + Math.max(text.length - 1, 0)) }
    }

// 40-data.js —— 由 scripts/build-client.mjs 拼进 lib/client.js
//
// 与入口共享同一工厂闭包：可以直接读写闭包里的 var / function，不要写成 ES module。
    // ────────────────────────────── 数据通道 ──────────────────────────────

    function apiUrl(pathAndQuery) {
      return new URL(pathAndQuery, document.baseURI).href
    }

    function call(method, body) {
      // 加超时：请求挂死时不要让 savingRef 永远占用，否则后续保存全部排队
      var controller = typeof AbortController === 'function' ? new AbortController() : null
      var timer = controller && typeof window !== 'undefined'
        ? window.setTimeout(function () { try { controller.abort() } catch { /* 已结束 */ } }, 15000)
        : 0
      return fetch(apiUrl('/research-studio/' + method), {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller ? controller.signal : undefined
      })
        .then(function (r) { return r.json() })
        .then(function (env) {
          if (!env || env.ok !== true) {
            var err = new Error((env && env.error && env.error.message) || '请求失败')
            err.code = env && env.error && env.error.code
            throw err
          }
          return env.value
        })
        .finally(function () { if (timer) window.clearTimeout(timer) })
    }

/** 文件类型判定：doc=写作台可编辑，其余走只读预览（与点开文件的规则完全一致）。 */
    function kindOf(path) {
      var name = String(path || '').split(/[\\/]/).pop()
      if (hasExt(name)) return 'doc'
      var dot = name.lastIndexOf('.')
      var ext = dot >= 0 ? name.slice(dot).toLowerCase() : ''
      if (IMAGE_EXTS.indexOf(ext) >= 0) return 'image'
      if (ext === '.pdf') return 'pdf'
      if (ext === '.html' || ext === '.htm') return 'html'
      if (OFFICE_EXTS.indexOf(ext) >= 0) return 'office'
      if (TEXT_EXTS.indexOf(ext) >= 0) return 'text'
      return 'unknown'
    }

    function hasExt(name) {
      var lower = String(name).toLowerCase()
      for (var i = 0; i < MD_EXTS.length; i++) if (lower.slice(-MD_EXTS[i].length) === MD_EXTS[i]) return true
      return false
    }

    function entryKind(entry) {
      if (entry.type) return entry.type
      if (entry.kind) return entry.kind
      if (typeof entry.isDirectory === 'boolean') return entry.isDirectory ? 'directory' : 'file'
      return 'file'
    }

    function joinRel(base, name) {
      var b = String(base || '').replace(/\\/g, '/').replace(/\/+$/, '')
      return b ? b + '/' + name : name
    }

    function baseName(p) {
      return String(p).split('/').pop() || p
    }

    function dirRel(p) {
      var parts = String(p).replace(/\\/g, '/').split('/')
      parts.pop()
      return parts.join('/')
    }

// 50-bridge.js —— 由 scripts/build-client.mjs 拼进 lib/client.js
//
// 与入口共享同一工厂闭包：可以直接读写闭包里的 var / function，不要写成 ES module。
    // ─────────────────────── 引用到对话 · 交互卡片桥 ───────────────────────

    /** draft（显示投影）里的偏移 → detect 投影偏移：每个 chip 折算成 1 个字符。 */
    function foldOffset(draft, occurrences, offset) {
      var target = Math.max(0, Math.min(offset, draft.length))
      var shrink = 0
      for (var i = 0; i < occurrences.length; i++) {
        var occurrence = occurrences[i]
        var end = occurrence.offset + occurrence.length
        if (target >= end) { shrink += occurrence.length - 1; continue }
        if (target > occurrence.offset) return occurrence.offset - shrink + 1
        break
      }
      return target - shrink
    }

    /** 追加位置（detect 投影）：文档末尾；命令 chip 额外占 1 个字符。 */
    function appendOffsetOf(snap) {
      var draft = snap.draft || ''
      var occurrences = snap.occurrences || []
      var claim = snap.claim
      var token = snap.phase === 'claimed' && claim && typeof claim.token === 'string' && draft.indexOf(claim.token) === 0
        ? claim.token
        : ''
      if (!token) return foldOffset(draft, occurrences, draft.length)
      var rest = draft.slice(token.length)
      var offsetInRest = occurrences
        .filter(function (o) { return o.offset >= token.length })
        .map(function (o) { return { offset: o.offset - token.length, length: o.length } })
      return 1 + foldOffset(rest, offsetInRest, rest.length)
    }

    /**
     * 把选中文字放进会话输入框，优先级与原生一致：
     *   1. `insertQuote(text)` —— 原生「引用文本」用的就是它，发送后渲染成引用卡片
     *   2. `insertReference(...)` —— 老宿主兜底，显示 chip
     *   3. `setDraft(text)` —— 再兜底，纯文本
     * @returns {{ok: boolean, mode?: string, reason?: string}}
     */
    /**
     * DSH 的 @ 提及写法：无空格用 `@path`，有空格用 `@"path"`；文件夹带结尾斜杠。
     * 与宿主的 formatFileMention 同一套规则，含控制字符或引号的路径返回空串（无法表达）。
     */
    function mentionFor(relPath, isDir) {
      var path = String(relPath || '').replace(/[\\/]+$/, '').replace(/\\/g, '/')
      if (!path) return ''
      if (/[\u0000-\u001f\u007f-\u009f"]/u.test(path)) return ''
      var target = isDir ? path + '/' : path
      return /\s/u.test(target) ? '@"' + target + '"' : '@' + target
    }

    /**
     * 把一个文件/文件夹引用插进当前会话的输入框（不经 better-sidebar）。
     * 走宿主自己的 slash/input-insert-text 通道：保留已有 chip，不重建草稿。
     * @returns 是否插入成功
     */
    /**
     * 往当前会话的输入框追加一段纯文本（走宿主 slash/input-insert-text 通道，
     * 保留已有 chip）。返回是否写入成功。
     */
    function insertDraftText(ctx, sessionId, raw, sep) {
      try {
        var text = String(raw == null ? '' : raw)
        if (!text) return false
        var actx = ctx.sessions && typeof ctx.sessions.scope === 'function' ? ctx.sessions.scope(sessionId) : undefined
        if (!actx || typeof actx.emit !== 'function') return false
        var conversation = typeof ctx.get === 'function' ? ctx.get('conversation') : undefined
        if (!conversation || !conversation.input) return false
        var input = conversation.input.for(actx)
        var snapshot = input && input.state && input.state.getSnapshot ? input.state.getSnapshot() : undefined
        if (!snapshot || snapshot.draftRev === undefined) return false
        if (snapshot.phase === 'adjudicating' || snapshot.phase === 'submitting') return false
        var draft = String(snapshot.draft || '')
        // 接在已有文字后面时补分隔符：引用补空格（同一句里），指令补换行（另起一段）
        var separator = sep === undefined ? '\n' : String(sep)
        var prefix = ''
        if (draft.length) {
          var tail = draft.slice(-1)
          prefix = separator === '\n' ? (tail === '\n' ? '' : '\n') : (/\s/.test(tail) ? '' : separator)
        }
        var at = draft.length
        actx.emit('slash/input-insert-text', { text: prefix + text, span: { draftRev: snapshot.draftRev, start: at, end: at } })
        return true
      } catch (error) {
        console.warn('[research-studio] draft insert failed:', error)
        return false
      }
    }

    /**
     * 把一个文件/文件夹引用插进当前会话的输入框（不经 better-sidebar）。
     * 走宿主自己的 slash/input-insert-text 通道：保留已有 chip，不重建草稿。
     * @returns 是否插入成功
     */
    function referenceInChat(ctx, sessionId, relPath, isDir) {
      var mention = mentionFor(relPath, isDir)
      if (!mention) return false
      return insertDraftText(ctx, sessionId, mention + ' ', ' ')
    }
    function insertQuoteToComposer(ctx, sessionId, payload) {
      try {
        if (!sessionId) return { ok: false, reason: '没有会话上下文' }
        if (!ctx.sessions || typeof ctx.sessions.scope !== 'function') {
          return { ok: false, reason: 'sessions 服务不可用' }
        }
        var actx = ctx.sessions.scope(sessionId)
        if (!actx) return { ok: false, reason: '会话未激活（' + String(sessionId).slice(0, 12) + '）' }
        var conversation = ctx.get('conversation')
        if (!conversation) return { ok: false, reason: 'conversation 服务不可用' }
        if (!conversation.input || typeof conversation.input.for !== 'function') {
          return { ok: false, reason: 'conversation.input 不可用' }
        }
        var input = conversation.input.for(actx)
        if (!input || !input.state) return { ok: false, reason: '输入框未就绪' }
        var snap = input.state.getSnapshot()
        if (snap.phase === 'adjudicating' || snap.phase === 'submitting') {
          return { ok: false, reason: '输入框正在提交，稍后再试' }
        }
        var text = String(payload.text == null ? '' : payload.text)
        var label = payload.label || ''
        var ref = payload.ref || text
        if (text.trim() === '') return { ok: false, reason: '选区是空的' }

        // 插入成功后把焦点交还输入框（用 facade 的 focus，它会恢复 Lexical 的光标位置）
        function done(mode) {
          try {
            if (typeof input.focus === 'function') input.focus()
          } catch { /* 焦点失败不影响已插入的内容 */ }
          return { ok: true, mode: mode }
        }

        // 1) 原生引用通道（末尾补一行来源，让模型知道出自哪个文件哪一行）
        if (typeof input.insertQuote === 'function') {
          // 逐行加 `> `：宿主的引用节点在消息里可能被摊平成普通段落，而 thesis-writing
          // 技能认的是 Markdown 引用块（`> 原文 … > 来源：文件:行号`），两种渲染下都要成立。
          var quotedBody = String(text).split(/\r?\n/).map(function (line) { return '> ' + line }).join('\n')
          var quoted = label ? quotedBody + '\n>\n> 来源：' + label : quotedBody
          if (input.insertQuote(quoted)) return done('quote')
          return { ok: false, reason: '宿主拒绝了引用' }
        }

        // 2) reference chip
        var draft = snap.draft || ''
        if (typeof input.insertReference === 'function' && typeof snap.draftRev === 'number') {
          var at = appendOffsetOf(snap)
          var rev = snap.draftRev
          var start = at
          if (draft.trim() !== '' && !/\s$/.test(draft)) {
            actx.emit('slash/input-insert-text', { text: ' ', span: { draftRev: rev, start: at, end: at } })
            var after = input.state.getSnapshot()
            rev = typeof after.draftRev === 'number' ? after.draftRev : rev
            start = at + 1
          }
          var applied = input.insertReference({
            source: 'reference',
            ref: ref,
            label: label || ref,
            clipboardText: label || ref
          }, { draftRev: rev, start: start, end: start })
          if (applied) return done('chip')
          return { ok: false, reason: '宿主拒绝了引用插入' }
        }

        // 3) 纯文本
        var occurrences = snap.occurrences || []
        if (occurrences.length) return { ok: false, reason: '草稿已含引用，暂不支持追加' }
        var lead = draft.trim() === '' || /\s$/.test(draft) ? '' : ' '
        input.setDraft(draft + lead + ref)
        return done('text')
      } catch (error) {
        console.warn('[research-studio] quote insert failed:', error)
        return { ok: false, reason: (error && error.message) || String(error) }
      }
    }

    /**
     * 卡片直接落盘：把 `文件:行号` 指的那一段换成新文字。
     * 只在该行内容与卡片记录的原文逐字一致时才动手，否则拒绝并说明原因。
     * @param {{label:string, before:string, after:string, undo?:boolean}} payload
     * @returns {Promise<{ok:boolean, at?:string, line?:number, reason?:string}>}
     */
    function replaceParagraph(sessionId, cwd, payload) {
      var label = String(payload.label || '')
      var match = /^(.*?):(\d+)(?:-(\d+))?$/.exec(label)
      if (!match) return Promise.resolve({ ok: false, reason: '来源里没有行号，改用对话指令' })
      var rel = match[1]
      var lineNo = Number(match[2])
      var key = rel + ':' + lineNo
      var record = lastEdits[key]
      // 校验用原文：完整原文 > 前缀指纹 > 无（仅按行号替换并记录旧内容）
      var exact = ''
      var prefix = ''
      var next = ''
      if (payload.undo) {
        exact = String(payload.after || (record && record.after) || '')
        next = String(payload.before || (record && record.before) || '')
        if (!exact || !next) return Promise.resolve({ ok: false, reason: '这段没有可撤回的记录' })
      } else {
        exact = String(payload.before || '')
        prefix = String(payload.fingerprint || '')
        next = String(payload.after || '')
        if (!next) return Promise.resolve({ ok: false, reason: '缺少改后的文字' })
      }
      return call('read', { sessionId: sessionId, cwd: cwd || undefined, path: rel })
        .then(function (disk) {
          var lines = String(disk.text).split('\n')
          var index = -1
          if (exact && lines[lineNo - 1] !== undefined && lines[lineNo - 1].trim() === exact.trim()) {
            index = lineNo - 1
          } else if (exact) {
            var hits = []
            for (var i = 0; i < lines.length; i++) {
              if (lines[i].trim() === exact.trim()) hits.push(i)
            }
            if (hits.length === 1) index = hits[0]
            else if (hits.length === 0) return { ok: false, reason: '该行内容已变化，未改动' }
            else return { ok: false, reason: '这段文字在文中出现 ' + hits.length + ' 次，无法确定改哪处' }
          } else if (prefix && lines[lineNo - 1] !== undefined && lines[lineNo - 1].trim().indexOf(prefix) === 0) {
            index = lineNo - 1
          } else if (prefix) {
            return { ok: false, reason: '第 ' + lineNo + ' 行已不是当初那段，未改动' }
          } else if (lines[lineNo - 1] !== undefined) {
            index = lineNo - 1
          } else {
            return { ok: false, reason: '第 ' + lineNo + ' 行不存在' }
          }
          // 保留原行的行尾（CRLF 文件里被替换的那一行不能丢 \r）
          var keepCR = /\r$/.test(lines[index]) ? '\r' : ''
          var before = lines[index].replace(/\r$/, '')
          lines[index] = next + keepCR
          return call('write', {
            sessionId: sessionId,
            cwd: cwd || undefined,
            path: rel,
            content: lines.join('\n'),
            baseHash: disk.hash
          }).then(function () {
            if (payload.undo) delete lastEdits[key]
            else lastEdits[key] = { before: before, after: next, at: Date.now() }
            return { ok: true, at: new Date().toLocaleTimeString(), line: index + 1 }
          })
        })
        .catch(function (error) {
          return { ok: false, reason: (error && error.message) || String(error) }
        })
    }

    /**
     * 把一句指令写进输入框并**直接发送**（不等用户按 Enter）。
     * 卡片点「确定」走这条路：由 agent 带着上下文执行，因此可以同时改相邻段落。
     * @returns {boolean} 是否成功提交
     */
    function appendAndSend(ctx, sessionId, text) {
      try {
        if (!sessionId || !ctx.sessions) return false
        var actx = ctx.sessions.scope(sessionId)
        if (!actx) return false
        var conversation = ctx.get('conversation')
        if (!conversation || !conversation.input) return false
        var input = conversation.input.for(actx)
        if (!input || !input.state) return false
        var snap = input.state.getSnapshot()
        if (typeof snap.draftRev !== 'number') return false
        var draft = snap.draft || ''
        var lead = draft.trim() === '' || /\s$/.test(draft) ? '' : '\n'
        var at = appendOffsetOf(snap)
        actx.emit('slash/input-insert-text', { text: lead + text, span: { draftRev: snap.draftRev, start: at, end: at } })
        if (typeof input.submit === 'function') {
          // 等一个微任务让编辑器吸收刚插入的文字，再提交
          window.setTimeout(function () {
            try { input.submit() } catch (error) { console.warn('[research-studio] submit failed:', error) }
          }, 30)
          return true
        }
        if (typeof input.focus === 'function') input.focus()
        return false
      } catch (error) {
        console.warn('[research-studio] append-and-send failed:', error)
        return false
      }
    }

    /**
     * 交互卡片的桥接上下文：页签可能没挂载，监听器必须活在插件级别，
     * 所以把最近一次的会话/工作目录存在模块作用域里。
     */
    var bridge = { ctx: null, sessionId: '', cwd: '', installed: false, accepted: 0, rejected: 0, entryId: '' }
    var seenRequests = {}
    /** 每处改动的改动前/后记录，撤回时用，卡片因此不必携带原文。 */
    var lastEdits = {}

    /**
     * 写作台的界面状态，按会话存一份。
     *
     * 右侧栏每个会话各自一套页签；切到别的对话时本会话的页签被卸载，切回来重新挂载，
     * 组件内的 useState 全部归零——表现就是"文件被关掉、展开的目录又收起来"。
     * 这里把 screen / expanded / mode / tabs / 最后打开的文件存进模块级 Map，
     * 重新挂载时先恢复，再由 restore-ui 走 openEntry 把正文重新载入。
     */
    var UI_STORE = new Map()
    function uiKey(sessionId) { return String(sessionId || '') }
    function uiLoad(sessionId) {
      var value = UI_STORE.get(uiKey(sessionId))
      return value ? value : null
    }
    function uiSave(sessionId, patch) {
      var key = uiKey(sessionId)
      var current = Object.assign({}, UI_STORE.get(key) || {}, patch)
      UI_STORE.set(key, current)
      if (UI_STORE.size > 24) UI_STORE.delete(UI_STORE.keys().next().value)
      return current
    }

    /** 卡片允许的动作白名单：其余一律丢弃（陌生 payload 不再有任何分支可落盘）。 */
    var BRIDGE_ACTIONS = { 'apply-line': 1, adopt: 1, discard: 1, undo: 1 }
    /** `文件:行` 或 `文件:起-止`；卡片的 data-l 就是这个形状。 */
    var BRIDGE_LABEL = /^[^\n:]{1,260}:\d+(?:-\d+)?$/

    /**
     * 消息来源是否是我们自己页面里的一个 frame。
     * 卡片渲染在沙箱 iframe 里（origin 为 "null"），跨源页面的 origin 则是一串真实源；
     * 这里先按 origin 过一道，再确认 event.source 能在 window.frames 里找到。
     */
    function bridgeSourceOk(event) {
      var origin = String(event.origin == null ? '' : event.origin)
      var self = (typeof location !== 'undefined' && location.origin) ? location.origin : ''
      if (!(origin === 'null' || (self && origin === self))) return false
      var source = event.source
      if (!source) return false
      if (source === window) return true
      try {
        var frames = window.frames
        for (var i = 0; i < frames.length; i++) {
          if (frames[i] === source) return true
        }
        // 再往下一层：卡片可能落在嵌套 frame 里
        for (var j = 0; j < frames.length; j++) {
          var inner = frames[j] && frames[j].frames
          if (!inner) continue
          for (var k = 0; k < inner.length; k++) {
            if (inner[k] === source) return true
          }
        }
      } catch {
        /* 跨源访问 frames 会抛，抛了就当找不到 */
      }
      return false
    }

    /**
     * 安装消息监听（只装一次）。卡片点按钮 → 直接落盘 → 把结果回执给卡片。
     * 与页签是否打开无关，所以聊天里点卡片也能立刻生效。
     */
    function installRevisionBridge(ctx) {
      if (bridge.installed || typeof window === 'undefined') return
      bridge.installed = true
      bridge.ctx = ctx
      window.addEventListener('message', function (event) {
        var data = event && event.data
        if (!data || typeof data !== 'object' || data.type !== 'dsh-research-studio:revision') return

        // ── 来源校验：工作区里放一个恶意 .md 就能往页面里 postMessage，
        //    没有这道校验就等于把「写盘 + 自动发送」两个动作交给了陌生页面。
        var action = String(data.action == null ? '' : data.action)
        var label = data.label ? String(data.label).slice(0, 260) : ''
        if (!bridgeSourceOk(event)) {
          bridge.rejected++
          console.warn('[research-studio] revision: dropped message from untrusted source', String(event.origin))
          return
        }
        if (!BRIDGE_ACTIONS[action]) {
          bridge.rejected++
          console.warn('[research-studio] revision: dropped unknown action', action)
          return
        }
        if (label && !BRIDGE_LABEL.test(label)) {
          bridge.rejected++
          console.warn('[research-studio] revision: dropped label without file:line', label)
          return
        }
        bridge.accepted++

        // 卡片可能同时向 top 与 parent 发送，同一次请求只处理一次
        if (data.requestId) {
          if (seenRequests[data.requestId]) return
          seenRequests[data.requestId] = true
          if (Object.keys(seenRequests).length > 50) seenRequests = {}
        }
        function reply(result) {
          try {
            if (event.source && typeof event.source.postMessage === 'function') {
              // 回执只发给发起方；沙箱 iframe 的源是 "null"，只能退化成 "*"
              var target = String(event.origin || '') === 'null' ? '*' : String(event.origin || '')
              event.source.postMessage({
                type: 'dsh-research-studio:revision-ack',
                action: data.action,
                ok: !!result.ok,
                at: result.at || '',
                reason: result.reason || '',
                line: result.line || 0
              }, target)
            }
          } catch { /* 回执失败不影响写入结果 */ }
        }

        var sessionId = String(data.sessionId || bridge.sessionId || '')
        var cwd = bridge.cwd
        var variant = data.variant ? String(data.variant).slice(0, 8) : ''

        // 只有显式要求"就改这一行"时才由插件直接替换
        if (data.action === 'apply-line' && data.after) {
          if (!sessionId) { reply({ ok: false, reason: '还没有活动会话，请先打开 Research Studio' }); return }
          void replaceParagraph(sessionId, cwd, {
            label: label,
            before: data.before,
            fingerprint: data.fingerprint,
            after: data.after,
            undo: false
          }).then(reply)
          return
        }

        // 默认路径：把方案送进输入框并自动发送，由 agent 带上下文执行（可同时改相邻段落）
        var message
        if (data.action === 'discard') {
          message = '弃用' + (variant ? '方案 ' + variant : '这次修改') + '，保持原文不改。'
        } else if (data.action === 'undo') {
          message = '撤回' + (label ? ' ' + label + ' ' : '') + '的这次修改，恢复原文。'
        } else {
          message = '采用' + (variant ? '方案 ' + variant : '上面的修改') + (label ? '（' + label + '）' : '')
            + '执行。若相邻段落需要同步调整，一并改；改完给出改动内容对比。'
        }
        var sent = appendAndSend(bridge.ctx, sessionId, message)
        reply({ ok: sent, mode: 'agent', reason: sent ? '' : '没能自动发送，请手动按 Enter' })
      })
    }

// 60-studio.js —— 由 scripts/build-client.mjs 拼进 lib/client.js
//
// 与入口共享同一工厂闭包：可以直接读写闭包里的 var / function，不要写成 ES module。
    // ─────────────────────────────── 组件 ───────────────────────────────

    /** 打开任意文件用的资源地址：dsh-resource://file/session/<会话>/<工作区相对路径>。 */
    function fileAddress(sessionId, relativePath) {
      var seg = function (s) { return encodeURIComponent(s).replace(/%3A/gi, ':') }
      var parts = String(relativePath).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').split('/')
      return 'dsh-resource://file/session/' + seg(sessionId) + '/' + parts.map(seg).join('/')
    }

/** 刷新按钮：文件列表与文档视图共用同一个 SVG 与旋转动效，避免两处画得不一样。 */
    function refreshButton(title, onClick) {
      return h('button', {
        className: 'rs-icon',
        type: 'button',
        'data-tip': title,
        'aria-label': title,
        onClick: function (event) {
          // 只转图形本身：转按钮会把 24px 盒子一起转，描边在亚像素上抖，看上去像在乱晃
          var glyph = event.currentTarget && event.currentTarget.firstElementChild
          if (glyph) {
            glyph.classList.remove('rs-spin')
            void glyph.offsetWidth
            glyph.classList.add('rs-spin')
            glyph.addEventListener('animationend', function () { glyph.classList.remove('rs-spin') }, { once: true })
          }
          onClick()
        }
      }, h('svg', {
        width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round'
      },
        h('path', { d: 'M13 8a5 5 0 1 1-1.6-3.7' }),
        h('path', { d: 'M13 2.5V5h-2.5' })
      ))
    }

    /**
     * 原生树每行的 @ 引用按钮。FileTree 是 React.memo 的，accessory 只在首帧渲染一次，
     * 所以组件本身不能依赖"渲染时才有值"的桥；点击时才去读当前的运行时信息。
     */
    var rsRuntime = { ctx: null, sessionId: '', toRel: null, flash: null, cwd: '' }

    /**
     * 「转 MD」按钮要插入的指令：先让 agent 跑转换器，再用 docx-precise-edit
     * 的核对方法把 Markdown 与 Word 逐项对一遍。
     * @param docxAbs - .docx 的绝对路径
     * @param cwd - 会话工作目录（给出相对路径，便于 agent 定位）
     */
    /** 路径相对化：在工作区内就给相对路径，不在就退回绝对路径。 */
    function relTo(cwd, target) {
      var base = String(cwd || '').replace(/\\/g, '/').replace(/\/+$/, '')
      var path = String(target || '').replace(/\\/g, '/')
      if (!base) return path
      var lowerBase = base.toLowerCase() + '/'
      if (path.toLowerCase().indexOf(lowerBase) === 0) return path.slice(base.length + 1)
      return path
    }

    /**
     * 「转 MD」要补在 @ 之后的指令。文件已经用 @ 引用了，这里只说做什么：
     * 用哪个脚本、产物放哪、怎么核对。
     */
    function buildConvertPrompt(docxAbs, cwd) {
      var name = String(docxAbs).split(/[\\/]/).pop()
      var stem = name.replace(/\.docx$/i, '')
      var script = relTo(cwd, TOOLS.word2md)
      return [
        '用 ' + script + ' 转换这个文档：md 落到与 docx 同级的同名文件，图片、转换报告等放进 ' + stem + '_md/ 子目录。',
        '（若同名 md 已被非转换产物占用，脚本会改名为 ' + stem + '_转换.md，以它打印的实际路径为准。）',
        '转完加载 docx-precise-edit 技能，用它的脚本取基准核对，不要自己数：',
        '- docx_audit.py snapshot 的段落/表格/图片/嵌入对象数',
        '- docx_audit.py captions 的图表编号连续性',
        '- 公式逐条以 mathtype_ops.py list 输出的 LaTeX 为基准，与 md 比对',
        '任何一项不一致都要修掉，修完重跑一遍核对；最后输出对照表（项目 | Word | Markdown | 一致）和三个产物的绝对路径。'
      ].join('\n')
    }
    /**
     * 「同步回 Word」的指令：把 md 的改动落回同名 docx，保持版式，
     * 改完用 docx-precise-edit 的审计脚本核对。
     */
    function buildSyncPrompt(mdAbs, cwd) {
      var name = String(mdAbs).split(/[\\/]/).pop()
      var stem = name.replace(/\.md$/i, '')
      return [
        '把这份 md 相对 ' + stem + '.docx 的改动同步回 Word，原有版式必须保持不变：段落格式、图片、表格（含合并单元格）、MathType 公式与编号都不能动。',
        '先加载 docx-precise-edit 技能，按它的流程做：文字走 XML 级精改，公式走 Word 宏通路；改前先存基线，改后用 docx_audit.py check --baseline 审计，并把每个允许变化的段落列进 --expect-changed。',
        '最后给出：改了哪些段落/表格/公式、审计十项 PASS/FAIL 结论、docx 的绝对路径；任何一项 FAIL 都要说明原因，不要静默通过。'
      ].join('\n')
    }
    function RowAccessory(props) {
      var entry = props && props.entry
      if (!entry || !entry.path) return null
      var isDir = !!(entry.meta && entry.meta.kind === 'directory')
      var isDocx = !isDir && /\.docx$/i.test(entry.path)
      var name = String(entry.name || entry.path).split(/[\\/]/).pop()

      function pill(label, title, handler) {
        return h('button', {
          className: 'rs-at',
          type: 'button',
          'aria-label': title,
          onClick: function (event) {
            event.stopPropagation()
            event.preventDefault()
            handler()
          }
        }, label)
      }

      return h('span', { className: 'rs-at-group' },
        // .docx 才有：把「转换 + 核对」的指令直接写进输入框交给 agent
        isDocx
          ? pill('转 MD', '让 agent 转成 Markdown 并与 Word 核对', function () {
              // 1) 先 @ 这个文件（和 @文件 按钮同一个动作）；2) 再补指令；3) 发送
              var rel = rsRuntime.toRel ? rsRuntime.toRel(entry.path) : entry.path
              var mentioned = referenceInChat(rsRuntime.ctx, rsRuntime.sessionId, rel, false)
              var prompt = buildConvertPrompt(entry.path, rsRuntime.cwd)
              var sent = appendAndSend(rsRuntime.ctx, rsRuntime.sessionId, prompt)
              if (sent) {
                if (rsRuntime.flash) rsRuntime.flash('已引用文件并发送转换请求，agent 开始执行')
              } else if (insertDraftText(rsRuntime.ctx, rsRuntime.sessionId, prompt)) {
                if (rsRuntime.flash) rsRuntime.flash('没能自动发送，指令已写入输入框，请按 Enter')
              } else if (rsRuntime.flash) {
                rsRuntime.flash(mentioned ? '写入输入框失败' : '写入输入框失败')
              }
            })
          : null,
        pill('@文件', isDir ? '引用这个文件夹' : '引用这个文件', function () {
          var rel = rsRuntime.toRel ? rsRuntime.toRel(entry.path) : entry.path
          if (referenceInChat(rsRuntime.ctx, rsRuntime.sessionId, rel, isDir)) {
            if (rsRuntime.flash) rsRuntime.flash('已插入引用 ' + name)
          } else if (rsRuntime.flash) {
            rsRuntime.flash('插入引用失败')
          }
        })
      )
    }
    function makeStudio(ctx) {
      return function StudioTab(props) {
        props = props || {}
        // 组件里绝不能「有时调 hook、有时不调」：props.useTabInfo 是 React hook，
        // 用 typeof 判断再调会让两次渲染的 hook 数量不一致 → React #311 → 白屏。
        // 这里恒定调用一次（拿不到就调空实现），hook 数量永远一致。
        var tabInfo = (typeof props.useTabInfo === 'function' ? props.useTabInfo : function () { return null })()
        var sessionId = props.sessionId || ''
        // 工作区根 = 会话 cwd（与 DSH 文件树同源），统一成正斜杠。
        // 必须在下面写 rsRuntime / pingCwd 之前算出来：var 声明会提升，赋值不会，
        // 先读后写会让 rsRuntime.cwd 与 pingCwd 每次都变成 undefined。
        var cwd = ''
        try {
          var ws = ctx.get('workspaces')
          var wsSnap = ws && ws.list ? ws.list.getSnapshot() : null
          var items = (wsSnap && wsSnap.items) || []
          for (var wi = 0; wi < items.length; wi++) {
            var ids = items[wi].sessionIds || []
            if (ids.indexOf(sessionId) >= 0 && items[wi].path) { cwd = items[wi].path; break }
          }
        } catch { /* 没有就显示空树 */ }

        // accessory 的点击回调需要当前会话与路径换算：每次渲染刷新一次（函数声明已提升）
        rsRuntime.ctx = ctx
        rsRuntime.sessionId = sessionId
        rsRuntime.toRel = toRel
        rsRuntime.flash = flash
        rsRuntime.cwd = cwd
        pingSessionId = sessionId
        pingCwd = cwd
        var visible = props.visible !== false
        var rootAbs = String(cwd || '').replace(/\\/g, '/')

        function toRel(p) {
          var s = String(p || '').replace(/\\/g, '/')
          if (!cwd) return s
          var base = String(cwd).replace(/\\/g, '/').replace(/\/+$/, '')
          if (s === base) return ''
          if (s.indexOf(base + '/') === 0) return s.slice(base.length + 1)
          return s
        }

        // 界面状态按会话存一份：切到别的对话再切回来，文件与展开的目录还在原处。
        var restoredUi = uiLoad(sessionId)
        var [screen, setScreen] = React.useState(restoredUi && restoredUi.screen ? restoredUi.screen : 'tree')
        var [expanded, setExpanded] = React.useState(restoredUi && restoredUi.expanded ? restoredUi.expanded : {})
        var [children, setChildren] = React.useState({})
        var [loadingDir, setLoadingDir] = React.useState({})
        var [treeError, setTreeError] = React.useState('')
        // openPath 故意不从这里恢复：挂载后由 restore-ui 走 openEntry 复用完整的加载链路
        var [openPath, setOpenPath] = React.useState('')
        var [ready, setReady] = React.useState(false)
        var [docError, setDocError] = React.useState('')

        var [mode, setMode] = React.useState(restoredUi && restoredUi.mode ? restoredUi.mode : 'preview')
        var [tick, setTick] = React.useState(0)
        var [dirty, setDirty] = React.useState(false)
        var [notice, setNotice] = React.useState(null)
        var [sel, setSel] = React.useState(null)
        var [toast, setToast] = React.useState('')
        var [tabs, setTabs] = React.useState(restoredUi && restoredUi.tabs ? restoredUi.tabs : [])
        var [saveState, setSaveState] = React.useState({ status: 'idle', at: '', detail: '' })

        var artRef = React.useRef(null)
        // 大纲：从标题块现算，不额外存一份（与正文永远同步）
        var outlinePair = React.useState(false)
        var showOutline = outlinePair[0]
        var setShowOutline = outlinePair[1]
        // 大纲条目：paint 每画完一块刷新一次（与原生 MdToc 的 MutationObserver 同效）
        var tocPair = React.useState([])
        var tocEntries = tocPair[0]
        var setTocEntries = tocPair[1]
        var activeHeadPair = React.useState('')
        var activeHead = activeHeadPair[0]
        var setActiveHead = activeHeadPair[1]
        /**
         * 直接扫渲染后的 DOM 取标题（与原生 MdToc 同法）。
         * 不走 blocksRef：分块绘制时那份数据可能还没落到 ref，按钮会时有时无。
         */
        function scanHeadings() {
          var root = artRef.current
          if (!root || !root.querySelectorAll) return []
          var out = []
          var nodes = root.querySelectorAll('h1, h2, h3, h4, h5, h6')
          for (var i = 0; i < nodes.length; i++) {
            var el = nodes[i]
            var text = String(el.textContent || '').trim()
            if (!text) continue
            // 只存可序列化的信息：state 里不能放 DOM 节点（重绘后节点会失效）
            out.push({ index: el.parentNode === root ? i : i, level: Number(el.tagName.charAt(1)) || 1, text: text })
          }
          return out
        }

        /** 点击大纲项：按序号取当前 DOM 里的标题（state 里不持有节点）。 */
        function headingElementAt(index) {
          var root = artRef.current
          if (!root || !root.querySelectorAll) return null
          var nodes = root.querySelectorAll('h1, h2, h3, h4, h5, h6')
          return nodes[index] || null
        }

        /** 标题块在 blocks 里的下标 → 对应 DOM 元素，供大纲点击跳转使用。 */
        function headingIndexes(blocks) {
          var out = []
          ;(blocks || []).forEach(function (block, index) {
            if (block && block.type === 'heading') out.push({ index: index, level: block.level, text: String(block.text || '').trim() })
          })
          return out
        }
        var tocBarRef = React.useRef(null)
        // 与原生 MdToc 一致：点面板外或按 Esc 收起
        React.useEffect(function () {
          if (!showOutline) return undefined
          function onKey(event) { if (event.key === 'Escape') setShowOutline(false) }
          function onPointerDown(event) {
            var bar = tocBarRef.current
            if (bar && bar.contains && bar.contains(event.target)) return
            setShowOutline(false)
          }
          document.addEventListener('keydown', onKey)
          document.addEventListener('pointerdown', onPointerDown)
          return function () {
            document.removeEventListener('keydown', onKey)
            document.removeEventListener('pointerdown', onPointerDown)
          }
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [showOutline])

        /** 大纲点击：滚到那个标题，并闪一下让眼睛跟得上。 */
        function jumpToHeading(el) {
          if (!el || !el.scrollIntoView) return
          el.scrollIntoView({ block: 'start', behavior: 'smooth' })
          el.setAttribute('data-outline-hit', '1')
          setTimeout(function () { try { el.removeAttribute('data-outline-hit') } catch { /* 元素可能已重绘 */ } }, 900)
        }
        var bodyRef = React.useRef(null)
        var blocksRef = React.useRef([])
        var srcRef = React.useRef('')
        var baseRef = React.useRef('')
        var dirtyRef = React.useRef(false)
        var saveTimer = React.useRef(0)
        var toastTimer = React.useRef(0)
        var tickRef = React.useRef(0)
        var noticeRef = React.useRef(null)
        noticeRef.current = notice
        // 版本与写入队列
        var knownHashRef = React.useRef(null)   // 我们确信磁盘上的版本
        var baseHashRef = React.useRef(null)    // 编辑器内容所基于的版本
        var savingRef = React.useRef(false)     // 是否有在途写
        var queuedRef = React.useRef(false)     // 在途期间又来改动
        var composingRef = React.useRef(false)  // 输入法组字中
        var dirtyBlocksRef = React.useRef({})   // 被输入事件改过的块索引
        var [viewer, setViewer] = React.useState(null)   // 非文本文件的只读预览
        var [pairDocx, setPairDocx] = React.useState('')  // 与当前 md 同名的 docx（存在才有值）
        var stripRef = React.useRef(null)
        var sessionIdRef = React.useRef(sessionId)
        sessionIdRef.current = sessionId
        var viewerRef = React.useRef(null)
        var [fitScale, setFitScale] = React.useState(0.42)   // Office 页面按面板宽度等比缩放
        var binaryRef = React.useRef(false)     // 当前打开的是图片等只读文件
        var paintTokenRef = React.useRef(0)     // 分块渲染的令牌：新的渲染会作废旧任务
        var paintingRef = React.useRef(false)   // 是否正在分块渲染
        var pendingSaveRef = React.useRef(false) // 渲染期间请求的保存
        var extPendingRef = React.useRef(null)  // 键入期间到达的外部更新

        /** 单个 effect 抛错不再拖垮整块（插槽错误边界会整块降级成空 div）。 */
        function guarded(label, fn) {
          return function () {
            try {
              return fn.apply(null, arguments)
            } catch (error) {
              console.warn('[research-studio] effect ' + label + ' failed:', error)
              return undefined
            }
          }
        }

        function flash(message) {
          setToast(message)
          if (toastTimer.current) window.clearTimeout(toastTimer.current)
          toastTimer.current = window.setTimeout(function () { setToast('') }, 2600)
        }

        function setDirtyBoth(v) { dirtyRef.current = v; setDirty(v) }

        /** 记下被改动的块，保存时只回读这些块（其余直接写原文）。 */
        function markDirtyBlock(target) {
          try {
            var el = target && target.nodeType === 3 ? target.parentNode : target
            while (el && el.getAttribute && el.getAttribute('data-blk') === null) el = el.parentNode
            if (el && el.getAttribute) {
              var index = el.getAttribute('data-blk')
              if (index !== null) {
                dirtyBlocksRef.current[String(index)] = true
                return true
              }
            }
          } catch { /* 落到下面的兜底 */ }

          // 兜底一：光标所在的块。打字时 input 事件的 target 常常是整个 .rs-doc 容器
          // （浏览器把可编辑根当事件源），而光标才是真正被改动的位置。
          try {
            var selection = typeof window !== 'undefined' ? window.getSelection() : null
            var node = selection && selection.anchorNode
            var fromSelection = node && (node.nodeType === 3 ? node.parentNode : node)
            while (fromSelection && fromSelection.getAttribute && fromSelection.getAttribute('data-blk') === null) {
              fromSelection = fromSelection.parentNode
            }
            if (fromSelection && fromSelection.getAttribute) {
              var selected = fromSelection.getAttribute('data-blk')
              if (selected !== null) {
                dirtyBlocksRef.current[String(selected)] = true
                return true
              }
            }
          } catch { /* 继续兜底 */ }

          // 兜底二：定位不到就整篇标记为脏 —— 宁可多读一遍 DOM，也不能把改动写丢。
          var root = artRef.current
          if (!root || !root.children) return false
          for (var i = 0; i < root.children.length; i++) {
            var child = root.children[i]
            var idx = child.getAttribute ? child.getAttribute('data-blk') : null
            if (idx !== null) dirtyBlocksRef.current[String(idx)] = true
          }
          return false
        }

        function reportSave(status, detail) {
          setSaveState({ status: status, at: new Date().toLocaleTimeString(), detail: detail || '' })
        }

        /** 从磁盘读一份权威内容（带哈希）。 */
        function readDisk() {
          return call('read', { sessionId: sessionId, path: toRel(openPath), maxBytes: LIMITS.editBytes })
            .then(function (value) {
              // 截断内容不是磁盘真身：返回 null，外部变更检测与冲突重试会跳过这一轮
              if (value.truncated) return null
              return { text: value.text, hash: value.hash, mtimeMs: value.mtimeMs }
            })
            .catch(function () { return null })
        }

        function reloadView(next) {
          srcRef.current = next
          tickRef.current += 1
          setTick(tickRef.current)
        }

        React.useEffect(guarded('style', function () { ensureStyle() }), [])
        // 原生 input 兜底：可编辑区的 input 事件有时以整个 .rs-doc 为 target，
        // 也可能只走原生通道（React 合成事件收不到）。这里在容器上挂一条捕获监听，
        // 与 React 的 onInput 走同一个处理函数 —— 两条路任一生效都不会丢改动。
        React.useEffect(guarded('studio-input', function () {
          var root = artRef.current
          if (!root || mode !== 'studio') return undefined
          function onNativeInput(event) {
            markDirtyBlock(event && event.target)
            setDirtyBoth(true)
            if (composingRef.current) return
            scheduleSave()
          }
          root.addEventListener('input', onNativeInput, true)
          return function () { root.removeEventListener('input', onNativeInput, true) }
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [mode, openPath])
        // KaTeX 是外部懒加载：到达后清缓存并重绘，公式从内置排版器升级成 KaTeX
        React.useEffect(guarded('katex-ready', function () {
          return katexReady(function () { setTick(function (t) { return t + 1 }) })
        }), [])

        React.useEffect(guarded('ping', function () {
          call('ping', undefined).then(function () { setReady(true) }).catch(function () { setReady(false) })
        }), [])

        function listDir(dir) {
          // 首选插件自己的 Host 路由；remote 只做兜底。
          return call('list', { sessionId: sessionId, cwd: cwd || undefined, path: toRel(dir) })
            .catch(function (routeError) {
              var files = ctx.remote && ctx.remote.workspaceFiles
              if (!files || typeof files.list !== 'function') throw routeError
              return files.list(sessionId, dir)
            })
        }

        /**
         * 刷新整棵可见的树：根 + 所有已展开目录。
         * 不能只 setChildren({})——那样已展开的目录会保留 expanded 标记却失去缓存，
         * 在树上表现为"展开着但下面空了"，点收起再展开才有内容。
         */
        function refreshTree() {
          var dirs = [rootAbs]
          Object.keys(expanded).forEach(function (dir) {
            if (expanded[dir] && dirs.indexOf(dir) < 0) dirs.push(dir)
          })
          setLoadingDir(function (m) {
            var n = Object.assign({}, m)
            dirs.forEach(function (dir) { n[dir] = true })
            return n
          })
          return Promise.all(dirs.map(function (dir) { return loadDir(dir) }))
        }

        function loadDir(dir) {
          setLoadingDir(function (m) { var n = Object.assign({}, m); n[dir] = true; return n })
          return listDir(dir)
            .then(function (listing) {
              var entries = (listing && listing.entries) || []
              // 与 DSH 原生文件树一致：目录 + 所有文件都列出，
              // 非 Markdown 的文件点击后交给 DSH 原生预览打开。
              var hidden = { '.git': 1, 'node_modules': 1, '.dsh': 1 }
              var filtered = entries.filter(function (e) {
                if (hidden[e.name]) return false
                return true
              })
              filtered.sort(function (a, b) {
                var ka = entryKind(a) === 'directory' ? 0 : 1
                var kb = entryKind(b) === 'directory' ? 0 : 1
                if (ka !== kb) return ka - kb
                return String(a.name).localeCompare(String(b.name), 'zh')
              })
              setReady(true)
              setChildren(function (m) { var n = Object.assign({}, m); n[dir] = filtered; return n })
              setLoadingDir(function (m) { var n = Object.assign({}, m); delete n[dir]; return n })
              setTreeError('')
            })
            .catch(function (error) {
              setLoadingDir(function (m) { var n = Object.assign({}, m); delete n[dir]; return n })
              setTreeError('读取目录失败：' + ((error && error.message) || error))
            })
        }

        /**
         * 目录树实时刷新：订阅 root 与所有已展开目录的变更流（workspaceFiles.changes
         * 同时支持文件与目录的直属条目），事件到达后去抖 300ms 只重读该目录。
         * 流不可用时退回「窗口重新聚焦时刷新一次」，不做定时轮询。
         */
        /** 当前打开的 md 旁边有没有同名 docx：决定是否显示「同步回 Word」。 */
        React.useEffect(guarded('pair-docx', function () {
          if (!openPath || !/\.md$/i.test(openPath)) { setPairDocx(''); return }
          var dir = openPath.replace(/[\\/][^\\/]+$/, '')
          var want = baseName(openPath).replace(/\.md$/i, '.docx')
          var cached = children[dir]
          if (cached) {
            var hit = cached.filter(function (entry) { return entry.name === want })
            setPairDocx(hit.length ? joinRel(dir, want) : '')
            return
          }
          listDir(dir)
            .then(function (listing) {
              var entries = (listing && listing.entries) || []
              var found = entries.some(function (entry) { return entry.name === want })
              setPairDocx(found ? joinRel(dir, want) : '')
            })
            .catch(function () { setPairDocx('') })
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [openPath])
        React.useEffect(guarded('tree-watch', function () {
          if (screen !== 'tree' || !visible || !sessionId) return
          var stopped = false
          var timer = 0
          var pendingDir = ''
          var controllers = []

          function schedule(dir) {
            if (stopped) return
            pendingDir = dir
            window.clearTimeout(timer)
            timer = window.setTimeout(function () {
              if (stopped || document.visibilityState === 'hidden') return
              loadDir(pendingDir || rootAbs)
            }, WATCH_DEBOUNCE)
          }

          var files = ctx.remote && ctx.remote.workspaceFiles
          var dirs = [rootAbs]
          Object.keys(expanded).forEach(function (key) {
            if (expanded[key] && dirs.indexOf(key) < 0) dirs.push(key)
          })

          if (files && typeof files.changes === 'function') {
            dirs.forEach(function (dir) {
              var controller = typeof AbortController === 'function' ? new AbortController() : null
              controllers.push(controller)
              try {
                var stream = files.changes(sessionId, dir, controller ? controller.signal : undefined)
                if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
                  ;(async function () {
                    try {
                      for await (var _frame of stream) {
                        if (stopped) break
                        schedule(dir)
                      }
                    } catch (error) {
                      /* 流断开：交给 focus 兜底 */
                    }
                  })()
                }
              } catch (error) {
                /* 单个目录订阅失败不影响其它目录 */
              }
            })
          }

          function onFocus() { schedule(rootAbs) }
          window.addEventListener('focus', onFocus)

          return function () {
            stopped = true
            window.clearTimeout(timer)
            window.removeEventListener('focus', onFocus)
            controllers.forEach(function (controller) {
              try { if (controller) controller.abort() } catch (error) { /* ignore */ }
            })
          }
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [screen, visible, sessionId, rootAbs, expanded])
        React.useEffect(guarded('loadRoot', function () {
          if (!sessionId) { setTreeError('没有会话上下文。'); return }
          loadDir(rootAbs)
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [sessionId])

        /**
         * 已展开但还没有子项缓存的目录，立即补一次加载。
         * 覆盖三种情况：刷新后缓存被清、切会话恢复时 expanded 先于数据到达、
         * 以及任何"展开着却是空"的中间态。loadingDir 挡住重复请求，加载完就停。
         */
        React.useEffect(guarded('fill-expanded', function () {
          if (screen !== 'tree' || !sessionId) return
          Object.keys(expanded).forEach(function (dir) {
            if (!expanded[dir]) return
            if (children[dir] || loadingDir[dir]) return
            loadDir(dir)
          })
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [screen, sessionId, expanded, children, loadingDir, rootAbs])

        // 切走再切回来：把上次打开的文件重新载入（走 openEntry，复用取正文/预览/标签的完整链路）
        var restoredRef = React.useRef(false)
        React.useEffect(guarded('restore-ui', function () {
          if (restoredRef.current) return
          restoredRef.current = true
          var ui = uiLoad(sessionId)
          if (!ui || !ui.openPath) return
          if (dirtyRef.current) return
          try {
            openEntry(ui.openPath)
          } catch (error) {
            console.warn('[research-studio] restore open file failed:', error)
          }
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [sessionId])

        // 界面状态写进按会话的 Map：页签卸载（切换对话）之后还能原样回来
        React.useEffect(guarded('persist-ui', function () {
          uiSave(sessionId, {
            screen: screen,
            expanded: Object.assign({}, expanded),
            mode: mode,
            tabs: tabs.slice(0, 20),
            openPath: openPath
          })
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [sessionId, screen, expanded, mode, tabs, openPath])

        function toggleDir(dir, open) {
          setExpanded(function (m) { var n = Object.assign({}, m); n[dir] = open; return n })
          if (open && !children[dir]) loadDir(dir)
        }

        /**
        /**
         * 点开一个条目：
         *  - Markdown / 文本 → 写作台（可编辑、可引用）
         *  - 图片 / PDF / HTML / 代码 → 面板内只读预览（浏览器原生能力）
         *  - 其它（docx、xlsx…）→ 交给 DSH 原生预览
         */
        function openEntry(abs) {
          var name = baseName(abs)
          var kind = kindOf(abs)
          if (kind === 'doc') { openFile(abs); return }
          if (kind !== 'unknown') { openViewer(abs, kind); return }

          var actions = tabInfo && tabInfo.actions
          if (actions && typeof actions.openResource === 'function') {
            try { actions.openResource(fileAddress(sessionId, toRel(abs))); return } catch (error) {
              flash('打开失败：' + ((error && error.message) || error))
              return
            }
          }
          setOpenPath(abs)
          setViewer({ kind: 'unknown', path: abs })
          setScreen('doc')
        }

        /** 只读预览：图片 <img>、PDF/HTML <iframe>、代码 <pre>，都经 /asset 取字节。 */
        function openViewer(abs, kind) {
          if (dirtyRef.current && openPath && abs !== openPath) void saveNow()
          binaryRef.current = true
          setDocError('')
          setSel(null)
          setNotice(null)
          setOpenPath(abs)
          setMode('preview')
          setTabs(function (list) { return list.indexOf(abs) >= 0 ? list : list.concat(abs) })
          setViewer({ kind: kind, path: abs, text: '', nonce: Date.now() })
          setScreen('doc')
          if (kind === 'office') {
            call('office', { sessionId: sessionId, cwd: cwd || undefined, path: toRel(abs) })
              .then(function (value) {
                setViewer(function (v) {
                  return v && v.path === abs
                    ? { kind: 'office', path: abs, html: value.html, viewer: value.viewer || '', nonce: v.nonce || 0 }
                    : v
                })
              })
              .catch(function (error) {
                setViewer(function (v) { return v && v.path === abs ? { kind: 'unknown', path: abs } : v })
                flash('转换失败：' + ((error && error.message) || error))
              })
          }
          if (kind === 'text' || kind === 'doc') {
            call('read', { sessionId: sessionId, cwd: cwd || undefined, path: toRel(abs), maxBytes: LIMITS.previewBytes })
              .then(function (value) {
                setViewer(function (v) {
                  return v && v.path === abs
                    ? { kind: 'text', path: abs, text: value.text, truncated: !!value.truncated, totalSize: value.size || 0 }
                    : v
                })
              })
              .catch(function (error) {
                setViewer(function (v) { return v && v.path === abs ? { kind: 'unknown', path: abs } : v })
                flash('读取失败：' + ((error && error.message) || error))
              })
          }
        }

/** 刷新当前文档：Markdown 重新读文本，其余按类型重新挂载预览。 */
/**
         * 把一个 .docx 转成 Markdown：Host 调随插件附带的 word_to_md.py，
         * 产物落在 .docx 同级的 <名>_md/ 下，成功后直接打开那份 md。
         */
        function convertCurrentDocx() {
          if (!openPath || !/\.docx$/i.test(openPath)) return
          var target = openPath
          flash('正在转换 ' + baseName(target) + '…')
          call('word2md', { sessionId: sessionId, cwd: cwd || undefined, path: toRel(target) })
            .then(function (value) {
              var abs = joinRel(cwd || '', value.markdownPath)
              flash('已生成 ' + value.markdownPath + '（' + Math.round(value.ms / 100) / 10 + ' 秒）')
              openFile(abs)
            })
            .catch(function (error) {
              flash('转换失败：' + ((error && error.message) || error))
            })
        }

        function reopenCurrent() {
          if (!openPath) return
          var k = kindOf(openPath)
          if (k === 'doc') { reloadOpenFile(); return }
          if (k === 'unknown') { openEntry(openPath); return }
          openViewer(openPath, k)
        }
        function openFile(abs) {
          if (dirtyRef.current && openPath && abs !== openPath) void saveNow()
          binaryRef.current = false
          setViewer(null)
          setDocError('')
          setOpenPath(abs)
          setMode('preview')
          setSel(null)
          setNotice(null)
          setTabs(function (list) { return list.indexOf(abs) >= 0 ? list : list.concat(abs) })
          call('read', { sessionId: sessionId, cwd: cwd || undefined, path: toRel(abs), maxBytes: LIMITS.editBytes })
            .then(function (value) {
              // 超大文件读不全：整篇编辑会丢内容，直接降级为只读文本预览
              if (value.truncated) { openViewer(abs, 'text'); return }
              baseRef.current = value.text
              knownHashRef.current = value.hash || null
              baseHashRef.current = value.hash || null
              extPendingRef.current = null
              reloadView(value.text)
              setDirtyBoth(false)
              setScreen('doc')
            })
            .catch(function (error) {
              setDocError('打开失败（' + toRel(abs) + '）：' + ((error && error.message) || error))
              setScreen('doc')
            })
        }

        function reloadOpenFile() {
          if (!openPath) return
          call('read', { sessionId: sessionId, cwd: cwd || undefined, path: toRel(openPath), maxBytes: LIMITS.editBytes })
            .then(function (value) {
              // 读不全就不要动编辑器：否则保存时会把截断内容写回磁盘
              if (value.truncated) { flash('文件过大，无法整篇重载，请用只读预览'); return }
              var changed = value.text !== baseRef.current
              baseRef.current = value.text
              knownHashRef.current = value.hash || null
              baseHashRef.current = value.hash || null
              reloadView(value.text)
              setDirtyBoth(false)
              reportSave('idle')
              flash(changed ? ('已从磁盘重读 ' + baseName(openPath)) : '已是最新版本')
            })
            .catch(function (error) { flash('读取失败：' + ((error && error.message) || error)) })
        }

        /**
         * 显示最新：文件一变（谁改的都算）就拉一次磁盘内容，按块打补丁。
         * 优先用原生变更流，不可用时退回轮询。
         */
        function applyExternal(text, hash) {
          if (text === baseRef.current) { knownHashRef.current = hash; return }
          var oldBlocks = blocksRef.current.slice()
          var newBlocks = parseBlocks(text)
          var root = artRef.current
          var scrollTop = bodyRef.current ? bodyRef.current.scrollTop : 0

          // 结构对不上（块数或类型变了）→ 整篇重绘，但保留滚动位置
          var aligned = root && oldBlocks.length === newBlocks.length
          if (aligned) {
            for (var k = 0; k < newBlocks.length; k++) {
              if (oldBlocks[k].type !== newBlocks[k].type) { aligned = false; break }
            }
          }

          baseRef.current = text
          srcRef.current = text
          knownHashRef.current = hash
          baseHashRef.current = hash
          setDirtyBoth(false)
          setNotice(null)
          reportSave('idle')

          if (!aligned) {
            reloadView(text)
            if (bodyRef.current) bodyRef.current.scrollTop = scrollTop
            return
          }

          // 只替换内容真正变化的块，其余 DOM 不动（光标、滚动、选中都不受影响）
          var caret = captureCaret(root)
          for (var i = 0; i < newBlocks.length; i++) {
            var el = root.children[i]
            if (!el) break
            var changed = oldBlocks[i].md !== newBlocks[i].md
            if (!changed) { newBlocks[i].renderedText = oldBlocks[i].renderedText; continue }
            var fresh = document.createElement('div')
            fresh.innerHTML = renderBlock(newBlocks[i], i, resolveSrc)
            var node = fresh.firstElementChild
            if (!node) continue
            el.replaceWith(node)
            newBlocks[i].renderedText = textOf(node)
          }
          blocksRef.current = newBlocks
          dirtyBlocksRef.current = {}
          restoreCaret(root, caret)
          if (bodyRef.current) bodyRef.current.scrollTop = scrollTop
          setTick(function (t) { return t })
          flash('已同步外部修改')
        }

        /** 记下光标位置（所在块 + 块内文本偏移），供重绘后恢复。 */
        function captureCaret(root) {
          try {
            var sel = window.getSelection()
            if (!root || !sel || !sel.anchorNode || !root.contains(sel.anchorNode)) return null
            var node = sel.anchorNode
            var el = node.nodeType === 1 ? node : node.parentNode
            while (el && el !== root && !el.getAttribute) el = el.parentNode
            if (!el || el === root) return null
            var index = Number(el.getAttribute('data-blk'))
            if (isNaN(index)) return null
            return { index: index, offset: sel.anchorOffset }
          } catch { return null }
        }

        function restoreCaret(root, caret) {
          if (!caret || !root) return
          try {
            var el = root.children[caret.index]
            if (!el) return
            var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null)
            var remaining = caret.offset
            var target = null
            var textNode
            while ((textNode = walker.nextNode())) {
              if (remaining <= textNode.length) { target = textNode; break }
              remaining -= textNode.length
            }
            var range = document.createRange()
            if (target) {
              range.setStart(target, Math.min(remaining, target.length))
            } else {
              range.selectNodeContents(el)
              range.collapse(false)
            }
            range.collapse(true)
            var sel = window.getSelection()
            sel.removeAllRanges()
            sel.addRange(range)
          } catch { /* 光标恢复失败不影响内容 */ }
        }

        function refreshFromDisk() {
          return readDisk().then(function (disk) {
            if (!disk) return
            if (disk.hash && disk.hash === knownHashRef.current) return   // 自己刚写的回声
            if (disk.text === baseRef.current) { knownHashRef.current = disk.hash; return }
            if (dirtyRef.current || composingRef.current) {
              // 正在输入：先别动界面，等这次保存落地再合
              extPendingRef.current = disk
              setNotice({ kind: 'pending' })
              return
            }
            applyExternal(disk.text, disk.hash)
          })
        }

        /**
         * 交互卡片桥：卡片里点「确定并修改 / 弃用」时，把一句指令写进输入框，
         * 用户按 Enter 发出后由 agent 落盘。卡片自身没有回传对话的通道，
         * 所以点击只负责"替用户把话打好"。
         */
        React.useEffect(guarded('bridge-sync', function () {
          bridge.ctx = ctx
          bridge.sessionId = sessionId || ''
          bridge.cwd = cwd || ''
          installRevisionBridge(ctx)
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [sessionId, cwd])

        React.useEffect(guarded('watch', function () {
          if (!openPath || !visible) return
          var stopped = false
          var timer = 0
          function schedule() {
            if (stopped) return
            window.clearTimeout(timer)
            timer = window.setTimeout(function () {
              if (stopped || document.visibilityState === 'hidden') return
              void refreshFromDisk()
            }, WATCH_DEBOUNCE)
          }
          var controller = typeof AbortController === 'function' ? new AbortController() : null
          var stream = null
          try {
            var files = ctx.remote && ctx.remote.workspaceFiles
            if (files && typeof files.changes === 'function') {
              stream = files.changes(sessionId, openPath, controller ? controller.signal : undefined)
            }
          } catch { stream = null }

          // 兜底轮询：只在变更流不可用或断开后才启用，
          // 否则每 2 秒白读一次整份文件，等于把订阅的省力抵消掉。
          var pollId = 0
          function startPoll() {
            if (!pollId && !stopped) pollId = window.setInterval(schedule, POLL_MS)
          }
          if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
            ;(async function () {
              try {
                for await (var _notice of stream) {
                  if (stopped) break
                  schedule()
                }
                startPoll()
              } catch { startPoll() }
            })()
          } else {
            startPoll()
          }
          return function () {
            stopped = true
            window.clearTimeout(timer)
            if (pollId) window.clearInterval(pollId)
            if (controller) controller.abort()
          }
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [openPath, visible])

        /** 活动标签始终滚进可视区——原生标签条就是这个行为，避免它藏在滚动区外。 */
        /** 量一次预览区宽度，算出 Office 页面的缩放比（A4 页宽约 1123px）。 */
        React.useEffect(guarded('fit-scale', function () {
          var el = viewerRef.current
          if (!el) return
          function measure() {
            var w = el.clientWidth || 0
            if (w > 0) setFitScale(Math.min(1, Math.max(0.26, w / 1123)))
          }
          measure()
          if (typeof ResizeObserver === 'function') {
            var ro = new ResizeObserver(measure)
            ro.observe(el)
            return function () { ro.disconnect() }
          }
          return undefined
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [viewer && viewer.path, viewer && viewer.kind])
        React.useEffect(guarded('tab-scroll', function () {
          var strip = stripRef.current
          if (!strip || typeof strip.querySelector !== 'function') return
          var active = strip.querySelector('[data-active-tab="1"]')
          if (active && typeof active.scrollIntoView === 'function') {
            active.scrollIntoView({ block: 'nearest', inline: 'nearest' })
          }
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [openPath, screen, tabs.length])

        // 滚动时更新大纲高亮：找「最后一个已经滚过顶端」的标题
        React.useEffect(guarded('outline-scroll', function () {
          if (!showOutline || screen !== 'doc') return undefined
          var root = artRef.current
          var scroller = bodyRef.current
          if (!root || !scroller) return undefined
          var raf = 0
          function update() {
            raf = 0
            var heads = headingIndexes(blocksRef.current)
            if (!heads.length) return
            var top = scroller.getBoundingClientRect().top
            var current = heads[0].index
            for (var i = 0; i < heads.length; i++) {
              var el = root.children && root.children[heads[i].index]
              if (!el) continue
              if (el.getBoundingClientRect().top - top <= 24) current = heads[i].index
              else break
            }
            setActiveHead(function (prev) { return prev === current ? prev : current })
          }
          function onScroll() {
            if (raf) return
            raf = typeof window.requestAnimationFrame === 'function'
              ? window.requestAnimationFrame(update)
              : (setTimeout(update, 60), 1)
          }
          scroller.addEventListener('scroll', onScroll, { passive: true })
          update()
          return function () {
            scroller.removeEventListener('scroll', onScroll)
            if (raf && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(raf)
          }
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [showOutline, screen, openPath, tick])

        React.useEffect(guarded('paint', function () {
          var root = artRef.current
          if (!root || screen !== 'doc') return
          var blocks = parseBlocks(srcRef.current)
          blocksRef.current = blocks
          var token = ++paintTokenRef.current
          root.innerHTML = ''
          setTocEntries([])
          // 小文档一次画完；大文档分块追加，避免首屏被几百毫秒的同步渲染卡死
          var chunk = blocks.length > PAINT_CHUNK * 2 ? PAINT_CHUNK : blocks.length
          paintingRef.current = blocks.length > chunk
          var drawn = 0
          function step() {
            if (paintTokenRef.current !== token) return
            var end = Math.min(drawn + chunk, blocks.length)
            var html = ''
            for (var k = drawn; k < end; k++) html += renderBlock(blocks[k], k, resolveSrc)
            root.insertAdjacentHTML('beforeend', html)
            // 记下每块渲染后的纯文本，供 collect() 判断「用户到底改没改」
            for (var r = drawn; r < end; r++) {
              var el = root.children[r]
              if (el && blocks[r]) blocks[r].renderedText = textOf(el)
            }
            drawn = end
            // 方案 A：每画完一块就更新一次大纲，按钮不必等整篇画完
            setTocEntries(scanHeadings())
            if (drawn < blocks.length) {
              if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(step)
              else window.setTimeout(step, 0)
              return
            }
            paintingRef.current = false
            if (pendingSaveRef.current) {
              pendingSaveRef.current = false
              void flushSave()
            }
          }
          step()
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [tick, screen])

        function resolveSrc(raw) {
          var s = String(raw || '')
          if (/^(https?:|data:|blob:)/i.test(s) || s.charAt(0) === '#') return s
          var abs = joinRel(dirRel(openPath), s.replace(/^\.\//, ''))
          return apiUrl('/research-studio/asset?sessionId=' + encodeURIComponent(sessionId || '')
            + '&cwd=' + encodeURIComponent(cwd || '')
            + '&path=' + encodeURIComponent(toRel(abs)))
        }

        function collect() {
          var root = artRef.current
          if (!root) return srcRef.current
          var blocks = blocksRef.current
          var dirtyMap = dirtyBlocksRef.current
          var out = []
          for (var i = 0; i < root.children.length; i++) {
            var el = root.children[i]
            var index = Number(el.getAttribute('data-blk'))
            var block = blocks[index]
            if (!block) continue
            // 只有被输入事件标记过的块才读 innerText；其余直接回写原文，
            // 省掉每次保存遍历全部段落（319 次 innerText 会强制重排）。
            if (!dirtyMap[String(index)] && block.renderedText !== undefined) {
              out.push(block.md)
              continue
            }
            var untouched = block.renderedText !== undefined && textOf(el) === block.renderedText
            out.push(untouched ? block.md : serializeBlock(el, block))
          }
          return out.join('\n\n') + '\n'
        }

        /**
         * 写入队列：同一时刻只有一个在途请求；期间的新改动合并成"写最新内容"。
         * 版本用内容哈希判定，写失败若是 409 说明外部抢先了，自动以新哈希重试一次
         * （用户刚敲的字最有价值）。
         */
        function flushSave() {
          if (binaryRef.current) return Promise.resolve(true)
          // 分块渲染尚未完成时 DOM 是残缺的，此时 collect() 会丢内容：先挂起
          if (paintingRef.current) { pendingSaveRef.current = true; return Promise.resolve(false) }
          if (savingRef.current) { queuedRef.current = true; return Promise.resolve(false) }
          var next = collect()
          if (next === baseRef.current) { setDirtyBoth(false); reportSave('saved'); return Promise.resolve(true) }
          // 用户没动过内容、只是空白被规范化（换行/空行）→ 不写盘，避免"点一下就把整篇重排"。
          var flat = function (s) { return String(s).replace(/[\u200B\u200C\u200D\uFEFF]/g, '').replace(/\s+/g, '') }
          if (!dirtyRef.current && flat(next) === flat(baseRef.current)) {
            reportSave('saved')
            return Promise.resolve(true)
          }
          // 安全闸 0：超过整篇编辑上限就不发请求，避免被 Host 拒掉后状态不一致
          var byteLength = 0
          try { byteLength = new TextEncoder().encode(next).length } catch { byteLength = next.length * 3 }
          if (byteLength > LIMITS.editBytes) {
            reportSave('failed', '文件超过 ' + Math.round(LIMITS.editBytes / 1024 / 1024) + ' MB，未写入磁盘（可用 RS_MAX_EDIT_MB 调大上限），内容仍在编辑器里')
            return Promise.resolve(false)
          }
          // 安全闸 1：重写后少了 <img>，说明序列化吞掉了图片，拒绝写入。
          var beforeCount = (String(baseRef.current).match(/<img/gi) || []).length
          var afterCount = (String(next).match(/<img/gi) || []).length
          if (afterCount < beforeCount) {
            reportSave('failed', '会丢失 ' + (beforeCount - afterCount) + ' 个图片标签')
            return Promise.resolve(false)
          }
          // 安全闸 2：把有内容的文档写成空白，一定是序列化出了问题（DOM 结构被破坏、
          // 分块没渲染完等）。宁可报错也不覆盖磁盘 —— 用户敲的字比"保存成功"重要。
          var hasBodyBefore = String(baseRef.current).replace(/\s+/g, '').length > 0
          var hasBodyAfter = String(next).replace(/\s+/g, '').length > 0
          if (hasBodyBefore && !hasBodyAfter) {
            reportSave('failed', '编辑区内容为空，已阻止覆盖磁盘（原文仍在文件里，可点刷新重新载入）')
            return Promise.resolve(false)
          }
          savingRef.current = true
          reportSave('saving')
          function attempt(baseHash, retriesLeft) {
            return call('write', {
              sessionId: sessionId,
              cwd: cwd || undefined,
              path: toRel(openPath),
              content: next,
              baseHash: baseHash
            }).then(function (value) {
              baseRef.current = next
              srcRef.current = next
              baseHashRef.current = value && value.hash ? value.hash : null
              knownHashRef.current = baseHashRef.current
                  setDirtyBoth(false)
              dirtyBlocksRef.current = {}
              reportSave('saved')
              return true
            }, function (error) {
              if (error && error.code === 'conflict' && retriesLeft > 0) {
                // 外部抢先写了一次：以磁盘最新哈希为基，把用户的内容再写一次。
                return readDisk().then(function (disk) {
                  if (disk) { knownHashRef.current = disk.hash; baseHashRef.current = disk.hash }
                  return attempt(disk ? disk.hash : null, retriesLeft - 1)
                })
              }
              throw error
            })
          }
          return attempt(baseHashRef.current, 1)
            .catch(function (error) {
              reportSave('failed', (error && error.message) || String(error))
              return false
            })
            .then(function (result) {
              savingRef.current = false
              if (queuedRef.current) {
                queuedRef.current = false
                return flushSave().then(function () { return result })
              }
              return result
            })
        }

        function saveNow() {
          if (saveTimer.current) { window.clearTimeout(saveTimer.current); saveTimer.current = 0 }
          return flushSave()
        }

        function scheduleSave() {
          if (saveTimer.current) window.clearTimeout(saveTimer.current)
          saveTimer.current = window.setTimeout(function () {
            saveTimer.current = 0
            void flushSave()
          }, SAVE_DELAY)
        }

        /** 划选后在选区上方浮出「引用文本」小条（预览与写作 Studio 都可用）。 */
        function onArticleMouseUp() {
          var root = artRef.current
          if (!root) return
          var selection = window.getSelection()
          if (!selection || selection.isCollapsed) { setSel(null); return }
          var text = String(selection.toString() || '').trim()
          if (!text) { setSel(null); return }
          var anchor = selection.anchorNode
          if (anchor && !root.contains(anchor.nodeType === 1 ? anchor : anchor.parentNode)) { setSel(null); return }
          var rect = selection.getRangeAt(0).getBoundingClientRect()
          var barWidth = 78
          var barHeight = 28
          var gap = 6
          var left = rect.left + rect.width / 2 - barWidth / 2
          left = Math.max(8, Math.min(window.innerWidth - barWidth - 12, left))
          // 优先浮在选区上方；上面放不下就放到下面，避免压住正文
          var top = rect.top - barHeight - gap
          if (top < 8) top = Math.min(window.innerHeight - barHeight - 8, rect.bottom + gap)
          setSel({ text: text, left: left, top: top })
        }

        /** 选区 → 引用 chip 的 label（显示）与 ref（发给模型）。 */
        function selectionPayload(text) {
          var lines = linesOf(baseRef.current || '', text)
          // 跨块或重复内容拿不到精确行号：用选区首个句子在全文里找一次位置
          if (!lines) {
            var firstLine = String(text).split('\n').map(function (s) { return s.trim() })
              .filter(function (s) { return s && !/^#/.test(s) })[0] || ''
            var probe = firstLine.slice(0, 24)
            if (probe.length >= 6) {
              var sourceLines = String(baseRef.current || '').split('\n')
              for (var i = 0; i < sourceLines.length; i++) {
                if (sourceLines[i].indexOf(probe) >= 0) { lines = { start: i + 1, end: i + 1 }; break }
              }
            }
          }
          var head = toRel(openPath)
          if (lines) head += lines.end > lines.start ? ':' + lines.start + '-' + lines.end : ':' + lines.start
          return {
            text: text,                                        // 原生引用要的就是选中原文
            label: head,                                       // 提示用：第三章.md:5
            ref: '```' + head + '\n' + text + '\n```'          // 老宿主兜底用
          }
        }

        function quoteToChat() {
          if (!sel) return
          var payload = selectionPayload(sel.text)
          var result = insertQuoteToComposer(ctx, sessionId, payload)
          setSel(null)
          if (result.ok) flash(result.mode === 'quote' ? ('已引用 ' + payload.label) : ('已插入（' + result.mode + '）' + payload.label))
          else flash('引用失败：' + (result.reason || '未知原因'))
        }

        /** 选中 = 写作 Studio（可编辑）；不选中 = 预览（只读）。 */
        function toggleStudio() {
          if (binaryRef.current) { flash('这是只读预览，不支持编辑'); return }
          if (mode === 'studio') {
            if (dirtyRef.current) void flushSave()
            setMode('preview')
          } else {
            setMode('studio')
          }
          setSel(null)
        }

        function backToTree() {
          if (dirtyRef.current) void saveNow()
          setScreen('tree')
          setSel(null)
          try { loadDir(rootAbs) } catch { /* 目录读取失败不影响返回 */ }
        }

        /** 关闭一个文档标签；关的是当前文档就切到相邻标签，没有了就回文件树。 */
        function closeTab(path) {
          var rest = tabs.filter(function (p) { return p !== path })
          setTabs(rest)
          if (path !== openPath) return
          if (rest.length) { openFile(rest[rest.length - 1]); return }
          setOpenPath('')
          setScreen('tree')
        }

        var toastNode = toast ? h('div', { className: 'rs-toast' }, toast) : null

        // 两个视图共用的标签行：最左「文件」（不可关），其后是已打开的文档；trailing 放视图专属按钮
        function renderTabs(trailing) {
          // 外层 rs-bar 负责分隔线；标签条自己滚动，工具条在滚动区之外，
          // 两者永不重叠（之前用 sticky 叠层会互相盖住）。
          return h('div', { className: 'rs-bar' },
            h('div', { className: 'rs-tabs', role: 'tablist', 'aria-label': '文档', ref: stripRef },
              h('span', {
                className: 'rs-tab rs-tab-fixed',
                role: 'tab',
                'aria-selected': screen === 'tree' ? 'true' : 'false',
  
                onClick: backToTree
              }, '文件'),
              tabs.map(function (path) {
                return h('span', {
                  key: path,
                  className: 'rs-tab',
                  role: 'tab',
                  'data-active-tab': path === openPath && screen === 'doc' ? '1' : '0',
                  'aria-selected': path === openPath && screen === 'doc' ? 'true' : 'false',
  
                  onClick: function () { if (path === openPath && screen === 'doc') return; var k = kindOf(path); if (k === 'doc' || k === 'unknown') openEntry(path); else openViewer(path, k) }
                },
                  h('span', { className: 'rs-tab-name' }, baseName(path)),
                  h('button', {
                    className: 'rs-tab-x',
  
                    onClick: function (event) { event.stopPropagation(); closeTab(path) }
                  }, '×')
                )
              })
            ),
            trailing || null
          )
        }
        // 与 DSH 消息引用（message-quotes）同款的划选胶囊
        var selbar = sel
          ? h('button', {
              className: 'rs-selbar',
              style: { left: sel.left, top: sel.top },
              onClick: quoteToChat
            }, '引用文本')
          : null

        // ── 文件树（DSH 原生树组件，自己画只作兜底） ──
        if (screen === 'tree') {
          var rows = []
          ;(function walk(dir, depth) {
            var list = children[dir]
            if (!list) return
            list.forEach(function (entry) {
              var childAbs = joinRel(dir, entry.name)
              var isDir = entryKind(entry) === 'directory'
              var isOpen = !!expanded[childAbs]
              rows.push(h('div', {
                key: childAbs,
                className: 'rs-row',
                style: { paddingLeft: 6 + depth * 13 + 'px' },
                'data-active': childAbs === openPath ? '1' : '0',
                'data-dim': !isDir && !hasExt(entry.name) ? '1' : '0',
                onClick: function () { if (isDir) toggleDir(childAbs, !isOpen); else openEntry(childAbs) },
              },
                h('span', { className: 'rs-caret' }, isDir ? (isOpen ? '▾' : '▸') : ''),
                h('span', { className: 'rs-k' }, isDir ? '▣' : '¶'),
                h('span', { className: 'rs-n' }, entry.name),
                h('button', {
                  className: 'rs-at',
                  type: 'button',
                  'aria-label': '引用到对话',
                  onClick: function (event) {
                    event.stopPropagation()
                    if (referenceInChat(ctx, sessionId, toRel(childAbs), isDir)) flash('已插入引用 ' + entry.name)
                    else flash('插入引用失败')
                  }
                }, '@')
              ))
              if (isDir && isOpen) {
                if (children[childAbs]) {
                  walk(childAbs, depth + 1)
                } else {
                  // 展开着却没有子项缓存：给一句明确的状态，别让它看起来是空目录
                  rows.push(h('div', {
                    key: childAbs + ':placeholder',
                    className: 'rs-row rs-row-ph',
                    style: { paddingLeft: 6 + (depth + 1) * 13 + 'px' }
                  },
                    h('span', { className: 'rs-caret' }, ''),
                    h('span', { className: 'rs-n' }, loadingDir[childAbs] ? '加载中…' : '这一层还没读到内容，点右上角刷新重试')
                  ))
                }
              }
            })
          })(rootAbs, 0)

          var nativeTree = null
          // 原生树的行由 DSH 组件绘制，我们无法在行内加 @ 按钮（accessory 局部槽在部分宿版本上不生效）。
          // 这里始终用自己画的行：类型徽标 + 悬停 @，行为可预期。
          if (typeof props.renderFactorySlot === 'function') {
            try {
              var flat = []
              Object.keys(children).forEach(function (dir) {
                (children[dir] || []).forEach(function (entry) {
                  flat.push({
                    path: joinRel(dir, entry.name),
                    name: entry.name,
                    meta: { kind: entryKind(entry) === 'directory' ? 'directory' : 'file' }
                  })
                })
              })
              if (flat.length) {
                nativeTree = props.renderFactorySlot('sidebar.files.tree', {
                  root: rootAbs,
                  entries: flat,
                  expanded: Object.keys(expanded).filter(function (key) { return expanded[key] }),
                  current: openPath || undefined,
                  onToggle: function (entry, isOpen) { toggleDir(entry.path, !!isOpen) },
                  onOpen: function (entry) {
                    if (entry.meta && entry.meta.kind === 'directory') {
                      toggleDir(entry.path, !expanded[entry.path])
                      return
                    }
                    openEntry(entry.path)
                  }
                }, { fallback: null, slots: { accessory: RowAccessory } })
              }
            } catch (factoryError) {
              console.warn('[research-studio] native tree failed, using own list:', factoryError)
              nativeTree = null
            }
          }

          return safeRender(function () {
            return h('div', { className: 'rs-root' },
              renderTabs(h('span', { className: 'rs-tools' },
                refreshButton('刷新文件列表', function () { void refreshTree() })
              )),
              !ready ? h('div', { className: 'rs-warn' }, '保存通道未就绪：可浏览和引用，但改不了文件。') : null,
              treeError ? h('div', { className: 'rs-warn' }, treeError) : null,
              h('div', { className: 'rs-body' },
                (function () {
                  var ownList = h('div', { className: 'rs-tree' },
                    rows.length
                      ? rows
                      : h('div', { className: 'rs-empty' },
                          loadingDir[rootAbs] ? '正在读取工作区…' : '这个目录是空的。',
                          h('div', null, h('code', null, rootAbs || '(未知)'))
                        )
                  )
                  if (!nativeTree) return ownList
                  var wrapped = h('div', { className: 'rs-tree rs-native' }, nativeTree)
                  return ChildBoundary ? h(ChildBoundary, { fallback: ownList }, wrapped) : wrapped
                })()
              ),
              toastNode
            )
          })
        }

        // ── 文档视图 ──
        var saveHint = saveState.status === 'saving' ? '保存中…'
          : saveState.status === 'failed' ? ('保存失败：' + (saveState.detail || '请重试'))
          : dirty ? '未保存'
          : saveState.status === 'saved' ? ('已保存 ' + saveState.at)
          : ''

        // 外部更新撞上正在输入时，只提示，不动界面。
        var banner = null
        if (notice && notice.kind === 'pending') {
          banner = h('div', { className: 'rs-banner' },
            h('span', null, h('b', null, '磁盘上有新版本'), '，正在等你写完这次改动'),
            h('span', { className: 'rs-spacer' }),
            h('button', {
              className: 'rs-act',
              onClick: function () {
                void flushSave().then(function () { setNotice(null); return refreshFromDisk() })
              }
            }, '保存并同步')
          )
        }

        var body
        if (viewer) {
          body = renderViewer()
        } else if (docError) {
          body = h('div', { className: 'rs-empty' }, docError)
        } else {
          body = h('div', { className: 'rs-body', ref: bodyRef, onScroll: function () { if (sel) setSel(null) } },
            h('div', {
              ref: artRef,
              className: 'rs-doc' + (mode === 'studio' ? ' rs-editable' : ''),
              contentEditable: mode === 'studio',
              suppressContentEditableWarning: true,
              spellCheck: false,
              onInput: mode === 'studio' ? function (event) {
                markDirtyBlock(event && event.target)
                setDirtyBoth(true)
                // 输入法组字期间不落盘，避免把半截拼音写进文件
                if (composingRef.current) return
                scheduleSave()
              } : undefined,
              onCompositionStart: mode === 'studio' ? function () { composingRef.current = true } : undefined,
              onCompositionEnd: mode === 'studio' ? function () {
                composingRef.current = false
                setDirtyBoth(true)
                scheduleSave()
              } : undefined,
              onBlur: mode === 'studio' ? function () {
                composingRef.current = false
                if (dirtyRef.current) void flushSave()
              } : undefined,
              onKeyDown: mode === 'studio' ? function (event) {
                if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
                  event.preventDefault()
                  void saveNow()
                }
              } : undefined,
              onMouseUp: onArticleMouseUp,
              onMouseDown: function () { setSel(null) }
            })
          )
        }

        /** 只读预览体：图片用 <img>，PDF/HTML 用 <iframe>，代码用 <pre>。 */
        function renderViewer() {
          var path = viewer.path
          var url = apiUrl('/research-studio/asset?sessionId=' + encodeURIComponent(sessionId || '')
            + '&cwd=' + encodeURIComponent(cwd || '')
            + '&path=' + encodeURIComponent(toRel(path)))
          if (viewer.kind === 'image') {
            return h('div', { className: 'rs-viewer rs-viewer-img' },
              h('img', { className: 'rs-view-img', src: url, alt: baseName(path) }))
          }
          if (viewer.kind === 'pdf') {
            // #zoom=page-width 让浏览器内嵌阅读器按宽度自适应，避免整页被横向裁掉
            return h('div', { className: 'rs-viewer', ref: viewerRef },
              h('iframe', {
                key: 'pdf-' + (viewer.nonce || 0),
                className: 'rs-view-frame',
                src: url + '#zoom=page-width&view=FitH',
                title: baseName(path)
              }))
          }
          if (viewer.kind === 'html') {
            return h('div', { className: 'rs-viewer', ref: viewerRef },
              h('iframe', {
                key: 'html-' + (viewer.nonce || 0),
                className: 'rs-view-frame',
                src: url,
                title: baseName(path),
                sandbox: 'allow-scripts allow-popups allow-downloads allow-modals'
              }))
          }
          if (viewer.kind === 'office') {
            // officecli 可用：整页渲染放进沙箱 iframe，并按面板宽度等比缩放（页面固定 A4 宽，不缩就会被裁）
            if (viewer.viewer) {
              var scale = fitScale || 0.42
              return h('div', { className: 'rs-viewer', ref: viewerRef },
                h('iframe', {
                  key: 'office-' + (viewer.nonce || 0),
                  className: 'rs-view-frame rs-view-scaled',
                  src: viewer.viewer,
                  title: baseName(path),
                  sandbox: 'allow-scripts',
                  style: {
                    width: (100 / scale) + '%',
                    height: (100 / scale) + '%',
                    transform: 'scale(' + scale + ')',
                    transformOrigin: 'top left'
                  }
                }))
            }
            // 兜底：Host 自己解包出来的简化 HTML
            return h('div', { className: 'rs-body' },
              h('div', { className: 'rs-doc rs-office', dangerouslySetInnerHTML: { __html: viewer.html || '' } }))
          }
          if (viewer.kind === 'text') {
            var mb = function (n) { return (n / 1024 / 1024).toFixed(1) + ' MB' }
            return h('div', { className: 'rs-viewer rs-viewer-text' },
              viewer.truncated
                ? h('div', { className: 'rs-view-note' },
                    '文件 ' + mb(viewer.totalSize || 0)
                    + '，只读预览前 ' + mb(LIMITS.previewBytes) + '（其余未加载，可用 RS_MAX_PREVIEW_MB 调大）')
                : null,
              h('pre', { className: 'rs-view-text' }, viewer.text || '正在读取…'))
          }
          return h('div', { className: 'rs-empty' },
            '暂不支持在面板内预览：' + baseName(path),
            h('div', null, h('code', null, toRel(path))))
        }
        return safeRender(function () {
          // 图标按钮：与 DSH 顶栏一致的 ghost 风格——无边框、悬停才有浅底
          function iconButton(key, path, title, active, onClick, spin, tip) {
            return h('button', {
              key: key,
              className: 'rs-icon' + (spin ? ' rs-icon-spin' : ''),
              type: 'button',
              'data-tip': tip || title,
              'aria-pressed': active ? 'true' : 'false',
              'aria-label': title,
              onClick: onClick
            }, h('svg', {
              width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
              stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round'
            }, h('path', { d: path })))
          }

          var studioIcon = iconButton(
            'studio',
            mode === 'studio'
              ? 'M11.5 2.5 13.5 4.5 6 12H4v-2z M9.5 4.5 11.5 6.5'   // 铅笔：可编辑
              : 'M2 13.5 5.2 12.7 13 5a1.4 1.4 0 0 0-2-2L3.2 10.8z', // 未激活同形
            mode === 'studio' ? '写作 Studio：已开启，点一下回到预览' : '开启写作 Studio（可直接编辑）',
            mode === 'studio',
            toggleStudio,
            false,
            '编辑'
          )
          var saveIcon = iconButton(
            'save',
            saveState.status === 'failed'
              ? 'M8 3v6 M8 11.5h.01 M2.5 8a5.5 5.5 0 1 0 11 0 5.5 5.5 0 1 0-11 0'
              : 'M3 8.5 6.2 11.7 13 4.9',
            // 无障碍名要描述「动作」，不能随状态改口（读屏用户听到"已保存"不知道是什么按钮）。
            // 状态放在 data-tip 与状态行里。
            '保存到磁盘',
            false,
            function () { void saveNow() },
            false,
            dirty ? '有未保存的改动，点一下写入磁盘' : '已保存 · 点一下重新写入'
          )
          var reloadIcon = refreshButton('刷新', reopenCurrent)
          // 同名 docx 存在时，才给「同步回 Word」——避免点了没东西可同步
          var syncIcon = pairDocx
            ? h('button', {
                className: 'rs-icon rs-sync-word',
                type: 'button',
                'data-tip': '同步回同名 Word 文档',
                'aria-label': '同步回 Word',
                onClick: function () {
                  // 先落盘：同步的是磁盘上的 md，未保存的改动必须先生效
                  var target = openPath
                  var send = function () {
                    referenceInChat(ctx, sessionId, toRel(target), false)
                    var prompt = buildSyncPrompt(target, cwd)
                    if (appendAndSend(ctx, sessionId, prompt)) flash('已保存并发送同步请求')
                    else if (insertDraftText(ctx, sessionId, prompt)) flash('已保存，指令已写入输入框（未能自动发送）')
                    else flash('写入输入框失败')
                  }
                  Promise.resolve()
                    .then(function () { return saveNow() })
                    .then(send)
                    .catch(function (error) {
                      flash('保存失败，未发送同步请求：' + ((error && error.message) || error))
                    })
                }
              }, h('svg', {
                width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
                stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round'
              },
                h('path', { d: 'M13.5 7.5a5.5 5.5 0 0 1-9.4 3.9' }),
                h('path', { d: 'M2.5 8.5a5.5 5.5 0 0 1 9.4-3.9' }),
                h('path', { d: 'M11.9 1.6v3.1h-3.1M4.1 14.4v-3.1h3.1' })
              ))
            : null
          var canConvert = !!viewer && /\.docx$/i.test(openPath || '')
          var convertIcon = canConvert
            ? h('button', {
                className: 'rs-icon rs-convert',
                type: 'button',
                'data-tip': '转为 Markdown（保留公式与表格）',
                'aria-label': '转为 Markdown',
                onClick: convertCurrentDocx
              }, h('svg', {
                width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
                stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round'
              },
                h('path', { d: 'M3 2.5h6l3 3V13a.5.5 0 0 1-.5.5h-8A.5.5 0 0 1 3 13V3a.5.5 0 0 1 .5-.5z' }),
                h('path', { d: 'M6 8.5h4M8 6.5v4' })
              ))
            : null
          // 只有 Markdown/文本进写作台；图片、PDF、Office 都是只读预览
          var editable = !viewer && kindOf(openPath) === 'doc' && !binaryRef.current
          // 大纲：照 DSH 原生 MdToc 的做法——顶栏一个按钮，点开才是浮层面板。
          // 标题少于 3 个就不出按钮；面板点外面或按 Esc 关闭。
          var outlineEntries = editable ? tocEntries : []
          var outlineIcon = editable && outlineEntries.length >= 3
            ? h('span', { className: 'rs-toc-bar', ref: tocBarRef },
                showOutline
                  ? h('div', { className: 'rs-toc-panel', role: 'menu', 'data-rs-toc-panel': '1' },
                      outlineEntries.map(function (head, index) {
                        return h('button', {
                          key: head.index + ':' + head.text,
                          type: 'button',
                          role: 'menuitem',
                          className: 'rs-toc-item' + (head.text === activeHead ? ' rs-toc-item-active' : ''),
                          'data-level': Math.min(Math.max(head.level, 1), 6),
                          title: head.text,
                          onClick: function () { jumpToHeading(headingElementAt(head.index)); setShowOutline(false) }
                        },
                          h('span', { className: 'rs-toc-level' }, String(head.level)),
                          h('span', { className: 'rs-toc-text' }, head.text)
                        )
                      })
                    )
                  : null,
                iconButton(
                  'outline',
                  'M3 4h10 M3 8h10 M3 12h6',
                  '大纲',
                  showOutline,
                  function () { setShowOutline(function (prev) { return !prev }) },
                  false,
                  '大纲'
                )
              )
            : null
          return h('div', { className: 'rs-root' },
            // 第一行：标签 + 右侧按钮。只有打开 Markdown 时才给「写作 Studio / 保存」，
          // 预览图片/PDF/Office 时与文件列表一致，只留刷新。
          renderTabs(editable
            ? h('span', { className: 'rs-tools' }, outlineIcon, syncIcon, studioIcon, saveIcon, reloadIcon)
            : h('span', { className: 'rs-tools' }, syncIcon, convertIcon, reloadIcon)),
            // 第二行：可编辑文档才显示保存状态
            editable ? h('div', { className: 'rs-status-row' }, saveHint || '\u00a0') : null,
            banner,
            !ready ? h('div', { className: 'rs-warn' }, '只读模式：保存通道未就绪。') : null,
            saveState.status === 'failed'
              ? h('div', { className: 'rs-warn' }, '保存失败：' + (saveState.detail || '请重试'))
              : null,
            body,
            selbar,
            toastNode
          )
        })
      }
    }

// 70-settings.js —— 由 scripts/build-client.mjs 拼进 lib/client.js
//
// 与入口共享同一工厂闭包：可以直接读写闭包里的 var / function，不要写成 ES module。
    // ─────────────────────── 设置页（限额 / 外部进程）───────────────────────

    var RS_SECTION_ID = 'research-studio'
    /** 与 Host 侧 resolveMb 的内置默认保持一致：字段留空时按这里的值展示。 */
    var RS_LIMIT_DEFAULTS = { editMb: 12, previewMb: 12, bodyMb: 20, readMb: 24, officeMb: 48 }
    var RS_LIMIT_FIELDS = [
      { key: 'editMb', label: '整篇编辑上限', hint: '整篇保存与同步的字节上限，默认 12 MB', max: 4096 },
      { key: 'previewMb', label: '只读预览上限', hint: '打开大文件预览时的截断阈值，默认 12 MB', max: 4096 },
      { key: 'bodyMb', label: '保存请求体上限', hint: '单次写入请求体上限，默认 20 MB', max: 4096 },
      { key: 'readMb', label: '单次读取上限', hint: '读取正文与静态资源的天花板，默认 24 MB', max: 8192 },
      { key: 'officeMb', label: 'Office 文件上限', hint: 'docx/xlsx/pptx 预览与转 Markdown，默认 48 MB', max: 8192 }
    ]
    var RS_PATH_FIELDS = [
      { key: 'pythonPath', label: 'Python 可执行文件', hint: '留空 = 环境变量 RS_PYTHON → python' },
      { key: 'officecliBin', label: 'officecli', hint: '留空 = 环境变量 OFFICECLI_BIN → officecli' },
      { key: 'word2mdDir', label: 'word2md 目录', hint: '留空 = 插件自带 lib/word2md' }
    ]

    /** 订阅 ConfigFormController 的快照；老 React 没有 useSyncExternalStore 时退化成 useState。 */
    function useFormSnapshot(form) {
      var sync = React && React.useSyncExternalStore
      if (typeof sync === 'function' && form && typeof form.subscribe === 'function') {
        return sync(function (cb) { return form.subscribe(cb) }, function () { return form.getSnapshot() })
      }
      var pair = React.useState(form && typeof form.getSnapshot === 'function' ? form.getSnapshot() : null)
      var snap = pair[0]
      var setSnap = pair[1]
      React.useEffect(function () {
        if (!form || typeof form.subscribe !== 'function') return undefined
        return form.subscribe(function () { setSnap(form.getSnapshot()) })
      }, [])
      return snap
    }

    function ResearchStudioSettings(props) {
      var form = (props && props.form) || (props && props.hooks && props.hooks.form)
      var snap = useFormSnapshot(form)
      var value = (snap && snap.value) || {}
      var limits = value.limits || {}
      var procs = value.processes || {}
      var writable = !!(snap && snap.writable)
      var pair = React.useState({})
      var draft = pair[0]
      var setDraft = pair[1]
      var noteP = React.useState('')
      var note = noteP[0]
      var setNote = noteP[1]
      var failedP = React.useState(false)
      var failed = failedP[0]
      var setFailed = failedP[1]

      function say(text, isError) { setNote(text); setFailed(!!isError) }

      /** 输入框里看到的永远是"当前生效值"：已配置用配置，没配置显示内置默认。 */
      function limitValue(key) {
        if (draft[key] !== undefined) return draft[key]
        var configured = limits[key]
        if (configured == null || configured === '') return String(RS_LIMIT_DEFAULTS[key])
        return String(configured)
      }
      function pathValue(key) {
        if (draft[key] !== undefined) return draft[key]
        var configured = procs[key]
        return configured == null ? '' : String(configured)
      }
      function edit(key, next) {
        var copy = Object.assign({}, draft)
        copy[key] = next
        setDraft(copy)
        if (note) say('', false)
      }

      function apply(ops) {
        if (!form || typeof form.mutate !== 'function') return Promise.resolve(false)
        return Promise.resolve(form.mutate(ops, snap && snap.revision)).then(function (accepted) {
          if (accepted) { setDraft({}); say('已保存，立即生效', false) }
          else say('保存被拒绝，已回读 Host 当前值', true)
          return !!accepted
        }, function (error) {
          say('保存失败：' + ((error && error.message) || error), true)
          return false
        })
      }

      function submit() {
        var ops = []
        RS_LIMIT_FIELDS.forEach(function (spec) {
          var shown = limitValue(spec.key)
          if (shown === '') return
          var num = Number(shown)
          if (!Number.isFinite(num) || num < 1) { say(spec.label + ' 必须是 ≥ 1 的数字', true); return }
          if (num > spec.max) { say(spec.label + ' 不能超过 ' + spec.max + ' MB', true); return }
          ops.push({ op: 'set', path: ['limits', spec.key], value: num })
        })
        if (failed && !ops.length) return
        RS_PATH_FIELDS.forEach(function (spec) {
          if (draft[spec.key] === undefined) return
          ops.push({ op: 'set', path: ['processes', spec.key], value: String(draft[spec.key]) })
        })
        if (!ops.length) { say('没有需要保存的改动', false); return }
        void apply(ops)
      }

      /** 恢复默认：把数值字段 unset 掉，回落到「环境变量 → 内置默认」这条链。 */
      function resetDefaults() {
        var ops = RS_LIMIT_FIELDS.map(function (spec) {
          return { op: 'unset', path: ['limits', spec.key] }
        }).concat(RS_PATH_FIELDS.map(function (spec) {
          return { op: 'unset', path: ['processes', spec.key] }
        }))
        apply(ops).then(function (accepted) {
          if (accepted) { setDraft({}); say('已恢复默认值', false) }
        })
      }

      var disabled = !writable

      return h('div', { className: 'rs-set' },
        h('div', { className: 'rs-set-head' },
          h('h2', { className: 'rs-set-title' }, 'Research Studio'),
          h('p', { className: 'rs-set-sub' }, '控制写作台的文件体积上限与外部进程。数值框里显示的是当前生效值；恢复默认后回落到环境变量与内置默认。')
        ),
        h('div', { className: 'rs-set-group' },
          h('div', { className: 'rs-set-group-title' }, '文件体积上限'),
          RS_LIMIT_FIELDS.map(function (spec) {
            return h('div', { key: spec.key, className: 'rs-set-row' },
              h('div', { className: 'rs-set-text' },
                h('label', { className: 'rs-set-label', htmlFor: 'rs-set-' + spec.key }, spec.label),
                h('div', { className: 'rs-set-hint' }, spec.hint)
              ),
              h('div', { className: 'rs-set-control' },
                h('input', {
                  id: 'rs-set-' + spec.key,
                  className: 'rs-set-input rs-set-input-num',
                  type: 'number',
                  min: 1,
                  max: spec.max,
                  step: 1,
                  disabled: disabled,
                  value: limitValue(spec.key),
                  onChange: function (e) { edit(spec.key, e.target.value) }
                }),
                h('span', { className: 'rs-set-unit' }, 'MB')
              )
            )
          })
        ),
        h('div', { className: 'rs-set-group' },
          h('div', { className: 'rs-set-group-title' }, '改稿卡片'),
          h('div', { className: 'rs-set-hint', style: { marginBottom: '10px' } },
            '对话里由工具 rs_revision_card 渲染；这里是同一套组件与样式，用来核对三种观感与多方案标签页。'),
          h('div', { className: 'rs-set-card-demo' },
            ['whale', 'paper', 'terminal'].map(function (style) {
              return h('div', { key: style, className: 'rs-set-card-item' },
                h('div', { className: 'rs-set-card-tag' }, style),
                h(RevisionCardPreview, {
                  payload: {
                    file: '第三章.md',
                    line: 11,
                    style: style,
                    variants: [{ id: '', label: '', after: '受载含瓦斯煤岩钻孔过程中，孔周煤体的破坏并非瞬时完成：钻头切削先在孔壁形成应力集中带，随后瓦斯压力梯度驱动裂隙扩展。' }]
                  }
                })
              )
            }),
            h('div', { className: 'rs-set-card-item rs-set-card-item-wide' },
              h('div', { className: 'rs-set-card-tag' }, '多方案 · variants'),
              h(RevisionCardPreview, {
                payload: {
                  file: '第三章.md',
                  line: 11,
                  style: 'whale',
                  variants: [
                    { id: 'A', label: '保守润色', after: '受载含瓦斯煤岩钻孔过程中，孔周煤体的破坏并非瞬时完成：钻头切削先在孔壁形成应力集中带，随后瓦斯压力梯度驱动裂隙扩展。' },
                    { id: 'B', label: '结构重排（推荐）', after: '孔周煤体的破坏是分阶段完成的。钻头切削首先在孔壁形成应力集中带，裂隙在瓦斯压力梯度下扩展。' }
                  ]
                }
              })
            )
          )
        ),
        h('div', { className: 'rs-set-group' },
          h('div', { className: 'rs-set-group-title' }, '外部进程'),
          RS_PATH_FIELDS.map(function (spec) {
            return h('div', { key: spec.key, className: 'rs-set-row' },
              h('div', { className: 'rs-set-text' },
                h('label', { className: 'rs-set-label', htmlFor: 'rs-set-' + spec.key }, spec.label),
                h('div', { className: 'rs-set-hint' }, spec.hint)
              ),
              h('div', { className: 'rs-set-control' },
                h('input', {
                  id: 'rs-set-' + spec.key,
                  className: 'rs-set-input rs-set-input-path',
                  type: 'text',
                  spellCheck: false,
                  disabled: disabled,
                  placeholder: '默认',
                  value: pathValue(spec.key),
                  onChange: function (e) { edit(spec.key, e.target.value) }
                })
              )
            )
          })
        ),
        h('div', { className: 'rs-set-foot' },
          h('button', { type: 'button', className: 'rs-set-btn rs-set-btn-primary', disabled: disabled, onClick: submit }, '保存'),
          h('button', { type: 'button', className: 'rs-set-btn rs-set-btn-ghost', disabled: disabled, onClick: resetDefaults }, '恢复默认'),
          note ? h('span', { className: 'rs-set-note' + (failed ? ' rs-set-note-error' : '') }, note) : null
        )
      )
    }

    /**
     * 注册「设置 → Research Studio」页。
     * 只有在 Host 已经开始服务本插件的配置命名空间时才挂，避免无 Config 的部署出现空页。
     */
    function installSettingsSection(ctx) {
      if (!ctx || !ctx.slots) return
      var forms = ctx.configForms
      if (!forms || typeof forms.get !== 'function' || typeof forms.whileServed !== 'function') {
        console.warn('[research-studio] configForms unavailable; settings page not registered')
        return
      }
      var ns = bridge.entryId || TAB_ID
      ctx.effect(function () {
        return forms.whileServed([ns], function () {
          var register = function () {
            var form = forms.get(ns)
            return ctx.slots.register({
              name: 'settings.section',
              id: RS_SECTION_ID,
              order: 40,
              label: function () { return 'Research Studio' }
            }, function () { return h(ResearchStudioSettings, { form: form }) })
          }
          return ctx.slots.inject('settings.section', register)
        })
      }, 'dsh-research-studio: settings section')
    }

// 80-card.js —— 由 scripts/build-client.mjs 拼进 lib/client.js
//
// 与入口共享同一工厂闭包：可以直接读写闭包里的 var / function，不要写成 ES module。
    // ───────────────── 改稿卡片：tool.call.toolview 渲染器 ─────────────────

    /**
     * 模型调用 `rs_revision_card` 时，Host 把 {file,line,after|variants,style} 投影成
     * 结果的 meta；这里按预置模板把它画成卡片。模型侧只发参数，不写 HTML。
     *
     * 多方案：一次调用带 `variants: [{ id, label?, after }]`，卡片顶上出标签页，
     * 用户逐个看、逐个就地改，点确认时发回「采用方案 X + 我改过的那一段」。
     */
    var RS_CARD_TOOL = 'rs_revision_card'
    /** 预置卡片风格（对齐 visualize 的 style preset 思路：只换 CSS，不换结构）。 */
    var RS_CARD_STYLES = ['whale', 'paper', 'terminal']
    function cardClassName(style) {
      var id = String(style || '')
      return RS_CARD_STYLES.indexOf(id) >= 0 && id !== 'whale' ? 'rs-card rs-card--' + id : 'rs-card'
    }

    /** 统一成 { file, line, style, variants: [{ id, label, after }] }，单方案也是一条。 */
    function normalizeCard(payload) {
      if (!payload || !payload.file) return null
      var variants = []
      if (Array.isArray(payload.variants)) {
        payload.variants.forEach(function (item, index) {
          if (!item) return
          var id = String(item.id || String.fromCharCode(65 + index))
          variants.push({ id: id, label: String(item.label || ''), after: String(item.after == null ? '' : item.after) })
        })
      }
      if (!variants.length) {
        variants.push({ id: String(payload.variant || ''), label: '', after: String(payload.after == null ? '' : payload.after) })
      }
      return {
        file: String(payload.file),
        line: Number(payload.line) || 0,
        style: String(payload.style || ''),
        variants: variants
      }
    }

    function cardPayload(block) {
      try {
        if (block && block.meta && typeof block.meta === 'object' && block.meta.kind === 'rs-revision') return normalizeCard(block.meta)
        var raw = block && (block.argsRaw || (block.call && block.call.argsRaw))
        if (typeof raw === 'string' && raw.trim()) {
          return normalizeCard(JSON.parse(raw))
        }
      } catch { /* 参数还没到齐 → 下面给占位 */ }
      return null
    }

    /** 卡片正文允许用户就地改：发送时以编辑后的文本为准（临时草稿，不落盘）。 */
    function cardMessage(label, text, variantId) {
      var body = String(text == null ? '' : text).replace(/\s+$/, '')
      var which = variantId ? '方案 ' + variantId : '上面的修改'
      var head = '采用' + which + '（' + label + '）执行'
      if (!body) return head + '。若相邻段落需要同步调整，一并改；改完给出改动内容对比。'
      return head + '，以我在卡片里改过的这段为准：\n\n---\n' + body + '\n---\n\n若相邻段落需要同步调整，一并改；改完给出改动内容对比。'
    }

    function RevisionCardView(props) {
      var ctx = props && props.ctx
      var block = props && props.block
      var isPreview = !!(props && props.preview)
      var payload = cardPayload(block)
      var sessionId = (props && props.sessionId) || bridge.sessionId || ''
      var statePair = React.useState('idle')
      var state = statePair[0]
      var setState = statePair[1]
      var activePair = React.useState(0)
      var active = activePair[0]
      var setActive = activePair[1]
      var bodyRef = React.useRef(null)
      /** 每个方案各自的草稿：切标签不丢改动。 */
      var draftsRef = React.useRef({})
      var seededRef = React.useRef('')

      var variants = payload ? payload.variants : []
      var current = variants[active] || variants[0] || null
      var seededKey = payload ? (payload.file + ':' + payload.line + '#' + (current ? current.id : '') + '#' + (current ? current.after : '')) : ''

      /** 把当前正文写回草稿表（切换标签 / 发送前调用）。 */
      function stash() {
        if (!current) return
        var el = bodyRef.current
        var text = el ? String(el.innerText || el.textContent || '') : ''
        draftsRef.current[current.id] = text
      }

      function textOf(variant) {
        if (!variant) return ''
        var draft = draftsRef.current[variant.id]
        return draft === undefined ? variant.after : draft
      }

      // 切换方案 / 首次渲染：把该方案的文本灌进可编辑区
      React.useEffect(function () {
        if (!payload || !current) return
        if (seededRef.current === seededKey) return
        seededRef.current = seededKey
        if (bodyRef.current) bodyRef.current.textContent = textOf(current)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [seededKey])

      if (!payload) {
        return h('div', { className: 'rs-card rs-card-wait' }, '修改内容 · 正在生成…')
      }
      var label = payload.file + ':' + payload.line

      function send(text) {
        if (isPreview) return
        var ok = false
        try { ok = appendAndSend(ctx || bridge.ctx, sessionId, text) } catch (error) { console.warn('[research-studio] card send failed:', error) }
        setState(ok ? 'sent' : 'failed')
      }

      function switchTo(index) {
        stash()
        setActive(index)
        setState('idle')
      }

      function restoreCurrent() {
        if (!current) return
        delete draftsRef.current[current.id]
        if (bodyRef.current) bodyRef.current.textContent = current.after
      }

      var tabs = variants.length > 1
        ? h('div', { className: 'rs-card-tabs', role: 'tablist' },
            variants.map(function (variant, index) {
              return h('button', {
                key: variant.id || index,
                type: 'button',
                role: 'tab',
                'aria-selected': index === active ? 'true' : 'false',
                className: 'rs-card-tab' + (index === active ? ' rs-card-tab-active' : ''),
                onClick: function () { switchTo(index) }
              }, variant.label || ('方案 ' + (variant.id || String.fromCharCode(65 + index))))
            })
          )
        : null

      var footer = null
      if (state === 'sent') {
        footer = h('span', { className: 'rs-card-note' }, '已把「采用」发回对话…')
      } else if (state === 'failed') {
        footer = h('span', { className: 'rs-card-note rs-card-note-bad' }, '没能自动发送，请在对话里说「采用」')
      } else {
        footer = h('span', { className: 'rs-card-actions' },
          h('button', {
            type: 'button',
            className: 'rs-card-btn rs-card-primary',
            onClick: function () {
              var el = bodyRef.current
              var edited = el ? String(el.innerText || el.textContent || '') : ''
              send(cardMessage(label, edited.trim() ? edited : (current ? current.after : ''), variants.length > 1 ? (current.id || '') : ''))
            }
          }, '确定并修改'),
          h('button', {
            type: 'button',
            className: 'rs-card-btn',
            onClick: function () { send('弃用这次修改，保持原文。') }
          }, '弃用'),
          h('button', {
            type: 'button',
            className: 'rs-card-btn rs-card-ghost',
            onClick: restoreCurrent
          }, '还原'),
          h('span', { className: 'rs-card-note' }, '正文可直接改 · 未落盘')
        )
      }

      return h('div', { className: cardClassName(payload.style) },
        h('div', { className: 'rs-card-head' },
          h('b', null, '修改内容'),
          h('span', { className: 'rs-card-src' }, label + (current && current.label ? ' · ' + current.label : ''))
        ),
        tabs,
        h('div', {
          className: 'rs-card-body rs-card-editable',
          ref: bodyRef,
          contentEditable: true,
          suppressContentEditableWarning: true,
          spellCheck: false,
          onBlur: stash,
          title: '可以直接在这里改，改完点「确定并修改」'
        }),
        h('div', { className: 'rs-card-foot' }, footer)
      )
    }

    /** 设置页/文档用的静态预览：直接喂 payload，不经过工具调用。 */
    function RevisionCardPreview(props) {
      var payload = normalizeCard(props && props.payload)
      if (!payload) return h('div', { className: 'rs-card rs-card-wait' }, '预览数据缺失')
      return h(RevisionCardView, {
        preview: true,
        sessionId: '',
        block: {
          kind: 'rs-revision-preview',
          meta: {
            kind: 'rs-revision',
            file: payload.file,
            line: payload.line,
            style: payload.style,
            variants: payload.variants
          }
        }
      })
    }

    /** 注册工具视图：与 Host 的 `rs_revision_card` 同名，宿主按 wire name 派发。 */
    function installCardToolView(ctx) {
      if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function') return
      ctx.effect(function () {
        return ctx.slots.inject('tool.call.toolview', function () {
          return ctx.slots.register({ name: 'tool.call.toolview', key: RS_CARD_TOOL }, function (props) {
            return h(RevisionCardView, Object.assign({ ctx: ctx }, props))
          })
        })
      }, 'dsh-research-studio: card view')
    }


    // ─────────────────────────────── 注册 ───────────────────────────────

    function icon(props) {
      var size = (props && props.size) || 16
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round'
      },
        h('path', { d: 'M3 2.5h6l4 4v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z' }),
        h('path', { d: 'M9 2.5v4h4' }),
        h('path', { d: 'M5.5 10.5h5' })
      )
    }

    function apply(ctx) {
      if (!ctx.sidebarRightTabs || !ctx.slots) {
        console.warn('[research-studio] sidebar services unavailable')
        return
      }

      ctx.effect(function () {
        var handle
        try {
          handle = ctx.sidebarRightTabs.register({
            id: TAB_ID,
            kind: TAB_KIND,
            // 切换对话时不要卸载页签内容：卸载会丢掉组件内状态（打开的文件、展开的目录）
            keepMounted: true,
            title: function () { return 'Research Studio' },
            guide: [{
              id: 'studio',
              order: 15,
              title: function () { return 'Research Studio' },
              description: function () { return '写作台：文件树 + Markdown 预览/编辑，选中段落可直接引用到对话' },
              icon: icon
            }]
          })
        } catch (error) {
          throw error
        }
        return handle
      }, 'dsh-research-studio: tab type')

      installRevisionBridge(ctx)
      installCardToolView(ctx)
      // 设置 → Research Studio：限额与外部进程（Config 的 volatile 字段）
      installSettingsSection(ctx)
      // KaTeX 外部懒加载：不阻塞页签注册，加载完成后由页签自己重绘
      ctx.effect(function () {
        loadKatex()
        return function () {}
      }, 'dsh-research-studio: katex')
      // 启动时对齐 Host 的上限配置（RS_MAX_*_MB），失败沿用默认值，不影响使用
      ctx.effect(function () {
        void syncLimits()
        return function () {}
      }, 'dsh-research-studio: limits')
  var Body = makeStudio(ctx)
      ctx.effect(function () {
        try {
          return ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, Body)
        } catch (directError) {
          console.warn('[research-studio] direct body registration failed, retrying through inject:', directError)
          return ctx.slots.inject('sidebar.right.pane.tab', function () {
            return ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, Body)
          })
        }
      }, 'dsh-research-studio: tab body')
    }

    exports.apply = apply
    exports.inject = ['slots', 'sidebarRightTabs', 'remote', 'remote.workspaceFiles', 'sessions', 'configForms']
    exports.__test = {
      parseBlocks: parseBlocks,
      renderBlock: renderBlock,
      serializeBlock: serializeBlock,
      inline: inline,
      linesOf: linesOf,
      renderMath: renderMath,
      renderTex: renderTex,
      insertQuoteToComposer: insertQuoteToComposer, foldOffset: foldOffset, kindOf: kindOf, mentionFor: mentionFor, referenceInChat: referenceInChat, insertDraftText: insertDraftText, buildConvertPrompt: buildConvertPrompt, buildSyncPrompt: buildSyncPrompt, TOOLS: TOOLS, relTo: relTo,
      // 卡片桥的来源/载荷校验（smoke 直接单测这两条防线）
      bridgeSourceOk: bridgeSourceOk,
      bridgeActions: BRIDGE_ACTIONS,
      bridgeLabel: BRIDGE_LABEL,
      bridgeStats: function () { return { accepted: bridge.accepted, rejected: bridge.rejected, installed: bridge.installed } },
      // 按会话的界面状态（切走再切回来要恢复）
      uiLoad: uiLoad,
      uiSave: uiSave,
      uiSize: function () { return UI_STORE.size },
      // 设置页（限额 / 外部进程）
      SettingsPage: ResearchStudioSettings,
      installSettingsSection: installSettingsSection,
      cardClassName: cardClassName,
      // KaTeX 懒加载（smoke 用它验证「未加载走兜底、加载后走 KaTeX」）
      loadKatex: loadKatex,
      katexState: katexState,
      hasKatex: function () { return !!katex },
      setKatex: function (lib) { katex = lib; try { mathCache.clear() } catch (e) { /* 无缓存 */ } },
      vendorUrl: vendorUrl
    }
    return module.exports
  }
})
