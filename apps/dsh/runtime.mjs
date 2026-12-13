// 原生壳通过私有 stdin/stdout 管道控制运行时；网页没有安装权限。
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createShortcuts } from './shortcuts.mjs'

const registry = 'https://registry.npmjs.org'
const tags = { stable: 'latest', preview: 'next' }
const baseInterval = 600_000
const maxInterval = 3_600_000
const redact = text => text.replace(/([?&]token=)[^\s&]+/g, '$1<redacted>')
const readJSON = async filename => JSON.parse(await fs.readFile(filename, 'utf8'))
const exists = async filename => fs.access(filename).then(() => true, error => {
  if (error.code === 'ENOENT') return false
  throw error
})

async function writeJSON(filename, value) {
  const temporary = `${filename}.${randomUUID()}.tmp`
  await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  await fs.rename(temporary, filename)
}

export class DesktopRuntime {
  constructor({ resources, data, state, dshHome, send }) {
    Object.assign(this, { resources, data, state, dshHome, send })
    this.node = path.join(resources, 'node/bin/node')
    this.npm = path.join(resources, 'node/lib/node_modules/npm/bin/npm-cli.js')
    this.seed = path.join(resources, 'runtime')
    this.pointer = path.join(data, 'current.json')
    this.settingsPath = path.join(data, 'updates.json')
    this.channel = 'stable'
    this.status = { phase: 'idle' }
    this.operations = new Set()
    this.delay = baseInterval
    this.nextCheck = -Infinity
  }

  async log(name, text) {
    await fs.appendFile(path.join(this.state, `${name}.log`), redact(text), { mode: 0o600 })
  }

  publish(phase, extra = {}) {
    this.status = { phase, currentVersion: this.version, channel: this.channel, ...extra }
    this.send({ type: 'update', ...this.status })
    return this.status
  }

  environment(directory = this.directory) {
    return { ...process.env, DSH_HOME: this.dshHome,
      PATH: [path.join(this.resources, 'node/bin'), path.join(directory, 'node_modules/.bin'), process.env.PATH].join(path.delimiter) }
  }

  async acquire() {
    await fs.mkdir(this.data, { recursive: true, mode: 0o700 })
    await fs.mkdir(this.state, { recursive: true, mode: 0o700 })
    this.lock = path.join(this.data, 'runtime.lock')
    try {
      await fs.mkdir(this.lock)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const { pid } = await readJSON(path.join(this.lock, 'owner.json'))
      if (!Number.isInteger(pid) || pid <= 0) throw new Error('运行时锁损坏，请查看 runtime.lock。')
      try {
        process.kill(pid, 0)
      } catch (probe) {
        if (probe.code !== 'ESRCH') throw probe
        await this.trash(this.lock)
        await fs.mkdir(this.lock)
        await this.log('updates', `回收已退出进程 ${pid} 的运行时锁。\n`)
      }
      if (await exists(path.join(this.lock, 'owner.json'))) throw new Error('此数据目录已有运行中的 Harness 窗口。')
    }
    await writeJSON(path.join(this.lock, 'owner.json'), { pid: process.pid })
    this.ownsLock = true
  }

  async trash(filename) {
    const destination = path.join(this.data, '.trash')
    await fs.mkdir(destination, { recursive: true })
    await fs.rename(filename, path.join(destination, `${path.basename(filename)}-${randomUUID()}`))
  }

  async start() {
    await this.acquire()
    if (await exists(this.settingsPath)) {
      const settings = await readJSON(this.settingsPath)
      if (!(settings.channel in tags)) throw new Error('更新频道无效，请检查 updates.json。')
      this.channel = settings.channel
    }
    this.directory = this.seed
    if (await exists(this.pointer)) {
      const { slot } = await readJSON(this.pointer)
      if (typeof slot !== 'string' || !/^[0-9a-f-]{36}$/.test(slot)) throw new Error('运行时路径无效，请检查 current.json。')
      this.directory = path.join(this.data, 'versions', slot)
    }
    // semver 是随壳分发的工具依赖，不从待升级的 DSH 中加载。
    this.semver = createRequire(path.join(this.seed, 'package.json'))('semver')
    this.version = await this.packageVersion(this.directory)
    await this.removeOldManagement()
    await this.startServer()
    if (!this.stopping) void this.check()
  }

