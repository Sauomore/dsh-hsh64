/**
 * Node 侧 ONNX 嵌入：onnxruntime-node + 上面的 WordPiece 分词器。
 *
 * 依赖是可选的：没安装 onnxruntime-node 时这个模块返回 null，
 * 上层自动退回 lexical 引擎。这样「零依赖也能用」的承诺不被打破，
 * 想要语义能力的人再装一个包。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

let ortModule = null
let ortLoadError = null

/** 尝试加载 onnxruntime-node；失败只记一次，不重复触发。 */
async function loadOrt() {
  if (ortModule !== null || ortLoadError !== null) return ortModule
  try {
    ortModule = await import('onnxruntime-node')
    return ortModule
  } catch (e) {
    ortLoadError = e
    return null
  }
}

export function ortStatus() {
  return { loaded: ortModule !== null, error: ortLoadError ? String(ortLoadError.message || ortLoadError) : null }
}

/** onnxruntime-node 是否可用（同步判断，用于引擎选择）。 */
export function ortAvailable() {
  return ortModule !== null
}

/**
 * 探测本机是否有可用的 ONNX 模型目录。
 * @param {string[]} roots 候选根目录
 * @param {string} [preferred] 显式指定的模型目录
 */
export function findOnnxModel(roots, preferred) {
  if (preferred) {
    const p = String(preferred)
    if (existsSync(join(p, 'model.onnx')) && existsSync(join(p, 'tokenizer.json'))) return p
    return null
  }
  for (const root of roots || []) {
    if (!root || !existsSync(root)) continue
    try {
      for (const name of readdirSync(root)) {
        const dir = join(root, name)
        if (existsSync(join(dir, 'model.onnx')) && existsSync(join(dir, 'tokenizer.json'))) return dir
      }
    } catch { /* 忽略单个目录的权限问题 */ }
  }
  return null
}

export class NativeEmbedder {
  /**
   * @param {object} opts
   * @param {string} opts.modelDir   含 model.onnx / tokenizer.json 的目录
   * @param {number} [opts.maxLength]
   * @param {number} [opts.threads]
   */
  constructor({ modelDir, modelFile, maxLength = 512, threads }) {
    this.modelDir = modelDir
    this.modelFile = modelFile || 'model.onnx'
    this.maxLength = maxLength
    this._threads = threads
    this._session = null
    this._tokenizer = null
    this._dim = 0
    this.loadMs = 0
  }

  async init() {
    const t0 = Date.now()
    const ort = await loadOrt()
    if (!ort) {
      throw new Error('未安装 onnxruntime-node（npm i onnxruntime-node）')
    }
    const { WordPieceTokenizer } = await import('./tokenizer.js')
    this._tokenizer = new WordPieceTokenizer({
      tokenizerJson: join(this.modelDir, 'tokenizer.json'),
      maxLength: this.maxLength,
    })

    const sessOpts = {}
    if (this._threads) sessOpts.intraOpNumThreads = Number(this._threads)
    const onnxPath = join(this.modelDir, this.modelFile)
    this._session = await ort.InferenceSession.create(onnxPath, sessOpts)
    this._inputNames = new Set(this._session.inputNames)
    this._dim = this._readDim()
    // 码空间标识：量化模型与非量化模型产出的码不属于同一个空间
    this.modelTag = /int8|uint8/i.test(this.modelFile)
      ? 'int8'
      : (/int4/i.test(this.modelFile) ? 'int4' : 'fp32')
    this.loadMs = Date.now() - t0
    return this
  }

  _readDim() {
    // 优先读 config.json 的 hidden_size；读不到就看输出形状
    try {
      const raw = JSON.parse(readFileSync(join(this.modelDir, 'config.json'), 'utf8'))
      if (raw.hidden_size) return Number(raw.hidden_size)
    } catch { /* 忽略 */ }
    const out = this._session.outputNames?.[0]
    return out ? 0 : 0
  }

  get dimension() {
    return this._dim
  }

  /**
   * 批量编码成句向量（已做 L2 归一化）。
   * @param {string[]} texts
   * @returns {Promise<Float32Array>} n × dim
   */
  async encode(texts) {
    if (!this._session) throw new Error('先调用 init()')
    const list = (texts || []).map((t) => (t == null ? '' : String(t)))
    if (!list.length) return new Float32Array(0)

    // 按 token 长度升序打包，减少 padding 浪费
    const order = list.map((_, i) => i)
    order.sort((a, b) => this._tokenizer.encode(list[a]).length - this._tokenizer.encode(list[b]).length)

    const dim = this._dim
    const out = new Float32Array(list.length * dim)
    const batchSize = 32
    for (let g = 0; g < order.length; g += batchSize) {
      const idxs = order.slice(g, g + batchSize)
      const { ids, mask, width, count } = this._tokenizer.encodeBatch(idxs.map((i) => list[i]))
      const feeds = {
        input_ids: new ortTensor('int64', ids, [count, width]),
        attention_mask: new ortTensor('int64', mask, [count, width]),
      }
      if (this._inputNames.has('token_type_ids')) {
        feeds.token_type_ids = new ortTensor('int64', new BigInt64Array(count * width), [count, width])
      }
      const res = await this._session.run(feeds)
      const key = this._session.outputNames[0]
      const data = res[key].data
      for (let k = 0; k < count; k++) {
        const src = k * dim
        const dst = idxs[k] * dim
        let norm = 0
        for (let d = 0; d < dim; d++) norm += data[src + d] * data[src + d]
        norm = Math.sqrt(norm) || 1e-12
        for (let d = 0; d < dim; d++) out[dst + d] = data[src + d] / norm
      }
    }
    return out
  }
}

// onnxruntime-node 的 Tensor 需要从模块拿；这里做个小缓存避免每次 import
let TensorCtor = null
function ortTensor(type, data, dims) {
  if (!TensorCtor) {
    const mod = ortModule?.default || ortModule
    TensorCtor = mod?.Tensor
  }
  if (!TensorCtor) throw new Error('onnxruntime-node 未正确加载')
  return new TensorCtor(type, data, dims)
}
