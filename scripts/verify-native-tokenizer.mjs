/**
 * 验证 JS 分词器与 HuggingFace 逐 id 一致。
 *
 * 分词差一个 id，嵌入就会变，码就会变 —— 而且是静默的。所以这一层必须
 * 用真实参考数据比对，不能靠肉眼看着「差不多」。
 *
 * 运行：
 *   python scripts/gen_tokenizer_ref.py     # 生成参考
 *   node scripts/verify-native-tokenizer.mjs
 */
import { readFileSync } from 'node:fs'
import { WordPieceTokenizer } from '../lib/native/tokenizer.js'

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ✅ ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`  ❌ ${name}${detail ? '  ' + detail : ''}`) }
}

const ref = JSON.parse(readFileSync(new URL('./tokenizer-ref.json', import.meta.url), 'utf8'))
const tok = new WordPieceTokenizer({
  tokenizerJson: ref.tokenizerJson,
  maxLength: ref.maxLength,
})

console.log('=== 1) 加载 ===')
check('词表大小一致', Object.keys(tok.vocab).length === ref.vocabSize,
  `${Object.keys(tok.vocab).length} / ${ref.vocabSize}`)
check('特殊 token id 正确',
  tok.ids.cls === ref.special.cls && tok.ids.sep === ref.special.sep &&
  tok.ids.unk === ref.special.unk && tok.ids.pad === ref.special.pad,
  JSON.stringify(tok.ids))
check('小写设置一致', tok.opts.lowercase === ref.opts.lowercase, String(tok.opts.lowercase))
check('中文切分设置一致', tok.opts.handleChineseChars === ref.opts.handleChineseChars)

console.log('\n=== 2) 逐条比对 token id ===')
let mismatch = 0
const fails = []
for (const c of ref.cases) {
  const got = tok.encode(c.text)
  const want = c.ids
  const same = got.length === want.length && got.every((v, i) => v === want[i])
  if (!same) {
    mismatch++
    if (fails.length < 3) {
      let firstDiff = -1
      for (let i = 0; i < Math.max(got.length, want.length); i++) {
        if (got[i] !== want[i]) { firstDiff = i; break }
      }
      fails.push({ text: c.text.slice(0, 40), firstDiff, got: got.slice(0, 20), want: want.slice(0, 20) })
    }
  }
}
check(`${ref.cases.length} 条文本 id 全一致`, mismatch === 0, mismatch ? `${mismatch} 条不一致` : '')
for (const f of fails) {
  console.log(`    「${f.text}」首个差异位置 ${f.firstDiff}`)
  console.log(`      js: ${f.got.join(',')}`)
  console.log(`      hf: ${f.want.join(',')}`)
}

console.log('\n=== 3) 边界情况 ===')
const edge = [
  ['空串', ''],
  ['单个空格', ' '],
  ['全英文', 'hello world'],
  ['英文大小写', 'Hello World HELLO'],
  ['中英混合', '用 ONNX 跑 bge-small 模型'],
  ['全标点', '，。！？；：'],
  ['数字', '123 456 7890'],
  ['超长文本', '传统手工艺'.repeat(200)],
  ['emoji', '🔥 传承 😀'],
  ['换行与制表', 'a\nb\tc'],
]
for (const [name, text] of edge) {
  try {
    const ids = tok.encode(text)
    const ok = Array.isArray(ids) && ids.length > 0 && ids.length <= ref.maxLength &&
      ids[0] === tok.ids.cls && ids[ids.length - 1] === tok.ids.sep
    check(`${name}（${ids.length} tokens）`, ok)
  } catch (e) {
    check(`${name}`, false, e.message)
  }
}

console.log('\n=== 4) 批量编码与 padding ===')
{
  const { ids, mask, width, count } = tok.encodeBatch(['传统手工艺', '短', '这是一段更长的中文文本用于测试padding'])
  check('批量形状正确', count === 3 && width > 0, `${count} 条 × ${width}`)
  check('mask 长度一致', mask.length === ids.length)
  const maskSum = Array.from(mask).filter((v) => v === 1n).length
  check('mask 计数合理', maskSum > 0 && maskSum < ids.length, `有效 ${maskSum} / 总 ${ids.length}`)
  const padCount = Array.from(mask).filter((v) => v === 0n).length
  check('有 padding 位', padCount > 0, `${padCount} 位`)
}

console.log('\n=== 5) 性能 ===')
{
  const text = '传统手工艺在当代面临传承断层的问题。师父带徒弟的方式效率很低，年轻人更愿意去城市工作。'
  tok.encode(text)
  const t0 = Date.now()
  const N = 200
  for (let i = 0; i < N; i++) tok.encode(text)
  const ms = (Date.now() - t0) / N
  check('单段分词 < 2 ms', ms < 2, `${ms.toFixed(3)} ms / 段（${text.length} 字）`)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
