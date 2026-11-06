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
