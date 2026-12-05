/**
 * 引擎对照 v2：区分「字面召回」与「语义召回」。
 *
 *   字面召回：查询词本身在索引中 → 两种引擎都该命中
 *   语义召回：用同义词查询（索引中没有该词）→ 只有语义引擎能命中
 *
 * 运行：node scripts/bench-engines-v2.mjs [--semantic]
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

import { encodeSegment as lexSeg, encodeQueries as lexQ } from '../lib/codec-lexical.js'
import { bitsFromHex } from '../lib/store.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')

function hamming(a, b) {
  let d = 0
  for (let i = 0; i < 52; i++) d += a[i] === b[i] ? 0 : 1
  return d
}

function topWords(words, querySimHex, k = 10) {
  const qb = bitsFromHex(querySimHex)
  const best = new Map()
  for (const w of words) {
    const d = hamming(qb, w.bits)
    const prev = best.get(w.w)
    if (prev === undefined || d < prev) best.set(w.w, d)
  }
  return [...best.entries()].sort((a, b) => a[1] - b[1]).slice(0, k).map((e) => e[0])
}

const text = readFileSync(join(ROOT, 'docs', 'architecture.zh.md'), 'utf8')
  .replace(/[#*`>|\-]+/g, ' ')
  .replace(/\s+/g, ' ')

const SYNONYMS = [
  ['压缩', '缩减'], ['摘要', '概括'], ['索引', '目录'], ['检索', '查询'],
  ['插件', '扩展'], ['配置', '设置'], ['模型', '算法'], ['对话', '会话'],
  ['错误', '异常'], ['安装', '部署'], ['文本', '文字'], ['删除', '清除'],
  ['速度', '性能'], ['编码', '转换'], ['位置', '偏移'], ['接口', '端点'],
]
const present = SYNONYMS.filter(([a]) => text.includes(a))

/** 通用评估：用一个「把查询批量变成 simHex」的函数。 */
async function evaluate(words, encodeAll) {
  const uniq = [...new Set(words.filter((w) => /[\u4e00-\u9fff]{2,}/.test(w.w)).map((w) => w.w))]
  const literalSample = uniq.filter((_, i) => i % Math.max(1, Math.floor(uniq.length / 40)) === 0).slice(0, 40)
  const need = [...new Set([...literalSample, ...present.map(([, b]) => b)])]
  const map = await encodeAll(need)

  let litHit = 0
  for (const t of literalSample) {
    const simHex = map.get(t)
    if (!simHex) continue
    if (topWords(words, simHex, 10).includes(t)) litHit++
  }

  let synHit = 0
  const misses = []
  for (const [a, b] of present) {
    const simHex = map.get(b)
    if (!simHex) continue
    if (topWords(words, simHex, 10).includes(a)) synHit++
    else misses.push(`${b}→${a}`)
  }

  return {
    literal: litHit / literalSample.length,
    semantic: synHit / present.length,
    misses,
    samples: literalSample.length,
  }
}

console.log(`  语料 ${text.length} 字符；同义词对可用 ${present.length}/${SYNONYMS.length}`)

// ---------- 轻量引擎 ----------
const t0 = Date.now()
const lex = lexSeg(text)
for (const w of lex.words) w.bits = bitsFromHex(w.simHex)
const lexMs = Date.now() - t0
const lexRes = await evaluate(lex.words, async (qs) =>
  new Map(lexQ(qs).map((c) => [c.q, c.simHex])))
console.log(`\n  轻量引擎   ${lex.words.length} 词 / ${lexMs} ms / 查询样本 ${lexRes.samples}`)
console.log(`    字面召回 ${(lexRes.literal * 100).toFixed(0)}%    语义召回 ${(lexRes.semantic * 100).toFixed(0)}%`)

// ---------- 语义引擎 ----------
if (process.argv.includes('--semantic')) {
  const { Sidecar } = await import('../lib/sidecar.js')
  const sidecar = new Sidecar({ model: '', python: 'F:\\python311\\python.exe' })
  try {
    console.log('\n  启动语义编码器（载入模型，10–60 秒）…')
    const t1 = Date.now()
    await sidecar.codecEnsure(join(homedir(), '.dsh', 'hsh64', 'codec.npz'), '', '')
    const sem = await sidecar.encodeSegment(text, { postproc: true })
    for (const w of sem.words) w.bits = bitsFromHex(w.simHex)
    console.log(`    就绪 ${((Date.now() - t1) / 1000).toFixed(1)}s / ${sem.words.length} 词`)

    const semRes = await evaluate(sem.words, async (qs) => {
      const codes = await sidecar.encodeQueries(qs)
      return new Map(codes.map((c) => [c.q, c.simHex]))
    })
    console.log(`\n  语义引擎   字面召回 ${(semRes.literal * 100).toFixed(0)}%    语义召回 ${(semRes.semantic * 100).toFixed(0)}%`)

    console.log(`\n  轻量引擎漏掉的同义词：${lexRes.misses.join('、') || '（无）'}`)
    console.log(`  语义引擎漏掉的同义词：${semRes.misses.join('、') || '（无）'}`)
  } catch (e) {
    console.log('  ⚠️ 语义引擎不可用：' + String(e.message || e).split('\n')[0])
  } finally {
    await sidecar.stop().catch(() => {})
  }
}
