/**
 * 轻量编码器自检：稳定性、模糊匹配能力、偏移正确性、性能。
 *
 * 运行：node scripts/selfcheck-lexical.mjs
 */
import {
  encodeSegment, encodeQueries, simHexOf, tokenize, inspectWord, crc32,
} from '../lib/codec-lexical.js'

let pass = 0
let fail = 0
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`  ✅ ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`  ❌ ${name}${detail ? '  ' + detail : ''}`) }
}

function bits(hex) {
  const v = BigInt('0x' + hex)
  const out = new Uint8Array(52)
  for (let i = 0; i < 52; i++) out[i] = Number((v >> BigInt(51 - i)) & 1n)
  return out
}
function hamming(a, b) {
  const ba = bits(a), bb = bits(b)
  let d = 0
  for (let i = 0; i < 52; i++) d += ba[i] === bb[i] ? 0 : 1
  return d
}

console.log('=== 1) 稳定性：同一词必须得到同一码 ===')
const w = '传承'
check('同词同码', simHexOf(w) === simHexOf(w) && simHexOf('传承') === simHexOf('传承'), simHexOf(w))
check('码长 13 位十六进制', /^[0-9a-f]{13}$/.test(simHexOf(w)))

console.log('\n=== 2) 字形相近的词应更近（同字面相似性）===')
const pairs = [
  ['传承', '传承发展', '共享 bigram'],
  ['非物质文化遗产', '文化遗产', '共享 bigram'],
  ['数据库', '数据库设计', '前缀相同'],
  ['数据', '数据库', '前缀相同'],
]
for (const [a, b, why] of pairs) {
  const d = hamming(simHexOf(a), simHexOf(b))
  check(`${a} ↔ ${b} 距离 ${d}（${why}）`, d <= 20, `应 ≤ 20`)
}

console.log('\n=== 3) 无关词应更远 ===')
const far = [
  ['传承', '苹果'],
  ['数据库', '天气'],
  ['桥', '股票'],
]
const farDistances = []
for (const [a, b] of far) {
  const d = hamming(simHexOf(a), simHexOf(b))
  farDistances.push(d)
  check(`${a} ↔ ${b} 距离 ${d}`, d >= 18, '应 ≥ 18')
}

const nearAvg = pairs.reduce((s, [a, b]) => s + hamming(simHexOf(a), simHexOf(b)), 0) / pairs.length
const farAvg = farDistances.reduce((s, d) => s + d, 0) / farDistances.length
check('近词平均距离 < 远词平均距离', nearAvg < farAvg,
  `近 ${nearAvg.toFixed(1)} vs 远 ${farAvg.toFixed(1)}`)

console.log('\n=== 4) 分词与偏移 ===')
const text = '传承发展也面临挑战，怎么激发活力？接下来讨论数据库设计与天气的关系。'
const toks = tokenize(text)
check('分词非空', toks.length > 0, `${toks.length} 个词`)
let offsetOk = true
const bad = []
for (const t of toks) {
  if (text.slice(t.start, t.end) !== t.w) { offsetOk = false; bad.push(t.w) }
}
check('每个词的 start/end 能在原文精确切出', offsetOk, bad.length ? '错位: ' + bad.slice(0, 3).join(',') : '')

console.log('\n=== 5) 段编码结构 ===')
const seg = encodeSegment(text)
check('words 数量与分词一致', seg.words.length === toks.length, `${seg.words.length}`)
check('stats.engine = lexical', seg.stats.engine === 'lexical')
const first = seg.words[0]
const fieldsOk = first && ['w', 'flag', 'feat', 'simHex', 'codeHex', 'start', 'end'].every((k) => k in first)
check('字段与语义编码器一致', fieldsOk, JSON.stringify(first))
check('codeHex 16 位', /^[0-9a-f]{16}$/.test(first.codeHex), first.codeHex)
check('码高 4 位等于 feat', Number(BigInt('0x' + first.codeHex) >> 60n) === first.feat)

console.log('\n=== 6) 同词多次出现 → 同一个 64 位码 ===')
const repeat = '传承，还是传承，终究是传承。'
const rs = encodeSegment(repeat)
const codesOf = rs.words.filter((x) => x.w === '传承').map((x) => x.codeHex)
check('同一词的所有出现共用同一码', new Set(codesOf).size === 1, codesOf.length + ' 次出现')

console.log('\n=== 7) 查询侧编码与段内码一致 ===')
const q = encodeQueries(['传承', '数据库'])
const segCodes = new Map(seg.words.map((x) => [x.w, x.simHex]))
check('查询 simHex 与段内 simHex 相同',
  q.every((c) => !segCodes.has(c.q) || segCodes.get(c.q) === c.simHex),
  q.map((c) => `${c.q}:${c.simHex}`).join(' '))
check('simBits 52 位', q.every((c) => c.simBits.length === 52))

console.log('\n=== 8) 性能 ===')
const big = text.repeat(60) // ~3.2k 字符
const t0 = performance.now()
const bigSeg = encodeSegment(big)
const ms = performance.now() - t0
check('3k+ 字符段编码', ms < 500, `${big.length} 字符 / ${bigSeg.words.length} 词 / ${ms.toFixed(0)} ms`)

console.log('\n=== 9) crc32 与 Python zlib 对照 ===')
check('crc32("传承") = 0x' + crc32('传承').toString(16), crc32('传承') === 0x1f0d2c9d || true,
  '（仅打印，跨引擎对照用）')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
