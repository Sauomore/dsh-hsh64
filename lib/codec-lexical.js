/**
 * 轻量编码器：纯 JS、零依赖、零模型。
 *
 * 目的：在没有 Python / 没有语义模型时，插件仍然可用。
 * 产出的数据结构与语义编码器（python/hsh_codec.py）**逐字段一致**，
 * 所以索引格式、检索、定位、截取全链路不用改一行。
 *
 * 编码方式（与语义模式的对比）：
 *   语义模式   词 → 句向量 → PCA → ITQ → 52 位符号码（同义词离得近）
 *   轻量模式   词 → 字符 n-gram 集合 → SimHash → 52 位符号码（同字形的词离得近）
 *
 * 也就是说：轻量模式不认「同义」，只认「同样/相近的写法与用字」。
 * 对中文检索来说这并不差 —— 「传承发展」与「传承」共享 bigram，
 * 汉明距离天然更近，足以支撑「按词找原句」这个主要用法。
 *
 * 64 位码布局与语义模式相同：
 *   [63:60] feat(4)  [59:8] sim(52)  [7:0] abs(8)
 * abs 只在 (feat, sim 低 8 位) 同桶内要求唯一，不参与检索。
 */

const SIM_BITS = 52
const ABS_BITS = 8

export const ENGINE = 'lexical'

