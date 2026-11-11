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
