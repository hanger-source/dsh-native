---
name: dsh-plugin-dev
description: 开发或修改 hanger-source/dsh-native 的独立 DSH 插件（plugins/quota-monitor、plugins/node-repl）时使用：当前 bundle 结构、Host/Client 入口、安装与发布入口、验证命令，并提醒不要沿用已废弃的动态插件格式。
license: MIT
---

# 开发 dsh-native 插件

仓库：`~/projects/dsh-native`；没有就 clone https://github.com/hanger-source/dsh-native 。以当前工作区里的真实文件和 README 为准。这里管 `plugins/<key>/` 的独立 DSH bundle；App 壳与 App 设置位于 `apps/dsh/`，随 App Release 发布，不能放进插件目录。

## 当前插件包结构

每个 `plugins/<key>/` 本身就是可独立安装、发布的 npm 包（当前：`quota-monitor`、`node-repl`）：

- `package.json`：包名（`@hanger-source/dsh-...`）、`version`、`exports`、`files`、`scripts.check`；`dsh.bundle.patch` 指向 `./cordis.patch.yml`。有 Web 界面的插件还声明 `dsh.client`（platform/inject）。
- `cordis.patch.yml`：用 `insert` 向官方 Web 组合加入一条 `id` 和包 `name`。
- `index.js` / `client.js`：Host 与 Client 入口，由 package.json 的 main/exports 暴露；Host 是按现有例子 `module.exports = { inject, apply(ctx) }` 的 Cordis 插件（node-repl 为 ESM），Client 走官方 Web bundle 的 client 入口。
- `README.md`：功能、安装地址与验证/发布说明；行为变了同时更新它。
- 包特有文件按原样保留：node-repl 有 `vendor/<platform>/` 和随包脚本；quota-monitor 有 `client.js`。

旧 `code.host.js` / `code.client.js` / `meta.json` 动态插件格式和 App 设置页的“同步并重载”流程已废弃，不要再新增或照抄。现在由官方 DSH 插件页管理安装、启停与更新。

## 修改与验证

1. 先读该插件现有的文件与 README；注意每个包是否 `"type": "module"`，保持它的模块格式。保留其他会话的改动。
2. 依赖与生命周期沿现有 Cordis 注入（Host 的 `inject` / `ctx.get(...)` / disposer，Client 用真实官方 slot 与服务）；不要造与官方状态平行的来源。需要确认当前 DSH API 时先用 `dsh-doc` 查当前安装版本。
3. 至少运行 `npm run check`（仓库根脚本会检查两个包并做 JS 语法检查）；node-repl 改动还要 `npm run check:node-repl-runtime`。需要真实 Host 装载时在仓库根运行 `npm run verify:official`，可加 `-- --plugin quota-monitor` 或 `node-repl`；它创建隔离 profile 并真实安装/启动，需当前官方 DSH 与 pnpm。只改一个插件时不必跑无关的 App 构建。
4. 发布由包自己的版本和 tag 控制：`package.json` 版本对应推送 `dsh-quota-monitor-v<version>` / `dsh-node-repl-v<version>`，或运行 **Release DSH Plugin** workflow。CI 会打包、跨平台真实安装验证后只发布对应 npm 包，不创建插件 GitHub Release。用户没有要求发布时，不要改版本或发 tag。

两个技能本身位于本仓库的 `skills/<name>/SKILL.md`；`gh skill` 的安装与连接由 agent-settings 管理。
