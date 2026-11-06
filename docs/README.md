# RS 文档索引

本目录只放**给后来者读的判断材料**，不放生成物。三份文件分工：

| 文件 | 回答什么问题 | 什么时候看 |
|---|---|---|
| [ROADMAP.md](ROADMAP.md) | 现在处在哪一步，下一步做什么，做完怎么验证？ | 开工第一件事 |
| [official-map.md](official-map.md) | DSH 官方对「插件」的每条契约到底怎么规定的？RS 的写法离它多远？有哪些官方现成 API 可以替换自研实现？ | 要动架构、要把自研通道换成官方通道、要判断「这样做对不对」之前 |
| [code-audit.md](code-audit.md) | 这堆代码哪些是重复的、哪些是危险的、哪些是「看着对其实坏」的？重构该从哪下手？ | 每次动手改代码之前；R1–R12 的序号就是排期依据 |

**官方文档原文镜像**：`docs/official/{zh,en}/**` —— 190 篇页面（95 中文 + 95 英文，4.1 MB），
页面来源写在每个文件首行的注释里。重建/同步：`npm run docs:fetch`（读站点 `llms.txt` 索引，增量跳过）。
查 API 契约时先看镜像，比翻网页快；镜像不入 git（`docs/official/` 在 `.gitignore` 里），随时可重建。
| [ROADMAP.md](ROADMAP.md) | 现在处在哪一步，下一步做什么，做完怎么验证？ | 开工第一件事 |

## 一句话现状

RS 是一个**能跑、能写、能被验证**的右侧栏写作台：Host 路由有路径包含性校验、乐观并发与备份，Client 侧 255 个 KaTeX 公式在真实页面里渲染正常。它的差距不在功能，而在三处**结构性**的地方：

1. **数据面走的是自建 HTTP 前缀路由**，而官方推荐 Remote/API Gateway。自建路由本身被官方支持，但**不继承任何认证**——所以要自己问 `ctx.connection.requestRejection()`（已补）并按安全边界重写（R11）。
2. **Host 半部把「工作区」当成了客户端可声明的参数**，而不是从会话解析出来的事实（已修 S1，回归用例在 `test/host.mjs`）。
3. **`lib/client.js` 是一个 756 KB 的单文件**，其中 82.6% 是内联的 KaTeX 载荷；不先做 R10 外置，任何「拆分」都只是把一个巨文件切成几个巨文件。

## 本次已落地（可验证）

- `package.json`：补齐 `dsh.manifestVersion`、`dsh.client.inject`（含 `dsh-better-sidebar`）、`immediately`、`locale/*.json` 与 `icon.svg` 导出、`files` 清单、新增 `verify` 脚本。
- 新增 `locale/{zh,en}.json`（`meta.title`/`meta.description`）、`icon.svg`、`lib/types/index.d.ts`、`README.md`。
- `lib/index.js`：新增 Connection 策略校验 `rejectionOf()`（碰文件系统之前拒绝）；`resolveRoot()` 不再采信客户端上报的绝对 `cwd`（`RS_TRUST_CLIENT_CWD=1` 才放行）；`/asset` 增加体积上限与 `CSP sandbox` + `nosniff`。
- `lib/client.js`：修掉 `renderMath` 回退分支引用未声明变量的 ReferenceError，并让 `mathCache` 真正命中；修掉 `cwd` 先用后声明导致 `rsRuntime.cwd` 恒为 `undefined`。
- `test/host.mjs`：新增 4 条回归（伪造 sessionId+cwd、`/asset` CSP、nosniff、Connection 拒绝）。

验证命令：`npm run verify`（= smoke + host + lint:dead，全部 `node` 内置模块，无需安装依赖）。