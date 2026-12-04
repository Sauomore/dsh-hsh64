// 验证预热效果：启动应很快，且第一次段编码不再等模型载入
import { Sidecar } from './lib/sidecar.js'

process.on('uncaughtException', (e) => { console.log('  ❌', e.message); process.exit(2) })
process.env.PYTHON = 'F:\\pythonw.exe'   // 敌意环境依旧

const TEXT = '习近平总书记指出："我一直关注北京的老字号，现在一些老字号传承发展也面临挑战，怎么激发活力？"'
const c = new Sidecar({ model: 'bge-large-zh-v1.5' })

;(async () => {
  const t0 = Date.now()
  await c.start()
  console.log(`  [1] READY 握手 ${Date.now() - t0}ms  (应 < 2000ms)`)
  await c.codecEnsure('F:\\Cabinet-BNN\\.hsh\\codec.npz',
    'F:\\HSH_64_dev\\data\\natural_vocab_16000.txt')
  console.log(`  [2] 编码器就绪 ${Date.now() - t0}ms`)

  // 等预热线程完成（模拟用户看几秒 UI 后才调用工具）
  await new Promise((r) => setTimeout(r, 15000))
  console.log(`  [3] 已等待预热 15s`)

  const t1 = Date.now()
  const r = await c.encodeSegment(TEXT, {})
  console.log(`  [4] 首次段编码 ${Date.now() - t1}ms  tokens=${r.stats.tokens} t_embed=${r.stats.t_embed_s}s`)

  const t2 = Date.now()
  await c.encodeSegment(TEXT, {})
  console.log(`  [5] 第二次段编码 ${Date.now() - t2}ms`)

  await c.stop()
  console.log('  ✅ 完成')
  setTimeout(() => process.exit(0), 300)
})().catch((e) => { console.log('  ❌', String(e.message).slice(0, 300)); process.exit(1) })
