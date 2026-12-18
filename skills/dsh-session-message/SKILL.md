---
name: dsh-session-message
description: 在 DSH 中启用并使用 session_send_message：按 Hang 对另一个会话的描述（标题或内容）从本地会话索引找到 sessionId，核对目标后发送用户要求的消息并报告回执。用于“跟那个会话说一下”“用官方 send_message 通知某会话”“开启或配置跨会话消息”“找那个会话的 ID”等请求；不用于同一 subagent 树内的 send_message。
license: MIT
---

# 给另一个 DSH 会话发消息

`session_send_message` 是 DSH 普通会话之间的消息工具。同一 subagent 树的 `send_message` 是另一套，只能按 agent 名称发给自己的下属；`list_agents` 也只列自己的 subagent 树，看不到别的普通会话，别拿它找 sessionId。

只有 Hang 明确要求给另一个会话发消息或开启这个工具时才发。工具把文本放进目标收件箱后返回回执，不等待对方执行或回复。

## 1. 确认工具已开启

先看当前可用工具里有没有 `session_send_message`。有就直接进入第 2 步，不用再查配置。当前这台 Mac 的 `desktop` profile 已开启（`~/.dsh/profiles/desktop/cordis.patch.yml` 的 `tool-session-control` 为 `disabled: false`）。

没有这个工具但 Hang 要你用它或要开启它时，它是 profile 级开关，默认关闭，也不按会话单独设置：

- 配置文件是 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`；`$DSH_HOME` 默认 `~/.dsh`，当前 DSH Desktop 的 profile 是 `desktop`。
- 保留文件原有内容，确保有这一项（已有就确认是 `disabled: false`，不要重复添加）：

```yaml
- id: tool-session-control
  disabled: false
```

- 改完需要重启这个 profile；DSH Desktop 由 Electron 管理，退出并重开应用后，在新会话的工具表里看到 `session_send_message` 才算生效。`dsh --profile desktop --dump-config` 会拒绝 desktop profile，不要拿它验证。
- 该工具只存在于 Web 组合（例如 `desktop` / `web`）；`headless`、`sdk`、`sdk-minimal`、`acp` 的 profile 没有 Session 控制器，配了也不会出现。
- 开启后这个 profile 里任何能看见它的 Agent 都能给任意普通会话发消息；只在用户要求时开。它没有其它 Config 字段。

## 2. 从 Hang 的话找 sessionId

`sessionId` 的形式是 `session-<uuid>`，也就是 `$DSH_HOME/sessions/<工作区目录>/session-<uuid>/` 的目录名；标题不是 ID。若 Hang 或上下文已经给出 `session-...`，直接用它。

Hang 通常直接引用会话标题（如「豆瓣、酷安启动适配」），或给一句描述。从他的话里取两三个关键字，用随 skill 的脚本查本地会话索引，不要自己翻 app.asar 或重新写解压脚本：

```sh
python3 "$HOME/.agents/skills/dsh-session-message/scripts/find_session.py" 豆瓣 酷安
python3 "$HOME/.agents/skills/dsh-session-message/scripts/find_session.py" 安装最新改动之后 设备信息X
```

- 多个词是“都要命中”；省略查询词会列出最近会话。默认显示 10 条，可用 `--limit 20`。脚本帮助见 `--help`。它优先读 DSH 的 session projection 缓存，缺标题时回退读会话日志的 `session/title` 事件；对目标会话的 goal 和首条提示也会匹配。
- 输出行依次是：sessionId | 标题 | 更新时间 | 工作目录；归档的会标 `[已归档]`。脚本发现多个候选时会按标题命中优先、再按最近更新排序。
- 若命中多个、只匹配到相近词、或者结果里看不到目标：把 2–3 个候选的标题和 sessionId 列给 Hang 确认，别猜着发。也可以去掉关键词列最近会话，按标题或工作目录判断。
- 标了 `[已归档]` 的会话不能直接发：先在 Web UI 取消归档；工具不替你恢复归档状态。

## 3. 发送并核对回执

确认目标后调用：

```json
{"session_id": "session-...", "message": "用户让我转告：..."}
```

- `message` 要忠实传达用户的原意，说明是用户让你转告的；不要把猜测写成用户的话。
- 成功的返回是 `{message_id}`。它只证明消息已进入该会话的收件箱，不证明对方已经执行、回复或同意；向 Hang 报告目标会话的标题/sessionId 和 message_id，不要等待或轮询回复。
- 工具不幂等。没有拿到成功回执时不要自动重发；先看清错误或让 Hang 判断。
- 常见拒绝：`SESSION_MESSAGE_SELF` 是发给了自己；`SESSION_MESSAGE_ARCHIVED` 是目标已归档；`SESSION_MESSAGE_SUBAGENT_OWNED` 是目标属于 subagent，应改用自己 subagent 树内的 `send_message`；`session/not-found` 是 sessionId 不对，回到第 2 步重查。
- 只有文本，不能带附件；接收方看到的是 `Session <你所在会话的 id> sent a message: ...`，发送者身份由运行时给出，无法覆盖。

这份流程依据编写时安装的 DSH 0.3.0-rc.2：`session-control` 用户文档和 `@deepseek-ai/dsh-tool-session-control` 的 README。若升级后工具名、配置或错误码变了，载入 `dsh-doc` 核对安装版本并更新本 skill。
