# 打包与安装：进 DSH 的内容边界

本文说明哪些文件会随插件进入 DSH、哪些**只属于开发仓库**，以及怎么验证。

## 两种安装形态

| 形态 | 命令 | 进入 DSH 的内容 | 用途 |
|---|---|---|---|
| **链接安装**（当前） | `plugin_manager install_bundle("D:\\boshi\\research-studio")` | profile 里建 Junction → 整个仓库目录（`node_modules` 除外不排除，实际是全部可见） | 开发期，改代码即生效 |
| **打包安装** | `npm pack` 出 `dsh-research-studio-<ver>.tgz`，`install_bundle` 指向 tgz | **只有 `package.json` 的 `files` 白名单里的路径** | 分发给别人 / 换机器 |

链接安装是开发便利，代价是测试与文档也在 DSH 的包目录里"看得见"。要干净，走打包安装。

## `files` 白名单（package.json）

```
lib/            插件本体：Host（index.js）、客户端（client.js）、内置技能、word2md 工具链
src/            客户端源码分片（build-client 用 @include 拼成 lib/client.js）
vendor/         KaTeX 静态资源
locale/*.json   文案
cordis.patch.yml  包裹（Loader 用它组装插件行）
icon.svg
README.md
```

**不在白名单里的**（因此永远不会进 DSH）：

| 路径 | 为什么排除 |
|---|---|
| `test/` | 冒烟与宿主测试、截图、布局预览页 |
| `scripts/` | 构建、校验、文档抓取等开发脚本 |
| `docs/` | 设计文档、测试报告、官方文档镜像 |
| `testdata/` | 论文样本、旧工具链快照（已在 .gitignore） |
| `docx-precise-edit/` | 技能原始副本；正式版本在 `lib/skills/docx-precise-edit/` |
| `tools/verify_docx_md.py` | 独立校验脚本 |
| `thesis-writing.zip` | 技能原始压缩包 |
| `node_modules/` | 依赖 |
| `lib/word2md/logs/`、`lib/word2md/__pycache__/` | 运行时产物与字节码缓存 |

## 运行时产物说明

`lib/word2md/word_to_md.py` 在**运行时**会自己建 `logs/` 并写日志（L73~L86），
`__pycache__/` 由 Python 自动生成。两者都是产物，不需要随包分发；仓库里已由
`.gitignore` 的 `*.log`、`__pycache__/`、`*.pyc` 挡住。

## 验证命令

```bash
# 1) 看打包会带哪些文件（这就是 tgz 安装时进入 DSH 的清单）
npm pack --dry-run

# 2) 硬约束：这些路径一个都不能出现在清单里
npm pack --dry-run --json | node -e "
let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
  const files=JSON.parse(s)[0].files.map(f=>f.path)
  const bad=files.filter(p=>/^(test|scripts|docs|testdata|instructions|tools)\//.test(p)
    || /__pycache__|\.pyc$|\.log$/.test(p) || /^thesis-writing\.zip$/.test(p))
  if(bad.length){ console.error('不该进包:', bad); process.exit(1) }
  console.log('干净：', files.length, '个文件')
})"

# 3) 技能与常量完整性
npm run verify
```

第 2 条建议固化成 `scripts/check-package.mjs`，接进 `npm run verify`，防止以后误加。

## 安装与重载

```bash
# 打包安装（干净）
npm version patch --no-git-tag-version
npm pack
# 然后在 DSH 里：plugin_manager remove_bundle("dsh-research-studio")
#              plugin_manager install_bundle("D:\\boshi\\research-studio\\dsh-research-studio-0.2.1.tgz")

# 链接安装（开发）
plugin_manager remove_bundle("dsh-research-studio")
plugin_manager install_bundle("D:\\boshi\\research-studio")
```

改 `package.json`（manifest / `dsh.client.inject` / `dsh.bundle.patch`）必须重装才生效；
`lib/*.js`、`cordis.patch.yml` 走热重载。