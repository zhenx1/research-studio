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
     * 插入之后再把输入框里的草稿提交出去。
     *
     * 这里原来是 `emit` 之后 `setTimeout(…, 30)` 直接 submit：慢一点的机器上编辑器还没把
     * 刚插的文字吸收进草稿就提交了，结果是「消息发了但内容不对」，或者干脆什么也没发——
     * 用户看到的就是「点了确定并修改，没反应」。
     * 现在轮询草稿，确认文字真的进去了再提交；最多等 1 秒，超时也提交一次（草稿是用户
     * 自己的内容时同样该发出去）。
     * @param input - 输入框 facade（provide 通道）
     * @param text - 刚才插进去的文字，取开头一小段做特征串
     */
    function submitWhenDraftReady(input, text) {
      if (!input || typeof input.submit !== 'function' || typeof window === 'undefined') return
      var head = String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, 24)
      var tries = 0
      function step() {
        tries += 1
        var snap = null
        try { snap = input.state && input.state.getSnapshot ? input.state.getSnapshot() : null } catch (error) { snap = null }
        var draft = snap && typeof snap.draft === 'string' ? String(snap.draft).replace(/\s+/g, ' ') : ''
        var ready = !head || draft.indexOf(head) >= 0
        if (!ready && tries < 30) { window.setTimeout(step, 33); return }
        try { input.submit() } catch (error) { console.warn('[research-studio] submit failed:', error) }
      }
      window.setTimeout(step, 0)
    }

    /**
     * 把一句指令写进输入框并**直接发送**（不等用户按 Enter）。
     * 卡片点「确定」走这条路：由 agent 带着上下文执行，因此可以同时改相邻段落。
     * @returns {boolean} 是否成功写进输入框（发送在下一拍完成，见 submitWhenDraftReady）
     */
    function appendAndSend(ctx, sessionId, text) {
      try {
        if (!sessionId || !ctx || !ctx.sessions) return false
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
        submitWhenDraftReady(input, text)
        return true
      } catch (error) {
        console.warn('[research-studio] append-and-send failed:', error)
        return false
      }
    }

    /** 设置页要用它去 configForms.get(ns)；entryId 由 Host 的 ping 下发。 */
    var bridge = { entryId: '' }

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


