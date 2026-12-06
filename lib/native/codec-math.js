/**
 * 编码器数学层：嵌入向量 → 52 位相似码，以及段内后处理（贪心翻转）。
 *
 * 这里是 Python `hsh_codec.encode_bits` / `_post_optimize.greedy_flip_optimize`
 * 的逐行移植。任何一处与 Python 不一致，同一条文本就会在两种模式下得到不同
 * 的码 —— 那种 bug 不会报错，只会让检索悄悄变差，所以必须逐位对齐。
 *
 * 数学约定（与 Python 完全相同）：
 *   Y = (X - mean) @ compsᵀ      // PCA 投影到 52 维
 *   Z = Y @ R                    // ITQ 旋转
 *   bits = (Z >= 0)              // 符号量化
 */

/** 嵌入 → 52 位码。X 是 n×D 的 Float64Array（行优先），返回 Uint8Array(n*52)。 */
export function encodeBits(X, n, dim, codec) {
  const r = codec.bits
  const out = new Uint8Array(n * r)
  const y = new Float64Array(r)
  for (let i = 0; i < n; i++) {
    const base = i * dim
    // Y = comps · (x - mean)
    for (let k = 0; k < r; k++) {
      let s = 0
      const compOff = k * dim
      for (let d = 0; d < dim; d++) s += codec.comps[compOff + d] * (X[base + d] - codec.mean[d])
      y[k] = s
    }
    // Z = Y @ R：z_b = Σ_k y_k · R[k, b]（注意是 R 的第 b 列，不是第 b 行）
    for (let b = 0; b < r; b++) {
      let s = 0
      for (let k = 0; k < r; k++) s += codec.R[k * r + b] * y[k]
      out[i * r + b] = s >= 0 ? 1 : 0
    }
  }
  return out
}

/** 行优先的比特矩阵两两汉明距离（对称，只算 i<j）。 */
function hammingMatrix(bits, n, r) {
  const d = new Float64Array(n * n)
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let c = 0
      const oi = i * r
      const oj = j * r
      for (let b = 0; b < r; b++) if (bits[oi + b] !== bits[oj + b]) c++
      d[i * n + j] = c
      d[j * n + i] = c
    }
  }
  return d
}

const NEG_INF = -Infinity

/**
 * 构造面向 Recall@K 的权重矩阵（Python `build_recall_weight_matrix`）。
 * 正样本 = 语义最相近的 pos_k 个；负样本 = 汉明距离最近但非正样本的至多 k 个。
 */
export function buildRecallWeightMatrix(bits, sim, n, r, posK = 10, k = 10, posWeight = 1.0, negWeight = 2.0) {
  const w = new Float32Array(n * n)

  // 正样本：按 sim 降序取前 posK（排除自身）
  const posMask = new Uint8Array(n * n)
  const idx = new Int32Array(n)
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) idx[j] = j
    // 稳定排序：sim 降序，自身视为 -inf
    const row = Array.from(idx)
    row.sort((a, b) => {
      const sa = a === i ? NEG_INF : sim[i * n + a]
      const sb = b === i ? NEG_INF : sim[i * n + b]
      if (sa === sb) return a - b
      return sb - sa
    })
    const take = Math.min(posK, n - 1)
    for (let t = 0; t < take; t++) {
      const j = row[t]
      if (j === i) continue
      posMask[i * n + j] = 1
      w[i * n + j] = posWeight
    }
  }

  // 难负样本：汉明距离前 pool_k，排除自身与正样本，最多 k 个
  const d = hammingMatrix(bits, n, r)
  const poolK = Math.min(Math.max(k * 3, posK * 2), n - 1)
  for (let i = 0; i < n; i++) {
    const row = []
    for (let j = 0; j < n; j++) if (j !== i) row.push(j)
    row.sort((a, b) => {
      const da = d[i * n + a]
      const db = d[i * n + b]
      if (da === db) return a - b
      return da - db
    })
    let cnt = 0
    for (let t = 0; t < row.length && t < poolK; t++) {
      const j = row[t]
      if (posMask[i * n + j]) continue
      w[i * n + j] = -negWeight
      cnt++
      if (cnt >= k) break
    }
  }

  // 对称化 (w + wᵀ)/2
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const avg = (w[i * n + j] + w[j * n + i]) / 2
      w[i * n + j] = avg
      w[j * n + i] = avg
    }
  }
  return w
}

/**
 * 所有 (i, b) 的翻转增量 Δ = 2·Σ_j W_ij·1[C_ib == C_jb] − Σ_j W_ij
 * （推导见 Python 侧 greedy_flip_deltas 的注释）
 */
export function greedyFlipDeltas(bits, w, n, r) {
  const rowSums = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let s = 0
    const off = i * n
    for (let j = 0; j < n; j++) s += w[off + j]
    rowSums[i] = s
  }

  const deltas = new Float32Array(n * r)
  for (let i = 0; i < n; i++) {
    const wi = i * n
    for (let b = 0; b < r; b++) {
      let sumEq = 0
      const bi = bits[i * r + b]
      for (let j = 0; j < n; j++) {
        const wij = w[wi + j]
        if (wij === 0) continue
        if (bits[j * r + b] === bi) sumEq += wij
      }
      deltas[i * r + b] = 2 * sumEq - rowSums[i]
    }
  }
  return deltas
}

/** 目标函数 O(C) = Σ_{i<j} W_ij · d_H(c_i, c_j)（只用于日志/自检）。 */
export function objective(bits, w, n, r) {
  const d = hammingMatrix(bits, n, r)
  let s = 0
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) s += w[i * n + j] * d[i * n + j]
  return s
}

/**
 * 贪心比特翻转（Python `greedy_flip_optimize` 的移植）。
 * 每轮按 Δ 升序扫描，每个样本最多翻一位。
 */
export function greedyFlipOptimize(bits, sim, n, r, { posK = 10, k = 10, posWeight = 1, negWeight = 2, maxIters = 10 } = {}) {
  const c = Uint8Array.from(bits)
  let flips = 0
  for (let it = 0; it < maxIters; it++) {
    const w = buildRecallWeightMatrix(c, sim, n, r, posK, k, posWeight, negWeight)
    const delta = greedyFlipDeltas(c, w, n, r)

    // 全部 (i,b) 按 Δ 升序（稳定）
    const flat = new Array(n * r)
    for (let i = 0; i < flat.length; i++) flat[i] = i
    flat.sort((a, b) => {
      const da = delta[a]
      const db = delta[b]
      if (da === db) return a - b
      return da - db
    })

    let improved = false
    const flipped = new Uint8Array(n)
    for (const f of flat) {
      const i = Math.floor(f / r)
      const b = f - i * r
      if (flipped[i]) continue
      if (delta[f] >= -1e-6) break
      c[i * r + b] ^= 1
      improved = true
      flipped[i] = 1
      flips++
    }
    if (!improved) break
  }
  return { bits: c, flips }
}
