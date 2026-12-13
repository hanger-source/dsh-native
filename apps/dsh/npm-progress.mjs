import { writeSync } from 'node:fs'

// npm 的 Arborist 通过此事件报告实际完成的依赖任务，不按时间模拟进度。
let previous = -1
process.on('progress', (key, { value, total }) => {
  if (key !== 'reify' || !Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return
  const percent = Math.min(100, Math.round(100 * value / total))
  if (percent === previous) return
  previous = percent
  writeSync(3, JSON.stringify({ percent }) + '\n')
})
