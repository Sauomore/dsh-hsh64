/**
 * 读取随包内置的编码器（data/codec-bge-small-d512.json）。
 *
 * 存在意义：native 后端要工作，必须有「512 维嵌入 → 52 位码」的投影基底。
 * 拟合它需要 sklearn，也就是需要 Python。把一份预拟合结果随包发出，
 * 完全没装 Python 的人也能直接用语义模式。
 *
 * 编码器只是投影基底，换一份基底产出的码不同但各自自洽 ——
 * 只要同一个索引里的段都用同一份编码器就没问题。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = join(HERE, '..', '..', 'data')

/** 在包内 data/ 下找匹配维度的编码器 JSON。 */
export function findBundledCodec(dim) {
  const exact = join(DATA_DIR, `codec-bge-small-d${dim}.json`)
  if (existsSync(exact)) return exact
  if (!existsSync(DATA_DIR)) return null
  try {
    for (const name of readdirSync(DATA_DIR)) {
      const m = name.match(/^codec-.*-d(\d+)\.json$/)
      if (m && Number(m[1]) === Number(dim)) return join(DATA_DIR, name)
    }
  } catch { /* 忽略 */ }
  return null
}

/** 解码 base64 的 float32 小端数组。 */
function decodeF32(b64) {
  const buf = Buffer.from(b64, 'base64')
  // Buffer 不保证 4 字节对齐，拷成新 ArrayBuffer 再按 Float32Array 读
  const ab = new ArrayBuffer(buf.length)
  const view = new Uint8Array(ab)
  view.set(buf)
  return new Float32Array(ab)
}

/**
 * 载入内置编码器。
 * @param {string} path JSON 路径
 * @returns {{mean: Float32Array, comps: Float32Array, R: Float32Array, bits: number} | null}
 */
export function loadBundledCodec(path) {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'))
    const bits = Number(raw.bits)
    const dim = Number(raw.in_dim)
    if (!bits || !dim) return null
    const mean = decodeF32(raw.mean)
    const comps = decodeF32(raw.comps)
    const R = decodeF32(raw.R)
    if (mean.length !== dim) return null
    if (comps.length !== bits * dim) return null
    if (R.length !== bits * bits) return null
    return { mean, comps, R, bits, inDim: dim, source: raw.source || null }
  } catch {
    return null
  }
}
