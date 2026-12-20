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
    // @include 10-katex.js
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
    // 分块渲染：一帧最多插入多少块。
    // 插入本身几乎不花钱（HTML 解析 ~0.3ms），真正贵的是新 DOM 的首次样式+布局
    // ——实测 361 块约 88ms，而且每插一块（chunk）就要把已积累的内容重新排一遍。
    // 所以「块数在预算内就一次插完」，超过才分块，避免把总开销放大成好几倍。
    var PAINT_CHUNK = 400
    var TEXT_EXTS = ['.json', '.jsonl', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.scss', '.csv', '.tsv', '.log', '.py', '.sh', '.ps1', '.yml', '.yaml', '.xml', '.ini', '.toml', '.rs', '.go', '.java', '.c', '.h', '.cpp']

    /** DSH 原生树工厂的稳定 options（模块级，避免每次渲染重建整棵树）。 */

    // @include 20-styles.js
    // @include 30-markdown.js
    // @include 40-data.js
    // @include 50-bridge.js
    // @include 60-studio.js
    // @include 70-settings.js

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

      // 设置 → Research Studio：限额与外部进程（Config 的 volatile 字段）
      installSettingsSection(ctx)
      // KaTeX 不再在插件加载时无条件拉取（那是 630 KB 的库 + 字体，白屏期就要解析一遍）。
      // 现在由写作台在「这份文档确实含公式」时按需加载，见 60-studio.js 的 paint。
      // 加载完成后由 katexReady 回调触发一次重绘。
      ctx.effect(function () {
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
      lineAttrs: lineAttrs,
      blockIndexAtLine: blockIndexAtLine,
      parseLineSpec: parseLineSpec,
      serializeBlock: serializeBlock,
      serializeInline: serializeInline,
      serializeTable: serializeTable,
      inline: inline,
      linesOf: linesOf,
      renderMath: renderMath,
      renderTex: renderTex,
      insertQuoteToComposer: insertQuoteToComposer, foldOffset: foldOffset, kindOf: kindOf, mentionFor: mentionFor, referenceInChat: referenceInChat, insertDraftText: insertDraftText, buildConvertPrompt: buildConvertPrompt, buildSyncPrompt: buildSyncPrompt, TOOLS: TOOLS, relTo: relTo,
      // 按会话的界面状态（切走再切回来要恢复）
      uiLoad: uiLoad,
      uiSave: uiSave,
      uiSize: function () { return UI_STORE.size },
      // 设置页（限额 / 外部进程）
      SettingsPage: ResearchStudioSettings,
      installSettingsSection: installSettingsSection,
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
