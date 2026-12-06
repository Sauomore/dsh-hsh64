/**
 * 引擎选择层：语义编码器（Python + 模型）与轻量编码器（纯 JS）的统一入口。
 *
 * 为什么需要这一层：
 *   语义模式质量最好，但要 Python + 4 个依赖 + 2.4 GB 模型；装不上的人一律用不了。
 *   轻量模式零依赖、毫秒级，代价是不认同义词（实测：字面召回 100%，语义召回 0%）。
 *
 * 策略（engine 设置为 auto 时）：
 *   1. 立刻把语义编码器的初始化放到后台跑；
 *   2. 最多等 waitMs（默认 6 秒）—— 够快就升级到语义，否则这次先用轻量；
 *   3. 后台初始化成功后，**之后的编码自动切到语义**（已编码的段仍按原引擎标记）；
 *   4. 初始化失败（没有 Python / 没有模型）→ 永久停在轻量，并把原因记下来给诊断看。
 *
 * 每个段落都会把自己的引擎写进 manifest.stats.engine，
 * 检索时按引擎分组处理 —— 两种码不可比，混在一起算距离会得到垃圾结果。
 */
import {
  encodeSegment as lexicalEncodeSegment,
  encodeQueries as lexicalEncodeQueries,
  ENGINE as LEXICAL,
} from './codec-lexical.js'

export const ENGINE_LEXICAL = LEXICAL
export const ENGINE_SEMANTIC = 'semantic'
/** 纯 Node 的语义引擎（onnxruntime-node），不需要 Python。 */
export const ENGINE_NATIVE = 'native'

/**
 * 从 manifest stats 里读段落的引擎；老索引没有这个字段，按语义处理。
 *
 * 三种码空间互不可比：lexical 是字符 n-gram 哈希，semantic 是 bge-large +
 * jieba，native 是 bge-small + Intl.Segmenter。检索必须按引擎分组。
 */
export function engineOfSegment(stats) {
  const e = stats && stats.engine
  if (e === ENGINE_LEXICAL) return ENGINE_LEXICAL
  if (e === ENGINE_NATIVE) return ENGINE_NATIVE
  return ENGINE_SEMANTIC
}

/**
 * 码空间标识：引擎 + 模型变体。
 *
 * 同一个 native 引擎下，fp32 模型和 int8 模型产出的码并不相同（平均 1.2/52 位），
 * 混在一起算汉明距离不会报错，只会让检索悄悄变差。所以分组用这个而不是 engine。
 */
export function codeSpaceOf(stats) {
  const engine = engineOfSegment(stats)
  if (engine !== ENGINE_NATIVE) return engine
  const tag = (stats && stats.modelTag) || 'fp32'
  return `${ENGINE_NATIVE}:${tag}`
}

/** 码空间 → 给人看的名字。 */
export function codeSpaceLabel(space) {
  if (space === ENGINE_LEXICAL) return '轻量'
  if (space === ENGINE_SEMANTIC) return '语义'
  const [engine, tag] = String(space).split(':')
  if (engine === ENGINE_NATIVE) return tag && tag !== 'fp32' ? `原生(${tag})` : '原生'
  return String(space)
}

export class Encoder {
  /**
   * @param {object} opts
   * @param {object} opts.sidecar - Sidecar 实例
   * @param {() => string} opts.wantEngine - 读 engine 设置（auto/lexical/semantic）
   * @param {() => Promise<unknown>} opts.semanticEnsure - 初始化语义编码器（含模型载入）
   * @param {(msg: string) => void} [opts.log]
   * @param {number} [opts.waitMs] - auto 模式下等待语义就绪的上限
   */
  constructor({ sidecar, wantEngine, semanticEnsure, log, waitMs = 6000,
    nativeEnsure, nativeEncodeSegment, nativeEncodeQueries, preferNative = true }) {
    this.sidecar = sidecar
    this.wantEngine = wantEngine
    this.semanticEnsure = semanticEnsure
    this.log = log || (() => {})
    this.waitMs = waitMs
    this.semanticState = 'unknown' // unknown | probing | ready | failed
    this.semanticError = null
    this.probePromise = null
    this.lastEngine = ENGINE_LEXICAL
    this.lastResolveMs = 0

    // 原生后端：默认优先（不需要 Python，且模型小得多）
    this.preferNative = preferNative !== false
    this.nativeEnsure = nativeEnsure || null
    this.nativeEncodeSegment = nativeEncodeSegment || null
    this.nativeEncodeQueries = nativeEncodeQueries || null
    this.nativeState = this.nativeEnsure ? 'unknown' : 'absent' // unknown|probing|ready|failed|absent
    this.nativeError = null
    this.nativeProbe = null
  }

  /** 后台探测原生后端可用性（幂等）。 */
  _probeNative() {
    if (!this.nativeEnsure) return Promise.resolve(false)
    if (this.nativeProbe) return this.nativeProbe
    this.nativeState = 'probing'
    const t0 = Date.now()
    this.nativeProbe = Promise.resolve()
      .then(() => this.nativeEnsure())
      .then((ok) => {
        this.nativeState = ok ? 'ready' : 'failed'
        if (!ok) this.nativeError = '原生后端不可用'
        else this.log(`[hsh64] 原生 ONNX 后端就绪（${Date.now() - t0} ms），编码不再需要 Python`)
        return !!ok
      })
      .catch((e) => {
        this.nativeState = 'failed'
        this.nativeError = String((e && e.message) || e)
        this.log(`[hsh64] 原生后端不可用：${this.nativeError}`)
        return false
      })
      .finally(() => { this.nativeProbe = null })
    this.nativeProbe.catch(() => {})
    return this.nativeProbe
  }

