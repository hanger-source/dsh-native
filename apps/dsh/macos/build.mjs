import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('macOS App 必须在 Apple Silicon macOS 上构建。')
const source = path.dirname(fileURLToPath(import.meta.url))
const desktop = path.dirname(source)
const metadata = JSON.parse(await fs.readFile(path.join(desktop, 'desktop.json'), 'utf8'))
const output = path.resolve(process.argv[2] ?? '.tmp/DSH.app')
const resources = path.join(output, 'Contents/Resources')
const executable = path.join(output, 'Contents/MacOS')
// 输出目录必须是新目录，防止把两次构建的资源混在一起。
await fs.mkdir(output)
await fs.mkdir(resources, { recursive: true })
await fs.mkdir(executable)
const work = await fs.mkdtemp(path.join(path.dirname(output), '.dsh-build-'))
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} 失败（${result.status}）`)
}
const target = `darwin-${process.arch}`
const sha256 = metadata.nodeSha256[target]
if (!sha256) throw new Error(`没有受支持的 Node 运行时：${target}`)
const distribution = `node-v${metadata.nodeVersion}-${target}`
const archive = path.join(work, distribution + '.tar.gz')
run('curl', ['--fail', '--location', '--retry', '3', '--output', archive, `https://nodejs.org/dist/v${metadata.nodeVersion}/${distribution}.tar.gz`])
const digest = createHash('sha256').update(await fs.readFile(archive)).digest('hex')
if (digest !== sha256) throw new Error('Node.js 发行包校验失败。')
run('tar', ['-xzf', archive, '-C', work])
await fs.rename(path.join(work, distribution), path.join(resources, 'node'))
await fs.cp(path.join(desktop, 'runtime'), path.join(resources, 'runtime'), {
  recursive: true, filter: filename => path.basename(filename) !== 'node_modules',
})
await fs.copyFile(path.join(desktop, 'runtime.mjs'), path.join(resources, 'runtime.mjs'))
await fs.copyFile(path.join(desktop, 'npm-progress.mjs'), path.join(resources, 'npm-progress.mjs'))
await fs.copyFile(path.join(desktop, 'shortcuts.mjs'), path.join(resources, 'shortcuts.mjs'))
await fs.copyFile(path.join(desktop, 'preload.js'), path.join(resources, 'preload.js'))
await fs.copyFile(path.join(source, 'window.js'), path.join(resources, 'window.js'))
const node = path.join(resources, 'node/bin/node')
const environment = { ...process.env, PATH: `${path.dirname(node)}:${process.env.PATH}` }
run(node, [path.join(resources, 'node/lib/node_modules/npm/bin/npm-cli.js'), 'ci', '--omit=dev', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org'], {
  cwd: path.join(resources, 'runtime'), env: environment,
})
// 使用运行时自身的 pnpm 入口，不依赖 Homebrew 或用户全局工具。
await fs.symlink('../../runtime/node_modules/.bin/pnpm', path.join(resources, 'node/bin/pnpm'))
const version = metadata.version
await fs.writeFile(path.join(output, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>DSHApp</string>
<key>CFBundleIdentifier</key><string>com.hanger.dsh-desktop</string>
<key>CFBundleName</key><string>DSH</string>
<key>CFBundleDisplayName</key><string>DeepSeek Harness</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>${version}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>icon</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSMicrophoneUsageDescription</key><string>允许 Harness 使用麦克风。</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
</dict></plist>\n`)
run('swiftc', ['-O', '-swift-version', '5', '-target', 'arm64-apple-macos13.0', '-parse-as-library', '-o', path.join(executable, 'DSHApp'),
  path.join(source, 'DSHApp.swift'), path.join(source, 'Runtime.swift'), path.join(source, 'Keyboard.swift'),
  '-framework', 'AppKit', '-framework', 'WebKit'])
const iconset = path.join(work, 'icon.iconset')
await fs.mkdir(iconset)
for (const size of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    run('sips', ['-z', String(size * scale), String(size * scale), path.join(desktop, 'linux/com.hanger.DSHDesktop.png'),
      '--out', path.join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)])
  }
}
run('iconutil', ['-c', 'icns', iconset, '-o', path.join(resources, 'icon.icns')])
run('codesign', ['--force', '--deep', '--sign', '-', output])
run('codesign', ['--verify', '--deep', '--strict', output])
console.log(`已构建 ${output}；构建材料：${work}`)
