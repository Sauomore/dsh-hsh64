/**
 * 原生语义后端的装配层：把模型、编码器、ONNX 会话拼成 Encoder 需要的三个回调。
 *
 * 对外只暴露 createNativeBackend({...}) → { ensure, encodeSegment, encodeQueries, info }
 * 可用性判断是「软」的：任何一步不满足就返回不可用，让 Encoder 退回下一个引擎，
 * 不抛错 —— 插件必须永远能启动。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { readNpz } from './npz.js'
import { loadBundledCodec, findBundledCodec } from './codec-json.js'
import { NativeEmbedder } from './embed.js'
import { buildSegmentIndex, bitsToSimHex, classifyFeat } from './encode.js'
import { encodeBits } from './codec-math.js'

/** 默认模型搜索根目录，与 doctor 的扫描逻辑保持一致。 */
export function defaultModelRoots() {
  const roots = []
  const env = String(process.env.DSH_HSH64_MODEL_DIRS || '').trim()
  if (env) roots.push(...env.split(/[;:]/).map((s) => s.trim()).filter(Boolean))
  roots.push('F:\\hsh64_models', join(homedir(), '.dsh', 'hsh64', 'models'))
  return roots
}

/**
 * 同一个模型目录里可能有多个变体。选「够用且最小」的那个，所以 int8 优先：
 * 实测 22.9 MB（fp32 的 1/4）、推理快 1.85 倍、检索 recall 完全不变。
 */
const MODEL_PREFERENCE = ['model-int8-all.onnx', 'model-int8.onnx', 'model.onnx']

function pickModelFile(dir) {
  for (const name of MODEL_PREFERENCE) {
    if (existsSync(join(dir, name))) return name
  }
  // 兜底：目录里任意 .onnx
  try {
    for (const name of readdirSync(dir)) {
      if (name.endsWith('.onnx')) return name
    }
  } catch { /* 忽略 */ }
  return null
}

function findModelDir(roots, preferred) {
  const ok = (d) => d && pickModelFile(d) && existsSync(join(d, 'tokenizer.json'))
  if (preferred) return ok(preferred) ? preferred : null
  const envModel = String(process.env.DSH_HSH64_ONNX_MODEL || '').trim()
  if (envModel && ok(envModel)) return envModel
  for (const root of roots) {
    if (!root || !existsSync(root)) continue
    try {
      for (const name of readdirSync(root)) {
        const d = join(root, name)
        if (ok(d)) return d
      }
    } catch { /* 忽略单个目录 */ }
  }
  return null
}

/** 找与模型维度匹配的 codec 缓存（codec-d512.npz 这类命名）。 */
function findCodec(basePath, dim) {
  if (!basePath) return null
  const stem = basePath.replace(/\.npz$/i, '')
  const cands = [`${stem}-d${dim}.npz`, `${stem}.npz`]
  for (const c of cands) if (existsSync(c)) return c
  return null
}

/**
 * @param {object} opts
 * @param {string} [opts.modelPath]   显式模型目录
 * @param {string} [opts.codecPath]   编码器缓存路径（通常是 ~/.dsh/hsh64/codec.npz）
 * @param {string[]} [opts.modelRoots]
 * @param {(m:string)=>void} [opts.log]
 */
export function createNativeBackend({ modelPath, codecPath, modelRoots, log } = {}) {
  const say = log || (() => {})
  let state = 'unknown' // unknown | ready | unavailable
  let reason = null
  let embedder = null
  let codec = null
  let codecSource = null
  let initPromise = null

  const baseCodec = codecPath || join(homedir(), '.dsh', 'hsh64', 'codec.npz')

  async function init() {
    const roots = modelRoots && modelRoots.length ? modelRoots : defaultModelRoots()
    const dir = findModelDir(roots, modelPath)
    if (!dir) {
      state = 'unavailable'
      reason = '未找到带 model.onnx 的模型目录'
      return false
    }

    // onnxruntime-node 是可选的：没装就明确报告
    let ort = null
    try { ort = await import('onnxruntime-node') } catch { ort = null }
    if (!ort) {
      state = 'unavailable'
      reason = '未安装 onnxruntime-node —— 在 profile 目录运行 npm i onnxruntime-node 即可启用原生语义编码（不装也能用轻量引擎）'
      return false
    }

    const modelFile = pickModelFile(dir)
    embedder = new NativeEmbedder({ modelDir: dir, modelFile })
    await embedder.init()
    const dim = embedder.dimension
    if (!dim) {
      state = 'unavailable'
      reason = '无法确定模型维度'
      return false
    }

    const path = findCodec(baseCodec, dim)
    if (path) {
      const npz = readNpz(readFileSync(path))
      codec = {
        mean: npz.mean.data,
        comps: npz.comps.data,
        R: npz.R.data,
        bits: npz.comps.shape[0],
      }
      codecSource = path.split(/[\\/]/).pop()
    } else {
      // 没有本机拟合的缓存时，用随包内置的编码器 —— 这样「完全没有 Python」
      // 的用户也能直接用语义模式。
      const bundled = findBundledCodec(dim)
      if (!bundled) {
        state = 'unavailable'
        reason = `缺少编码器（本机无 codec-d${dim}.npz，包内也没有 d${dim} 的内置编码器）`
        return false
      }
      codec = loadBundledCodec(bundled)
      codecSource = `内置 ${bundled.split(/[\\/]/).pop()}`
    }
    if (!codec) {
      state = 'unavailable'
      reason = '编码器数据不完整'
      return false
    }
    state = 'ready'
    say(`[hsh64] 原生后端就绪：模型 ${dir.split(/[\\/]/).pop()}/${modelFile} / 维度 ${dim} / 编码器 ${codecSource}`)
    return true
  }

  async function ensure() {
    if (state === 'ready') return true
    if (state === 'unavailable') return false
    if (!initPromise) {
      initPromise = init().catch((e) => {
        state = 'unavailable'
        reason = String((e && e.message) || e)
        say(`[hsh64] 原生后端初始化失败：${reason}`)
        return false
      })
    }
    return initPromise
  }

  async function encodeSegment(text, opts = {}) {
    await ensure()
    if (state !== 'ready') throw new Error(reason || '原生后端不可用')
    return buildSegmentIndex(text, codec, embedder, opts)
  }

  async function encodeQueries(queries) {
    await ensure()
    if (state !== 'ready') throw new Error(reason || '原生后端不可用')
    const list = (queries || []).map((q) => String(q ?? ''))
    if (!list.length) return []
    const X = await embedder.encode(list)
    const dim = embedder.dimension
    const Xf = new Float64Array(list.length * dim)
    for (let i = 0; i < Xf.length; i++) Xf[i] = X[i]
    const bits = encodeBits(Xf, list.length, dim, codec)
    const out = []
    for (let i = 0; i < list.length; i++) {
      const q = list[i]
      out.push({
        q,
        simHex: bitsToSimHex(bits, i * codec.bits),
        feat: q ? classifyFeat(q) : 0xf,
        simBits: Array.from(bits.subarray(i * codec.bits, (i + 1) * codec.bits)).join(''),
      })
    }
    return out
  }

  return {
    ensure,
    encodeSegment,
    encodeQueries,
    info: () => ({
      state,
      reason,
      model: embedder ? embedder.modelDir : null,
      modelFile: embedder ? embedder.modelFile : null,
      quantized: embedder ? /int8|uint8|int4/i.test(String(embedder.modelFile || '')) : null,
      dim: embedder ? embedder.dimension : null,
      loadMs: embedder ? embedder.loadMs : null,
      codec: codecSource,
    }),
  }
}
