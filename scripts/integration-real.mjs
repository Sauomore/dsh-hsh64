/**
 * 真实集成测试：用实际 Python 边车 + 实际 bge-large 模型，跑完整链路。
 *
 * 覆盖：边车启动 → 模型载入 → 段编码 → 落盘 → 检索 → 定位 → 截取 → 统计
 * 不依赖 DSH 宿主（index.js 需要的 @deepseek-ai/* 由宿主注入，本地无法解析）。
 *
 * 运行：node scripts/integration-real.mjs
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { homedir } from 'node:os'

import { Sidecar } from '../lib/sidecar.js'
import { Encoder, ENGINE_SEMANTIC, ENGINE_LEXICAL, engineOfSegment } from '../lib/encoder.js'
import { Store, bitsFromHex, sampleBitIndices, hammingOnIndices } from '../lib/store.js'
import { runDoctor } from '../lib/doctor.js'

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ✅ ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`  ❌ ${name}${detail ? '  ' + detail : ''}`) }
}

const TEXT = [
  '传统手工艺在当代面临传承断层的问题。师父带徒弟的方式效率低，年轻人更愿意去城市工作。',
  '一些团队开始用短视频记录工序，把老师傅的手法拆解成可以反复观看的片段，让学习不再依赖见面。',
  '数据库设计里也有类似的问题：文档写得很细，但没人愿意读完，最后还是要靠口头传递。',
  '压缩算法处理的正是同一件事：信息密度越高，越需要一种能按需展开的方式。',
].join('\n')

const codecPath = join(homedir(), '.dsh', 'hsh64', 'codec.npz')
const sidecar = new Sidecar({ model: '', python: 'F:\\python311\\python.exe' })
const encoder = new Encoder({
  sidecar,
  wantEngine: () => 'auto',
  semanticEnsure: () => sidecar.codecEnsure(codecPath, '', ''),
  log: (m) => console.log('    [log] ' + m),
  waitMs: 90_000, // 集成测试允许等模型载入
})

let store = null
let tmp = null

try {
  console.log('=== 1) 真实边车启动 ===')
  const t0 = Date.now()
  const port = await sidecar.start()
  check('边车启动', port > 0, `端口 ${port} / ${Date.now() - t0} ms`)

  console.log('\n=== 2) 引擎解析（auto → 应升级为语义）===')
  const eng = await encoder.resolve()
  check('解析到语义引擎', eng === ENGINE_SEMANTIC, eng)
  const st = encoder.describe()
  check('describe 报告 ready', st.semantic === 'ready', JSON.stringify(st.semantic))

  console.log('\n=== 3) 真实语义编码 ===')
  tmp = await mkdtemp(join(tmpdir(), 'hsh64-real-'))
  store = new Store(tmp, '.hsh')
  const t1 = Date.now()
  const seg = await encoder.encodeSegment(TEXT, { postproc: true })
  const encMs = Date.now() - t1
  check('编码成功', seg.words.length > 0, `${seg.words.length} 词 / ${encMs} ms`)
  check('stats.engine = semantic', seg.stats.engine === ENGINE_SEMANTIC, seg.stats.engine)
  check('带后处理统计', 'changed_by_postproc' in (seg.stats || {}),
    `翻转 ${seg.stats.changed_by_postproc} 个`)

  const sample = seg.words[0]
  const fields = ['w', 'flag', 'feat', 'simHex', 'codeHex', 'start', 'end']
  check('字段齐全', fields.every((k) => k in sample), JSON.stringify(sample))
  check('simHex 13 位', /^[0-9a-f]{13}$/.test(sample.simHex), sample.simHex)
  check('codeHex 16 位', /^[0-9a-f]{16}$/.test(sample.codeHex), sample.codeHex)

  console.log('\n=== 4) 落盘与载入 ===')
  const mf = await store.writeSegment('integ', 'seg-1', { text: TEXT, words: seg.words, stats: seg.stats })
  check('落盘', mf.words === seg.words.length, `${mf.words} 词 / ${mf.chars} 字符`)
  const views = await store.loadAll('integ')
  check('载入 1 段', views.length === 1)
  check('引擎标记透传', engineOfSegment(views[0].stats) === ENGINE_SEMANTIC)
  const usage = await store.usage('integ')
  check('体积统计', usage.bytes > 0,
    `${(usage.bytes / 1024).toFixed(1)} KB / ${(usage.bytes / Buffer.byteLength(TEXT)).toFixed(1)}× 原文`)

  console.log('\n=== 5) 真实检索链路 ===')
  const view = views[0]
  const idxs = Array.from({ length: 52 }, (_, i) => i)

  async function search(query, k = 8) {
    const { codes } = await encoder.encodeQueries([query], ENGINE_SEMANTIC)
    const qb = bitsFromHex(codes[0].simHex)
    const best = new Map()
    for (const w of view.words) {
      const d = hammingOnIndices(qb, w.bits, idxs)
      const prev = best.get(w.w)
      if (prev === undefined || d < prev.d) best.set(w.w, { d, word: w.w })
    }
    return [...best.values()].sort((a, b) => a.d - b.d).slice(0, k)
  }

  // 5a 字面查询
  const literal = await search('传承')
  check('字面查询命中「传承」', literal[0].word === '传承', `top1=${literal[0].word} d=${literal[0].d}`)

  // 5b 同义词查询（语义引擎的核心优势）
  const synonym = await search('记录')
  const synTop = synonym.map((x) => x.word)
  check('同义查询「记录」能捞到相关词',
    synTop.some((w) => ['视频', '工序', '片段', '手法', '拆解'].includes(w)),
    `top=${synTop.slice(0, 5).join(',')}`)

  // 5c 语义相关但字面无关
  const semantic = await search('学习方式')
  const semTop = semantic.map((x) => x.word)
  check('语义查询「学习方式」捞到「师父/徒弟/手法」类词',
    semTop.some((w) => ['师父', '徒弟', '手法', '学习', '见面'].includes(w)),
    `top=${semTop.slice(0, 5).join(',')}`)

  // 5d 定位与截取
  const target = view.words.find((w) => w.w === '传承')
  check('定位到字符偏移', !!target, target ? `${target.start}-${target.end}` : '')
  check('按偏移精确取回', TEXT.slice(target.start, target.end) === '传承',
    JSON.stringify(TEXT.slice(target.start, target.end)))

  console.log('\n=== 6) 同词同码 ===')
  const codes = new Set(view.words.filter((w) => w.w === '传承').map((w) => w.codeHex))
  check('同一词只有一个码', codes.size === 1, `${codes.size} 个`)

  console.log('\n=== 7) 真实环境自检报告 ===')
  const doc = await runDoctor({
    cfg: { store, indexDir: '.hsh' },
    sidecar, encoder, sessionId: 'integ', compaction: null,
  })
  console.log(doc.text.split('\n').map((l) => '    ' + l).join('\n'))
  check('自检报告生成', doc.text.length > 100, `${doc.text.length} 字符`)
  check('识别出语义模式', /语义模式/.test(doc.text))
  check('报告真实 Python 路径', doc.text.includes('python311') || doc.text.includes('Python：'))

  console.log('\n=== 8) 关闭边车 ===')
  const t2 = Date.now()
  await sidecar.stop()
  check('边车已关闭', Date.now() - t2 < 5000, `${Date.now() - t2} ms`)

} catch (e) {
  fail++
  console.log('\n  ❌ 集成测试异常: ' + (e && e.message))
  console.log((e && e.stack || '').split('\n').slice(0, 6).map((l) => '     ' + l).join('\n'))
} finally {
  try { await sidecar.stop() } catch {}
  if (tmp) { try { await rm(tmp, { recursive: true, force: true }) } catch {} }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
