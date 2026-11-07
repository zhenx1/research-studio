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