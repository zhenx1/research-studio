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
