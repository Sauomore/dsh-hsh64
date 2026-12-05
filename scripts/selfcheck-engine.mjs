/**
 * 引擎选择层自检：自动降级、强制模式、后台升级、段落引擎标记。
 *
 * 运行：node scripts/selfcheck-engine.mjs
 */
import { Encoder, ENGINE_LEXICAL, ENGINE_SEMANTIC, engineOfSegment } from '../lib/encoder.js'

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ✅ ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`  ❌ ${name}${detail ? '  ' + detail : ''}`) }
}

/** 假边车：语义编码用「词本身哈希」代替真实模型，接口形状与真边车一致。 */
function fakeSidecar() {
  return {
    calls: { segment: 0, queries: 0 },
    async encodeSegment(text) {
      this.calls.segment++
      const words = text.split(/\s+/).filter(Boolean).map((w, i) => ({
        w, flag: 'n', feat: 1,
        simHex: '1'.repeat(13), codeHex: '1'.repeat(16),
        start: i, end: i + w.length,
      }))
      return { words, stats: { tokens: words.length } }
    },
    async encodeQueries(qs) {
      this.calls.queries++
      return qs.map((q) => ({ q, simHex: '1'.repeat(13), feat: 1, simBits: '1'.repeat(52) }))
    },
  }
}

const TEXT = '传承发展也面临挑战，怎么激发活力？数据库设计与天气的关系并不大。'

console.log('=== 1) auto 模式：语义不可用 → 自动降级到轻量 ===')
{
  const sc = fakeSidecar()
  let ensureCalls = 0
  const enc = new Encoder({
    sidecar: sc,
    wantEngine: () => 'auto',
    semanticEnsure: async () => { ensureCalls++; throw new Error('没有 Python 解释器') },
    waitMs: 300,
  })
  const t0 = Date.now()
  const eng = await enc.resolve()
  const ms = Date.now() - t0
  check('resolve() 返回 lexical', eng === ENGINE_LEXICAL, eng)
  check('快速降级（< 300ms）', ms < 300, `${ms} ms`)
  check('只探测一次', ensureCalls === 1, `${ensureCalls} 次`)

  const seg = await enc.encodeSegment(TEXT)
  check('编码成功且带引擎标记', seg.words.length > 0 && seg.stats.engine === ENGINE_LEXICAL,
    `${seg.words.length} 词 / engine=${seg.stats.engine}`)
  const q = await enc.encodeQueries(['传承'])
  check('查询编码走轻量', q.engine === ENGINE_LEXICAL && q.codes.length === 1)
  check('语义边车从未被调用', sc.calls.segment === 0 && sc.calls.queries === 0)

  const d = enc.describe()
  check('describe 记录失败原因', d.effective === ENGINE_LEXICAL && d.semantic === 'failed' && !!d.semanticError,
    d.semanticError)
}

console.log('\n=== 2) auto 模式：语义可用 → 用语义 ===')
{
  const sc = fakeSidecar()
  const enc = new Encoder({
    sidecar: sc,
    wantEngine: () => 'auto',
    semanticEnsure: async () => { await new Promise((r) => setTimeout(r, 20)); return { ok: true } },
    waitMs: 2000,
  })
  const eng = await enc.resolve()
  check('resolve() 返回 semantic', eng === ENGINE_SEMANTIC, eng)
  const seg = await enc.encodeSegment('甲 乙 丙')
  check('编码走边车', sc.calls.segment === 1 && seg.stats.engine === ENGINE_SEMANTIC,
    `engine=${seg.stats.engine}`)
}

console.log('\n=== 3) auto 模式：语义慢于 waitMs → 先用轻量，稍后自动升级 ===')
{
  const sc = fakeSidecar()
  const enc = new Encoder({
    sidecar: sc,
    wantEngine: () => 'auto',
    semanticEnsure: () => new Promise((r) => setTimeout(() => r({ ok: true }), 400)),
    waitMs: 80,
  })
  const first = await enc.resolve()
  check('首次用轻量（不阻塞）', first === ENGINE_LEXICAL, first)
  await new Promise((r) => setTimeout(r, 500)) // 等后台探测完成
  const second = await enc.resolve()
  check('后台就绪后自动升级为语义', second === ENGINE_SEMANTIC, second)
  check('全程只探测一次', enc.describe().semantic === 'ready')
}

console.log('\n=== 4) 强制 lexical：完全不动边车 ===')
{
  const sc = fakeSidecar()
  let ensured = 0
  const enc = new Encoder({
    sidecar: sc,
    wantEngine: () => 'lexical',
    semanticEnsure: async () => { ensured++; return {} },
    waitMs: 100,
  })
  const eng = await enc.resolve()
  check('直接返回 lexical', eng === ENGINE_LEXICAL)
  check('不触发语义初始化', ensured === 0)
  await enc.encodeSegment(TEXT)
  check('编码不碰边车', sc.calls.segment === 0)
}

console.log('\n=== 5) 强制 semantic 但不可用：必须报错而不是静默降级 ===')
{
  const enc = new Encoder({
    sidecar: fakeSidecar(),
    wantEngine: () => 'semantic',
    semanticEnsure: async () => { throw new Error('模型目录不存在') },
    waitMs: 100,
  })
  let threw = null
  try { await enc.resolve() } catch (e) { threw = e }
  check('抛出可读错误', !!threw && /模型目录不存在/.test(threw.message), threw && threw.message)
}

console.log('\n=== 6) resetSemantic：装好环境后能重新探测 ===')
{
  let ok = false
  const enc = new Encoder({
    sidecar: fakeSidecar(),
    wantEngine: () => 'auto',
    semanticEnsure: async () => { if (!ok) throw new Error('还没装'); return { ok: true } },
    waitMs: 100,
  })
  check('先降级', (await enc.resolve()) === ENGINE_LEXICAL)
  ok = true
  enc.resetSemantic()
  check('reset 后重新探测成功', (await enc.resolve()) === ENGINE_SEMANTIC)
}

console.log('\n=== 7) 段落引擎标记读取（含老索引默认值）===')
check('lexical 标记', engineOfSegment({ engine: 'lexical' }) === ENGINE_LEXICAL)
check('semantic 标记', engineOfSegment({ engine: 'semantic' }) === ENGINE_SEMANTIC)
check('老索引（无标记）按语义', engineOfSegment({}) === ENGINE_SEMANTIC)
check('undefined stats 按语义', engineOfSegment(undefined) === ENGINE_SEMANTIC)

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
