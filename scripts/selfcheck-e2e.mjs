/**
 * 端到端自检：轻量编码 → 落盘 → 载入 → 检索 → 按偏移取回原文。
 * 不依赖 DSH 宿主，只验证 store + codec 这条链。
 *
 * 运行：node scripts/selfcheck-e2e.mjs
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Store, bitsFromHex, hammingOnIndices } from '../lib/store.js'
import { encodeSegment, encodeQueries } from '../lib/codec-lexical.js'

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ✅ ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`  ❌ ${name}${detail ? '  ' + detail : ''}`) }
}

const TEXT = [
  '传统手工艺在当代面临传承断层的问题。',
  '师父带徒弟的方式效率低，年轻人又更愿意去城市工作。',
  '一些团队开始用短视频记录工序，把老师傅的手法拆解成可以反复观看的片段。',
  '数据库设计里也有类似的问题：文档写得很细，但没人愿意读。',
].join('\n')

const ALL_BITS = Array.from({ length: 52 }, (_, i) => i)

const dir = await mkdtemp(join(tmpdir(), 'hsh64-e2e-'))
try {
  const store = new Store(dir, '.hsh')
  const sid = 'test-session'

  const r = encodeSegment(TEXT)
  const stats = { ...r.stats, engine: 'lexical' }
  const manifest = await store.writeSegment(sid, 'seg-a', { text: TEXT, words: r.words, stats })
  check('段落已落盘', manifest.words === r.words.length, `${manifest.words} 词 / ${manifest.chars} 字符`)

  const views = await store.loadAll(sid)
  check('载入 1 段', views.length === 1)
  check('manifest.stats.engine 透传到检索视图',
    !!views[0].stats && views[0].stats.engine === 'lexical', JSON.stringify(views[0].stats))

  const view = views[0]

  /** 全位汉明检索（与 hsh_search 同口径，只是不采样）。 */
  function search(query, k = 5) {
    const [code] = encodeQueries([query])
    const qb = bitsFromHex(code.simHex)
    const best = new Map()
    for (const w of view.words) {
      const d = hammingOnIndices(qb, w.bits, ALL_BITS)
      const prev = best.get(w.w)
      if (prev === undefined || d < prev.d) best.set(w.w, { d, word: w.w })
    }
    return [...best.values()].sort((a, b) => a.d - b.d).slice(0, k)
  }

  const hit = search('传承')
  check('查询「传承」命中同词（距离 0）', hit[0].word === '传承' && hit[0].d === 0,
    `top1=${hit[0].word} d=${hit[0].d}`)

  const miss = search('天气')
  check('查询语料外的「天气」不产生 0 距离命中', miss[0].d > 0,
    `top1=${miss[0].word} d=${miss[0].d}`)

  const target = view.words.find((w) => w.w === '传承')
  check('找到「传承」的偏移', !!target, target ? `${target.start}-${target.end}` : '')
  check('按偏移能精确取回原词', TEXT.slice(target.start, target.end) === '传承',
    JSON.stringify(TEXT.slice(target.start, target.end)))

  const codes = new Set(view.words.filter((w) => w.w === '传承').map((w) => w.codeHex))
  check('同词同码', codes.size === 1, `${codes.size} 个不同码`)

  const usage = await store.usage(sid)
  const bytesPerWord = usage.bytes / manifest.words
  check('体积统计可用', usage.segments === 1 && usage.bytes > 0,
    `${usage.bytes} 字节 / ${bytesPerWord.toFixed(0)} 字节每词`)
} finally {
  await rm(dir, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
