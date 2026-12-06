/**
 * 自检报告自检：两种环境的报告内容是否说得清、建议是否正确。
 *
 * 运行：node scripts/selfcheck-doctor.mjs
 */
import { runDoctor, packageVersion } from '../lib/doctor.js'

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ✅ ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`  ❌ ${name}${detail ? '  ' + detail : ''}`) }
}

const fakeStore = {
  listSegments: async () => [],
  usage: async () => ({ segments: 0, bytes: 0 }),
}
const fakeCfg = { store: fakeStore, indexDir: '.hsh' }

console.log('=== 1) 没有 Python 的环境（轻量模式）===')
const noPySidecar = {
  resolvePython() { throw new Error('找不到可用的 Python 解释器') },
}
const lexicalEncoder = {
  describe: () => ({
    want: 'auto', effective: 'lexical', lastUsed: 'lexical',
    semantic: 'failed', semanticError: '找不到可用的 Python 解释器',
    lastResolveMs: 0, note: '',
  }),
}
const r1 = await runDoctor({
  cfg: fakeCfg, sidecar: noPySidecar, encoder: lexicalEncoder,
  sessionId: 'test', compaction: null,
})
console.log(r1.text.split('\n').map((l) => '    ' + l).join('\n'))

check('报告带版本号', r1.text.includes(packageVersion()), packageVersion())
check('说明当前是轻量模式', /轻量模式/.test(r1.text))
check('Python 缺失标为 ❌', r1.data.checks.find((c) => c.label === 'Python')?.ok === false)
check('给出「现在就可用」的结论', /现在就能用/.test(r1.text))
check('给出升级语义的具体命令', /pip install numpy scikit-learn jieba sentence-transformers/.test(r1.text))
check('ok=false（存在问题）', r1.data.ok === false)

console.log('\n=== 2) 有 Python 且依赖齐全的环境 ===')
const okSidecar = { resolvePython: () => 'F:\\python311\\python.exe' }
const semanticEncoder = {
  describe: () => ({
    want: 'auto', effective: 'semantic', lastUsed: 'semantic',
    semantic: 'ready', semanticError: null, lastResolveMs: 30, note: '',
  }),
}
const r2 = await runDoctor({
  cfg: fakeCfg, sidecar: okSidecar, encoder: semanticEncoder,
  sessionId: 'test', compaction: { __hsh64: true },
})
console.log('\n' + r2.text.split('\n').map((l) => '    ' + l).join('\n'))

check('识别出语义模式', /语义（能认同义词）/.test(r2.text))
check('Python 路径可见', r2.text.includes('F:\\python311\\python.exe'))
const depCheck = r2.data.checks.find((c) => c.label === '依赖')
check('依赖检查有结论', !!depCheck, depCheck ? depCheck.value : '')
check('报告结构完整（≥7 项检查）', r2.data.checks.length >= 7, `${r2.data.checks.length} 项`)

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
