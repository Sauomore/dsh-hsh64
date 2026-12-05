/**
 * 量一下真实索引体积（用于修正文档里的数字）。
 * 运行：node scripts/measure-size.mjs
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { encodeSegment } from '../lib/codec-lexical.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')

for (const rel of ['docs/architecture.zh.md', 'README.zh.md']) {
  const text = readFileSync(join(ROOT, rel), 'utf8')
  const r = encodeSegment(text)
  const jsonl = r.words.map((w) => JSON.stringify(w)).join('\n')
  const bytes = Buffer.byteLength(jsonl, 'utf8')
  const srcBytes = Buffer.byteLength(text, 'utf8')
  const codeBytes = r.words.length * 8 // 64 位码本身的字节数
  console.log(`\n  ${rel}`)
  console.log(`    原文        ${text.length} 字符 / ${(srcBytes / 1024).toFixed(1)} KB`)
  console.log(`    词数        ${r.words.length}`)
  console.log(`    words.jsonl ${(bytes / 1024).toFixed(1)} KB  → ${(bytes / srcBytes).toFixed(1)}× 原文 / ${(bytes / r.words.length).toFixed(0)} 字节每词`)
  console.log(`    纯码体积    ${(codeBytes / 1024).toFixed(1)} KB  → ${(codeBytes / srcBytes).toFixed(2)}× 原文`)
}
