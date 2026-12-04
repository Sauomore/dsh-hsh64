// 测量段编码的冷/热耗时，并打印内部统计
import { Sidecar } from './lib/sidecar.js'

process.on('uncaughtException', (e) => { console.log('  ❌', e.message); process.exit(2) })

const TEXT = '习近平总书记指出："我一直关注北京的老字号，现在一些老字号传承发展也面临挑战，怎么激发活力？这并不是简单地改头换面，要保留住真正的内涵，同时提升各方面的服务。"'
const c = new Sidecar({ model: 'bge-large-zh-v1.5' })

;(async () => {
  const t0 = Date.now()
  await c.start()
  console.log(`  [启动] ${Date.now() - t0}ms`)
  await c.codecEnsure('F:\\Cabinet-BNN\\.hsh\\codec.npz',
    'F:\\HSH_64_dev\\data\\natural_vocab_16000.txt')
  console.log(`  [编码器] ${Date.now() - t0}ms`)

  for (let i = 1; i <= 2; i++) {
    const t = Date.now()
    const r = await c.encodeSegment(TEXT, {})
    const s = r.stats
    console.log(`  [第${i}次段编码] ${Date.now() - t}ms  internal=${JSON.stringify(s)}`)
  }

  // 查询编码热耗时
  const t = Date.now()
  await c.encodeQueries(['继承', '传承', '老字号'])
  console.log(`  [查询编码] ${Date.now() - t}ms`)

  await c.stop()
  console.log('  ✅ 完成')
  setTimeout(() => process.exit(0), 300)
})().catch((e) => { console.log('  ❌', String(e.message).slice(0, 300)); process.exit(1) })
