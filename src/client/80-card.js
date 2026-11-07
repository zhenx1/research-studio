// 80-card.js —— 由 scripts/build-client.mjs 拼进 lib/client.js
//
// 与入口共享同一工厂闭包：可以直接读写闭包里的 var / function，不要写成 ES module。
    // ───────────────── 改稿卡片：tool.call.toolview 渲染器 ─────────────────

    /**
     * 模型调用 `rs_revision_card` 时，Host 把 {file,line,after,variant} 投影成
     * 结果的 meta；这里按预置模板把它画成卡片。模型侧只发参数，不写 HTML。
     */
    var RS_CARD_TOOL = 'rs_revision_card'
    /** 预置卡片风格（对齐 visualize 的 style preset 思路：只换 CSS，不换结构）。 */
    var RS_CARD_STYLES = ['whale', 'paper', 'terminal']
    function cardClassName(style) {
      var id = String(style || '')
      return RS_CARD_STYLES.indexOf(id) >= 0 && id !== 'whale' ? 'rs-card rs-card--' + id : 'rs-card'
    }

    function cardPayload(block) {
      try {
        if (block && block.meta && typeof block.meta === 'object' && block.meta.kind === 'rs-revision') return block.meta
        var raw = block && (block.argsRaw || (block.call && block.call.argsRaw))
        if (typeof raw === 'string' && raw.trim()) {
          var parsed = JSON.parse(raw)
          if (parsed && parsed.file) {
            return { kind: 'rs-revision', file: String(parsed.file), line: Number(parsed.line) || 0, after: String(parsed.after || ''), variant: String(parsed.variant || ''), style: String(parsed.style || '') }
          }
        }
      } catch { /* 参数还没到齐 → 下面给占位 */ }
      return null
    }

    /** 卡片正文允许用户就地改：发送时以编辑后的文本为准（这是临时草稿，不落盘）。 */
    function cardMessage(label, text) {
      var body = String(text == null ? '' : text).replace(/\s+$/, '')
      if (!body) return '采用上面的修改（' + label + '）执行。若相邻段落需要同步调整，一并改；改完给出改动内容对比。'
      return '采用上面的修改（' + label + '）执行，以我在卡片里改过的这段为准：\n\n---\n' + body + '\n---\n\n若相邻段落需要同步调整，一并改；改完给出改动内容对比。'
    }

    function RevisionCardView(props) {
      var ctx = props && props.ctx
      var block = props && props.block
      var payload = cardPayload(block)
      var sessionId = (props && props.sessionId) || bridge.sessionId || ''
      var pair = React.useState('idle')
      var state = pair[0]
      var setState = pair[1]
      var bodyRef = React.useRef(null)
      var seededRef = React.useRef('')

      // 正文只在 payload 变化时写一次：用 ref 直接赋值，避免受控更新打断用户输入
      React.useEffect(function () {
        if (!payload) return
        if (seededRef.current === payload.after) return
        seededRef.current = payload.after
        if (bodyRef.current) bodyRef.current.textContent = payload.after
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [payload && payload.after])

      if (!payload) {
        return h('div', { className: 'rs-card rs-card-wait' }, '修改内容 · 正在生成…')
      }
      var label = payload.file + ':' + payload.line

      function send(text) {
        var ok = false
        try { ok = appendAndSend(ctx || bridge.ctx, sessionId, text) } catch (error) { console.warn('[research-studio] card send failed:', error) }
        setState(ok ? 'sent' : 'failed')
      }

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
              send(cardMessage(label, edited.trim() ? edited : payload.after))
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
            onClick: function () {
              if (bodyRef.current) bodyRef.current.textContent = payload.after
            }
          }, '还原'),
          h('span', { className: 'rs-card-note' }, '正文可直接改 · 未落盘')
        )
      }

      return h('div', { className: 'rs-card' },
        h('div', { className: 'rs-card-head' },
          h('b', null, '修改内容'),
          h('span', { className: 'rs-card-src' }, label + (payload.variant ? ' · 方案 ' + payload.variant : ''))
        ),
        h('div', {
          className: 'rs-card-body rs-card-editable',
          ref: bodyRef,
          contentEditable: true,
          suppressContentEditableWarning: true,
          spellCheck: false,
          title: '可以直接在这里改，改完点「确定并修改」'
        }),
        h('div', { className: 'rs-card-foot' }, footer)
      )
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
      }, 'dsh-research-studio: revision card view')
    }