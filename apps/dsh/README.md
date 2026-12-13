# DSH 原生桌面壳

macOS 使用 AppKit / WKWebView，Arch Linux 使用 GTK 4 / WebKitGTK。两端都显示官方 `@deepseek-ai/dsh` 的 Web 页面，使用官方插件页管理插件，不装配 Hang 插件或额外管理 tab。

原生层负责窗口、导航、菜单和更新提示。`runtime.mjs` 共用服务进程与核心更新逻辑，官方 DSH 负责账号、模型、会话、插件和业务数据。

macOS 页面铺满窗口，保留原生红黄绿按钮，不显示独立标题条。壳启用官方 macOS 布局和侧栏透底，按页面标记处理窗口拖动，并同步外观和全屏状态；页面控件保留自己的点击行为。

桌面快捷键由官方命令注册表执行，配置通过当前核心的官方协议校验，保存在应用数据目录的 `shortcuts.json`；原生层负责物理按键、录制状态和关闭窗口。

## 更新

启动后检查官方 npm 频道；常规检查间隔为十分钟并随机浮动 20%，失败后延长至最多一小时。返回应用或系统唤醒时，已到检查时间才再次请求。在官方通用设置中选择更新频道：正式版对应 npm `latest`，Nightly 对应 `next`。默认使用正式版，始终保留完整版本号，不自动降级。

更新状态直接使用官方页面的 DesktopUpdateIndicator：展开侧栏时在账号按钮旁显示，收起时在侧栏展开按钮上显示蓝点，无更新时隐藏。壳通过官方 preload 契约提供状态和打开确认框的动作，不注入额外的标题栏更新控件。用户确认后才下载；下载时现有服务继续运行。下载完成后从同一入口选择“重启并更新”才停止旧服务、切换核心并重新载入页面。重启会中断任务，未发送的输入应先保存。更新不会替换原生壳，也不改写用户插件清单。

DSH 的初始版本随安装包携带，用于离线启动。独立升级的版本保存在用户目录，`current.json` 原子记录生效版本；再次启动继续使用它，原生壳升级不会覆盖它。npm 负责官方包及依赖的下载和完整性校验。安装失败明确显示错误，不自动切回旧核心；下载失败不会切换当前版本。历史运行时与失败下载保留在数据目录，未进行自动清理。

这是参考官方 Electron 的检查和确认流程实现的核心更新入口。官方 Electron 更新器安装整个 Desktop 应用，两端原生壳不调用它。壳自身的版本通过本仓库 macOS 安装包或 Arch 安装包升级。

## 数据

| 平台 | 运行时与更新设置 | DSH_HOME | 日志 |
|---|---|---|---|
| Linux | `${XDG_DATA_HOME:-~/.local/share}/dsh-desktop/` | 运行时目录下的 `dsh/` | `${XDG_STATE_HOME:-~/.local/state}/dsh-desktop/` |
| macOS | `~/Library/Application Support/DSH Desktop/` | `~/.dsh/` | `~/Library/Logs/DSH Desktop/` |

显式设置 `DSH_HOME` 可指定核心数据目录。更新频道保存在 `updates.json`；`versions/` 保存独立升级的核心。窗口独占自己的服务进程及其子进程，端口由系统分配，退出时清理。不接管已运行的 DSH。

macOS 沿用既有 `~/.dsh`。启动前将旧壳注入的 `@hanger/dsh-desktop-runtime`、`@hanger-source/dsh-desktop-runtime` 和旧版目录管理器移出 Web profile。只有实际包含 `host/reconcile.js` 的旧管理器才会移除；同名的标准 Hang 功能 bundle 不受影响。修改前完整备份 profile 到 `profile-backups/`，不再装配旧管理页，不更改会话或账号数据。

## 构建与验证

版本及 Node.js 发行包校验值位于 `desktop.json`，初始 DSH 与工具依赖位于 `runtime/package.json` 和 lockfile。

在 macOS 上构建：

```bash
mkdir -p dist
node apps/dsh/macos/build.mjs "$PWD/dist/DSH.app"
DSH_HOME="$(mktemp -d)" dist/DSH.app/Contents/MacOS/DSHApp --smoke-test
```

构建产物携带经 SHA-256 校验的官方 Node.js、npm、pnpm 和 DSH，不依赖 Homebrew 或全局 Node。App 使用本地临时签名，不带 Apple Developer ID 或公证。Apple Silicon 构建与原生页面检查由 `release-dsh-macos.yml` 执行，手动选择发布后仅公开 ARM64 DMG。镜像使用 HFS+ 和单线程 UDZO 最高级别压缩，发布前检查未引用数据、逐文件比较内容，并复制出 App 验证签名、启动和原生页面。仅重新打包时使用 `replace_existing` 替换同版本 DMG。

Arch 安装包见 [Linux 说明](linux/README.md)。两端安装产物都可以运行真实核心更新试验：

```bash
node tests/desktop/runtime.integration.mjs <包含 runtime.mjs、runtime/、node/ 的资源目录>
```

试验使用隔离数据目录和真实 npm / DSH，验证鉴权、重复启动拒绝、下载不中断、重启切换、用户数据保留、再次启动和令牌日志脱敏。需要网络，并要求官方 `next` 频道比随包 DSH 更新。测试不访问模型。测试现场会保留并打印路径。