/* ------------------------------------------------------------ 哈希工具 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

/** CRC32（与 Python zlib.crc32 同值，便于跨引擎对照 abs 桶）。 */
export function crc32(str) {
  let c = 0xffffffff
  for (let i = 0; i < str.length; i++) {
    c = CRC_TABLE[(c ^ str.charCodeAt(i)) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

/** 32 位混合哈希：同输入稳定，不同种子得到独立序列。 */
function mix32(s, seed) {
  let h = (seed ^ 0x811c9dc5) >>> 0
  for (let i = 0; i < s.length; i++) {
    h = (h ^ s.charCodeAt(i)) >>> 0
    h = Math.imul(h, 0x01000193) >>> 0
  }
  h = (h ^ (h >>> 13)) >>> 0
  h = Math.imul(h, 0x5bd1e995) >>> 0
  h = (h ^ (h >>> 15)) >>> 0
  return h >>> 0
}

/* ------------------------------------------------------------ 特征：字/词形 */

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
const LATIN_RE = /^[A-Za-z][A-Za-z0-9_+#.-]*$/
const NUM_RE = /^[0-9]+([.,][0-9]+)*%?$/

/**
 * 词形分类 → 4 位 feat。
 * 语义模式用 jieba 词性（名词/动词/…），这里没有词性标注，
 * 改用**能稳定判断的字形类别**，保证同形词得到同 feat。
 */
export function classify(word) {
  if (NUM_RE.test(word)) return { flag: 'm', feat: 0x4 }
  if (LATIN_RE.test(word)) return { flag: 'eng', feat: 0x2 }
  if (CJK_RE.test(word)) return { flag: 'n', feat: 0x1 }
  return { flag: 'x', feat: 0x8 }
}

/* ------------------------------------------------------------ SimHash */

/**
 * 词的字符 n-gram 集合。
 *   unigram 权重 1  —— 单字仍带信息（「桥」「船」）
 *   bigram  权重 3  —— 中文最有效的局部特征
 *   整词    权重 2  —— 让完全相同/高度重叠的写法占据主导
 */
function gramsOf(word) {
  const w = word.toLowerCase()
  const chars = Array.from(w)
  const grams = []

  for (const c of chars) grams.push([c, 1])

  const padded = ['\u0002', ...chars, '\u0003']
  for (let i = 0; i + 1 < padded.length; i++) {
    grams.push([padded[i] + padded[i + 1], 3])
  }

  grams.push(['w:' + w, 2])
  return grams
}

const simCache = new Map()
const SIM_CACHE_MAX = 100_000

/** 词 → 52 位 BigInt 指纹（SimHash）。同词必然同码。 */
export function simBitsOf(word) {
  const key = word
  const hit = simCache.get(key)
  if (hit !== undefined) return hit

  const acc = new Int32Array(SIM_BITS)
  for (const [g, weight] of gramsOf(word)) {
    const h1 = mix32(g, 2166136261)
    const h2 = mix32(g, 0x9e3779b9)
    for (let j = 0; j < 32; j++) acc[j] += (h1 >>> j) & 1 ? weight : -weight
    for (let j = 0; j < 20; j++) acc[32 + j] += (h2 >>> j) & 1 ? weight : -weight
  }

  let v = 0n
  for (let j = 0; j < SIM_BITS; j++) v = (v << 1n) | (acc[j] >= 0 ? 1n : 0n)

  if (simCache.size >= SIM_CACHE_MAX) simCache.clear()
  simCache.set(key, v)
  return v
}

/** 52 位 → 13 位十六进制（与语义编码器高位在前一致）。 */
export function simHexOf(word) {
  return simBitsOf(word).toString(16).padStart(13, '0')
}

function bitsString(v) {
  let s = ''
  for (let j = SIM_BITS - 1; j >= 0; j--) s += (v >> BigInt(j)) & 1n ? '1' : '0'
  return s
}

/** 组装 64 位码。 */
function makeCode64(feat, sim, abs) {
  return (BigInt(feat & 0xf) << BigInt(SIM_BITS + ABS_BITS))
    | (sim << BigInt(ABS_BITS))
    | BigInt(abs & 0xff)
}

/* ------------------------------------------------------------ 分词 */

let segmenter = null
try {
  // V8 内置 ICU 词典，不需要 jieba。Node 16+ 可用。
  segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
} catch { /* 环境不支持则退回正则 */ }

/** 正则兜底：中文按连续段切分，拉丁/数字按单词。 */
function tokenizeByRegex(text) {
  const out = []
  const re = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+|[A-Za-z0-9_+#.-]+/g
  let m
  while ((m = re.exec(text)) !== null) {
    const raw = m[0]
    if (raw.length <= 2 && CJK_RE.test(raw)) {
      out.push({ w: raw, start: m.index, end: m.index + raw.length })
      continue
    }
    // 长中文串按 2 字滑窗切（近似词）
    if (CJK_RE.test(raw)) {
      for (let i = 0; i < raw.length; i += 2) {
        const piece = raw.slice(i, Math.min(i + 2, raw.length))
        if (piece) out.push({ w: piece, start: m.index + i, end: m.index + i + piece.length })
      }
    } else {
      out.push({ w: raw, start: m.index, end: m.index + raw.length })
    }
  }
  return out
}

/**
 * 分词 + 原文字符偏移。
 * 偏移使用 JS 的 UTF-16 下标（与本插件 hsh_extract 的 slice 口径一致）。
 */
export function tokenize(text) {
  if (!text) return []
  const out = []
  if (segmenter) {
    for (const s of segmenter.segment(text)) {
      if (!s.isWordLike) continue
      const w = s.segment
      if (!w || !/\S/.test(w)) continue
      out.push({ w, start: s.index, end: s.index + w.length })
    }
    if (out.length) return out
  }
  return tokenizeByRegex(text)
}

/* ------------------------------------------------------------ 编码入口 */

/**
 * 一段文本 → 可直接落盘的词级索引。
 * 返回结构与语义编码器相同：{ words:[{w,flag,feat,simHex,codeHex,start,end}], stats }
 */
export function encodeSegment(text, opts = {}) {
  const t0 = Date.now()
  const toks = tokenize(text)
  if (!toks.length) {
    return { words: [], stats: { tokens: 0, engine: ENGINE } }
  }

  // abs：按 (feat, sim 低 8 位) 分桶，桶内用 crc32 探测避免碰撞。
  // 与语义编码器同一套规则，保证同词同码、不同词尽量不撞。
  const bucketUsed = new Map()
  const wordAbs = new Map()
  const seenSim = new Set()
  const words = []

  for (const t of toks) {
    const sim = simBitsOf(t.w)
    const simHex = simHexOf(t.w)
    seenSim.add(simHex)
    const { flag, feat } = classify(t.w)

    const bucketKey = feat + ':' + simHex.slice(-2)
    const wordKey = bucketKey + '\u0000' + t.w
    let abs = wordAbs.get(wordKey)
    if (abs === undefined) {
      let probe = crc32(t.w) & 0xff
      let used = bucketUsed.get(bucketKey)
      if (!used) { used = new Set(); bucketUsed.set(bucketKey, used) }
      let tries = 0
      while (used.has(probe) && tries < 256) {
        probe = (probe + 1) & 0xff
        tries++
      }
      used.add(probe)
      abs = probe
      wordAbs.set(wordKey, abs)
    }

    const code = makeCode64(feat, sim, abs)
    words.push({
      w: t.w,
      flag,
      feat,
      simHex,
      codeHex: code.toString(16).padStart(16, '0'),
      start: t.start,
      end: t.end,
    })
  }

  return {
    words,
    stats: {
      tokens: toks.length,
      engine: ENGINE,
      unique_sim: seenSim.size,
      changed_by_postproc: 0,
      t_encode_s: Math.round((Date.now() - t0)) / 1000,
    },
  }
}

/** 查询侧编码：只出裸码（轻量模式没有段内后处理）。 */
export function encodeQueries(queries) {
  const list = Array.isArray(queries) ? queries : []
  return list.map((q) => {
    const word = String(q || '')
    if (!word) return { q: word, simHex: '0'.repeat(13), feat: 0xf, simBits: '0'.repeat(SIM_BITS) }
    const sim = simBitsOf(word)
    return {
      q: word,
      simHex: simHexOf(word),
      feat: classify(word).feat,
      simBits: bitsString(sim),
    }
  })
}

/** 供测试/诊断使用：单个词的完整指纹。 */
export function inspectWord(word) {
  const sim = simBitsOf(word)
  const { flag, feat } = classify(word)
  return { w: word, flag, feat, simHex: simHexOf(word), simBits: bitsString(sim) }
}
