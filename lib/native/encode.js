/**
 * 原生（Node）语义编码管线：分词 → 嵌入 → 码 → 后处理 → 64 位码组装。
 *
 * 这是 Python `hsh_codec.build_segment_index` 的完整移植，目的是让语义模式
 * 不再需要 Python。数学层已逐位验证与 Python 一致（scripts/verify-native-math.mjs），
 * 分词器也逐 id 验证一致（scripts/verify-native-tokenizer.mjs）。
 *
 * 与 Python 侧唯一的有意差异：分词用 `Intl.Segmenter`（Node 内置）而不是 jieba。
 * 两者切分结果不完全相同，所以 native 引擎产出的码与 Python 语义引擎的码
 * 属于不同的码空间 —— 每段都会标注引擎，检索只比对同一引擎的段。
 */
// 与 Python zlib.crc32 对齐：按 UTF-8 字节算，而不是 UTF-16 码元。
// 这样 native 与 Python 两条路对同一个词会分到同一个 abs 字节。
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[i] = c >>> 0
  }
  return t
})()

function crc32Utf8(str) {
  const bytes = new TextEncoder().encode(str)
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const SIM_BITS = 52

/** 中文词性 → 4 位特征。与 Python 侧 ZH_POS_TO_FEAT 保持一致。 */
const POS_TO_FEAT = {
  n: 0, ng: 0, nr: 0, ns: 0, nt: 0, nz: 0, an: 0,
  v: 1, vd: 1, vn: 1, vg: 1,
  a: 2, ad: 2, ag: 2,
  d: 3, df: 3, dg: 3,
  p: 4, c: 4, u: 4, uj: 4, uz: 4, ul: 4, uv: 4, ug: 4,
  m: 5, mq: 5, q: 5, r: 5, rr: 5,
  t: 6, f: 6, s: 6,
  i: 7, l: 7, j: 7, z: 7,
  e: 8, y: 8, o: 8, h: 8, k: 8,
  g: 9, x: 10, w: 11,
}

/**
 * 用 Intl.Segmenter 分词，并给出原文字符偏移。
 *
 * Python 侧用 jieba.posseg；Node 没有现成的中文词性标注，所以 feat 用字符类别
 * 近似（沿用轻量引擎的 classify）。feat 不参与检索过滤，只随结果带出，
 * 因此近似是可接受的；但它必须稳定 —— 同一个词每次都要得到同一个 feat。
 */
function segmentText(text) {
  const seg = new Intl.Segmenter('zh', { granularity: 'word' })
  const out = []
  for (const piece of seg.segment(text)) {
    if (!piece.isWordLike) continue
    const w = piece.segment
    if (!w) continue
    out.push({
      w,
      flag: 'x',
      feat: classifyFeat(w),
      start: piece.index,
      end: piece.index + w.length,
    })
  }
  return out
}

/** 4 位特征：按词里出现的主要字符类别近似词性。 */
function classifyFeat(w) {
  if (/^[\d.]+$/.test(w)) return POS_TO_FEAT.m
  if (/^[A-Za-z]+$/.test(w)) return POS_TO_FEAT.nz ?? 0
  if (/^[\p{P}\p{S}]+$/u.test(w)) return POS_TO_FEAT.w
  return POS_TO_FEAT.n
}

/** 52 位 → 13 位十六进制。 */
export function bitsToSimHex(bits, offset = 0) {
  let v = 0n
  for (let b = 0; b < SIM_BITS; b++) v = (v << 1n) | BigInt(bits[offset + b])
  return v.toString(16).padStart(13, '0')
}

/** 4 + 52 + 8 位 → 64 位码（BigInt）。 */
function makeCode64(feat, bits, offset, absByte) {
  let v = BigInt(feat & 0xf) << 60n
  for (let b = 0; b < SIM_BITS; b++) v = (v << 1n) | BigInt(bits[offset + b])
  v = (v << 8n) | BigInt(absByte & 0xff)
  return v
}

/**
 * 一段文本 → 词级索引（与 Python build_segment_index 的返回结构一致）。
 *
 * @param {string} text
 * @param {object} codec   { mean, comps, R, bits }
 * @param {object} embedder NativeEmbedder 实例
 * @param {object} [opts]  { posK, iters, postproc, encodeBitsFn, greedyFlip }
 */
export async function buildSegmentIndex(text, codec, embedder, opts = {}) {
  const { encodeBits, greedyFlipOptimize } = await import('./codec-math.js')
  const posK = opts.posK ?? 10
  const iters = opts.iters ?? 10
  const usePost = opts.postproc !== false

  const t0 = Date.now()
  // opts.tokens 用于测试：跳过分词，直接验证「嵌入 → 码」这一段
  const toks = opts.tokens || segmentText(text)
  if (!toks.length) return { words: [], stats: { tokens: 0, engine: 'native' } }

  const uniqWords = toks.map((t) => t.w)
  const tEmbed0 = Date.now()
  const X = await embedder.encode(uniqWords)
  const dim = embedder.dimension
  const Xf = new Float64Array(uniqWords.length * dim)
  for (let i = 0; i < Xf.length; i++) Xf[i] = X[i]
  const tEmbed = Date.now() - tEmbed0

  const tEnc0 = Date.now()
  const bare = encodeBits(Xf, uniqWords.length, dim, codec)
  const tEncode = Date.now() - tEnc0

  let simBits = bare
  let tPost = 0
  let changed = 0
  if (usePost && uniqWords.length >= posK + 2) {
    const tPost0 = Date.now()
    // 余弦矩阵：嵌入已归一化，点积即余弦
    const n = uniqWords.length
    const sim = new Float64Array(n * n)
    for (let i = 0; i < n; i++) {
      for (let j = i; j < n; j++) {
        let s = 0
        for (let d = 0; d < dim; d++) s += Xf[i * dim + d] * Xf[j * dim + d]
        sim[i * n + j] = s
        sim[j * n + i] = s
      }
    }
    const r = greedyFlipOptimize(bare, sim, n, codec.bits, {
      posK, k: 10, posWeight: 1.0, negWeight: 1.0, maxIters: iters,
    })
    simBits = r.bits
    for (let i = 0; i < n; i++) {
      for (let b = 0; b < codec.bits; b++) {
        if (simBits[i * codec.bits + b] !== bare[i * codec.bits + b]) { changed++; break }
      }
    }
    tPost = Date.now() - tPost0
  }

  // abs 按 (桶, 词) 稳定分配：同一个词无论出现几次都是同一个 64 位码
  const bucketUsed = new Map()
  const wordAbs = new Map()
  const words = []
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]
    const off = i * codec.bits
    const simHex = bitsToSimHex(simBits, off)
    const bucket = `${t.feat}:${simHex.slice(-2)}`
    const key = `${bucket}|${t.w}`
    let absByte = wordAbs.get(key)
    if (absByte === undefined) {
      let probe = crc32Utf8(t.w) & 0xff
      let used = bucketUsed.get(bucket)
      if (!used) { used = new Set(); bucketUsed.set(bucket, used) }
      let tries = 0
      while (used.has(probe) && tries < 256) { probe = (probe + 1) & 0xff; tries++ }
      used.add(probe)
      wordAbs.set(key, probe)
      absByte = probe
    }
    const code = makeCode64(t.feat, simBits, off, absByte)
    words.push({
      w: t.w,
      flag: t.flag,
      feat: t.feat,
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
      changed_by_postproc: changed,
      t_embed_ms: tEmbed,
      t_encode_ms: tEncode,
      t_postproc_ms: tPost,
      total_ms: Date.now() - t0,
      engine: 'native',
      // 模型变体参与码空间：fp32 与 int8 的码不能混（平均差 1.2 位）
      modelTag: embedder.modelTag || 'fp32',
      embedder: 'onnx-node',
      dim,
    },
  }
}

export { segmentText, classifyFeat }
