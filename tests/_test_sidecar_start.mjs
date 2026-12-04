// 验证边车的 Python 路径探测与错误兜底（复现崩溃条件）
// 注意：每个用例只用一次 spawn，结束时显式 process.exit，避免被未关闭的子进程挂住。
import { spawn } from 'node:child_process'
import { Sidecar } from './lib/sidecar.js'

const bad = (e) => {
  console.log('  ❌ uncaught:', e?.message ?? e)
  process.exit(2)
}
process.on('uncaughtException', bad)
process.on('unhandledRejection', bad)

process.env.PYTHON = 'F:\\pythonw.exe'   // 复现宿主环境
console.log('  环境 PYTHON =', process.env.PYTHON, '(不存在)')

// [1] 自动探测：应跳过坏 PYTHON，落到真实 python
const a = new Sidecar({ model: 'bge-large-zh-v1.5' })
try {
  console.log('  [1] 自动探测 →', a.resolvePython())
} catch (e) {
  console.log('  [1] ❌ 探测失败:', e.message)
}

// [2] 全不可用：应抛可读错误而不是崩
const b = new Sidecar({ model: 'x', python: 'F:\\nope\\python.exe' })
b.configuredPython = 'F:\\nope\\python.exe'
process.env.PYTHON = 'F:\\also-missing.exe'
const origPath = process.env.PATH
process.env.PATH = 'C:\\Windows\\System32'   // 让 python 也无法探测
const b2 = new Sidecar({ model: 'x', python: 'F:\\nope\\python.exe' })
try {
  b2.resolvePython()
  console.log('  [2] ⚠️ 未抛错')
} catch (e) {
  console.log('  [2] ✅ 正确抛出可读错误:', String(e.message).slice(0, 100))
}
process.env.PATH = origPath

// [3] 用真实解释器启动边车并健康检查
const c = new Sidecar({ model: 'bge-large-zh-v1.5' })
const t0 = Date.now()
c.start()
  .then(async (port) => {
    console.log(`  [3] ✅ 边车启动 ${Date.now() - t0}ms  端口 ${port}`)
    const r = await c.request('/health', {})
    console.log('  [4] /health →', JSON.stringify(r).slice(0, 160))
    const r2 = await c.request('/codec_ensure', {
      path: 'F:\\Cabinet-BNN\\.hsh\\codec.npz',
      vocab: 'F:\\HSH_64_dev\\data\\natural_vocab_16000.txt',
    })
    console.log('  [5] codec →', JSON.stringify(r2).slice(0, 160))
    const r3 = await c.request('/encode_queries', { queries: ['继承', '传承'] })
    console.log('  [6] 查询编码 →', JSON.stringify(r3.codes).slice(0, 200))
  })
  .catch((e) => {
    console.log('  [3] ❌ 启动/请求失败:', String(e.message).slice(0, 300))
  })
  .finally(async () => {
    try { await c.stop() } catch { /* ignore */ }
    console.log('  ✅ 用例结束')
    setTimeout(() => process.exit(0), 500)
  })
