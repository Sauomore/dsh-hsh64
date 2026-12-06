/**
 * BERT WordPiece 分词器（纯 JS）。
 *
 * 为什么自己写：native 后端要把「文本 → token id」这一层也搬到 Node，
 * 才能完全不依赖 Python。试过 @huggingface/tokenizers 但那个包没有文档、
 * 版本 0.2.0，行为无法核对；而 WordPiece 的规则是公开且确定的，自己写
 * 反而能逐 id 对照 HuggingFace 验证。
 *
 * 规则（对齐 transformers 的 BertTokenizerFast + tokenizer.json）：
 *   1. 清理控制字符、空白归一化
 *   2. 中日韩字符两侧加空格（handle_chinese_chars）
 *   3. 统一小写（仅当 lowercase=true；bge 中文模型是 false）
 *   4. 按空白与标点切分（BertPreTokenizer）
 *   5. 贪心最长匹配 WordPiece，续接片段带 "##"
 *   6. 加 [CLS] / [SEP]，截断到 maxLength
 *
 * 验证：scripts/verify-native-tokenizer.mjs 与 HuggingFace 逐 id 比对。
 */
import { readFileSync } from 'node:fs'

const CLS = '[CLS]'
const SEP = '[SEP]'
const UNK = '[UNK]'
const PAD = '[PAD]'

// 中日韩统一表意文字 + 扩展 A + 兼容区 + 假名 + 谚文
const CJK = [
  [0x4e00, 0x9fff], [0x3400, 0x4dbf], [0x20000, 0x2a6df], [0x2a700, 0x2b73f],
  [0x2b740, 0x2b81f], [0x2b820, 0x2ceaf], [0xf900, 0xfaff], [0x2f800, 0x2fa1f],
  [0x3040, 0x309f], [0x30a0, 0x30ff], [0xac00, 0xd7af],
]

const isCjk = (cp) => {
  for (const [a, b] of CJK) if (cp >= a && cp <= b) return true
  return false
}
const isWhitespace = (ch) => /\s/u.test(ch)
const isControl = (ch) => /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\ufeff]/.test(ch)
const isPunctuation = (ch) => /\p{P}/u.test(ch)

/** 清理与归一化（对应 BertNormalizer）。 */
function normalize(text, { lowercase = false, cleanText = true, handleChineseChars = true } = {}) {
  let out = ''
  for (const ch of text) {
    const cp = ch.codePointAt(0)
    if (cleanText) {
      if (cp === 0 || cp === 0xfffd) continue
      if (isControl(ch)) continue
      if (isWhitespace(ch)) { out += ' '; continue }
    }
    if (handleChineseChars && isCjk(cp)) { out += ` ${ch} `; continue }
    out += ch
  }
  if (lowercase) out = out.toLowerCase()
  return out
}

/** BertPreTokenizer：空白处切分，标点单独成片。 */
function preTokenize(text) {
  const pieces = []
  let cur = ''
  const flush = () => { if (cur) { pieces.push(cur); cur = '' } }
  for (const ch of text) {
    if (isWhitespace(ch)) { flush(); continue }
    if (isPunctuation(ch)) { flush(); pieces.push(ch); continue }
    cur += ch
  }
  flush()
  return pieces
}

export class WordPieceTokenizer {
  /**
   * @param {object} opts
   * @param {string} opts.tokenizerJson   tokenizer.json 的路径
   * @param {number} [opts.maxLength]
   */
  constructor({ tokenizerJson, maxLength = 512 }) {
    const raw = JSON.parse(readFileSync(tokenizerJson, 'utf8'))
    const model = raw.model || {}
    if (model.type !== 'WordPiece') {
      throw new Error(`不支持的模型类型：${model.type}（只实现了 WordPiece）`)
    }
    this.maxLength = maxLength
    this.vocab = model.vocab || {}
    this.unkToken = model.unk_token || UNK
    this.continuingPrefix = model.continuing_subword_prefix ?? '##'
    this.maxInputCharsPerWord = model.max_input_chars_per_word ?? 100

    const norm = raw.normalizer || {}
    this.opts = {
      lowercase: norm.lowercase === true,
      cleanText: norm.clean_text !== false,
      handleChineseChars: norm.handle_chinese_chars !== false,
    }

    const pp = raw.post_processor
    // TemplateProcessing 明确给出了 [CLS] A [SEP]；没有就按 BERT 约定补
    this.addSpecial = !pp || pp.type === 'TemplateProcessing'

    this.ids = {
      cls: this.vocab[raw.post_processor?.single?.[0]?.SpecialToken?.id || CLS] ?? 101,
      sep: this.vocab[raw.post_processor?.single?.[2]?.SpecialToken?.id || SEP] ?? 102,
      unk: this.vocab[this.unkToken] ?? 100,
      pad: this.vocab[PAD] ?? 0,
    }
  }

  /** 单个「预切分片」→ WordPiece 子词。 */
  wordPiece(piece) {
    if (piece.length > this.maxInputCharsPerWord) return [this.ids.unk]
    const out = []
    let start = 0
    while (start < piece.length) {
      let end = piece.length
      let found = null
      while (start < end) {
        let sub = piece.slice(start, end)
        if (start > 0) sub = this.continuingPrefix + sub
        if (Object.hasOwn(this.vocab, sub)) { found = this.vocab[sub]; break }
        end--
      }
      if (found === null) return [this.ids.unk]
      out.push(found)
      start = end
    }
    return out
  }

  /** 文本 → token id 数组（含 [CLS]/[SEP]，不 padding）。 */
  encode(text) {
    const norm = normalize(String(text ?? ''), this.opts)
    const pieces = preTokenize(norm)
    const ids = []
    for (const p of pieces) {
      for (const id of this.wordPiece(p)) ids.push(id)
    }
    if (this.addSpecial) {
      const room = Math.max(0, this.maxLength - 2)
      const body = ids.length > room ? ids.slice(0, room) : ids
      return [this.ids.cls, ...body, this.ids.sep]
    }
    return ids.length > this.maxLength ? ids.slice(0, this.maxLength) : ids
  }

  /** 批量编码 + padding，返回 { ids: BigInt64Array|number[][], mask } 。 */
  encodeBatch(texts) {
    const seqs = texts.map((t) => this.encode(t))
    const width = Math.max(...seqs.map((s) => s.length), 1)
    const n = seqs.length
    const ids = new BigInt64Array(n * width)
    const mask = new BigInt64Array(n * width)
    for (let i = 0; i < n; i++) {
      const s = seqs[i]
      for (let j = 0; j < width; j++) {
        if (j < s.length) { ids[i * width + j] = BigInt(s[j]); mask[i * width + j] = 1n }
        else ids[i * width + j] = BigInt(this.ids.pad)
      }
    }
    return { ids, mask, width, count: n }
  }
}
