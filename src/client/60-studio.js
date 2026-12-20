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
        // 左侧行号栏：默认开（agent 说「第 3 行」时要能一眼找到），开关按会话记住
        var [showLines, setShowLines] = React.useState(!(restoredUi && restoredUi.lines === false))
        var [jumpText, setJumpText] = React.useState('')

        var artRef = React.useRef(null)
        var gutterRef = React.useRef(null)
        var showLinesRef = React.useRef(showLines)
        showLinesRef.current = showLines
        // 大纲：从标题块现算，不额外存一份（与正文永远同步）
        var outlinePair = React.useState(false)
        var showOutline = outlinePair[0]
        var setShowOutline = outlinePair[1]
        // 大纲条目：paint 每画完一块刷新一次（与原生 MdToc 的 MutationObserver 同效）
        var tocPair = React.useState([])
        var tocEntries = tocPair[0]
        var setTocEntries = tocPair[1]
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
        var collectLossyRef = React.useRef([])  // 本次收集里「改了但写不回去」的块行号
        var writeTickRef = React.useRef(0)      // 每次写盘自增：用来丢弃写盘之前发出的读结果
        var lastWriteMtimeRef = React.useRef(0) // 上一次成功写盘的 mtime：比它旧的读结果一律作废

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
            openPath: openPath,
            lines: showLines
          })
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [sessionId, screen, expanded, mode, tabs, openPath, showLines])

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
          // 有未保存的改动先落盘：直接读磁盘会把还没写下去的编辑量丢掉，
          // 用户看到的就是「刚改完点刷新，又变回上一版」。
          var flushed = dirtyRef.current ? flushSave() : Promise.resolve(true)
          flushed
            .then(function () {
              return call('read', { sessionId: sessionId, cwd: cwd || undefined, path: toRel(openPath), maxBytes: LIMITS.editBytes })
            })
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
            newBlocks[i].renderedText = renderedTextOf(node)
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
          var issuedAt = writeTickRef.current
          return readDisk().then(function (disk) {
            if (!disk) return
            // 读请求可能早于上一次写盘完成（事件去抖 300ms，写盘可能正好落在中间）：
            // 那份内容比编辑器新写进去的旧，当成"外部修改"回灌就会把用户刚保存的稿子刷回上一版。
            if (writeTickRef.current !== issuedAt) return
            if (lastWriteMtimeRef.current && disk.mtimeMs && Number(disk.mtimeMs) < lastWriteMtimeRef.current) return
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
          // 只有正文里真有公式才去拉 KaTeX（约 630 KB 的库 + 字体）。
          // 原来在插件 apply 里无条件加载：纯文字稿件也要在白屏期付这份解析成本，
          // 首屏与后面的每次重绘都被拖慢。现在按需加载，加载完成再重绘一次。
          if (!katexState.loaded && !katexState.loading && hasMathMarkers(srcRef.current)) loadKatex()
          var token = ++paintTokenRef.current
          root.innerHTML = ''
          setTocEntries([])
          // 小文档一次画完；大文档分块追加，避免首屏被几百毫秒的同步渲染卡死
          // 预算内一次插完（只付一次布局）；超过预算才按 PAINT_CHUNK 分帧追加
          var chunk = blocks.length > PAINT_CHUNK ? PAINT_CHUNK : blocks.length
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
              if (el && blocks[r]) blocks[r].renderedText = renderedTextOf(el)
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
            // 分块渲染期间行号栏不重量（DOM 还残缺），画完这一下强制补齐
            paintGutter(true)
            if (pendingSaveRef.current) {
              pendingSaveRef.current = false
              void flushSave()
            }
          }
          step()
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [tick, screen])

        /**
         * 行号缩排量（块顶 → 块首行文字的纵向偏移）。
         *
         * 标题字号更大、公式与代码块另有上内距，所以不能一律贴块顶；但这个偏移只由
         * 「元素类型 + class」决定。之前每块都 getComputedStyle 一次，一页几百块就是
         * 几百次样式解析——拖动侧边栏、打字重排时肉眼可见地掉帧。按签名缓存后只剩首次成本。
         */
        var gutterLeadCache = new Map()
        function gutterLead(el) {
          var key = el.tagName + '|' + (el.className || '')
          var hit = gutterLeadCache.get(key)
          if (hit !== undefined) return hit
          var lead = 2
          try {
            var style = window.getComputedStyle(el)
            var lineHeight = parseFloat(style.lineHeight)
            var fontSize = parseFloat(style.fontSize)
            var padTop = parseFloat(style.paddingTop) || 0
            var boxHeight = isFinite(lineHeight) && lineHeight > 0
              ? lineHeight
              : (isFinite(fontSize) && fontSize > 0 ? fontSize * 1.75 : 20)
            lead = Math.round(padTop + Math.max(0, (boxHeight - 15) / 2))
          } catch (error) { /* 拿不到计算样式就按 2px 兜底 */ }
          if (gutterLeadCache.size > 64) gutterLeadCache.clear()
          gutterLeadCache.set(key, lead)
          return lead
        }

        /**
         * 上一次画行号时的「形状签名」。
         *
         * 行号位置只在形状变化时才会变：宽度变了会重新折行，块数或正文总高变了说明有块
         * 增删或长高。签名没变就整段跳过——打字触发的每次 ResizeObserver 回调不再全量重量。
         * 关掉行号时签名清空，重新打开必定重画一次。
         *
         * 必须是 ref：写成普通 var 时它在组件体里每次渲染都会重新归零，于是「关掉行号」
         * 那一次渲染进来 signature 已是空串，清空分支的 gutterSig !== '' 永远不成立，
         * 数字就留在屏幕上（还压在缩回 22px 的正文上）。
         */
        var gutterSig = React.useRef('')
        function gutterSignature(root) {
          return root.clientWidth + 'x' + root.clientHeight + '#' + root.children.length
        }

        /**
         * 左侧行号栏：把每个块在**磁盘原文**里的起始行号钉在它第一行的左边。
         *
         * 不塞进 .rs-doc 里——那是 contentEditable，任何额外子节点都会被当成正文，
         * 回车、撤销、序列化都会碰到它。这里让行号浮在 .rs-body 的同一坐标系里。
         *
         * **横向位置写死在 CSS（left:0）**，不再用 getBoundingClientRect 去跟正文左缘：
         * 拖动侧边栏时正文会重新居中/折行，量出来的 left 永远是上一帧的，数字会跑到文字上面。
         * 竖向（块的 top）只能量——段落折行、公式与表格块各有内距，纯 CSS 推不出来。
         */
        function paintGutter(force) {
          var rail = gutterRef.current
          var root = artRef.current
          if (!rail) return
          if (!root || !showLinesRef.current) {
            // 关掉时无条件清空：不依赖「上次有没有画过」的判断，任何残留都收掉
            gutterSig.current = ''
            if (rail.firstChild) rail.textContent = ''
            return
          }
          var sig = gutterSignature(root)
          if (!force && sig === gutterSig.current) return
          gutterSig.current = sig
          var rootTop = root.getBoundingClientRect().top
          var count = root.children.length
          // 先读完所有位置（一次布局），最后只写一次 innerHTML
          var html = ''
          for (var i = 0; i < count; i++) {
            var el = root.children[i]
            var mark = el.getAttribute ? el.getAttribute('data-line') : null
            if (!mark) continue
            var end = el.getAttribute('data-line-end') || mark
            var top = Math.round(el.getBoundingClientRect().top - rootTop + gutterLead(el))
            html += '<span class="rs-g" data-blk="' + (el.getAttribute('data-blk') || '') + '"'
              + ' data-tip="第 ' + mark + (Number(end) > Number(mark) ? '–' + end : '') + ' 行"'
              + ' style="top:' + top + 'px">' + mark + '</span>'
          }
          rail.innerHTML = html
        }

        React.useEffect(guarded('gutter', function () {
          if (screen !== 'doc' || !showLines) { paintGutter(); return undefined }
          var root = artRef.current
          if (!root) return undefined
          // 分块渲染、面板改宽、正文改动都会改变块的位置。
          // ResizeObserver 的回调本来就在布局之后跑，直接量（不再等下一帧）：
          // 拖侧边栏时正文每帧都在折行，慢一帧数字就贴在错的段落上。
          function measure() {
            if (paintingRef.current) return   // 分块渲染中间态：等画完那一次
            paintGutter()
          }
          paintGutter(true)
          // 字体晚到会改变行高：缓存的缩排量与会话签名一起作废，重画一次
          var fonts = typeof document !== 'undefined' ? document.fonts : null
          if (fonts && fonts.ready && typeof fonts.ready.then === 'function') {
            fonts.ready.then(function () {
              gutterLeadCache.clear()
              paintGutter(true)
            }).catch(function () { /* 字体接口不可用就算了 */ })
          }
          if (typeof ResizeObserver !== 'function') return undefined
          var ro = new ResizeObserver(measure)
          ro.observe(root)
          return function () { ro.disconnect() }
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }), [screen, showLines, mode, tick, viewer && viewer.path])

        /**
         * 跳到源码第 N 行：滚过去并闪一下。
         * agent 常以「文件.md:行」指位置，这个入口就是给人对行号用的。
         */
        function jumpToLine(spec) {
          var parsed = parseLineSpec(spec)
          if (!parsed) { flash('行号写法：3 或 3-5（也认 第三章.md:3）'); return false }
          var blocks = blocksRef.current || []
          var index = blockIndexAtLine(blocks, parsed.start)
          var root = artRef.current
          var target = index >= 0 && root && root.children ? root.children[index] : null
          var lastBlock = blocks.length ? blocks[blocks.length - 1] : null
          var total = lastBlock ? (Number(lastBlock.endLine) || Number(lastBlock.line) || 0) : 0
          if (!target || !target.scrollIntoView || (total && parsed.start > total)) {
            flash('这个文件没有第 ' + parsed.start + ' 行（全文 ' + (total || 0) + ' 行）')
            return false
          }
          target.scrollIntoView({ block: 'center', behavior: 'smooth' })
          target.setAttribute('data-line-hit', '1')
          window.setTimeout(function () {
            try { target.removeAttribute('data-line-hit') } catch (error) { /* 元素可能已重绘 */ }
          }, 1300)
          flash('已定位到第 ' + parsed.start + ' 行' + (parsed.end > parsed.start ? '–' + parsed.end : ''))
          return true
        }

        function resolveSrc(raw) {
          var s = String(raw || '')
          if (/^(https?:|data:|blob:)/i.test(s) || s.charAt(0) === '#') return s
          var abs = joinRel(dirRel(openPath), s.replace(/^\.\//, ''))
          return apiUrl('/research-studio/asset?sessionId=' + encodeURIComponent(sessionId || '')
            + '&cwd=' + encodeURIComponent(cwd || '')
            + '&path=' + encodeURIComponent(toRel(abs)))
        }

        // 只能原样回写、没有可靠 DOM→Markdown 反序列化的块类型（编辑态已禁止就地输入）
        var RAW_ONLY_BLOCK = { math: 1, html: 1, hr: 1 }

        function collect() {
          collectLossyRef.current = []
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
            // 只有被输入事件标记过的块才读 DOM；其余直接回写原文，
            // 省掉每次保存遍历全部段落（319 次 innerText 会强制重排）。
            if (!dirtyMap[String(index)] && block.renderedText !== undefined) {
              out.push(block.md)
              continue
            }
            var untouched = block.renderedText !== undefined && renderedTextOf(el) === block.renderedText
            if (untouched) { out.push(block.md); continue }
            // 这些块 DOM 变了也写不回 Markdown：记下来，保存时如实报错，
            // 绝不出现「状态行说已保存、刷新后变回旧内容」。
            if (RAW_ONLY_BLOCK[block.type] && block.renderedText !== undefined) {
              collectLossyRef.current.push(Number(block.line) || 0)
            }
            out.push(serializeBlock(el, block))
          }
          // 保留文件原本的换行风格：CRLF 的稿子不能被每次保存悄悄改成 LF
          var eol = /\r\n/.test(String(baseRef.current)) ? '\r\n' : '\n'
          return out.join(eol + eol) + eol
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
          // 改了但写不回 Markdown 的块（公式/HTML）：宁可报失败，也不报"已保存"骗人。
          if (collectLossyRef.current.length) {
            var lossyLines = collectLossyRef.current.filter(function (n) { return n > 0 })
            reportSave('failed', (lossyLines.length ? '第 ' + lossyLines.slice(0, 3).join('、') + ' 行的' : '正文里的')
              + '公式/HTML 块不能就地编辑，这次改动没有写入（可按 Ctrl+Z 撤销）')
            return Promise.resolve(false)
          }
          if (next === baseRef.current) {
            setDirtyBoth(false)
            dirtyBlocksRef.current = {}
            reportSave('saved')
            return Promise.resolve(true)
          }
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
            // 先自增：这之后读到的磁盘内容可能还是写盘前的旧版本
            writeTickRef.current += 1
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
              if (value && value.mtimeMs) lastWriteMtimeRef.current = Number(value.mtimeMs) || 0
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
            // 外包一层只做定位：行号栏和正文同属这一个盒子，拖动侧边栏时两者一起动，
            // 数字永远贴着正文左缘（横向定位全交给 CSS，不再每帧去量 left）。
            h('div', { className: 'rs-doc-wrap' },
            h('div', {
              ref: artRef,
              className: 'rs-doc' + (mode === 'studio' ? ' rs-editable' : '') + (showLines ? ' rs-gutter' : ''),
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
            }),
            // 行号栏：绝对定位在 .rs-doc-wrap 里（left:0 = 正文左缘），
            // 随内容一起滚动；数字位置见 paintGutter
            h('div', {
              className: 'rs-gutter-rail',
              ref: gutterRef,
              onClick: function (event) {
                var node = event.target
                var blk = node && node.getAttribute ? node.getAttribute('data-blk') : null
                if (!blk) return
                var root = artRef.current
                var hit = root && root.children ? root.children[Number(blk)] : null
                if (!hit) return
                hit.setAttribute('data-line-hit', '1')
                window.setTimeout(function () {
                  try { hit.removeAttribute('data-line-hit') } catch (error) { /* 元素可能已重绘 */ }
                }, 1300)
                flash('第 ' + (hit.getAttribute('data-line') || '?') + ' 行')
              }
            })
            )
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
                          className: 'rs-toc-item',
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
            // 第二行：保存状态 + 行号开关 + 跳行框。预览态也保留——
            // agent 给的是「文件:行」，只读时同样需要按行号找位置。
            !viewer && screen === 'doc'
              ? h('div', { className: 'rs-status-row' },
                  h('span', { className: 'rs-save-hint' }, editable ? (saveHint || '\u00a0') : '只读预览'),
                  h('span', { className: 'rs-spacer' }),
                  h('button', {
                    className: 'rs-line-toggle',
                    type: 'button',
                    'data-on': showLines ? '1' : '0',
                    'aria-pressed': showLines ? 'true' : 'false',
                    'data-tip': showLines ? '隐藏左侧行号' : '显示左侧行号',
                    onClick: function () { setShowLines(function (prev) { return !prev }) }
                  }, '行号'),
                  h('input', {
                    className: 'rs-jump-input',
                    type: 'text',
                    inputMode: 'numeric',
                    value: jumpText,
                    placeholder: '跳到行',
                    'aria-label': '跳到指定行',
                    'data-tip': '输入行号回车定位，也认 第三章.md:3 或 3-5',
                    onFocus: function (event) { try { event.target.select() } catch (error) { /* 老浏览器 */ } },
                    onChange: function (event) { setJumpText(String(event.target.value || '')) },
                    onKeyDown: function (event) {
                      // 别惊动正文的快捷键与 document 上的大纲 Esc 监听
                      event.stopPropagation()
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        if (jumpToLine(jumpText)) setJumpText('')
                        return
                      }
                      if (event.key === 'Escape') {
                        setJumpText('')
                        try { event.target.blur() } catch (error) { /* 忽略 */ }
                      }
                    }
                  })
                )
              : null,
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
