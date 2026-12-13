// 使用真实 npm 和 DSH 进程验证更新失败；不下载核心，不接触用户 profile。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const resources = path.resolve(process.argv[2])
const { DesktopRuntime } = await import(pathToFileURL(path.join(resources, 'runtime.mjs')))
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-update-failure-'))
const events = []
const runtime = new DesktopRuntime({
  resources, data: path.join(directory, 'data'), state: path.join(directory, 'logs'),
  dshHome: path.join(directory, 'dsh'), send: event => events.push(event),
})
try {
  await runtime.acquire()
  const require = createRequire(path.join(runtime.seed, 'package.json'))
  runtime.semver = require('semver')
  runtime.version = await runtime.packageVersion(runtime.seed)
  runtime.directory = runtime.seed
  const slot = randomUUID()
  const prepared = path.join(runtime.data, 'versions', slot)
  await fs.mkdir(prepared, { recursive: true })
  await fs.symlink(path.join(runtime.seed, 'node_modules'), path.join(prepared, 'node_modules'))
  await fs.copyFile(path.join(runtime.seed, 'package.json'), path.join(prepared, 'package.json'))
  const profile = path.join(runtime.dshHome, 'profiles/web')
  await fs.mkdir(profile, { recursive: true })
  await fs.writeFile(path.join(profile, 'package.json'), JSON.stringify({
    private: true, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
  }))
  await fs.writeFile(path.join(profile, 'cordis.yml'), '[]\n')
  await fs.writeFile(path.join(profile, 'cordis.patch.yml'),
    '- id: agent-loop\n  config:\n    maxParallelToolCalls: 0\n')
  runtime.prepared = { slot, directory: prepared, version: runtime.version }
  runtime.publish('ready', { version: runtime.version })
  await runtime.install()
  assert.equal(runtime.status.phase, 'error')
  assert.equal(runtime.status.operation, 'install')
  assert.ok(events.some(event => event.type === 'error' && /服务启动失败/u.test(event.message)),
    '核心启动失败必须通知原生窗口，不能只向失联页面发送更新状态')
  assert.ok(!events.some(event => event.type === 'ready'), '无效配置不能被报告为已启动')
  assert.equal(runtime.server, undefined, '失败后不能留下服务进程')
  assert.deepEqual(JSON.parse(await fs.readFile(runtime.pointer, 'utf8')), { slot },
    '失败应保持明确错误，不自动切回旧核心')
  const log = await fs.readFile(path.join(runtime.state, 'server.log'), 'utf8')
  assert.match(log, /maxParallelToolCalls/u, '必须确实触发 DSH 配置验证，而不是其他启动错误')
  console.log('已验证：真实核心配置失败会通知原生窗口，无残留服务、无自动回退。')

  const npmWork = path.join(directory, 'npm')
  await fs.mkdir(npmWork)
  await fs.writeFile(path.join(npmWork, 'package.json'), JSON.stringify({
    private: true, dependencies: { semver: require('semver/package.json').version },
  }))
  const progress = []
  await runtime.run(runtime.npm,
    ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], 'npm',
    npmWork, 60_000, event => progress.push(event.percent))
  assert.ok(progress.some(percent => percent > 0 && percent < 100),
    `真实 npm 安装应报告中间进度，实际收到：${JSON.stringify(progress)}`)
  assert.equal(progress.at(-1), 100, '真实 npm 安装应报告完成')
  console.log(`已验证：真实 npm 安装进度 ${progress.join(' → ')}。`)
} finally {
  await runtime.stop()
  console.log(`试验现场：${directory}`)
}
