# dsh-native

DeepSeek Harness 的 macOS / Linux 原生桌面壳，以及两个可独立安装的插件。

桌面壳只负责原生窗口、菜单、导航和底层核心更新。业务页面、账号、模型和插件管理使用官方 DSH。macOS 为 AppKit / WKWebView，Arch Linux 为 GTK 4 / WebKitGTK，两端共用运行时，不默认安装本仓库插件。

安装包与构建方式见 [桌面壳说明](apps/dsh/README.md) 和 [Arch Linux 安装说明](apps/dsh/linux/README.md)。底层 Harness 通过官方侧栏更新入口下载并独立更新，壳继续保留。GitHub 仅发布 Linux 安装包和 Apple Silicon Mac DMG；插件只发布 npm。

## 独立插件

| 插件 | npm 包名 | 用途 |
|---|---|---|
| [余量查询](plugins/quota-monitor/README.md) | `@hanger-source/dsh-quota-monitor` | OpenCode Go 订阅用量、DeepSeek 官方余额 |
| [Node REPL](plugins/node-repl/README.md) | `@hanger-source/dsh-node-repl` | 每个 Agent 独立的持久 JavaScript 内核 |

两个包各自安装、启停、升级和发布。根目录为私有开发工作区，不是 DSH bundle，也不发布 npm 总包。插件不设置 DSH 版本号白名单或版本上限。

余量查询插件要求 **DSH ≥ 0.3.0-rc.1**，使用新版 WebServer 鉴权接口。

在 Harness 的 **插件 → 添加插件** 中，可以输入已发布的 npm 包名，或用 GitHub 子目录地址安装：

```text
github:hanger-source/dsh-native#main&path:/plugins/quota-monitor
github:hanger-source/dsh-native#main&path:/plugins/node-repl
```

在终端指定实际使用的 profile：

```bash
dsh plugin --profile web add 'github:hanger-source/dsh-native#main&path:/plugins/quota-monitor'
dsh plugin --profile web add 'github:hanger-source/dsh-native#main&path:/plugins/node-repl'
```

官方 Electron Desktop 使用自己的 `dsh` 命令，完全退出 App 后将 `--profile web` 换成 `--profile desktop`。原生壳使用 `web`。也可以在官方插件页面直接安装。

使用完整 commit 替换 `main` 可固定 GitHub 来源；官方插件管理器对完整 commit 的 Git 来源提供版本更新能力。分支和 tag 可以安装，但不具备同样的更新入口。插件自身的版本由各目录 `package.json` 管理。

已安装旧总包的 profile，应先在官方插件页卸载 `@hanger-source/hang-dsh-plugins`，再分别安装需要的插件；不再安装 conversation 组件。不要同时启用总包和独立包，以免重复注册工具或界面。

Node REPL 在内部使用 MCP 协议，但由每个 Agent 拥有独立内核。官方 MCP 连接器管理的是 Host 全局连接，且工具请求不携带 Agent 身份；本插件保留会话隔离，通过官方插件页管理，不注册会让多个会话共用变量的全局 MCP 连接器。

## 开发与验证

```bash
npm run check
npm run check:node-repl-runtime
npm run verify:official
```

`verify:official` 需要当前平台的官方 DSH 与 pnpm。它分别打包和安装两个插件，在各自隔离 profile 中运行真实 Host，验证组合配置、Client 页面装配，以及 Node REPL 的真实执行、持久变量和重置。

可以指定 DSH 安装位置，也可以验证 GitHub 安装：

```bash
export PATH="/usr/lib/dsh-desktop/node/bin:$PATH"
DSH_PACKAGE_DIR=/usr/lib/dsh-desktop/runtime/node_modules/@deepseek-ai/dsh npm run verify:official
npm run verify:official -- --github <完整的40位commit>
```

需要只验一个包时附加 `--plugin quota-monitor` 或 `--plugin node-repl`；`--spec <tgz路径或安装地址>` 指定待验产物。验证现场保留并打印路径。

## 发布

`Release DSH Plugin` 工作流按插件单独打包，在 macOS、Windows、Linux 上分别安装到当前 `@deepseek-ai/dsh@next` 并运行验证，然后只发布该插件的 npm 包，不创建插件 GitHub Release。手动选择插件与版本，或推送对应标签：

- `dsh-quota-monitor-v<version>`
- `dsh-node-repl-v<version>`

npm 使用 Trusted Publishing，需要在各包的 npm 设置中授权 `hanger-source/dsh-native` 的 `release-plugin.yml` 工作流。GitHub 安装不依赖 npm 发布权限。

壳分别通过 `Build DSH Desktop for macOS` 和 `Release DSH Desktop for Arch Linux` 构建与发布，不与两个插件绑定版本。
