/**
 * 验证原生后端的装配层（backend.js）与 Encoder 的引擎选择。
 *
 * 覆盖：
 *   - createNativeBackend 的可用性判断（缺依赖/缺模型/缺 codec）
 *   - ensure() 幂等、状态正确
 *   - encodeSegment / encodeQueries 的输出形状与 Python 侧一致
 *   - Encoder 在 auto 下优先选 native，且 describe() 如实报告
 *
 * 运行：node scripts/selfcheck-native.mjs
 */
import { createNativeBackend } from '../lib/native/backend.js'
import { Encoder, ENGINE_NATIVE, ENGINE_LEXICAL, engineOfSegment } from '../lib/encoder.js'

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ✅ ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`  ❌ ${name}${detail ? '  ' + detail : ''}`) }
}

console.log('=== 1) 模型缺失时应优雅不可用 ===')
{
  const be = createNativeBackend({
    modelPath: 'Z:\\不存在的模型目录',
    codecPath: 'Z:\\不存在\\codec.npz',
  })
  const ok = await be.ensure()
  check('ensure 返回 false', ok === false)
  check('info 记录了原因', !!be.info().reason, be.info().reason || '')
  let threw = false
  try { await be.encodeSegment('测试', {}) } catch { threw = true }
  check('不可用时 encodeSegment 抛明确错误', threw)
}

console.log('\n=== 2) 正常装配 ===')
const be = createNativeBackend({})
const ready = await be.ensure()
check('原生后端可用', ready === true, ready ? '' : (be.info().reason || ''))
if (ready) {
  const info = be.info()
  check('报告模型路径', !!info.model, String(info.model))
  check('报告维度 512', info.dim === 512, String(info.dim))
  check('载入耗时可读', typeof info.loadMs === 'number', `${info.loadMs} ms`)

  const again = await be.ensure()
  check('ensure 幂等', again === true)

  const TEXT = '传统手工艺在当代面临传承断层的问题。师父带徒弟的方式效率低。'
  const seg = await be.encodeSegment(TEXT, { postproc: true })
  check('encodeSegment 返回 words', Array.isArray(seg.words) && seg.words.length > 0,
    `${seg.words.length} 词`)
  check('stats.engine 未越权设置（由 Encoder 打标）', seg.stats.engine === 'native' || !seg.stats.engine,
    String(seg.stats.engine))
  check('stats 带维度', seg.stats.dim === 512, String(seg.stats.dim))

  const codes = await be.encodeQueries(['传承', '数据库'])
  check('encodeQueries 返回 2 条', codes.length === 2)
  check('查询码形状正确',
    /^[0-9a-f]{13}$/.test(codes[0].simHex) && codes[0].simBits.length === 52,
    `${codes[0].simHex} / ${codes[0].simBits.length} 位`)
  check('查询码带词性近似', typeof codes[0].feat === 'number', String(codes[0].feat))

  const empty = await be.encodeQueries([])
  check('空查询返回空数组', Array.isArray(empty) && empty.length === 0)
}

console.log('\n=== 3) Encoder 引擎选择 ===')
{
  let want = 'auto'
  const enc = new Encoder({
    sidecar: { encodeSegment: async () => { throw new Error('不该走到 Python') } },
    wantEngine: () => want,
    semanticEnsure: async () => { throw new Error('不该走 Python 语义') },
    log: () => {},
    waitMs: 3000,
    nativeEnsure: () => be.ensure(),
    nativeEncodeSegment: (t, o) => be.encodeSegment(t, o),
    nativeEncodeQueries: (q) => be.encodeQueries(q),
  })

  const engine = await enc.resolve()
  check('auto 下选中 native', engine === ENGINE_NATIVE, String(engine))

  const seg = await enc.encodeSegment('传承与工艺', {})
  check('Encoder.encodeSegment 走 native', seg.stats.engine === ENGINE_NATIVE, String(seg.stats.engine))
  check('段落引擎识别为 native', engineOfSegment(seg.stats) === ENGINE_NATIVE)

  const q = await enc.encodeQueries(['传承'])
  check('Encoder.encodeQueries 走 native', q.engine === ENGINE_NATIVE && q.codes.length === 1)

  const d = enc.describe()
  check('describe 报告 native', d.native === 'ready' && d.effective === ENGINE_NATIVE,
    `native=${d.native} effective=${d.effective}`)
  check('describe 有说明文案', typeof d.note === 'string' && d.note.includes('原生'), d.note.slice(0, 30))

  want = 'lexical'
  const e2 = await enc.resolve()
  check('lexical 设置下不抢引擎', e2 === ENGINE_LEXICAL, String(e2))
  const seg2 = await enc.encodeSegment('传承与工艺', {})
  check('lexical 段落标记正确', seg2.stats.engine === ENGINE_LEXICAL)
}

console.log('\n=== 4) engineOfSegment 三态 ===')
{
  check('lexical', engineOfSegment({ engine: 'lexical' }) === 'lexical')
  check('native', engineOfSegment({ engine: 'native' }) === 'native')
  check('semantic', engineOfSegment({ engine: 'semantic' }) === 'semantic')
  check('未知值按 semantic（兼容老索引）', engineOfSegment({}) === 'semantic')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
