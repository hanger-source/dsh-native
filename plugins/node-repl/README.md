# Node REPL

正式 DSH Host Bundle。安装后直接由 web profile 装入 Cordis，并注册：

- `mcp__node_repl__js`
- `mcp__node_repl__js_add_node_module_dir`
- `mcp__node_repl__js_reset`

插件将工具注册到每个会话自己的 `agent.ctx.tools`。某个会话第一次调用 REPL 工具时，才以该会话的工作目录启动一份独立 MCP server；同一会话持续复用自己的 JavaScript 内核，不同会话之间不会共享变量、模块路径或 `js_reset`。

Node 内核直接复用当前 DSH Host 的 Node runtime。官方 Desktop Host 是 Electron 时，插件通过 `ELECTRON_RUN_AS_NODE=1` 使用当前 App 可执行文件；CLI Host 则直接使用当前 Node 可执行文件，不依赖系统 `PATH` 中另行安装 `node`。

MCP 返回图片时，插件通过 Cordis 的 `attachments` capability 将原始 base64 图片持久化，工具结果和后续模型请求只携带 DSH 附件引用。

MCP runtime 从 OpenAI 官方 ChatGPT 桌面应用中提取，并按当前系统选择随插件固定的可执行文件。目前支持 macOS arm64、Windows x64 和 Linux x64；来源版本、校验信息和 SHA-256 记录在对应 `vendor/<platform>/manifest.json`。Linux 的 runtime 取自本地 ChatGPT Linux 应用包，使用原生 ELF 可执行文件，不需要用户另外安装 Node REPL；本地安装包未独立验证发布者签名。

## 安装与管理

在官方插件页单独添加本包。GitHub 安装地址：

```text
github:hanger-source/dsh-native#main&path:/plugins/node-repl
```

npm 包名为 `@hanger-source/dsh-node-repl`，也可直接通过包名安装。命令行明确指定实际使用的 profile：

```bash
dsh plugin --profile web add 'github:hanger-source/dsh-native#main&path:/plugins/node-repl'
dsh plugin --profile web add @hanger-source/dsh-node-repl
```

不依赖总 bundle，不设置 DSH 版本号白名单或上限。官方插件页负责启停、卸载和版本更新。

官方 MCP 连接器管理的是 Host 级连接，调用时不传递 Agent 身份。直接接入会让不同会话共享内核；本插件保留每个 Agent 的独立生命周期，通过插件页管理，不在全局 MCP 连接器列表里注册共享内核。

## 发布

推送 `dsh-node-repl-v<version>`，或手动运行 **Release DSH Plugin** 并选择 `node-repl`。版本来自本目录 `package.json`，与壳和余量插件独立。产物只发布到 npm，不创建插件 GitHub Release。