  /** 后台探测语义可用性（幂等）。 */
  _probeSemantic() {
    if (this.probePromise) return this.probePromise
    this.semanticState = 'probing'
    const t0 = Date.now()
    this.probePromise = Promise.resolve()
      .then(() => this.semanticEnsure())
      .then((r) => {
        this.semanticState = 'ready'
        this.semanticError = null
        this.log(`[hsh64] 语义编码器就绪（${Date.now() - t0} ms），后续编码自动使用语义模式`)
        return r
      })
      .catch((e) => {
        this.semanticState = 'failed'
        this.semanticError = String((e && e.message) || e)
        this.log(`[hsh64] 语义编码器不可用，使用轻量模式：${this.semanticError}`)
        throw e
      })
      .finally(() => { this.probePromise = null })
    // 后台失败不应变成未处理的 Promise 拒绝
    this.probePromise.catch(() => {})
    return this.probePromise
  }

  /**
   * 决定这次用哪个引擎。
   * @returns {Promise<'semantic'|'lexical'>}
   */
  async resolve() {
    const t0 = Date.now()
    const want = String(this.wantEngine() || 'auto')

    const finish = (engine) => {
      this.lastEngine = engine
      this.lastResolveMs = Date.now() - t0
      return engine
    }

    if (want === 'lexical') return finish(ENGINE_LEXICAL)

    // 原生后端优先：不需要 Python，载入快，质量与 Python 语义一致
    if (this.preferNative && this.nativeEnsure && this.nativeState !== 'failed') {
      if (this.nativeState === 'ready') return finish(ENGINE_NATIVE)
      const ok = await Promise.race([
        this._probeNative(),
        new Promise((r) => setTimeout(() => r('timeout'), this.waitMs)),
      ])
      if (ok === true) return finish(ENGINE_NATIVE)
      // 超时就继续往下走：本次先用可用的引擎，native 就绪后自动接管
    }

    if (want === 'semantic') {
      // 用户显式要求语义：失败就让错误冒上去，由工具层报，不能静默降级
      await this.semanticEnsure()
      this.semanticState = 'ready'
      return finish(ENGINE_SEMANTIC)
    }

    // auto
    if (this.semanticState === 'ready') return finish(ENGINE_SEMANTIC)
    if (this.semanticState === 'failed') return finish(ENGINE_LEXICAL)

    // 首次：后台探测 + 有限等待
    const probe = this._probeSemantic()
    const raced = await Promise.race([
      probe.then(() => true).catch(() => false),
      new Promise((r) => setTimeout(() => r('timeout'), this.waitMs)),
    ])
    if (raced === true && this.semanticState === 'ready') return finish(ENGINE_SEMANTIC)
    return finish(ENGINE_LEXICAL)
  }

  /** 编码一段文本。返回结构与语义编码器一致，stats.engine 标明来源。 */
  async encodeSegment(text, opts = {}) {
    const engine = await this.resolve()
    if (engine === ENGINE_NATIVE && this.nativeEncodeSegment) {
      const r = await this.nativeEncodeSegment(text, opts)
      return { ...r, stats: { ...(r.stats || {}), engine: ENGINE_NATIVE } }
    }
    if (engine === ENGINE_SEMANTIC) {
      const r = await this.sidecar.encodeSegment(text, opts)
      return { ...r, stats: { ...(r.stats || {}), engine: ENGINE_SEMANTIC } }
    }
    const r = lexicalEncodeSegment(text, opts)
    return { ...r, stats: { ...(r.stats || {}), engine: ENGINE_LEXICAL } }
  }

  /** 编码查询。默认用当前引擎；可以指定引擎（检索时按段落引擎匹配）。 */
  async encodeQueries(queries, engine) {
    const which = engine || await this.resolve()
    if (which === ENGINE_NATIVE && this.nativeEncodeQueries) {
      const codes = await this.nativeEncodeQueries(queries)
      return { engine: ENGINE_NATIVE, codes }
    }
    if (which === ENGINE_SEMANTIC) {
      const codes = await this.sidecar.encodeQueries(queries)
      return { engine: ENGINE_SEMANTIC, codes }
    }
    return { engine: ENGINE_LEXICAL, codes: lexicalEncodeQueries(queries) }
  }

  /** 诊断信息（给 hsh_diag 与面板用）。 */
  describe() {
    const want = String(this.wantEngine() || 'auto')
    let effective = ENGINE_LEXICAL
    if (this.nativeState === 'ready' && this.preferNative) effective = ENGINE_NATIVE
    else if (this.semanticState === 'ready') effective = ENGINE_SEMANTIC
    else if (want === 'semantic') effective = ENGINE_SEMANTIC

    const notes = {
      [ENGINE_NATIVE]: '当前为原生语义模式：纯 Node + ONNX，不需要 Python；同义词也能检索。',
      [ENGINE_SEMANTIC]: '当前为语义模式（Python 侧车）：同义词也能检索。',
      [ENGINE_LEXICAL]: '当前为轻量模式：零依赖、可检索字面与相近写法；不认同义词。装好 ONNX 模型或 Python 后会自动升级。',
    }
    return {
      want,
      effective,
      lastUsed: this.lastEngine,
      semantic: this.semanticState,
      semanticError: this.semanticError,
      native: this.nativeState,
      nativeError: this.nativeError,
      lastResolveMs: this.lastResolveMs,
      note: notes[effective],
    }
  }

  /** 让下次 resolve() 重新探测语义可用性（用户刚装好 Python/模型时用）。 */
  resetSemantic() {
    this.semanticState = 'unknown'
    this.semanticError = null
    this.probePromise = null
    if (this.nativeEnsure) {
      this.nativeState = 'unknown'
      this.nativeError = null
      this.nativeProbe = null
    }
  }
}
