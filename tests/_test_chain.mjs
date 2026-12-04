// 边车完整链路：启动 → 编码器 → 查询编码 → 关闭
import { Sidecar } from './lib/sidecar.js'

process.on('uncaughtException', (e) => { console.log('  ❌ uncaught:', e.message); process.exit(2) })
process.on('unhandledRejection', (e) => { console.log('  ❌ unhandled:', e?.message ?? e); process.exit(2) })
process.env.PYTHON = 'F:\\pythonw.exe'   // 保持敌意环境

const c = new Sidecar({ model: 'bge-large-zh-v1.5' })
const t0 = Date.now()

c.start()
  .then(async (port) => {
    console.log(`  [1] 启动 OK ${Date.now() - t0}ms  port=${port}`)
    const h = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json())
    console.log('  [2] health:', JSON.stringify(h))
    const r2 = await c.codecEnsure('F:\\Cabinet-BNN\\.hsh\\codec.npz',
      'F:\\HSH_64_dev\\data\\natural_vocab_16000.txt')
    console.log(`  [3] codec OK ${Date.now() - t0}ms bits=${r2.bits} dim=${r2.in_dim}`)
    const seg = await c.encodeSegment(
      '习近平总书记指出："我一直关注北京的老字号，现在一些老字号传承发展也面临挑战。"', {})
    console.log(`  [4] 段编码 OK ${Date.now() - t0}ms tokens=${seg.stats.tokens}`)
    const q = await c.encodeQueries(['继承', '传承'])
    console.log('  [5] 查询编码:', q.map((x) => `${x.q}=${x.simHex}`).join(' '))
  })
  .catch((e) => console.log('  ❌ 失败:', String(e.message).slice(0, 400)))
  .finally(async () => {
    try { await c.stop() } catch { /* ignore */ }
    console.log('  ✅ 完成')
    setTimeout(() => process.exit(0), 500)
  })
