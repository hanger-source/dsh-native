# DSH Desktop · Arch Linux

GTK 4 + WebKitGTK 6.0 原生桌面窗口，支持 Wayland 和 X11。与 macOS 壳使用同一套底层运行时和核心更新逻辑，随包携带官方 `@deepseek-ai/dsh@0.2.2-rc.5`，可以独立升级官方核心。插件使用官方页面管理，不额外绑定 Hang 插件或管理 tab。共用行为见 [桌面壳说明](../README.md)。

## 安装

从本 Release 下载 `dsh-desktop-0.4.1-1-x86_64.pkg.tar.zst`，在 Arch Linux 上运行：

```bash
sudo pacman -Syu
sudo pacman -U ./dsh-desktop-0.4.1-1-x86_64.pkg.tar.zst
```

然后从应用菜单打开 **DeepSeek Harness**，或执行 `dsh-desktop`。在官方页面中配置账号与模型。DSH 使用包内的官方 Node.js 24、npm 和 pnpm。GTK、WebKitGTK 和 Python GObject 由 pacman 安装。

窗口按钮融入页面顶部，拖动顶部空白区域可以移动窗口，双击可以最大化或还原。

## 数据与进程

数据：`${XDG_DATA_HOME:-~/.local/share}/dsh-desktop/`，其中 `dsh/` 是独立的 DSH_HOME，`webkit/` 保存 WebKit 会话。日志：`${XDG_STATE_HOME:-~/.local/state}/dsh-desktop/server.log`。网页缓存：`${XDG_CACHE_HOME:-~/.cache}/dsh-desktop/webkit/`。

每次启动使用系统分配的本机端口，通过官方一次性令牌进入页面。外部网页链接交给系统浏览器。关闭窗口会结束本壳持有的服务进程组。默认不连接或更改已有 `~/.dsh` 的 profile。

更新入口沿用官方页面：展开侧栏时显示在账号旁，收起后显示蓝点；频道在官方通用设置中选择，启动后自动检查。确认下载、重启后只升级用户目录中的 Harness 核心，原生壳保持不变。壳自身升级需要下载新版安装包再执行 `pacman -U`；本项目未配置 pacman 软件源，`pacman -Syu` 不会发现本壳新版。

## 从源码构建

在仓库根目录准备构建材料，然后在 Arch Linux 中执行：

```bash
mkdir -p dist/arch
tar --exclude=node_modules --exclude=__pycache__ -czf dist/arch/dsh-desktop-source.tar.gz -C apps dsh
cp apps/dsh/linux/PKGBUILD dist/arch/
cd dist/arch && makepkg -si
```

构建时校验并使用 Node.js 官方 Linux x64 发行包，通过 npm lockfile 下载 DSH 运行时依赖。GitHub Release 仅公开安装包。

CI 在 Arch 容器中构建并安装产物，用 Xvfb 验证 DSH 启动、鉴权、渲染及退出。发布前在目标桌面会话运行打包产物，复核真实窗口和服务启动。正常启动保留 WebKit 沙箱。
