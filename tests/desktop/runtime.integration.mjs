// 真实 npm、DSH HTTP 鉴权与进程边界；需要网络，不使用模型或用户 profile。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const resources = path.resolve(process.argv[2])
const { DesktopRuntime } = await import(pathToFileURL(path.join(resources, 'runtime.mjs')))
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-runtime-integration-'))
const data = path.join(directory, 'data')
const state = path.join(directory, 'state')
const dshHome = path.join(directory, 'dsh')
const events = []
const runtime = new DesktopRuntime({ resources, data, state, dshHome, send: event => events.push(event) })
const readJSON = async filename => JSON.parse(await fs.readFile(filename, 'utf8'))

async function authenticate(ready) {
  const response = await fetch(ready.url, { redirect: 'manual' })
  assert.equal(response.status, 303, '一次性令牌应换取会话 cookie')
  const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  assert.ok(cookie, 'DSH 应返回鉴权 cookie')
  await pageWithCookie(ready, cookie)
  return cookie
}

async function pageWithCookie(ready, cookie) {
  const page = await fetch(new URL('/', ready.url), { headers: { Cookie: cookie } })
  assert.equal(page.status, 200)
  assert.match(await page.text(), /<html/u)
}

try {
  await runtime.start()
  await runtime.check(true)
  const initial = events.find(event => event.type === 'ready')
  assert.ok(initial, '应观察到真实 DSH 启动')
  const cookie = await authenticate(initial)
  console.log(`已启动并鉴权：DSH ${initial.version}`)
  const sentinel = randomUUID()
  await fs.writeFile(path.join(dshHome, 'update-integration.txt'), sentinel)
  const plugin = fileURLToPath(new URL('../../plugins/quota-monitor', import.meta.url))
  const packed = JSON.parse(await runtime.run(runtime.npm, ['pack', plugin, '--pack-destination', directory, '--json'], 'plugin-install'))
  await runtime.run(runtime.cli(), ['plugin', '--profile', 'web', 'add', path.join(directory, packed[0].filename)], 'plugin-install')
  const before = await readJSON(path.join(dshHome, 'profiles/web/package.json'))
  // 同一目录不能被另一个窗口同时接管。
  const competitor = new DesktopRuntime({ resources, data, state, dshHome, send() {} })
  await assert.rejects(competitor.start(), /已有运行中的/u)
  await competitor.stop()
  await runtime.command({ action: 'channel', channel: 'preview' })
  assert.equal(runtime.status.phase, 'available', '此安装试验要求官方 next 频道高于随包 seed；两者相同时需更新试验的起点版本')
  const expected = runtime.status.version
  console.log(`准备从 npm 下载 ${expected}；日志：${state}/download.log`)
  const oldPid = runtime.server.pid
  await runtime.command({ action: 'download' })
  assert.equal(runtime.status.phase, 'ready', JSON.stringify(runtime.status))
  const progress = events.filter(event => event.type === 'update' && event.phase === 'downloading' && Number.isFinite(event.percent))
  assert.ok(progress.some(event => event.percent > 0 && event.percent < 100), '真实核心安装必须报告中间进度，不能始终为 0%')
  assert.ok(events.some(event => event.type === 'update' && event.phase === 'verifying'), '下载完成后必须进入版本核验阶段')
  console.log(`已观察到真实安装进度：${progress[0].percent}% → ${progress.at(-1).percent}%，随后进入版本核验。`)
  console.log('下载和版本核验完成，正在切换底层服务。')
  assert.equal(runtime.server.pid, oldPid, '下载不应中断当前服务')
  await pageWithCookie(initial, cookie)
  await assert.rejects(fs.access(path.join(data, 'current.json')), { code: 'ENOENT' }, '下载不应切换生效版本')
  await runtime.command({ action: 'install' })
  await runtime.check(true)
  const ready = events.filter(event => event.type === 'ready').at(-1)
  assert.equal(ready.version, expected)
  assert.notEqual(runtime.server.pid, oldPid, '确认后应重启底层服务')
  assert.throws(() => process.kill(oldPid, 0), { code: 'ESRCH' }, '旧服务必须退出')
  await authenticate(ready)
  assert.equal(await fs.readFile(path.join(dshHome, 'update-integration.txt'), 'utf8'), sentinel)
  const after = await readJSON(path.join(dshHome, 'profiles/web/package.json'))
  const pluginName = '@hanger-source/dsh-quota-monitor'
  assert.equal(after.dependencies[pluginName], before.dependencies[pluginName], '核心更新不应替换用户安装的插件')
  assert.ok(after.dsh.profile.bundles.includes(pluginName), '已安装插件应继续启用')
  await runtime.stop()
  // 再启动仍读取用户目录的新版；不会退回随壳 seed。
  const restartedEvents = []
  const restarted = new DesktopRuntime({ resources, data, state, dshHome, send: event => restartedEvents.push(event) })
  try {
    await restarted.start()
    assert.equal(restartedEvents.find(event => event.type === 'ready').version, expected)
    await authenticate(restartedEvents.find(event => event.type === 'ready'))
  } finally { await restarted.stop() }
  const log = await fs.readFile(path.join(state, 'server.log'), 'utf8')
  assert.ok(log.includes('?token=<redacted>'))
  assert.ok(!log.includes(new URL(initial.url).searchParams.get('token')), '日志不得保存启动令牌')
  console.log(`已验证：${initial.version} → ${expected}，HTTP 鉴权、下载不中断、确认后切换、数据保留、再次启动与进程清理。`)
} finally {
  await runtime.stop()
  console.log(`试验现场：${directory}`)
}
