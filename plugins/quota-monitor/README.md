# quota-monitor

侧边栏底部用量/余额监视器，是一个正式的 Host + Client DSH Bundle。

## 功能

- 根据当前会话 `modelDirectories.directoryFor(sessionId).store.current.provider` 匹配数据源；provider 命名差异由 `SOURCES` 别名覆盖（如 `deepseek-official` → DeepSeek 官方）：
  - **OpenCode Go（订阅型）**：`小时 / 本周 / 本月` 三档用量百分比 + 迷你进度条 + 剩余倒计时
  - **DeepSeek 官方（充值型）**：`余额 ¥xx.xx`（原样精度）
- UI：侧边栏底部「插件 / 用量 / 设置」三行中的用量面板；名称加粗与更新时间同行；OpenCode Go 与 DeepSeek 两个数据源在 host 启动时预热并按 provider 共享缓存。当前 provider 每 30 秒刷新，非当前 provider 最多 5 分钟刷新一次；切换立即显示最近快照并异步拉新，并发刷新合并成一次请求。

## 数据源

| 数据源 | 密钥 ref（credentials 服务） | 接口 |
|---|---|---|
| OpenCode Go | `OPENCODE_API_KEY` | `GET https://opencode.ai/zen/go/v1/usage` |
| DeepSeek 官方 | `DEEPSEEK_API_KEY` | `GET https://api.deepseek.com/user/balance` |

百分比为官方接口整数口径（公开接口无小数精度）；金额原样小数。

## 安装

运行要求：**DSH ≥ 0.3.0-rc.1**，使用新版 WebServer 鉴权接口；不设置版本上限。

在官方插件页添加 npm 包名 `@hanger-source/dsh-quota-monitor`，或指定 GitHub 子目录：

```text
github:hanger-source/dsh-native#main&path:/plugins/quota-monitor
```

命令行需指定实际使用的 profile：

```bash
dsh plugin --profile web add @hanger-source/dsh-quota-monitor
```

插件独立安装和管理，不需要总 bundle。不设置 DSH 版本号上限。

## 发布

包名：`@hanger-source/dsh-quota-monitor`

版本由本目录的 `package.json` 独立管理。推送 `dsh-quota-monitor-v<version>` 标签，或在 GitHub Actions 手动运行 **Release DSH Plugin** 并选择 `quota-monitor`，通过验证后只发布到 npm。GitHub 仓库提供源码和子目录安装，不创建插件 Release。

Host 通过自己的 `/api/hanger/quota` 路由向 Client 返回 JSON，不依赖动态插件的 `harness.handle/host.call` 通道。
