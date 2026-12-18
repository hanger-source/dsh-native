---
name: dsh-plugin-install
description: 安装、启用或更新 hanger-source/dsh-native 发布的 DSH 插件（余量查询 quota-monitor、Node REPL node-repl）。用于“安装余量插件或 Node REPL”“把 dsh-native 插件装上/更新”的请求，确定正确的官方插件页入口、npm 包名和 GitHub 子目录地址。
license: MIT
---

# 安装或更新 dsh-native 插件

仓库：https://github.com/hanger-source/dsh-native 。两个插件都是独立的官方 DSH bundle；不要安装已废弃的旧总包，也不要 clone 仓库后手工“同步并重载”。

| 插件 | npm 包名 | GitHub 子目录地址 |
|---|---|---|
| quota-monitor（余量查询） | `@hanger-source/dsh-quota-monitor` | `github:hanger-source/dsh-native#main&path:/plugins/quota-monitor` |
| node-repl（每 Agent 的 Node REPL） | `@hanger-source/dsh-node-repl` | `github:hanger-source/dsh-native#main&path:/plugins/node-repl` |

## 安装

- 官方 Electron Desktop 或手工 CLI profile 用 `--profile desktop`；dsh-native 原生壳自己用 `web`。按实际正在使用的 profile 填，不要混用。
- 用户入口是官方 DSH 的「插件 → 添加插件」：输入 npm 包名，或上面的 GitHub 子目录地址。
- 命令行等价于：

```bash
dsh plugin --profile desktop add @hanger-source/dsh-node-repl
dsh plugin --profile desktop add 'github:hanger-source/dsh-native#main&path:/plugins/quota-monitor'
```

- 两个插件独立安装、独立升级、独立设置版本，不绑定完整版本；quota-monitor 要求 DSH ≥ 0.3.0-rc.1，node-repl 不设版本上限。
- 需要固定来源时，把 `main` 换成 40 位完整 commit（`github:hanger-source/dsh-native#<commit>&path:/plugins/<key>`）；完整 commit 有官方来源的版本更新入口，分支/tag 没有同样的更新保证。
- 若 profile 还装着旧总包 `@hanger-source/hang-dsh-plugins`，先在官方插件页卸载它，再单独安装需要的插件；不要同时启用旧总包与独立包，也不再安装 conversation 组件。

## 验证

在官方插件页确认目标插件已启用且显示正常状态/版本；安装不等同于已经验证用户场景。

开发或发布时在仓库根验证（`npm run verify:official` 会创建隔离 profile，真实安装并启动 Host 检查组合；需要当前官方 DSH 与 pnpm）：

```bash
npm run check
npm run verify:official
```

需要只验一个包时追加 `-- --plugin quota-monitor` 或 `-- --plugin node-repl`；环境变量与其它参数见仓库 README 的「开发与验证」。
