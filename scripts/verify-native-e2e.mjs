/**
 * native 后端端到端验证：Node 全链路 vs Python 参考。
 *
 * 三段必须同时正确，码才会一致：
 *   分词器（已单独验证）× ONNX 推理 × 编码器数学（已单独验证）
 * 这里用同一批词直接跑「嵌入 → 码」，与 Python 的裸码逐位比对。
 *
 * 运行：node scripts/verify-native-e2e.mjs
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { readNpz } from '../lib/native/npz.js'
import { NativeEmbedder } from '../lib/native/embed.js'
import { buildSegmentIndex } from '../lib/native/encode.js'

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ✅ ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`  ❌ ${name}${detail ? '  ' + detail : ''}`) }
}

const MODEL_DIR = 'F:\\hsh64_models\\bge-small-zh-v1.5'
const ref = JSON.parse(readFileSync(new URL('./native-ref.json', import.meta.url), 'utf8'))

console.log('=== 1) 初始化 native 嵌入器 ===')
const emb = new NativeEmbedder({ modelDir: MODEL_DIR })
try {
  await emb.init()
  check('初始化成功', true, `载入 ${emb.loadMs} ms，维度 ${emb.dimension}`)
} catch (e) {
  check('初始化成功', false, e.message)
  console.log('\n如果提示缺少 onnxruntime-node：npm i onnxruntime-node')
  process.exit(1)
}
check('维度 = 512', emb.dimension === 512, String(emb.dimension))

console.log('\n=== 2) 嵌入单条文本 ===')
{
  const t0 = Date.now()
  const v = await emb.encode(['传统手工艺'])
  const ms = Date.now() - t0
  check('返回一维向量', v.length === 512, `${v.length} 维 / ${ms} ms`)
  let norm = 0
  for (let i = 0; i < v.length; i++) norm += v[i] * v[i]
  check('已 L2 归一化', Math.abs(Math.sqrt(norm) - 1) < 1e-4, `|v|=${Math.sqrt(norm).toFixed(6)}`)
}

console.log('\n=== 3) Node vs Python：同一批词的裸码 ===')
const codecNpz = readNpz(readFileSync(join(homedir(), '.dsh', 'hsh64', 'codec-d512.npz')))
const codec = {
  mean: codecNpz.mean.data,
  comps: codecNpz.comps.data,
  R: codecNpz.R.data,
  bits: codecNpz.comps.shape[0],
}

const tokens = ref.words.map((w, i) => ({ w, flag: 'x', feat: 0, start: i, end: i + 1 }))
const seg = await buildSegmentIndex('', codec, emb, {
  tokens,
  postproc: false,
  posK: 10,
  iters: 10,
})
check('产出词数一致', seg.words.length === ref.words.length, `${seg.words.length} / ${ref.words.length}`)

let mismatch = 0
const bad = []
for (let i = 0; i < ref.words.length; i++) {
  const got = seg.words[i]?.simHex
  const want = ref.bareHex[i]
  if (got !== want) {
    mismatch++
    if (bad.length < 5) bad.push({ word: ref.words[i], got, want })
  }
}
check('裸码逐位一致', mismatch === 0, mismatch ? `${mismatch}/${ref.words.length} 条不一致` : `${ref.words.length} 条全一致`)
for (const b of bad) console.log(`    ${b.word}: js=${b.got}  py=${b.want}`)

console.log('\n=== 4) 真实文本编码（含分词 + 后处理）===')
{
  const TEXT = [
    '传统手工艺在当代面临传承断层的问题。师父带徒弟的方式效率低，年轻人更愿意去城市工作。',
    '一些团队开始用短视频记录工序，把老师傅的手法拆解成可以反复观看的片段，让学习不再依赖见面。',
    '数据库设计里也有类似的问题：文档写得很细，但没人愿意读完，最后还是要靠口头传递。',
    '压缩算法处理的正是同一件事：信息密度越高，越需要一种能按需展开的方式。',
  ].join('\n')
  const t0 = Date.now()
  const out = await buildSegmentIndex(TEXT, codec, emb, { postproc: true, posK: 10, iters: 10 })
  const ms = Date.now() - t0
  check('编码成功', out.words.length > 0,
    `${out.words.length} 词 / ${ms} ms（嵌入 ${out.stats.t_embed_ms} / 码 ${out.stats.t_encode_ms} / 后处理 ${out.stats.t_postproc_ms}）`)
  check('引擎标记 native', out.stats.engine === 'native')
  check('后处理有生效', out.stats.changed_by_postproc > 0, `翻转 ${out.stats.changed_by_postproc} 行`)

  const w0 = out.words[0]
  check('词条字段齐全',
    !!(w0.w && w0.simHex && w0.codeHex && Number.isInteger(w0.start)),
    JSON.stringify(w0))
  check('simHex 13 位', /^[0-9a-f]{13}$/.test(w0.simHex), w0.simHex)
  check('codeHex 16 位', /^[0-9a-f]{16}$/.test(w0.codeHex), w0.codeHex)

  // 后处理是按「出现位置」逐条优化的，所以同一个词在不同上下文拿到不同 sim 位
  // 是算法本身的语义，不是 bug。这里只校验真正需要稳定的部分：
  //   a) 关闭后处理时，同一个词必须同码
  //   b) 开着后处理时，abs 字节（低 8 位）仍按词稳定
  const noPost = await buildSegmentIndex(TEXT, codec, emb, { postproc: false })
  const byWord = new Map()
  let conflict = 0
  for (const w of noPost.words) {
    const prev = byWord.get(w.w)
    if (prev !== undefined && prev !== w.codeHex) conflict++
    byWord.set(w.w, w.codeHex)
  }
  check('关闭后处理时同词同码', conflict === 0,
    conflict ? `${conflict} 处冲突` : `${byWord.size} 个不同词`)

  const absByWord = new Map()
  let absConflict = 0
  for (const w of out.words) {
    const abs = w.codeHex.slice(-2)
    const prev = absByWord.get(w.w)
    if (prev !== undefined && prev !== abs) absConflict++
    absByWord.set(w.w, abs)
  }
  check('abs 字节按词稳定', absConflict === 0,
    absConflict ? `${absConflict} 处冲突` : `${absByWord.size} 个词`)

  const codesByWord = new Map()
  for (const w of out.words) {
    if (!codesByWord.has(w.w)) codesByWord.set(w.w, new Set())
    codesByWord.get(w.w).add(w.codeHex)
  }
  const varied = [...codesByWord.values()].filter((x) => x.size > 1).length
  console.log(`    （信息）后处理使 ${varied} 个词出现多个码 —— 由「按位置优化」决定，符合预期`)

  // 偏移能还原原文
  let offsetOk = 0
  for (const w of out.words) if (TEXT.slice(w.start, w.end) === w.w) offsetOk++
  check('字符偏移可还原原文', offsetOk === out.words.length, `${offsetOk}/${out.words.length}`)

  console.log('\n  前 8 个词：')
  for (const w of out.words.slice(0, 8)) {
    console.log(`    ${w.w}<${w.flag}> ${w.simHex} ${w.codeHex} [${w.start},${w.end})`)
  }
}

console.log('\n=== 5) 性能 ===')
{
  const TEXT = '传统手工艺在当代面临传承断层的问题。师父带徒弟的方式效率低，年轻人更愿意去城市工作。'
  await buildSegmentIndex(TEXT, codec, emb, {})
  const t0 = Date.now()
  const N = 5
  for (let i = 0; i < N; i++) await buildSegmentIndex(TEXT, codec, emb, {})
  const ms = (Date.now() - t0) / N
  check('单段编码 < 500 ms', ms < 500, `${ms.toFixed(0)} ms / 段（${TEXT.length} 字）`)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
