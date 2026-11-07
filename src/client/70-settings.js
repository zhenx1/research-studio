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