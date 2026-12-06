/** 逐步定位后处理差异：权重矩阵 → 增量 → 一轮翻转结果。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { readNpz } from '../lib/native/npz.js'
import { encodeBits, buildRecallWeightMatrix, greedyFlipDeltas } from '../lib/native/codec-math.js'

const npz = readNpz(readFileSync(join(homedir(), '.dsh', 'hsh64', 'codec-d512.npz')))
const codec = {
  mean: npz.mean.data, comps: npz.comps.data, R: npz.R.data, bits: npz.comps.shape[0],
}
const dim = npz.mean.shape[0]
const ref = JSON.parse(readFileSync(new URL('./native-ref.json', import.meta.url), 'utf8'))
const n = ref.count
const r = codec.bits
const X = Float64Array.from(ref.vectors)
const bits = encodeBits(X, n, dim, codec)
const sim = Float64Array.from(ref.sim)

const w = buildRecallWeightMatrix(bits, sim, n, r, 10, 10, 1, 1)
const wRef = Float64Array.from(ref.w1)
let wDiff = 0
let worstW = 0
for (let i = 0; i < n * n; i++) {
  const d = Math.abs(w[i] - wRef[i])
  if (d > 1e-9) { wDiff++; if (d > worstW) worstW = d }
}
console.log(`权重矩阵：${wDiff} 个元素不同，最大差 ${worstW.toExponential(3)}`)
if (wDiff) {
  let shown = 0
  for (let i = 0; i < n && shown < 5; i++) {
    for (let j = 0; j < n && shown < 5; j++) {
      const k = i * n + j
      if (Math.abs(w[k] - wRef[k]) > 1e-9) {
        console.log(`  [${i},${j}] js=${w[k]} py=${wRef[k]}`)
        shown++
      }
    }
  }
}

const delta = greedyFlipDeltas(bits, w, n, r)
const dRef = Float64Array.from(ref.delta1)
let dDiff = 0
let worstD = 0
for (let i = 0; i < n * r; i++) {
  const d = Math.abs(delta[i] - dRef[i])
  if (d > 1e-5) { dDiff++; if (d > worstD) worstD = d }
}
console.log(`\n翻转增量：${dDiff} / ${n * r} 个不同，最大差 ${worstD.toExponential(3)}`)
if (dDiff) {
  let shown = 0
  for (let i = 0; i < n && shown < 6; i++) {
    for (let b = 0; b < r && shown < 6; b++) {
      const k = i * r + b
      if (Math.abs(delta[k] - dRef[k]) > 1e-5) {
        console.log(`  [${i},${b}] js=${delta[k].toFixed(4)} py=${dRef[k].toFixed(4)}`)
        shown++
      }
    }
  }
}

// 单轮翻转
function oneIter(c, deltaArr) {
  const out = Uint8Array.from(c)
  const flat = new Array(n * r)
  for (let i = 0; i < flat.length; i++) flat[i] = i
  flat.sort((a, b) => (deltaArr[a] === deltaArr[b] ? a - b : deltaArr[a] - deltaArr[b]))
  const flipped = new Uint8Array(n)
  for (const f of flat) {
    const i = Math.floor(f / r)
    const b = f - i * r
    if (flipped[i]) continue
    if (deltaArr[f] >= -1e-6) break
    out[i * r + b] ^= 1
    flipped[i] = 1
  }
  return out
}
const c1 = oneIter(bits, delta)
function hex(bitsArr, i) {
  let v = 0n
  for (let b = 0; b < r; b++) v = (v << 1n) | BigInt(bitsArr[i * r + b])
  return v.toString(16).padStart(13, '0')
}
let m = 0
for (let i = 0; i < n; i++) if (hex(c1, i) !== ref.postHex1[i]) m++
console.log(`\n一轮后：${m === 0 ? '✅ 全一致' : `❌ ${m}/${n} 条不一致`}`)
if (m) {
  for (let i = 0, shown = 0; i < n && shown < 4; i++) {
    const h = hex(c1, i)
    if (h !== ref.postHex1[i]) {
      console.log(`  ${String(ref.words[i])} js=${h} py=${ref.postHex1[i]}`)
      shown++
    }
  }
}
