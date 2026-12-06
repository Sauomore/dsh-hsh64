/** 验证干净安装出来的 0.5 MB 副本可用（零依赖路径）。 */
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const INSTALLED = 'F:\\Cabinet-BNN\\_npm-clean-test2\\node_modules\\dsh-hsh64'
const url = (p) => pathToFileURL(join(INSTALLED, p)).href

let pass = 0
let fail = 0
const check = (n, ok, d = '') => {
  if (ok) { pass++; console.log(`  OK  ${n}${d ? '  ' + d : ''}`) }
  else { fail++; console.log(`  XX  ${n}${d ? '  ' + d : ''}`) }
}

console.log('=== 轻量引擎（零依赖，装完就能用）===')
const lex = await import(url('lib/codec-lexical.js'))
const seg = lex.encodeSegment('传统手工艺在当代面临传承断层问题，压缩算法要保留可检索性。')
check('编码成功', seg.words.length > 0, `${seg.words.length} 词`)
check('引擎标记 lexical', seg.stats.engine === 'lexical')
const q = lex.encodeQueries(['传承', '压缩'])
check('查询编码', q.length === 2 && /^[0-9a-f]{13}$/.test(q[0].simHex), q[0].simHex)

console.log('\n=== 原生后端在缺少 onnxruntime-node 时的行为 ===')
const { createNativeBackend } = await import(url('lib/native/backend.js'))
const be = createNativeBackend({})
const ok = await be.ensure()
check('优雅不可用（不抛错）', ok === false)
check('原因带安装指引', /onnxruntime-node/.test(be.info().reason || ''), be.info().reason || '')
let threw = false
try { await be.encodeSegment('测试', {}) } catch (e) { threw = /onnxruntime/.test(e.message) }
check('调用时给明确错误', threw)

console.log('\n=== 内置编码器随包存在 ===')
import { readdirSync, existsSync } from 'node:fs'
check('data/ 目录存在', existsSync(join(INSTALLED, 'data')))
const dataFiles = readdirSync(join(INSTALLED, 'data'))
check('含预拟合编码器', dataFiles.some((f) => /codec-.*-d512\.json/.test(f)), dataFiles.join(','))

console.log('\n=== 模块都能 import（模块级异常防线）===')
for (const f of ['lib/native/npz.js', 'lib/native/codec-math.js', 'lib/native/codec-json.js',
                 'lib/native/tokenizer.js', 'lib/native/embed.js', 'lib/native/encode.js',
                 'lib/encoder.js', 'lib/doctor.js']) {
  try {
    await import(url(f))
    check(f, true)
  } catch (e) {
    check(f, false, e.message.slice(0, 90))
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
