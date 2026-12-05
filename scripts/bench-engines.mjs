/**
 * 引擎对照：同一段中文文本，比较轻量编码器与语义编码器的检索召回。
 *
 * 指标：随机取 N 个词做查询，看「正确词」是否出现在距离最近的 top-10 里。
 * 运行：node scripts/bench-engines.mjs [--semantic]
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { encodeSegment as lexSeg, encodeQueries as lexQ, simHexOf } from '../lib/codec-lexical.js'
import { bitsFromHex } from '../lib/store.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')

function hamming(a, b) {
  let d = 0
  for (let i = 0; i < 52; i++) d += a[i] === b[i] ? 0 : 1
  return d
}

/** 用一组查询码给段内词排序，返回每个查询的 top-k 词串。 */
function rankWords(words, querySimHex, k = 10) {
  const qb = bitsFromHex(querySimHex)
  const scored = words.map((w) => ({ w: w.w, d: hamming(qb, w.bits) }))
  const best = new Map()
  for (const s of scored) {
    const prev = best.get(s.w)
    if (prev === undefined || s.d < prev) best.set(s.w, s.d)
  }
  return [...best.entries()].sort((a, b) => a[1] - b[1]).slice(0, k).map((e) => e[0])
}

const text = readFileSync(join(ROOT, 'docs', 'architecture.zh.md'), 'utf8')
  .replace(/[#*`>|\-]+/g, ' ')
  .replace(/\s+/g, ' ')

console.log(`  语料：docs/architecture.zh.md（${text.length} 字符）`)

// ---------- 轻量引擎 ----------
const t0 = Date.now()
const lex = lexSeg(text)
for (const w of lex.words) w.bits = bitsFromHex(w.simHex)
const lexMs = Date.now() - t0

// 取一批目标词：长度 ≥2 的中文词，去重
const targets = [...new Set(lex.words.filter((w) => /[\u4e00-\u9fff]{2,}/.test(w.w)).map((w) => w.w))]
const sample = targets.filter((_, i) => i % Math.max(1, Math.floor(targets.length / 60)) === 0).slice(0, 60)

function evaluate(engineName, words, encodeQueriesSync) {
  let hit = 0
  let mrr = 0
  for (const t of sample) {
    const codes = encodeQueriesSync([t])
    const top = rankWords(words, codes[0].simHex, 10)
    const pos = top.indexOf(t)
    if (pos >= 0) { hit++; mrr += 1 / (pos + 1) }
  }
  return { engine: engineName, recall: hit / sample.length, mrr: mrr / sample.length }
}

const lexResult = evaluate('lexical', lex.words, (qs) => lexQ(qs))
console.log(`\n  轻量引擎  词数 ${lex.words.length}  编码 ${lexMs} ms`)
console.log(`    Recall@10 = ${(lexResult.recall * 100).toFixed(1)}%   MRR = ${lexResult.mrr.toFixed(3)}`)

// ---------- 语义引擎（可选，需要 Python + 模型）----------
if (process.argv.includes('--semantic')) {
  const { Sidecar } = await import('../lib/sidecar.js')
  const sidecar = new Sidecar({ model: '', python: 'F:\\python311\\python.exe' })
  try {
    console.log('\n  正在启动语义编码器（首次载入模型，可能 10–60 秒）…')
    const t1 = Date.now()
    await sidecar.codecEnsure('', '', '')
    const sem = await sidecar.encodeSegment(text, { postproc: true })
    for (const w of sem.words) w.bits = bitsFromHex(w.simHex)
    console.log(`    就绪 ${((Date.now() - t1) / 1000).toFixed(1)} s  词数 ${sem.words.length}`)

    // 异步查询编码 → 预先生成所有查询码
    const codesByWord = new Map()
    const queries = await sidecar.encodeQueries(sample)
    for (const c of queries) codesByWord.set(c.q, c.simHex)

    let hit = 0
    let mrr = 0
    for (const t of sample) {
      const simHex = codesByWord.get(t)
      if (!simHex) continue
      const top = rankWords(sem.words, simHex, 10)
      const pos = top.indexOf(t)
      if (pos >= 0) { hit++; mrr += 1 / (pos + 1) }
    }
    console.log(`    Recall@10 = ${((hit / sample.length) * 100).toFixed(1)}%   MRR = ${(mrr / sample.length).toFixed(3)}`)
  } catch (e) {
    console.log('  ⚠️ 语义引擎不可用：' + String(e.message || e).split('\n')[0])
  } finally {
    await sidecar.stop().catch(() => {})
  }
}

console.log(`\n  查询样本 ${sample.length} 个`)
