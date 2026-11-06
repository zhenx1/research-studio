// 70-settings.js —— 由 scripts/build-client.mjs 拼进 lib/client.js
//
// 与入口共享同一工厂闭包：可以直接读写闭包里的 var / function，不要写成 ES module。
    // ─────────────────────── 设置页（限额 / 外部进程）───────────────────────

    var RS_SECTION_ID = 'research-studio'
    var RS_LIMIT_FIELDS = [
      { key: 'editMb', label: '整篇编辑上限 (MB)' },
      { key: 'previewMb', label: '只读预览上限 (MB)' },
      { key: 'bodyMb', label: '保存请求体上限 (MB)' },
      { key: 'readMb', label: '单次读取上限 (MB)' },
      { key: 'officeMb', label: 'Office 文件上限 (MB)' }
    ]
    var RS_PATH_FIELDS = [
      { key: 'pythonPath', label: 'Python 可执行文件（留空 = RS_PYTHON / python）' },
      { key: 'officecliBin', label: 'officecli（留空 = OFFICECLI_BIN / officecli）' },
      { key: 'word2mdDir', label: 'word2md 目录（留空 = 插件自带 lib/word2md）' }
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

      function readField(group, key) {
        if (draft[key] !== undefined) return draft[key]
        var source = group === 'limits' ? limits : procs
        var v = source[key]
        return v == null ? '' : String(v)
      }
      function edit(key, next) {
        var copy = Object.assign({}, draft)
        copy[key] = next
        setDraft(copy)
      }
      function submit() {
        if (!form || typeof form.mutate !== 'function') return
        var ops = []
        RS_LIMIT_FIELDS.forEach(function (spec) {
          if (draft[spec.key] === undefined || draft[spec.key] === '') return
          var num = Number(draft[spec.key])
          if (!Number.isFinite(num) || num <= 0) return
          ops.push({ op: 'set', path: ['limits', spec.key], value: num })
        })
        RS_PATH_FIELDS.forEach(function (spec) {
          if (draft[spec.key] === undefined) return
          ops.push({ op: 'set', path: ['processes', spec.key], value: String(draft[spec.key]) })
        })
        if (!ops.length) { setNote('没有要保存的改动。'); return }
        Promise.resolve(form.mutate(ops, snap && snap.revision)).then(function (accepted) {
          setNote(accepted ? '已保存（无需重启即生效）' : '保存被拒绝，已回读 Host 当前值')
          if (accepted) setDraft({})
        }, function (error) {
          setNote('保存失败：' + ((error && error.message) || error))
        })
      }

      return h('div', { className: 'rs-settings' },
        h('h2', null, 'Research Studio'),
        h('p', null, '文件体积上限（MB）。留空则回落到环境变量 RS_MAX_*_MB，再回落到内置默认。'),
        RS_LIMIT_FIELDS.map(function (spec) {
          return h('label', { key: spec.key, style: { display: 'block', margin: '6px 0' } },
            spec.label,
            h('input', {
              type: 'number',
              min: 1,
              step: 1,
              disabled: !writable,
              value: readField('limits', spec.key),
              style: { width: '8em', marginLeft: '8px' },
              onChange: function (e) { edit(spec.key, e.target.value) }
            })
          )
        }),
        h('p', null, '外部进程。留空则回落到环境变量 RS_PYTHON / OFFICECLI_BIN / RS_WORD2MD_DIR。'),
        RS_PATH_FIELDS.map(function (spec) {
          return h('label', { key: spec.key, style: { display: 'block', margin: '6px 0' } },
            spec.label,
            h('input', {
              type: 'text',
              disabled: !writable,
              value: readField('processes', spec.key),
              style: { width: '32em', marginLeft: '8px' },
              onChange: function (e) { edit(spec.key, e.target.value) }
            })
          )
        }),
        h('button', { type: 'button', disabled: !writable, onClick: submit }, '保存'),
        note ? h('div', { style: { marginTop: '8px', opacity: 0.8 } }, note) : null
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
