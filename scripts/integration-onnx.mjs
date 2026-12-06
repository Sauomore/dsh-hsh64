/**
 * ONNX 后端集成测试：走真实侧车 HTTP 链路，验证「没有 torch 也能跑语义」。
 *
 * 运行：node scripts/integration-onnx.mjs
 */
import { Sidecar } from '../lib/sidecar.js'
import { join } from 'node:path'
import { homedir } from 'node:os'

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ✅ ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`  ❌ ${name}${detail ? '  ' + detail : ''}`) }
}

const VOCAB = 'F:\\HSH_64_dev\\data\\natural_vocab_16000.txt'
const CODEC = join(homedir(), '.dsh', 'hsh64', 'codec.npz')

const TEXT = [
  '传统手工艺在当代面临传承断层的问题。师父带徒弟的方式效率低，年轻人更愿意去城市工作。',
  '一些团队开始用短视频记录工序，把老师傅的手法拆解成可以反复观看的片段，让学习不再依赖见面。',
  '数据库设计里也有类似的问题：文档写得很细，但没人愿意读完，最后还是要靠口头传递。',
  '压缩算法处理的正是同一件事：信息密度越高，越需要一种能按需展开的方式。',
].join('\n')

const sidecar = new Sidecar({ model: '', python: 'F:\\python311\\python.exe' })

async function health() {
  await sidecar.start()
  const res = await fetch(`http://127.0.0.1:${sidecar.port}/health`)
  return res.json()
}

try {
  console.log('=== 1) 启动侧车 ===')
  const t0 = Date.now()
  await sidecar.start()
  check('侧车启动', sidecar.port > 0, `端口 ${sidecar.port} / ${Date.now() - t0} ms`)

  const h = await health()
  const emb = h.embedder || {}
  const onnxInfo = emb.onnx || {}
  console.log('  ONNX 状态:', JSON.stringify(onnxInfo))
  check('onnxruntime 可用', onnxInfo.available === true, String(onnxInfo.available))
  check('找到 model.onnx', !!onnxInfo.model, onnxInfo.model || '')
  if (onnxInfo.size_mb) check('模型体积 < 150 MB', onnxInfo.size_mb < 150, `${onnxInfo.size_mb} MB`)

  console.log('\n=== 2) 拟合/载入编码器 ===')
  const t1 = Date.now()
  const ce = await sidecar.codecEnsure(CODEC, VOCAB, '')
  const fitMs = Date.now() - t1
  check('codec 就绪', ce?.ok === true, `bits=${ce?.bits} in_dim=${ce?.in_dim}`)
  check('in_dim = 512（bge-small）', Number(ce?.in_dim) === 512, String(ce?.in_dim))
  check('耗时 < 90 秒', fitMs < 90000, `${(fitMs / 1000).toFixed(1)} s`)

  const h2 = await health()
  check('后端确认为 onnx', h2.embedder?.backend === 'onnx', String(h2.embedder?.backend))

  console.log('\n=== 3) 语义编码 ===')
  const t2 = Date.now()
  const seg = await sidecar.encodeSegment(TEXT, { postproc: true })
  const encMs = Date.now() - t2
  check('编码成功', Array.isArray(seg?.words) && seg.words.length > 0, `${seg?.words?.length} 词 / ${encMs} ms`)
  check('引擎标记 semantic', seg?.stats?.engine === 'semantic', String(seg?.stats?.engine))
  const w0 = seg?.words?.[0]
  check('词条字段齐全', !!(w0 && w0.w && w0.simHex && w0.codeHex), JSON.stringify(w0))
  check('simHex 13 位', /^[0-9a-f]{13}$/.test(w0?.simHex || ''), w0?.simHex)

  console.log('\n=== 4) 检索（用真实码距）===')
  async function search(query) {
    const codes = await sidecar.encodeQueries([query])
    const qHex = codes?.[0]?.simHex || codes?.[0]?.code || ''
    const qb = BigInt('0x' + qHex)
    const scored = new Map()
    for (const w of seg.words) {
      let x = qb ^ BigInt('0x' + w.simHex)
      let d = 0
      while (x) { d += Number(x & 1n); x >>= 1n }
      const prev = scored.get(w.w)
      if (prev === undefined || d < prev) scored.set(w.w, d)
    }
    return [...scored.entries()].sort((a, b) => a[1] - b[1]).slice(0, 6).map(([w, d]) => `${w}(${d})`)
  }

  const r1 = await search('传承')
  check('字面查询命中「传承」', r1[0]?.startsWith('传承'), r1.join(' '))

  const r2 = await search('短视频记录')
  check('多词查询有结果', r2.length > 0, r2.join(' '))

  const r3 = await search('学习方式')
  check('语义类查询有结果', r3.length > 0, r3.join(' '))

  console.log('\n=== 5) 关闭 ===')
  await sidecar.stop()
  check('已关闭', true)

} catch (e) {
  fail++
  console.log('\n  ❌ 异常: ' + (e && e.message))
  console.log(((e && e.stack) || '').split('\n').slice(0, 5).map((l) => '     ' + l).join('\n'))
} finally {
  try { await sidecar.stop() } catch {}
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
