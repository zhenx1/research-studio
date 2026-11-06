/**
 * dsh-research-studio —— 类型声明。
 *
 * 这个包不发布 TS 源码（`lib/*.js` 是手写产物），声明文件只描述对外契约：
 * Host 半部是一个标准 Cordis 插件，Client 半部是一个由
 * `window.__ModuleLoader__.load()` 注册的浏览器模块。
 */

/** Host 半部导出的插件名（用于日志与 Loader 行）。 */
export declare const name: string

/**
 * 已声明的 Host 依赖：只有 Web 服务器是必需的，其余服务（`agents`、
 * `workingDirectory`）通过 `ctx.get()` 惰性读取，缺失时退回客户端上报的 cwd。
 */
export declare const inject: readonly string[]

/**
 * Host 半部：在 `/research-studio` 前缀下注册读写与转换路由。
 * @param ctx - 携带 `webServer` 的 Cordis 上下文。
 * @param config - Loader 校验后的插件配置；volatile 字段是稳定引用，用 `.get()` 读。
 */
export declare function apply(
  ctx: import('@deepseek-ai/cordis').Context,
  config?: Config
): void

/** 插件配置（Loader 校验后的运行时值）。 */
export interface Config {
  limits?: {
    editMb?: import('@deepseek-ai/cordis').Volatile<number | undefined>
    previewMb?: import('@deepseek-ai/cordis').Volatile<number | undefined>
    bodyMb?: import('@deepseek-ai/cordis').Volatile<number | undefined>
    readMb?: import('@deepseek-ai/cordis').Volatile<number | undefined>
    officeMb?: import('@deepseek-ai/cordis').Volatile<number | undefined>
  }
  processes?: {
    pythonPath?: import('@deepseek-ai/cordis').Volatile<string>
    officecliBin?: import('@deepseek-ai/cordis').Volatile<string>
    word2mdDir?: import('@deepseek-ai/cordis').Volatile<string>
  }
}

/** Loader 校验插件的 config 时使用的 schema。 */
export declare const Config: unknown

/** Client 半部暴露的服务名，供 `dsh.client.inject` 与调试对照。 */
export declare const CLIENT_SERVICES: readonly [
  'slots',
  'sidebarRightTabs',
  'remote',
  'remote.workspaceFiles',
  'sessions'
]

/** Host 路由前缀。 */
export declare const ROUTE_PREFIX: '/research-studio'