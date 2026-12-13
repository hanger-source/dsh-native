import * as fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'

// 校验、冲突处理与修订号都由当前核心的官方协议实现负责。
export async function createShortcuts(directory, data, send) {
  const require = createRequire(path.join(directory, 'package.json'))
  const { ShortcutPersistence, parseShortcutDefinitions, parseShortcutEdit, effectiveShortcuts } =
    await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-client-shortcuts/protocol')).href)
  const filename = path.join(data, 'shortcuts.json')
  let definitions = []
  const store = new ShortcutPersistence({
    async read() {
      try { return await fs.readFile(filename, 'utf8') } catch (error) {
        if (error.code === 'ENOENT') return null
        throw error
      }
    },
    async write(raw) {
      const temporary = `${filename}.${randomUUID()}.tmp`
      await fs.writeFile(temporary, raw, { mode: 0o600 })
      await fs.rename(temporary, filename)
    },
  }, 'desktop', 'macos', true, snapshot => {
    const bindings = snapshot.status === 'ready'
      ? effectiveShortcuts(definitions, snapshot.document, 'desktop', 'macos')
        .filter(row => row.binding !== null && row.issue === null && row.conflicts.length === 0)
        .map(row => row.binding) : []
    send({ type: 'shortcuts', snapshot, bindings })
  })
  return {
    async command(command) {
      if (command.operation === 'get') {
        definitions = parseShortcutDefinitions(command.definitions)
        store.setDefinitions(definitions)
        return store.readCurrent()
      }
      if (command.operation === 'edit' && typeof command.revision === 'string') {
        return store.edit(parseShortcutEdit(command.edit), command.revision)
      }
      throw new Error('无效快捷键操作。')
    },
    dispose: () => store.dispose(),
  }
}
