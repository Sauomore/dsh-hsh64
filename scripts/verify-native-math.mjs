/**
 * 验证 JS 移植与 Python 逐位一致。
 *
 * 这是 P2 的正确性底线：如果码不一致，native 模式产生的索引和 Python 模式
 * 的索引不能混用，而且不会报错 —— 只会让检索结果变差。
 *
 * 运行：node scripts/verify-native-math.mjs
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { readNpz } from '../lib/native/npz.js'
import { encodeBits, greedyFlipOptimize, objective } from '../lib/native/codec-math.js'

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ✅ ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`  ❌ ${name}${detail ? '  ' + detail : ''}`) }
}

const codecPath = join(homedir(), '.dsh', 'hsh64', 'codec-d512.npz')
console.log('=== 1) 读取 npz ===')
let npz
try {
  npz = readNpz(readFileSync(codecPath))
  check('读取成功', true, codecPath)
} catch (e) {
  check('读取成功', false, e.message)
  process.exit(1)
}

for (const k of ['mean', 'comps', 'R']) {
  check(`键 ${k} 存在`, !!npz[k], npz[k] ? `shape=[${npz[k].shape}]` : '')
}
check('mean 长度 = 512', npz.mean.shape[0] === 512, String(npz.mean.shape[0]))
check('comps = 52×512', npz.comps.shape[0] === 52 && npz.comps.shape[1] === 512,
  `[${npz.comps.shape}]`)
check('R = 52×52', npz.R.shape[0] === 52 && npz.R.shape[1] === 52, `[${npz.R.shape}]`)

const codec = {
  mean: npz.mean.data,
  comps: npz.comps.data,
  R: npz.R.data,
  bits: npz.comps.shape[0],
}
const dim = npz.mean.shape[0]

console.log('\n=== 2) 用 Python 算好的参考数据比对 ===')
// Python 侧把同一批向量的码写进参考文件（由 scripts/gen_native_ref.py 生成）
let ref
try {
  ref = JSON.parse(readFileSync(new URL('./native-ref.json', import.meta.url), 'utf8'))
} catch (e) {
  check('参考数据存在', false, '先运行 python scripts/gen_native_ref.py')
  console.log('\n结果：' + pass + ' 通过 / ' + (fail + 1) + ' 失败')
  process.exit(1)
}

const X = Float64Array.from(ref.vectors)
const n = ref.count
check('参考向量数一致', X.length === n * dim, `${n} 条 × ${dim} 维`)

const bits = encodeBits(X, n, dim, codec)
let mismatch = 0
for (let i = 0; i < n; i++) {
  const hex = bitsToHex(bits, i, codec.bits)
  if (hex !== ref.bareHex[i]) mismatch++
}
check('裸码逐位一致', mismatch === 0, mismatch ? `${mismatch}/${n} 条不一致` : `${n} 条全一致`)

console.log('\n=== 3) 后处理（贪心翻转）比对 ===')
if (ref.postHex) {
  const sim = Float64Array.from(ref.sim)
  const t0 = Date.now()
  const P = ref.params || {}
  const { bits: pp, flips } = greedyFlipOptimize(bits, sim, n, codec.bits, {
    posK: P.posK ?? 10,
    k: P.k ?? 10,
    maxIters: P.iters ?? 10,
    posWeight: P.posWeight ?? 1,
    negWeight: P.negWeight ?? 1,
  })
  const ms = Date.now() - t0
  let m2 = 0
  for (let i = 0; i < n; i++) {
    if (bitsToHex(pp, i, codec.bits) !== ref.postHex[i]) m2++
  }
  check('后处理码逐位一致', m2 === 0, m2 ? `${m2}/${n} 条不一致` : `${n} 条全一致（翻转 ${flips} 位 / ${ms} ms）`)
} else {
  check('参考含后处理结果', false, '参考文件缺 postHex')
}

console.log('\n=== 4) 性能（真实段规模 100 词）===')
{
  const n2 = 100
  const X2 = new Float64Array(n2 * dim)
  for (let i = 0; i < X2.length; i++) X2[i] = X[i % X.length]
  const t0 = Date.now()
  const b2 = encodeBits(X2, n2, dim, codec)
  const t1 = Date.now()
  const sim = new Float64Array(n2 * n2)
  for (let i = 0; i < n2; i++) {
    for (let j = 0; j < n2; j++) {
      let s = 0
      for (let d = 0; d < dim; d++) s += X2[i * dim + d] * X2[j * dim + d]
      sim[i * n2 + j] = s
    }
  }
  const t2 = Date.now()
  const r = greedyFlipOptimize(b2, sim, n2, codec.bits, { posK: 10, k: 10, maxIters: 10 })
  const t3 = Date.now()
  check('100 词编码可用', b2.length === 100 * codec.bits,
    `投影 ${t1 - t0} ms / 相似度 ${t2 - t1} ms / 后处理 ${t3 - t2} ms（翻 ${r.flips} 位）`)
}

function bitsToHex(bits, i, r) {
  let v = 0n
  for (let b = 0; b < r; b++) v = (v << 1n) | BigInt(bits[i * r + b])
  return v.toString(16).padStart(13, '0')
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
