import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

import { createNodeReplClient } from './mcp-client.js'
import { createResultAdapter } from './result-adapter.js'
import { NODE_REPL_TOOL_SPECS } from './tool-specs.js'

const packageDirectory = dirname(fileURLToPath(import.meta.url))
const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
const packageVersion = JSON.parse(readFileSync(join(packageDirectory, 'package.json'), 'utf8')).version

function resolveRuntimeCommand() {
  const runtimeFiles = {
    'darwin-arm64': 'node_repl',
    'win32-x64': 'node_repl.exe',
    'linux-x64': 'node_repl',
  }
  const platform = `${process.platform}-${process.arch}`
  const runtimeFile = runtimeFiles[platform]
  if (!runtimeFile) throw new Error(`node-repl: 不支持当前平台 ${platform}`)
  return join(packageDirectory, 'vendor', platform, runtimeFile)
}

function resolveHostNodeRuntime() {
  const electron = typeof process.versions.electron === 'string'
  return {
    command: process.execPath,
    env: electron ? { ELECTRON_RUN_AS_NODE: '1' } : {},
    electron,
  }
}

function createAgentRuntime(ctx, options) {
  let disposed = false
  let client = null
  let clientPromise = null

  async function createClient() {
    const created = await createNodeReplClient(ctx, {
      command: options.command,
      hostNode: options.hostNode,
      cwd: options.agent.session.header.cwd ?? dshHome,
      sessionId: options.agent.id,
      version: packageVersion,
      expectedTools: NODE_REPL_TOOL_SPECS,
    })
    if (disposed) {
      await created.dispose()
      throw new Error('node-repl: 会话 REPL 已关闭')
    }
    client = created
    void created.done.finally(() => {
      if (client === created) {
        client = null
        clientPromise = null
      }
    }).catch(() => {})
    return created
  }

  function getClient() {
    if (disposed) return Promise.reject(new Error('node-repl: 会话 REPL 已关闭'))
    if (!clientPromise) {
      clientPromise = createClient().catch((error) => {
        clientPromise = null
        throw error
      })
    }
    return clientPromise
  }

  const toolDisposers = []
  try {
    for (const tool of NODE_REPL_TOOL_SPECS) {
      toolDisposers.push(options.agent.ctx.tools.register({
        name: 'mcp__node_repl__' + tool.name,
        description: tool.description,
        parameters: tool.parameters,
        timeoutMs: 300000,
        output: { schema: {}, render: options.resultAdapter.render },
        async execute(args, exec) {
          if (exec.agent !== options.agent) throw new Error('node-repl: 工具执行会话与注册会话不一致')
          const activeClient = await getClient()
          const result = await activeClient.call(tool.name, args, exec.signal)
          if (result && result.isError === true) throw new Error(options.resultAdapter.resultText(result))
          return options.resultAdapter.persistResultImages(result)
        },
      }))
    }
  } catch (error) {
    for (const dispose of toolDisposers.reverse()) dispose()
    throw error
  }

  console.log('node-repl: 已为会话注册工具', options.agent.id, 'tools=' + toolDisposers.length)

  return {
    async turnEnded(turn, signal) {
      if (!clientPromise) return
      const activeClient = await clientPromise
      if (!activeClient.hasTool('turn_ended')) return
      await activeClient.call('turn_ended', {
        hook_event_name: 'Stop',
        session_id: options.agent.id,
        turn_id: String(turn),
      }, signal)
    },
    async dispose() {
      if (disposed) return
      disposed = true
      for (const disposeTool of toolDisposers.reverse()) disposeTool()
      const creating = clientPromise
      clientPromise = null
      client = null
      if (!creating) return
      let activeClient
      try {
        activeClient = await creating
      } catch {
        return
      }
      try {
        await activeClient.dispose()
      } catch (error) {
        console.error('node-repl: 会话 REPL 清理失败', options.agent.id, String((error && error.message) || error))
      }
    },
  }
}

const plugin = {
  name: 'node-repl',
  inject: ['agents', 'subprocess', 'timer', 'tools', 'attachments'],
  async apply(ctx) {
    const command = resolveRuntimeCommand()
    const hostNode = resolveHostNodeRuntime()
    const attachments = ctx.get('attachments')
    if (!attachments) throw new Error('node-repl: attachments 服务不可用')
    const resultAdapter = createResultAdapter(ctx, { attachments, hostNode, dshHome })
    console.log('node-repl: 使用 Host Node runtime', {
      command: hostNode.command,
      electronRunAsNode: hostNode.electron,
    })
    const runtimes = new Map()
    let stopping = false

    function install(agent) {
      if (stopping || runtimes.has(agent)) return
      let runtime
      const cleanup = agent.ctx.effect(() => {
        runtime = createAgentRuntime(ctx, { agent, command, hostNode, resultAdapter })
        return async () => {
          try {
            await runtime.dispose()
          } finally {
            if (runtimes.get(agent)?.cleanup === cleanup) runtimes.delete(agent)
          }
        }
      }, 'node-repl.session-runtime()')
      runtimes.set(agent, { runtime, cleanup })
    }

    ctx.effect(() => {
      const stopCreated = ctx.on('agent/created', ({ agent }) => install(agent))
      const stopTurnEnded = ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
        await runtimes.get(agent)?.runtime.turnEnded(turn, signal)
      })
      for (const agent of ctx.agents.list()) install(agent)
      return async () => {
        stopping = true
        stopCreated()
        stopTurnEnded()
        const cleanups = [...runtimes.values()].map(value => value.cleanup)
        runtimes.clear()
        await Promise.allSettled(cleanups.map(cleanup => Promise.resolve(cleanup())))
      }
    }, 'node-repl.lifecycle()')
  },
}

export const inject = plugin.inject
export const apply = plugin.apply
