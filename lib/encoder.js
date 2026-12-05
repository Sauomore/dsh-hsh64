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

/** 从 manifest stats 里读段落的引擎；老索引没有这个字段，按语义处理。 */
export function engineOfSegment(stats) {
  const e = stats && stats.engine
  return e === ENGINE_LEXICAL ? ENGINE_LEXICAL : ENGINE_SEMANTIC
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
  constructor({ sidecar, wantEngine, semanticEnsure, log, waitMs = 6000 }) {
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
    if (which === ENGINE_SEMANTIC) {
      const codes = await this.sidecar.encodeQueries(queries)
      return { engine: ENGINE_SEMANTIC, codes }
    }
    return { engine: ENGINE_LEXICAL, codes: lexicalEncodeQueries(queries) }
  }

  /** 诊断信息（给 hsh_diag 与面板用）。 */
  describe() {
    const want = String(this.wantEngine() || 'auto')
    const effective = this.semanticState === 'ready'
      ? ENGINE_SEMANTIC
      : (want === 'semantic' ? ENGINE_SEMANTIC : ENGINE_LEXICAL)
    return {
      want,
      effective,
      lastUsed: this.lastEngine,
      semantic: this.semanticState,
      semanticError: this.semanticError,
      lastResolveMs: this.lastResolveMs,
      note: effective === ENGINE_LEXICAL
        ? '当前为轻量模式：零依赖、可检索字面与相近写法；不认同义词。装好 Python 与语义模型后会自动升级。'
        : '当前为语义模式：同义词也能检索。',
    }
  }

  /** 让下次 resolve() 重新探测语义可用性（用户刚装好 Python/模型时用）。 */
  resetSemantic() {
    this.semanticState = 'unknown'
    this.semanticError = null
    this.probePromise = null
  }
}
