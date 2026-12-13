import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const { values } = parseArgs({ options: {
  plugin: { type: 'string' }, spec: { type: 'string' }, github: { type: 'string' },
} })
const plugins = { 'quota-monitor': 'hanger-quota-monitor', 'node-repl': 'hanger-node-repl' }
if (values.plugin && !(values.plugin in plugins)) throw new Error('未知插件。')
if (values.spec && !values.plugin) throw new Error('--spec 必须同时指定 --plugin。')
const npm = process.env.npm_execpath
if (!npm) throw new Error('通过 npm run verify:official 运行，以取得 npm CLI。')
const workspace = mkdtempSync(join(tmpdir(), 'dsh-native-plugins-'))
const env = { ...process.env, DSH_HOME: join(workspace, 'dsh'), npm_config_registry: 'https://registry.npmjs.org' }
const run = (command, args, capture = false) => {
  const result = spawnSync(command, args, { cwd: root, env, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} 失败（${result.status}）：\n${result.stdout ?? ''}\n${result.stderr ?? ''}`)
  return result.stdout ?? ''
}
const packageDirectory = process.env.DSH_PACKAGE_DIR ? resolve(process.env.DSH_PACKAGE_DIR)
  : join(run(process.execPath, [npm, 'root', '--global'], true).trim(), '@deepseek-ai/dsh')
const dshManifest = JSON.parse(readFileSync(join(packageDirectory, 'package.json'), 'utf8'))
const cli = join(packageDirectory, typeof dshManifest.bin === 'string' ? dshManifest.bin : dshManifest.bin.dsh)
const selected = values.plugin ? [values.plugin] : Object.keys(plugins)
const packages = join(workspace, 'packages')
mkdirSync(packages)
console.log(`独立插件试验现场：${workspace}`)

for (const plugin of selected) {
  const manifest = JSON.parse(readFileSync(join(root, 'plugins', plugin, 'package.json'), 'utf8'))
  let spec = values.spec
  if (values.github) {
    if (!/^[0-9a-f]{40}$/.test(values.github)) throw new Error('--github 要求完整 Git commit，以确保可重复安装。')
    spec = `github:hanger-source/dsh-native#${values.github}&path:/plugins/${plugin}`
  }
  if (!spec) {
    const packed = JSON.parse(run(process.execPath, [npm, 'pack', join(root, 'plugins', plugin), '--pack-destination', packages, '--json'], true))
    spec = join(packages, packed[0].filename)
  }
  run(process.execPath, [cli, plugin, '--from-default-profile', 'web', '--dump-config'], true)
  run(process.execPath, [cli, 'plugin', '--profile', plugin, 'add', spec, '--save-exact'])
  const installed = join(env.DSH_HOME, 'profiles', plugin, 'node_modules', manifest.name)
  if (plugin === 'node-repl') run(process.execPath, [join(root, 'scripts/check-node-repl-runtime.mjs'), installed])
  const config = run(process.execPath, [cli, plugin, '--dump-config'], true)
  if (!config.includes(plugins[plugin])) throw new Error(`${plugin} 未进入官方组合配置。`)

  const child = spawn(process.execPath, [cli, plugin, '--no-open', '--port', '0'], { env, cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  let timeout
  try {
    const url = await new Promise((resolveURL, reject) => {
      timeout = setTimeout(() => reject(new Error(`Host 启动超时：\n${output}`)), 90_000)
      const consume = chunk => {
        output += chunk
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/)
        if (match) { clearTimeout(timeout); resolveURL(match[0]) }
      }
      child.stdout.on('data', consume)
      child.stderr.on('data', consume)
      child.once('error', reject)
      child.once('exit', code => reject(new Error(`Host 退出（${code}）：\n${output}`)))
    })
    if (/did not activate|启用失败/u.test(output)) throw new Error(`插件启用失败：\n${output}`)
    const auth = await fetch(url, { redirect: 'manual' })
    const cookie = auth.headers.get('set-cookie')?.split(';', 1)[0]
    if (!cookie) throw new Error('Host 未返回鉴权 cookie。')
    const page = await fetch(new URL('/', url), { headers: { cookie } })
    if (!page.ok) throw new Error(`Host 返回 HTTP ${page.status}。`)
    const html = await page.text()
    if (plugin === 'quota-monitor' && !html.includes(manifest.name)) throw new Error('余量 Client 未进入页面运行图。')
    if (plugin === 'quota-monitor') {
      const endpoint = new URL('/api/hanger/quota?provider=deepseek&model=deepseek-chat', url)
      const anonymous = await fetch(endpoint)
      if (anonymous.status !== 401) throw new Error(`未登录的余量请求应返回 401，实际为 ${anonymous.status}。`)
      const snapshotResponse = await fetch(endpoint, { headers: { cookie } })
      if (!snapshotResponse.ok) throw new Error(`余量接口返回 HTTP ${snapshotResponse.status}。`)
      const snapshot = await snapshotResponse.json()
      if (snapshot.ok !== true || snapshot.value?.current?.provider !== 'deepseek'
        || snapshot.value.entries?.length !== 1 || snapshot.value.entries[0].provider !== 'deepseek'
        || !Number.isFinite(Date.parse(snapshot.value.capturedAt))) {
        throw new Error('余量接口未返回当前模型的用量快照。')
      }
      const post = await fetch(endpoint, { method: 'POST', headers: { cookie } })
      if (post.status !== 405) throw new Error(`余量接口应拒绝 POST，实际为 ${post.status}。`)
      console.log('已验证真实余量请求、匿名访问拒绝和请求方法限制。')
    }
    console.log(`已验证独立安装和真实 Host 启用：${manifest.name}，DSH ${dshManifest.version}`)
  } finally {
    clearTimeout(timeout)
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = new Promise(resolveExit => child.once('exit', resolveExit))
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' })
      else child.kill('SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(timer)
    }
  }
}
