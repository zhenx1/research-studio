// 10-katex.js —— KaTeX 外部懒加载（由 scripts/build-client.mjs 拼进 lib/client.js）
//
// 这段代码与其余模块共享同一个工厂闭包：可以声明/读取顶层 var，不要写成 ES module。
    // ── KaTeX：外部懒加载 ──────────────────────────────────────────────
    // 不再内联（内联时约 630 KB，占单文件 82%）。由 Host 的 /research-studio/vendor/
    // 提供 katex.min.js、katex.min.css 与 woff2 字体；加载完成前公式用内置排版器兜底，
    // 加载完成后清空公式缓存并通知已挂载的页签重绘。
    var KATEX_STYLE_ID = 'rs-katex-css'
    var katex = null
    var katexState = { loading: false, loaded: false, failed: false }
    var katexListeners = []

    function vendorUrl(name) {
      return '/research-studio/vendor/' + String(name).split('/').map(encodeURIComponent).join('/')
    }

    /** 公式库就绪后回调；已就绪时立即同步调用。返回取消订阅函数。 */
    function katexReady(fn) {
      if (katex) { fn(katex); return function () {} }
      katexListeners.push(fn)
      return function () {
        var i = katexListeners.indexOf(fn)
        if (i >= 0) katexListeners.splice(i, 1)
      }
    }

    function ensureKatexStyle() {
      if (typeof document === 'undefined' || !document.head) return
      if (document.getElementById(KATEX_STYLE_ID)) return
      var link = document.createElement('link')
      link.id = KATEX_STYLE_ID
      link.rel = 'stylesheet'
      link.href = vendorUrl('katex.min.css')
      document.head.appendChild(link)
    }

    /** 拉取 KaTeX（幂等）。失败时保持 katex = null，公式继续走内置排版器。 */
    function loadKatex() {
      if (katexState.loaded || katexState.loading) return
      if (typeof document === 'undefined' || !document.head) return
      katexState.loading = true
      ensureKatexStyle()
      var script = document.createElement('script')
      script.id = 'rs-katex-js'
      script.src = vendorUrl('katex.min.js')
      script.async = true
      script.onload = function () {
        katexState.loading = false
        var lib = typeof window !== 'undefined' ? window.katex : null
        if (!lib || typeof lib.renderToString !== 'function') {
          katexState.failed = true
          console.warn('[research-studio] katex 已加载但没有 renderToString，继续用内置排版器')
          return
        }
        katex = lib
        katexState.loaded = true
        try { mathCache.clear() } catch (e) { /* 缓存还没建好也无所谓 */ }
        var waiters = katexListeners.slice()
        katexListeners.length = 0
        for (var i = 0; i < waiters.length; i++) {
          try { waiters[i](katex) } catch (error) { console.warn('[research-studio] katex listener failed:', error) }
        }
      }
      script.onerror = function () {
        katexState.loading = false
        katexState.failed = true
        console.warn('[research-studio] katex 脚本加载失败，继续用内置排版器')
      }
      document.head.appendChild(script)
    }