  async packageVersion(directory) {
    const manifest = await readJSON(path.join(directory, 'node_modules/@deepseek-ai/dsh/package.json'))
    if (!this.semver.valid(manifest.version)) throw new Error('官方 DSH 包缺少有效版本。')
    return manifest.version
  }

  async removeOldManagement() {
    const profile = path.join(this.dshHome, 'profiles/web')
    if (!await exists(path.join(profile, 'package.json'))) return
    const manifest = await readJSON(path.join(profile, 'package.json'))
    const bundles = manifest.dsh?.profile?.bundles ?? []
    const declared = name => name in (manifest.dependencies ?? {}) || bundles.includes(name)
    const names = ['@hanger/dsh-desktop-runtime', '@hanger-source/dsh-desktop-runtime'].filter(declared)
    const manager = '@hanger-source/hang-dsh-plugins'
    // 这个名字现在也用于标准功能 bundle，只识别旧目录管理器的实际产物。
    if (declared(manager) && await exists(path.join(profile, 'node_modules', manager, 'host/reconcile.js'))) names.push(manager)
    if (!names.length) return
    const backup = path.join(this.data, 'profile-backups', randomUUID())
    await fs.cp(profile, backup, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
    await this.log('updates', `退出旧管理组件：${names.join(', ')}；profile 备份：${backup}\n`)
    await this.run(this.cli(), ['plugin', '--profile', 'web', 'remove', ...names], 'migration')
  }

  cli(directory = this.directory) {
    return path.join(directory, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
  }

  async run(script, args, logName, directory = this.directory, timeoutMs = 120_000, onProgress) {
    if (this.stopping) throw new Error('窗口正在退出。')
    const imports = onProgress ? ['--import', pathToFileURL(path.join(this.resources, 'npm-progress.mjs')).href] : []
    const child = spawn(this.node, [...imports, script, ...args], {
      cwd: directory, env: this.environment(directory), detached: true,
      stdio: ['ignore', 'pipe', 'pipe', ...(onProgress ? ['pipe'] : [])],
    })
    this.operations.add(child)
    const progress = onProgress ? createInterface({ input: child.stdio[3] }) : undefined
    progress?.on('line', line => onProgress(JSON.parse(line)))
    let output = ''
    let logWrites = Promise.resolve()
    const consume = (chunk, capture) => {
      if (capture) output = (output + chunk).slice(-65_536)
      logWrites = logWrites.then(() => this.log(logName, chunk.toString()))
    }
    child.stdout.on('data', chunk => consume(chunk, true))
    child.stderr.on('data', chunk => consume(chunk, false))
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; this.killGroup(child, 'SIGKILL') }, timeoutMs)
    try {
      await new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('close', (code, signal) => code === 0 ? resolve() : reject(new Error(`${timedOut ? '命令超时' : '命令失败'}（${signal ?? code}），请查看 ${logName}.log。`)))
      })
      await logWrites
      return output
    } finally {
      clearTimeout(timer)
      progress?.close()
      await logWrites
      this.operations.delete(child)
    }
  }

  killGroup(child, signal) {
    if (!child?.pid) return
    try { process.kill(-child.pid, signal) } catch (error) { if (error.code !== 'ESRCH') throw error }
  }

  async startServer() {
    if (this.stopping) return
    await fs.mkdir(this.dshHome, { recursive: true, mode: 0o700 })
    const child = spawn(this.node, [this.cli(), '--profile', 'web', '--no-open', '--port', '0'], {
      cwd: this.data, env: this.environment(), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    this.server = child
    child.once('error', () => {})
    this.serverExit = new Promise(resolve => child.once('close', resolve))
    const lines = createInterface({ input: child.stdout })
    let logWrites = Promise.resolve()
    const log = text => { logWrites = logWrites.then(() => this.log('server', text)) }
    child.stderr.on('data', chunk => log(chunk.toString()))
    await new Promise((resolve, reject) => {
      let ready = false
      const timer = setTimeout(() => reject(new Error('DSH 启动超时，请查看 server.log。')), 90_000)
      child.once('error', error => { clearTimeout(timer); reject(error) })
      lines.on('line', line => {
        log(line + '\n')
        const match = line.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/)
        if (!ready && match) {
          ready = true
          clearTimeout(timer)
          this.send({ type: 'ready', url: match[0], version: this.version })
          resolve()
        }
      })
      child.once('close', code => {
        clearTimeout(timer)
        log(`DSH 进程退出：${code}\n`)
        const owned = this.server === child
        if (owned) {
          this.server = undefined
          this.killGroup(child, 'SIGKILL')
        }
        if (!ready) reject(new Error(`DSH 启动失败（${code}），请查看 server.log。`))
        else if (owned && !this.stopping) this.send({ type: 'error', message: `DSH 服务退出（${code}），请重新启动。` })
      })
    })
  }

  async stopServer() {
    this.shortcuts?.dispose()
    this.shortcuts = undefined
    const child = this.server
    this.server = undefined
    if (!child) return
    this.killGroup(child, 'SIGTERM')
    const timer = setTimeout(() => this.killGroup(child, 'SIGKILL'), 5000)
    await this.serverExit
    clearTimeout(timer)
    // 父进程先退出时，也结束属于本窗口的其他子进程。
    this.killGroup(child, 'SIGKILL')
  }

  async check(force = false) {
    if (this.stopping || ['downloading', 'verifying', 'ready', 'installing'].includes(this.status.phase)) return this.status
    if (this.checking) return this.checking
    if (!force && performance.now() < this.nextCheck) return this.status
    clearTimeout(this.timer)
    this.checking = (async () => {
      this.publish('checking')
      try {
        const text = await this.run(this.npm, ['view', `@deepseek-ai/dsh@${tags[this.channel]}`, 'version', '--json', `--registry=${registry}`, '--fetch-retries=0', '--fetch-timeout=30000'], 'updates')
        const version = JSON.parse(text)
        if (!this.semver.valid(version)) throw new Error('npm 返回了无效的 DSH 版本。')
        this.candidate = this.semver.gt(version, this.version) ? version : undefined
        this.delay = baseInterval
        await this.log('updates', `检查 ${this.channel}：当前 ${this.version}，远端 ${version}\n`)
        return this.publish(this.candidate ? 'available' : 'idle', { version: this.candidate })
      } catch (error) {
        this.delay = Math.min(maxInterval, this.delay * 2)
        await this.log('updates', `检查失败：${error.message}\n`)
        return this.publish('error', { operation: 'check', message: error.message })
      } finally {
        this.checking = undefined
        if (!this.stopping) {
          const delay = Math.min(maxInterval, this.delay * (0.8 + Math.random() * 0.4))
          this.nextCheck = performance.now() + delay
          this.timer = setTimeout(() => void this.check(true), delay)
        }
      }
    })()
    return this.checking
  }

  async download() {
    if (this.status.phase !== 'available' || !this.candidate) throw new Error('请先检查更新。')
    clearTimeout(this.timer)
    const version = this.candidate
    const slot = randomUUID()
    const directory = path.join(this.data, 'versions', slot)
    this.publish('downloading', { version })
    try {
      await fs.mkdir(directory, { recursive: true })
      const seed = await readJSON(path.join(this.seed, 'package.json'))
      await writeJSON(path.join(directory, 'package.json'), { private: true, dependencies: {
        '@deepseek-ai/dsh': version, pnpm: seed.dependencies.pnpm,
      } })
      await this.run(this.npm, ['install', '--omit=dev', '--no-audit', '--no-fund', `--registry=${registry}`,
        '--fetch-retries=0', '--fetch-timeout=60000'], 'download', directory, 1_800_000,
      ({ percent }) => this.publish('downloading', { version, percent }))
      this.publish('verifying', { version })
      const installed = await this.packageVersion(directory)
      const reported = (await this.run(this.cli(directory), ['--version'], 'download', directory)).trim()
      if (installed !== version || reported !== version) throw new Error('下载后的 DSH 版本核验失败。')
      this.prepared = { slot, directory, version }
      return this.publish('ready', { version })
    } catch (error) {
      if (await exists(directory)) await this.trash(directory)
      await this.log('updates', `下载 ${version} 失败：${error.message}\n`)
      return this.publish('error', { operation: 'download', message: error.message })
    }
  }

  async install() {
    if (this.status.phase !== 'ready' || !this.prepared) throw new Error('新版尚未下载完成。')
    const prepared = this.prepared
    this.publish('installing', { version: prepared.version })
    try {
      await this.stopServer()
      if (this.stopping) return
      await writeJSON(this.pointer, { slot: prepared.slot })
      this.directory = prepared.directory
      this.version = prepared.version
      this.prepared = undefined
      this.candidate = undefined
      await this.log('updates', `启用官方 DSH ${this.version}\n`)
      await this.startServer()
      this.nextCheck = -Infinity
      this.publish('idle')
      if (!this.stopping) void this.check()
    } catch (error) {
      await this.stopServer()
      await this.log('updates', `启用失败：${error.message}\n`)
      this.publish('error', { operation: 'install', message: error.message })
      this.send({ type: 'error', message: `更新后服务启动失败：${error.message}` })
    }
  }

  async command(command) {
    if (command.action === 'shortcuts') {
      try {
        this.shortcuts ??= await createShortcuts(this.directory, this.data, this.send)
        const value = await this.shortcuts.command(command)
        this.send({ type: 'bridge', id: command.id, value })
      } catch (error) {
        await this.log('shortcuts', `快捷键操作失败：${error.stack}\n`)
        this.send({ type: 'bridge', id: command.id, error: error.message })
      }
      return
    }
    switch (command.action) {
      case 'check': return this.check(true)
      case 'wake': return this.check()
      case 'download': return this.download()
      case 'install': return this.install()
      case 'channel': {
        if (!(command.channel in tags)) throw new Error('无效更新频道。')
        if (['downloading', 'verifying', 'ready', 'installing'].includes(this.status.phase)) throw new Error('请先完成当前更新。')
        if (this.checking) await this.checking
        await writeJSON(this.settingsPath, { channel: command.channel })
        this.channel = command.channel
        this.candidate = undefined
        return this.check(true)
      }
      default: throw new Error('未知原生菜单命令。')
    }
  }

  async stop() {
    if (this.stopping) return
    this.stopping = true
    this.shortcuts?.dispose()
    clearTimeout(this.timer)
    for (const child of this.operations) this.killGroup(child, 'SIGKILL')
    await this.stopServer()
    if (this.ownsLock) {
      await this.trash(this.lock)
      this.ownsLock = false
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [data, state, dshHome] = process.argv.slice(2)
  if (!data || !state || !dshHome) throw new Error('缺少 data、state、DSH_HOME 参数。')
  const runtime = new DesktopRuntime({ resources: path.dirname(fileURLToPath(import.meta.url)), data, state, dshHome,
    send: event => process.stdout.write(JSON.stringify(event) + '\n') })
  let stopping
  const stop = () => stopping ??= runtime.stop().finally(() => process.exit(process.exitCode ?? 0))
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  process.stdout.on('error', stop)
  const commands = createInterface({ input: process.stdin })
  let commandTail = Promise.resolve()
  commands.on('close', stop)
  commands.on('line', line => {
    commandTail = commandTail.then(() => runtime.command(JSON.parse(line))).catch(async error => {
      await runtime.log('updates', `原生命令失败：${error.message}\n`)
      runtime.publish('error', { operation: 'command', message: error.message })
    })
  })
  try { await runtime.start() } catch (error) {
    await fs.mkdir(state, { recursive: true, mode: 0o700 })
    await runtime.log('server', `启动失败：${error.stack}\n`)
    runtime.send({ type: 'error', message: error.message })
    await runtime.stop()
    process.exitCode = 1
    commands.close()
  }
}
