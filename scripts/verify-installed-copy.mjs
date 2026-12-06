/**
 * 用「profile 里实际安装的插件副本」跑一次完整原生编码。
 *
 * 这是最接近宿主真实运行路径的验证：不 import 仓库源码，而是 import
 * C:\Users\Admin\.dsh\profiles\desktop\node_modules\dsh-hsh64 里的文件。
 */
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const INSTALLED = 'C:\\Users\\Admin\\.dsh\\profiles\\desktop\\node_modules\\dsh-hsh64'
const url = (p) => pathToFileURL(join(INSTALLED, p)).href

let pass = 0
let fail = 0
const check = (n, ok, d = '') => {
  if (ok) { pass++; console.log(`  OK  ${n}${d ? '  ' + d : ''}`) }
  else { fail++; console.log(`  XX  ${n}${d ? '  ' + d : ''}`) }
}

const { createNativeBackend } = await import(url('lib/native/backend.js'))
const { Encoder } = await import(url('lib/encoder.js'))

console.log('=== 1) 已安装副本的模块可加载 ===')
check('backend.js 可 import', typeof createNativeBackend === 'function')
check('encoder.js 可 import', typeof Encoder === 'function')

console.log('\n=== 2) 原生后端初始化 ===')
const be = createNativeBackend({})
const ok = await be.ensure()
const info = be.info()
check('后端可用', ok === true, ok ? '' : info.reason || '')
if (ok) {
  check('模型路径', !!info.model, info.model)
  check('维度 512', info.dim === 512, String(info.dim))
  check('载入耗时', typeof info.loadMs === 'number', `${info.loadMs} ms`)
  check('编码器来源', !!info.codec, info.codec)
}

console.log('\n=== 3) 真实编码 + 检索 ===')
if (ok) {
  const TEXT = [
    '传统手工艺在当代面临传承断层的问题。师父带徒弟的方式效率低，年轻人更愿意去城市工作。',
    '一些团队开始用短视频记录工序，把老师傅的手法拆解成可以反复观看的片段，让学习不再依赖见面。',
    '数据库设计里也有类似的问题：文档写得很细，但没人愿意读完，最后还是要靠口头传递。',
  ].join('\n')

  const t0 = Date.now()
  const seg = await be.encodeSegment(TEXT, { postproc: true, posK: 10, iters: 10 })
  const ms = Date.now() - t0
  check('编码成功', seg.words.length > 0, `${seg.words.length} 词 / ${ms} ms`)
  check('引擎标记 native', seg.stats.engine === 'native')
  check('后处理生效', seg.stats.changed_by_postproc > 0, `翻转 ${seg.stats.changed_by_postproc} 行`)

  const q = await be.encodeQueries(['传承'])
  check('查询编码', /^[0-9a-f]{13}$/.test(q[0].simHex), q[0].simHex)

  // 汉明距离检索（模拟 hsh_search）
  const qb = BigInt('0x' + q[0].simHex)
  const scored = new Map()
  for (const w of seg.words) {
    let x = qb ^ BigInt('0x' + w.simHex)
    let d = 0
    while (x) { d += Number(x & 1n); x >>= 1n }
    const prev = scored.get(w.w)
    if (prev === undefined || d < prev) scored.set(w.w, d)
  }
  const top = [...scored.entries()].sort((a, b) => a[1] - b[1]).slice(0, 5)
  check('检索命中「传承」', top[0][0] === '传承', top.map(([w, d]) => `${w}(${d})`).join(' '))

  // 字符偏移可还原
  let bad = 0
  for (const w of seg.words) if (TEXT.slice(w.start, w.end) !== w.w) bad++
  check('偏移可还原原文', bad === 0, `${seg.words.length - bad}/${seg.words.length}`)
}

console.log('\n=== 4) Encoder 选择引擎 ===')
if (ok) {
  const enc = new Encoder({
    sidecar: { encodeSegment: async () => { throw new Error('不该走 Python') } },
    wantEngine: () => 'auto',
    semanticEnsure: async () => { throw new Error('不该走 Python') },
    log: () => {},
    waitMs: 3000,
    nativeEnsure: () => be.ensure(),
    nativeEncodeSegment: (t, o) => be.encodeSegment(t, o),
    nativeEncodeQueries: (qs) => be.encodeQueries(qs),
  })
  const e = await enc.resolve()
  check('auto 选中 native', e === 'native', String(e))
  const d = enc.describe()
  check('describe 报告 native', d.effective === 'native', `${d.native} / ${d.effective}`)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
