/**
 * dsh-hsh64：把上下文编码为本地 HSH-64 码索引，并提供三阶段检索工具。
 *
 * 设计（已与用户逐条确认）
 *   - 码只留在本地磁盘，绝不进入模型上下文（实测体积 1.63× 原文）。
 *   - 入库时做段内后处理（教师 top-k → 贪心翻转），裸码 0.35 → 后处理 0.80。
 *   - 检索分三步：hsh_search 只回候选【词】（便宜），hsh_locate 精确码扫描定位置，
 *     hsh_extract 由 AI 指定截取规则取原文。
 *   - N 次查找到位：AI 给 N 个查询变体（A），每次随机采样若干码位（C），结果取并集。
 */
import { join } from 'node:path'
import { homedir } from 'node:os'

import { defineTool } from '@deepseek-ai/dsh-tools'

import { Sidecar } from './sidecar.js'
import { Encoder, ENGINE_SEMANTIC, ENGINE_NATIVE, engineOfSegment, codeSpaceOf, codeSpaceLabel } from './encoder.js'
import { createNativeBackend } from './native/backend.js'
import { runDoctor, packageVersion } from './doctor.js'
import { Store, bitsFromHex, sampleBitIndices, hammingOnIndices } from './store.js'

// schemastery 在不同 DSH 版本有两种包名（schemastery / @deepseek-ai/schemastery），
// 静态 import 无法条件化，只能运行期解析 —— 与 dsh-blender-plugin 同一套做法。
import { createRequire } from 'node:module'

// DSH 0.3.0 起 `CommandDefinitionId` 从包根导出，`./brand` 子路径被移除；
// 更早的版本恰好相反。两种形态在加载时解析，缺失时退化为恒等函数
// （它对运行时就是 return id，branding 只存在于类型层）。
const commandModule = await import('@deepseek-ai/dsh-commands')
const CommandDefinitionId = commandModule.CommandDefinitionId ?? ((id) => id)
const _require = createRequire(import.meta.url)
let Schema = null
const _schemaTried = []
for (const _nm of ['@deepseek-ai/schemastery', 'schemastery']) {
  _schemaTried.push(_nm)
  try {
    const m = _require(_nm)
    Schema = m?.default ?? m
    break
  } catch { /* 试下一个包名 */ }
}

/**
 * volatile() 兼容垫片。
 *
 * 宿主用的是 @deepseek-ai/schemastery —— 它在 Schema 原型上多了 `volatile()`，
 * 用来标记「这个字段允许设置页即时修改」。上面的解析循环会退回普通 schemastery，
 * 而普通版没有这个方法；下面的字段声明链直接调 `.volatile()`，会在**模块求值期**
 * 抛错，导致整个插件加载失败。表现是插件在列表里消失，且没有任何日志可查。
 *
 * 这里给原型补一个 no-op 版本的 volatile()：降级后所有字段仍能正常构造，
 * 只是它们不再具备「可即时生效」的语义（改动需要重载插件）。这比插件完全
 * 加载不了好得多，也让本地/沙箱测试不再被这个环境差异卡住。
 */
if (Schema) {
  try {
    const probe = Schema.union([Schema.const('probe')])
    if (typeof probe.volatile !== 'function') {
      const proto = Object.getPrototypeOf(probe)
      if (proto && typeof proto.volatile !== 'function') {
        Object.defineProperty(proto, 'volatile', {
          value: function volatile_() { return this },
          writable: true,
          configurable: true,
        })
      }
    }
  } catch { /* 探测失败就不打补丁：Config 仍会尝试正常构造 */ }
}

/**
 * 声明 Config 后，DSH 的「插件」设置页会为这些字段自动渲染表单。
 *
 * 只有 volatile 字段会进入设置 schema —— 见 docs/cookbook/adding-a-settings-card.zh.md：
 * 「设置服务从活动 profile 条目投影 volatile Config 字段」「普通字段不进入设置 schema」。
 * 普通字段（模型、路径、索引目录）改了需要重载插件，所以不暴露给表单，避免误以为即时生效。
 *
 * volatile 字段在运行期是 Volatile<T> 引用，必须用 live() 读 .get()，
 * 不能在 apply 时快照成普通值。
 */
export const Config = Schema ? Schema.object({
  mode: Schema.union([Schema.const('hsh'), Schema.const('off'), Schema.const('summary')])
    .default('hsh')
    .volatile()
    .description('hsh = 启用本插件，完全接管压缩并建立本地索引；off = 关闭本插件，交回官方压缩逻辑（summary 为旧值，等同 off）'),
  embedModel: Schema.union([Schema.const('bge-large-zh-v1.5'), Schema.const('bge-m3')])
    .default('bge-large-zh-v1.5')
    .description('嵌入模型名（旧字段，保留兼容）；实际以 embedModelPath 为准，留空则自动发现'),
  embedModelPath: Schema.string()
    .default('')
    .volatile()
    .description('语义模型目录（sentence-transformers 权重）。留空则自动扫描常见目录并选用体积最大的可用模型'),
  indexDir: Schema.string()
    .default('.hsh')
    .description('索引目录，相对当前工作区'),
  vocabPath: Schema.string()
    .default('F:\\HSH_64_dev\\data\\natural_vocab_16000.txt')
    .description('首次拟合编码器所用的词表文件'),
  codecPath: Schema.string()
    .default('')
    .description('编码器缓存路径；留空则用 ~/.dsh/hsh64/codec.npz'),
  postproc: Schema.boolean()
    .default(true)
    .volatile()
    .description('入库时做段内后处理（教师 top-k → 贪心翻转），召回 0.35 → 0.80；关闭更快但更不准'),
  postprocPosK: Schema.natural().default(10).description('后处理使用的教师邻居数'),
  postprocIters: Schema.natural().default(10).description('后处理贪心翻转轮数'),
  defaultN: Schema.natural().default(3).volatile().description('hsh_search 默认重复次数（每个查询变体查几次）'),
  defaultK: Schema.natural().default(10).volatile().description('hsh_search 默认返回词数'),
  sampleBits: Schema.natural().default(40).volatile().description('每次检索随机采样的码位数（52 位中取多少位算距离）'),
  rerank: Schema.boolean()
    .default(false)
    .volatile()
    .description('启用精排：用 CrossEncoder 对候选片段重新打分，更准但更慢；需要指定模型目录'),
  rerankModel: Schema.string()
    .default('')
    .volatile()
    .description('精排模型目录（CrossEncoder 权重，例如 bge-reranker）；留空则关闭精排并给出指导'),
  rerankTopM: Schema.natural()
    .default(5)
    .volatile()
    .description('精排后保留多少个候选'),
  engine: Schema.union([Schema.const('auto'), Schema.const('semantic'), Schema.const('lexical')])
    .default('auto')
    .volatile()
    .description('编码引擎：auto = 有语义模型就用语义、否则自动用轻量模式；semantic = 强制语义（缺 Python 或模型会报错）；lexical = 强制轻量（零依赖，不认同义词）'),
  debug: Schema.boolean().default(false).description('在 DSH 日志输出 hsh64 调试信息'),
  pythonPath: Schema.string()
    .default('')
    .description('Python 解释器绝对路径，如 F:\\python311\\python.exe；留空自动探测'),
}) : undefined

export const name = 'hsh64'
// Cordis 的 inject 只能是服务名字符串数组（硬性依赖）。
// 可选服务不要写进来 —— 见 docs/cordis-tutorial/03-services.zh.md：
// 「如果某项功能缺失时插件仍可运行，请跳过 inject，并在使用处用 ctx.get() 探测」。
// compaction 就是可选服务：官方压缩后端可能由别的插件提供。
export const inject = ['tools', 'commands']

const DEFAULTS = {
  mode: 'hsh',
  embedModel: 'bge-large-zh-v1.5',
  embedModelPath: '',
  indexDir: '.hsh',
  vocabPath: 'F:\\HSH_64_dev\\data\\natural_vocab_16000.txt',
  codecPath: null,
  postproc: true,
  postprocPosK: 10,
  postprocIters: 10,
  defaultN: 3,
  defaultK: 10,
  sampleBits: 40,
  rerank: false,
  rerankModel: '',
  rerankTopM: 5,
  engine: 'auto',
  pythonPath: '',
}

/**
 * 读一个 Config 字段。volatile 字段在运行期是 Volatile<T> 引用（有 .get()），
 * 普通字段是普通值 —— 统一走这里，两种都能读。
 * @param {unknown} ref - Config 字段
 * @param {unknown} fallback - undefined 时的兜底
 */
function live(ref, fallback) {
  try {
    if (ref && typeof ref.get === 'function') {
      const v = ref.get()
      return v === undefined ? fallback : v
    }
    return ref === undefined ? fallback : ref
  } catch (e) {
    return fallback
  }
}

function resolveConfig(rawInput) {
  // Cordis 把挂载配置作为 apply(ctx, config) 的第二参数传入；
  // 不要读 ctx.config —— 未在 inject 中声明时会抛
  //   "cannot get property \"config\" without inject"
  const raw = rawInput && typeof rawInput === 'object' ? rawInput : {}
  const cfg = { ...DEFAULTS, ...raw }
  // 旧版本有 summary 模式（只做官方摘要），语义与现在的 off 相同。
  if (raw.mode === 'summary') cfg.mode = 'off'
  const cwd = process.cwd()
  cfg.codecPath = cfg.codecPath || join(homedir(), '.dsh', 'hsh64', 'codec.npz')
  cfg.store = new Store(cwd, cfg.indexDir)
  return cfg
}

function sessionOf(exec) {
  return exec?.agent?.session?.id || exec?.agent?.sessionId || 'default'
}

/* ------------------------------------------------------------------ 检索核心 */

/**
 * 在已载入的段上做一次多查询、随机位采样的汉明检索。
 * 返回 [{word, segmentId, simHex, codeHex, start, end, dist}]，按距离升序。
 */
function searchIndex(views, queryCodes, { n, k, sampleBits }) {
  const results = new Map()
  for (let qi = 0; qi < queryCodes.length; qi++) {
    const qBits = bitsFromHex(queryCodes[qi].simHex)
    // 每个查询变体做 n 次随机位采样（Q4：A+C）
    for (let rep = 0; rep < n; rep++) {
      const idxs = sampleBitIndices(sampleBits || 40)
      for (const view of views) {
        for (const w of view.words) {
          const d = hammingOnIndices(qBits, w.bits, idxs)
          const key = `${view.segmentId}:${w.start}`
          const prev = results.get(key)
          if (!prev || d < prev.dist) {
            results.set(key, {
              word: w.w, segmentId: view.segmentId,
              simHex: w.simHex, codeHex: w.codeHex,
              start: w.start, end: w.end, feat: w.feat, dist: d,
              query: queryCodes[qi].q,
            })
          }
        }
      }
    }
  }
  const all = [...results.values()].sort((a, b) => a.dist - b.dist)
  return all.slice(0, Math.max(1, k))
}

/**
 * 精确扫描：找出该词在段内的所有出现位置。
 *
 * 匹配口径是「词 + 52 位语义码」：语义码是真正的指纹（同一词必然相同），
 * 词串用于排除 52 位码碰撞。不再用完整 64 位码，因为旧索引里同一个词
 * 可能因 abs 分配不稳定而得到不同码。
 */
function locateWord(views, word, segmentId) {
  const hits = []
  let codes = null
  for (const view of views) {
    if (segmentId && view.segmentId !== segmentId) continue
    for (const w of view.words) {
      if (w.w !== word) continue
      if (!codes) codes = new Set()
      codes.add(w.simHex)
      hits.push({ segmentId: view.segmentId, start: w.start, end: w.end, word: w.w })
    }
  }
  return { hits, codes: codes ? [...codes] : [] }
}

/* ------------------------------------------------------------------ 插件入口 */

export function apply(ctx, config) {
  // 安全的日志出口：不依赖 ctx.logger（它同样需要 inject 声明）
  const cfg0 = config && typeof config === 'object' ? config : {}
  const log = cfg0.debug ? (m) => console.log('[hsh64] ' + m) : () => {}
  const cfg = resolveConfig(config)
  const sidecar = new Sidecar({ model: cfg.embedModel, python: cfg.pythonPath })
  let codecReady = null

  const ensureCodec = async () => {
    if (!codecReady) {
      codecReady = sidecar.codecEnsure(
        cfg.codecPath,
        cfg.vocabPath,
        String(live(cfg.embedModelPath, '') || live(cfg.embedModel, DEFAULTS.embedModel) || '').trim(),
      ).then((r) => {
        // 配置为空时，把自动发现到的模型路径写回设置，让用户看得见实际用的是哪一个。
        try {
          if (!String(live(cfg.embedModelPath, '') || '').trim() && r && r.model_path) {
            const settings = ctx.get('settings')
            if (settings && typeof settings.update === 'function') {
              settings.update('hsh64', { embedModelPath: r.model_path }).catch(() => {})
            }
          }
        } catch (e) { /* 回写失败不影响编码 */ }
        return r
      }).catch((e) => {
        codecReady = null
        throw e
      })
    }
    return codecReady
  }

  /**
   * 引擎选择层，优先级：原生 ONNX（纯 Node）> Python 语义 > 纯 JS 轻量。
   * 详见 lib/encoder.js 顶部的策略说明。
   *
   * 原生后端把语义能力从 Python 搬到 Node：只要装了 onnxruntime-node 和一个
   * 90 MB 的 ONNX 模型就能跑，不需要 Python，也不需要 7 GB 的 torch。
   */
  const nativeBackend = createNativeBackend({
    modelPath: String(live(cfg.embedModelPath, DEFAULTS.embedModelPath) || '').trim() || undefined,
    codecPath: cfg.codecPath,
    log: (m) => log(m),
  })

  const encoder = new Encoder({
    sidecar,
    wantEngine: () => String(live(cfg.engine, DEFAULTS.engine) || DEFAULTS.engine),
    semanticEnsure: () => ensureCodec(),
    log: (m) => log(m),
    nativeEnsure: () => nativeBackend.ensure(),
    nativeEncodeSegment: (text, opts) => nativeBackend.encodeSegment(text, opts),
    nativeEncodeQueries: (queries) => nativeBackend.encodeQueries(queries),
  })

  // ---------------- hsh_index：把一段文本编码并建索引
  ctx.tools.register(defineTool({
    name: 'hsh_index',
    description:
      'Encode a block of text into the local HSH-64 word index so it can later be searched. ' +
      'The text itself is stored on disk next to the codes; nothing is added to the conversation. ' +
      'Use this when the user asks to index/encode context, or before searching content that is not indexed yet.',
    parameters: {
      text: { type: 'string', required: true, description: 'The text to index (verbatim).' },
      label: { type: 'string', description: 'Human label for this segment, e.g. "early-chat" or "doc A".' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          segmentId: { type: 'string', required: true },
          words: { type: 'number', required: true },
          chars: { type: 'number', required: true },
          stats: { type: 'object', additionalProperties: true, required: true },
        },
      },
      render: (_a, v) =>
        [{ type: 'text', text: `indexed segment ${v.segmentId}: ${v.words} words / ${v.chars} chars` }],
    },
    async execute(args, exec) {
      const sid = sessionOf(exec)
      // label 会进文件名，和其他 id 一样必须是受控字符集：
      // 否则 label:"../../x" 就能在索引根之外建目录写文件。非法字符直接剔除。
      const rawLabel = String(args.label || 'seg')
      const safeLabel = rawLabel.replace(/[^A-Za-z0-9._-]/g, '').replace(/^\.+/, '').slice(0, 40) || 'seg'
      const segmentId = safeLabel + '-' + Date.now().toString(36)
      const r = await encoder.encodeSegment(args.text, {
        posK: cfg.postprocPosK, iters: cfg.postprocIters,
        postproc: live(cfg.postproc, DEFAULTS.postproc),
      })
      const m = await cfg.store.writeSegment(sid, segmentId, {
        text: args.text, words: r.words, stats: r.stats,
      })
      return { segmentId, words: m.words, chars: m.chars, stats: r.stats }
    },
  }))

  // ---------------- hsh_search：语义检索，只回词
  ctx.tools.register(defineTool({
    name: 'hsh_search',
    description:
      'Stage 1 of HSH lookup. Give 1..N query variants; returns the most similar INDEXED WORDS ' +
      '(no text, no positions) so it is cheap. Query variants matter: a single long phrase often ' +
      'matches nothing, while its component words match well, so pass several short variants ' +
      '(e.g. "继承", "传承", "传统") instead of one long phrase. ' +
      'Follow up with hsh_locate(word) to get exact positions, then hsh_extract to read text.',
    parameters: {
      queries: {
        type: 'array',
        required: true,
        description: 'Query variants (1..N). More variants raise recall.',
        items: { type: 'string' },
      },
      k: { type: 'number', description: `Words to return (default ${DEFAULTS.defaultK}).` },
      n: { type: 'number', description: `Repeat each variant n times with random bit subsets (default ${DEFAULTS.defaultN}).` },
      segment: { type: 'string', description: 'Restrict to one segment id (optional).' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          results: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                word: { type: 'string', required: true },
                segmentId: { type: 'string', required: true },
                codeHex: { type: 'string', required: true },
                dist: { type: 'number', required: true },
                query: { type: 'string', required: true },
              },
            },
          },
          note: { type: 'string' },
        },
      },
      render: (_a, v) => {
        if (!v.results.length) {
          return [{ type: 'text', text: 'no indexed words matched' + (v.note ? `\n${v.note}` : '') }]
        }
        const lines = v.results.map((r) => `${r.word}\t${r.segmentId}\td=${r.dist}\t${r.codeHex}`)
        if (v.note) lines.push(`— ${v.note}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const sid = sessionOf(exec)
      const views = (await cfg.store.loadAll(sid)).filter(
        (v) => !args.segment || v.segmentId === args.segment)
      if (!views.length) return { results: [] }

      // 按码空间分组：不仅引擎之间不可比，同一 native 引擎下 fp32 与 int8
      // 模型的码也相差约 1.2 位，混算只会让检索悄悄变差。
      const groups = new Map()
      for (const v of views) {
        const space = codeSpaceOf(v.stats)
        if (!groups.has(space)) groups.set(space, [])
        groups.get(space).push(v)
      }

      const engineNotes = []
      let activeEngine = await encoder.resolve()
      // resolve() 给的是引擎名；当前模型变体还不知道，先按引擎找第一个匹配的空间
      if (!groups.has(activeEngine)) {
        const byPrefix = [...groups.keys()].find((k) => String(k).startsWith(activeEngine + ':')
          || k === activeEngine)
        if (byPrefix) activeEngine = byPrefix
      }
      if (!groups.has(activeEngine)) {
        // 当前引擎没有可用段落 → 退到段落最多的那一组
        activeEngine = [...groups.entries()].sort((a, b) => b[1].length - a[1].length)[0][0]
      }
      const activeViews = groups.get(activeEngine) || []
      const skipped = views.length - activeViews.length
      if (skipped > 0) {
        const others = [...groups.keys()].filter((e) => e !== activeEngine)
        engineNotes.push(
          `另有 ${skipped} 段由${others.map(codeSpaceLabel).join('/')}模式编码，与当前模式不可比，未参与本次检索`,
        )
      }

      const codes = (await encoder.encodeQueries(args.queries, activeEngine)).codes
      const results = searchIndex(activeViews, codes, {
        n: args.n ?? live(cfg.defaultN, DEFAULTS.defaultN),
        k: args.k ?? live(cfg.defaultK, DEFAULTS.defaultK),
        sampleBits: live(cfg.sampleBits, DEFAULTS.sampleBits),
      })
      let out = results.map((r) => ({
        word: r.word, segmentId: r.segmentId, codeHex: r.codeHex,
        dist: r.dist, query: r.query,
      }))

      // ---- 精排（可选）----
      // 指纹检索按 52 位码的汉明距离排序：快，但只反映词级相似。
      // 启用后用 CrossEncoder 对「查询 × 原文片段」重新打分，把真正相关的排到前面。
      let note = engineNotes.join('；')
      try {
        const wantRerank = live(cfg.rerank, DEFAULTS.rerank)
          && (activeEngine === ENGINE_SEMANTIC || activeEngine === ENGINE_NATIVE)
        const rerankModel = String(live(cfg.rerankModel, DEFAULTS.rerankModel) || '').trim()
        if (wantRerank) {
          if (!rerankModel) {
            note = '精排已启用但未配置模型目录：请在「上下文管家 → 设置 → 精排模型目录」填写模型路径；当前仍按指纹排序。'
          } else {
            const topM = Math.max(1, live(cfg.rerankTopM, DEFAULTS.rerankTopM))
            const byKey = new Map()
            for (const r of out) {
              const key = r.word + '@' + r.segmentId
              if (byKey.has(key)) continue
              const view = views.find((x) => x.segmentId === r.segmentId)
              const text = view && typeof view.text === 'string' ? view.text : ''
              let passage = r.word
              if (text) {
                const at = text.indexOf(r.word)
                passage = at >= 0
                  ? text.slice(Math.max(0, at - 60), at + r.word.length + 160)
                  : text.slice(0, 220)
              }
              byKey.set(key, { r, passage })
            }
            const keys = [...byKey.keys()]
            const rr = await sidecar.rerank(
              rerankModel, args.queries, keys.map((k) => [k, byKey.get(k).passage]))
            if (rr && rr.ok && Array.isArray(rr.order)) {
              const kept = rr.order
                .map((pair) => byKey.get(pair[0]) && byKey.get(pair[0]).r)
                .filter(Boolean)
                .slice(0, topM)
              if (kept.length) out = kept
              note = `已精排，保留前 ${kept.length} 条`
            } else {
              note = '精排未生效：' + (rr && rr.message ? rr.message : '模型不可用')
            }
          }
        }
      } catch (e) {
        note = '精排失败：' + e.message
      }

      return note ? { results: out, note } : { results: out }
    },
  }))

  // ---------------- hsh_locate：精确码扫描
  ctx.tools.register(defineTool({
    name: 'hsh_locate',
    description:
      'Stage 2. Given a word returned by hsh_search (exact string), scan the index for its EXACT ' +
      '64-bit code and return every character offset where it occurs. Cheap and precise: use the ' +
      'word exactly as hsh_search returned it.',
    parameters: {
      word: { type: 'string', required: true, description: 'Exact word from hsh_search.' },
      segment: { type: 'string', description: 'Restrict to one segment id (optional).' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          hits: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                segmentId: { type: 'string', required: true },
                start: { type: 'number', required: true },
                end: { type: 'number', required: true },
                word: { type: 'string', required: true },
              },
            },
          },
          count: { type: 'number', required: true },
        },
      },
      render: (_a, v) => {
        if (!v.hits.length) return [{ type: 'text', text: 'word not found in index' }]
        return [{ type: 'text', text: v.hits.map((h) => `${h.segmentId}\t${h.start}`).join('\n') }]
      },
    },
    async execute(args, exec) {
      const sid = sessionOf(exec)
      const views = await cfg.store.loadAll(sid)
      const { hits } = locateWord(views, args.word, args.segment)
      return { hits, count: hits.length }
    },
  }))

  // ---------------- hsh_extract：按 AI 指定的规则截取
  ctx.tools.register(defineTool({
    name: 'hsh_extract',
    description:
      'Stage 3. Read text around a located offset. The extraction rule is entirely yours: ' +
      'before/after character counts, optional regular-expression delimiter, and direction. ' +
      'Example: to get the sentence starting at a word, use {mode:"after", until:"。"} — note the ' +
      'default delimiter is the Chinese full stop 。 only; do not treat ？ or ！ as sentence ends ' +
      'unless you explicitly pass them in `until`.',
    parameters: {
      segment: { type: 'string', required: true, description: 'Segment id from hsh_locate.' },
      start: { type: 'number', required: true, description: 'Character offset from hsh_locate.' },
      mode: { type: 'string', description: '"after" (default) | "before" | "around".' },
      before: { type: 'number', description: 'Characters to include before the offset (around mode).' },
      after: { type: 'number', description: 'Characters to include after the offset (default 300).' },
      until: { type: 'string', description: 'Stop at the first occurrence of this literal/regex, inclusive. Default 。' },
      useRegex: { type: 'boolean', description: 'Treat `until` as a regular expression (default false).' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
          from: { type: 'number', required: true },
          to: { type: 'number', required: true },
        },
      },
      render: (_a, v) => [{ type: 'text', text: v.text }],
    },
    async execute(args, exec) {
      const sid = sessionOf(exec)
      // loadSegment 会校验 id 并确认这个段属于本会话；不合格就抛出，
      // 这里把错误换成可执行的指引，而不是把底层 ENOENT 直接丢给助手。
      let view
      try {
        view = await cfg.store.loadSegment(sid, args.segment)
      } catch (e) {
        throw new Error(
          `cannot extract from segment ${JSON.stringify(String(args.segment)).slice(0, 60)}: ${e.message}. ` +
          'Run hsh_search then hsh_locate first — only segments registered in this session are readable.'
        )
      }
      const text = view.text
      const pos = Math.max(0, Math.min(args.start, text.length))
      const mode = args.mode || 'after'
      const afterMax = args.after ?? 300
      const beforeMax = args.before ?? 0
      const until = args.until ?? '。'

      let from = mode === 'after' ? pos : Math.max(0, pos - beforeMax)
      let to = Math.min(text.length, pos + afterMax)

      if (until) {
        const slice = text.slice(pos)
        let cut = -1
        if (args.useRegex) {
          const re = new RegExp(args.until || until)
          const m = re.exec(slice)
          cut = m ? m.index + m[0].length : -1
        } else {
          const i = slice.indexOf(until)
          cut = i >= 0 ? i + until.length : -1
        }
        if (cut > 0) to = pos + cut
      }
      from = Math.max(0, from)
      to = Math.min(text.length, Math.max(to, from))
      return { text: text.slice(from, to), from, to }
    },
  }))

  // ---------------- hsh_clear：清除本会话索引（替代 /hsh-clear）
  ctx.tools.register(defineTool({
    name: 'hsh_clear',
    description:
      'Delete the local HSH-64 index for this session. The index lives on disk and grows with ' +
      'every indexed segment, so clear it when the user asks to reset or free space. ' +
      'Conversation history itself is untouched.',
    parameters: {},
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          cleared: { type: 'boolean', required: true },
        },
      },
      render: (_a, v) => [{ type: 'text', text: v.cleared ? 'HSH-64 index cleared.' : 'nothing to clear' }],
    },
    async execute(_args, exec) {
      await cfg.store.clear(sessionOf(exec))
      return { cleared: true }
    },
  }))

  // ---------------- hsh_diag：宿主侧设置链路诊断（只读服务，不碰索引）
  // 设置写入被拒时只有宿主自己知道原因：configEditor.entries() 里有没有这一行、
  // 这一行的 runtime.Config 取不取得到、settings.describe() 到底返回什么形状。
  ctx.tools.register(defineTool({
    name: 'hsh_diag',
    description:
      'Diagnose the plugin settings channel from inside the host process: whether the settings ' +
      'and configEditor services are mounted, whether this plugin appears in the config editor ' +
      'with a resolvable Config schema, the shape and ids of settings.describe(), and whether ' +
      'this module exports a schemastery Config. Use it when a settings write is rejected.',
    parameters: {},
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          json: { type: 'string', required: true },
        },
      },
      render: (_a, v) => [{ type: 'text', text: v.json }],
    },
    async execute() {
      const out = { plugin: 'dsh-hsh64', entryId: 'hsh64' }
      try {
        out.configExportType = typeof Config
        out.configIsSchema = !!(Config && typeof Config.toJSON === 'function')
        out.configKeys = Config && Config.dict ? Object.keys(Config.dict) : null
      } catch (e) { out.configError = e.message }

      let editor = null
      try { editor = ctx.get('configEditor') } catch (e) { out.configEditorGetError = e.message }
      out.configEditorPresent = !!editor
      if (editor && typeof editor.entries === 'function') {
        try {
          const rows = editor.entries()
          out.editorEntryCount = rows.length
          out.editorIds = rows.map((r) => (r && r.options ? r.options.id : undefined)).filter(Boolean)
          out.entries = rows.map((row) => {
            const opts = row && row.options ? row.options : {}
            const fiber = row && row.fiber ? row.fiber : null
            const runtime = fiber && fiber.runtime ? fiber.runtime : null
            const cfgSchema = runtime ? runtime.Config : undefined
            return {
              id: opts.id,
              name: opts.name,
              hasFiber: !!fiber,
              hasRuntime: !!runtime,
              hasConfigSchema: !!cfgSchema,
              configHasToJSON: !!(cfgSchema && typeof cfgSchema.toJSON === 'function'),
            }
          }).filter((r) => r.id === 'hsh64' || (r.name && String(r.name).toLowerCase().includes('hsh')))
        } catch (e) { out.entriesError = e.message }
      }

      let comp = null
      try { comp = ctx.get('compaction') } catch (e) { out.compactionGetError = e.message }
      out.compactionMounted = !!comp
      out.compactionIsOurs = !!(comp && comp.__hsh64)
      out.mode = live(cfg.mode, DEFAULTS.mode)
      out.engine = encoder.describe()
      out.lastCompaction = hshState || null

      let settings = null
      try { settings = ctx.get('settings') } catch (e) { out.settingsGetError = e.message }
      out.settingsPresent = !!settings
      if (settings && typeof settings.describe === 'function') {
        try {
          const d = settings.describe()
          out.describeIsArray = Array.isArray(d)
          out.describeType = Array.isArray(d) ? 'array' : typeof d
          if (Array.isArray(d)) {
            out.describeLength = d.length
            out.describeIds = d.map((row) => row && row.ns).filter(Boolean)
            out.describeHsh64 = d.find((row) => row && row.ns === 'hsh64') || null
          } else if (d && typeof d === 'object') {
            out.describeKeys = Object.keys(d)
            const maybe = d.namespaces || d.views || d.list || d.entries
            out.describeLength = Array.isArray(maybe) ? maybe.length : null
            if (Array.isArray(maybe)) out.describeIds = maybe.map((x) => x && (x.ns || x.namespace || x.id)).filter(Boolean)
          }
        } catch (e) { out.describeError = e.message }
      }

      const text = JSON.stringify(out, (_k, v) => (v === undefined ? null : v), 2)
      return { json: text.length > 7000 ? text.slice(0, 7000) + '\n…(truncated)' : text }
    },
  }))

  // ---------------- hsh_doctor：运行环境自检
  ctx.tools.register(defineTool({
    name: 'hsh_doctor',
    description:
      'Check whether this plugin can actually work in the current environment and report what to do ' +
      'next: which encoding engine is active and why, whether Python and its packages are present, ' +
      'whether a semantic model was found, whether the profile registers the plugin, whether compaction ' +
      'was taken over, and how large this session index is. Read-only — it installs nothing and does ' +
      'not change configuration. Use it when the user asks why something does not work, how to enable ' +
      'semantic mode, or before suggesting any fix.',
    parameters: {},
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: { text: { type: 'string', required: true } },
      },
      render: (_a, v) => [{ type: 'text', text: v.text }],
    },
    async execute(_args, exec) {
      const sid = sessionOf(exec)
      let comp = null
      try { comp = ctx.get('compaction') } catch { /* 可选服务 */ }
      try {
        const r = await runDoctor({ cfg, sidecar, encoder, sessionId: sid, compaction: comp })
        return { text: r.text }
      } catch (e) {
        return { text: '自检失败：' + e.message }
      }
    },
  }))

  // ---------------- hsh_models：列出本机可用语义模型
  ctx.tools.register(defineTool({
    name: 'hsh_models',
    description:
      'List embedding models this machine already has, so the user can pick one for the semantic ' +
      'model setting instead of guessing a path. Reports each model directory, its approximate size, ' +
      'and which one is currently in use. Use it when the user asks which model is used, or after a ' +
      'model path fails to load.',
    parameters: {},
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
        },
      },
      render: (_a, v) => [{ type: 'text', text: v.text }],
    },
    async execute() {
      try {
        await sidecar.start()
        const r = await sidecar.models()
        if (!r || r.ok === false) {
          return { text: '模型发现失败：' + ((r && r.error) || '未知原因') }
        }
        const models = r.models || []
        if (!models.length) {
          return { text: '本机没有在常见目录发现语义模型。请把 sentence-transformers 模型目录填到「语义模型目录」，或用 DSH_HSH64_MODEL_DIRS 指定扫描目录。' }
        }
        const lines = models.map((m) =>
          `${m.size_mb >= 1024 ? (m.size_mb / 1024).toFixed(1) + ' GB' : m.size_mb + ' MB'}\t${m.name}\t${m.path}`)
        const head = `本机发现 ${models.length} 个语义模型${r.current ? `，当前使用：${r.current}` : ''}`
        return { text: head + '\n' + lines.join('\n') + (r.scan_note ? `\n（${r.scan_note}）` : '') }
      } catch (e) {
        return { text: '模型发现失败：' + e.message }
      }
    },
  }))

  // ---------------- hsh_stats：查看索引现状
  ctx.tools.register(defineTool({
    name: 'hsh_stats',
    description:
      'Report what is currently in the local HSH-64 index for this session: segment ids, ' +
      'word counts, character counts, and total disk usage. Use it before searching to check ' +
      'whether anything has been indexed yet, or to tell the user how much space the index uses.',
    parameters: {},
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          segments: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                segmentId: { type: 'string', required: true },
                words: { type: 'number', required: true },
                chars: { type: 'number', required: true },
                engine: { type: 'string' },
              },
            },
          },
          bytes: { type: 'number', required: true },
          indexDir: { type: 'string', required: true },
        },
      },
      render: (_a, v) => {
        if (!v.segments.length) return [{ type: 'text', text: `index empty (${v.indexDir})` }]
        const lines = v.segments.map((x) => `${x.segmentId}\t${x.words} words\t${x.chars} chars`)
        lines.push(`total ${v.bytes} bytes in ${v.indexDir}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(_args, exec) {
      const sid = sessionOf(exec)
      const segs = await cfg.store.listSegments(sid)
      const use = await cfg.store.usage(sid)
      return {
        segments: segs.map((x) => ({
          segmentId: x.segmentId, words: x.words, chars: x.chars,
          engine: engineOfSegment(x.stats),
        })),
        bytes: use.bytes,
        indexDir: cfg.indexDir,
      }
    },
  }))

  // ---------------- /hsh-encode：手动触发一次压缩（等同 /compact，但会入库）
  ctx.plugin({
    apply(ctx2) {
      return ctx2.commands.register({
        definitionId: CommandDefinitionId('dsh-hsh64/encode'),
        name: 'hsh-encode',
        description: 'Compress older history into a summary + local HSH-64 index',
        handler: async (invocation) => {
          const agent = invocation?.agent ?? invocation?.exec?.agent
          if (!agent?.session) {
            return { kind: 'error', text: 'no active agent/session for /hsh-encode' }
          }
          try {
            const ctrl = new AbortController()
            const svc = ctx2.get('compaction')
            if (!svc) return { kind: 'error', text: '没有可用的压缩后端（compaction 服务未挂载）' }
            const ours = !!svc.__hsh64
            const r = await svc.compactNow(agent, ctrl.signal)
            if (!r) return { kind: 'success', text: '没有可安全压缩的范围。' }
            if (!ours) {
              return {
                kind: 'success',
                text: '已压缩，但当前压缩后端是官方引擎 —— 本次只做了摘要，没有写本地索引。' +
                  '要让 HSH-64 接管压缩，请在 profile 的 cordis.patch.yml 里停用 compaction-basic（见 README）。',
              }
            }
            const segs = await cfg.store.listSegments(agent?.session?.id || 'default')
            return { kind: 'success', text: `已压缩并写入本地索引（本会话共 ${segs.length} 段）。` }
          } catch (e) {
            return { kind: 'error', text: `/hsh-encode failed: ${e.message}` }
          }
        },
      })
    },
  })

  // ---------------- /hsh-mode：切换 hsh / summary
  ctx.plugin({
    apply(ctx2) {
      return ctx2.commands.register({
        definitionId: CommandDefinitionId('dsh-hsh64/mode'),
        name: 'hsh-mode',
        description: 'Switch compaction mode between hsh (index) and summary (official only)',
        handler: async (invocation) => {
          let raw = String(invocation?.args?.trim?.() || '')
          if (raw === 'summary') raw = 'off' // 旧值兼容
          const current = live(cfg.mode, DEFAULTS.mode) === 'hsh' ? 'hsh' : 'off'
          if (raw !== 'hsh' && raw !== 'off') {
            return { kind: 'success', text: `当前：${current === 'hsh' ? '启用（插件接管）' : '关闭（官方接管）'}；用法 /hsh-mode hsh|off` }
          }
          // mode 是 volatile 字段：不能直接赋值，必须经 settings 服务持久化，
          // 由 Host 校验完整 Config 后通过 volatile HMR 更新引用。
          const settings = ctx.get('settings')
          if (!settings || typeof settings.update !== 'function') {
            return { kind: 'error', text: `无法切换：settings 服务不可用，请在「插件 → dsh-hsh64」里修改` }
          }
          try {
            await settings.update('hsh64', { mode: raw })
            // 切换后立刻按官方阈值判断一次：达到才压缩，否则不动。
            // 尤其是「启用 → 关闭」：若启用期间积压已过阈值，这里马上补一次官方压缩，避免超限。
            let extra = ''
            try {
              const svc = ctx2.get('compaction')
              const ag = invocation?.agent ?? invocation?.exec?.agent
              if (svc && typeof svc.compactIfNeeded === 'function' && ag) {
                const ctrl = new AbortController()
                const r = await svc.compactIfNeeded(ag, 'pressure', ctrl.signal)
                extra = r ? '；已达阈值，已立刻压缩一次' : '；未达阈值，暂不压缩'
              }
            } catch (e) {
              extra = `；阈值检查失败：${e.message}`
            }
            const label = raw === 'hsh' ? '已启用：本插件接管压缩' : '已关闭：交回官方压缩'
            return { kind: 'success', text: `${label}${extra}` }
          } catch (e) {
            return { kind: 'error', text: `切换失败：${e.message}` }
          }
        },
      })
    },
  })

  // ---------------- /hsh-doctor：环境自检（面板按钮与命令用户共用）
  ctx.plugin({
    apply(ctx2) {
      return ctx2.commands.register({
        definitionId: CommandDefinitionId('dsh-hsh64/doctor'),
        name: 'hsh-doctor',
        description: 'Check the runtime environment and show what to do next',
        handler: async (invocation) => {
          const agent = invocation?.agent ?? invocation?.exec?.agent
          const sid = agent?.session?.id || 'default'
          let comp = null
          try { comp = ctx2.get('compaction') } catch { /* 可选服务 */ }
          try {
            const r = await runDoctor({ cfg, sidecar, encoder, sessionId: sid, compaction: comp })
            return { kind: 'success', text: r.text }
          } catch (e) {
            return { kind: 'error', text: '自检失败：' + e.message }
          }
        },
      })
    },
  })

  // ---------------- /hsh-engine：切换编码引擎
  ctx.plugin({
    apply(ctx2) {
      return ctx2.commands.register({
        definitionId: CommandDefinitionId('dsh-hsh64/engine'),
        name: 'hsh-engine',
        description: 'Switch encoding engine between auto, semantic (Python model) and lexical (zero-dependency)',
        handler: async (invocation) => {
          const raw = String(invocation?.args?.trim?.() || '')
          const st = encoder.describe()
          if (!['auto', 'semantic', 'lexical'].includes(raw)) {
            return {
              kind: 'success',
              text: `当前引擎：${st.effective}（设置：${st.want}）\n` +
                `  语义编码器：${st.semantic}${st.semanticError ? ' — ' + st.semanticError : ''}\n` +
                `  用法：/hsh-engine auto|semantic|lexical\n` +
                `  ${st.note}`,
            }
          }
          const settings = ctx.get('settings')
          if (!settings || typeof settings.update !== 'function') {
            return { kind: 'error', text: '无法切换：settings 服务不可用，请在「插件 → dsh-hsh64」里修改' }
          }
          try {
            await settings.update('hsh64', { engine: raw })
            // 切回 auto / semantic 时重新探测一次，让刚装好的 Python 立即生效
            if (raw !== 'lexical') encoder.resetSemantic()
            const after = encoder.describe()
            return { kind: 'success', text: `引擎已设为 ${raw}。${after.note}` }
          } catch (e) {
            return { kind: 'error', text: `切换失败：${e.message}` }
          }
        },
      })
    },
  })

  /** 最近一次压缩编码尝试（由 compaction.js 写入，hsh_diag 读取） */
  let hshState = null

  // ---------------- 压缩后端：继承官方 engine，只覆盖 summarize()
  // 仅在未挂载 @deepseek-ai/dsh-compaction-basic 时挂载自己，避免两个 ctx.compaction。
  const compactionSvc = ctx.get('compaction')
  const hasCompaction = !!compactionSvc
  log('compaction service present = ' + hasCompaction)
  // 引擎始终挂载：mode=off 时 summarize 直接返回官方结果（不建索引），
  // 这样在面板里切换开关能立刻生效，不需要重载插件。
  if (!hasCompaction) {
    Promise.all([import('@deepseek-ai/dsh-compaction-basic'), import('./compaction.js')])
      .then(([{ BasicCompactionEngine }, mod]) => {
        const { makeEngineClass, hshLast } = mod
        hshState = hshLast
        const Engine = makeEngineClass(BasicCompactionEngine)
        Engine.hshDeps = {
          sidecar, encoder, store: cfg.store, cfg,
          log: (m) => log(m),
        }
        // 标记：用于诊断「当前 ctx.compaction 是不是我们的引擎」。
        // 官方 compaction-basic 与我们是互斥的（一个上下文只能有一个后端）。
        Engine.prototype.__hsh64 = true
        return Engine
      })
      .then((Engine) => ctx.plugin(Engine))
      .catch((e) => log(`[hsh64] compaction engine not mounted: ${e.message}`))
  }

  // ---------------- /hsh-stats：索引统计（面板按钮与键盘用户共用）
  ctx.plugin({
    apply(ctx2) {
      return ctx2.commands.register({
        definitionId: CommandDefinitionId('dsh-hsh64/stats'),
        name: 'hsh-stats',
        description: 'Show local HSH-64 index statistics',
        handler: async (invocation) => {
          const agent = invocation?.agent ?? invocation?.exec?.agent
          const sid = agent?.session?.id || 'default'
          try {
            const segs = await cfg.store.listSegments(sid)
            const use = await cfg.store.usage(sid)
            if (!segs.length) {
              return { kind: 'success', text: `HSH-64 索引为空（${cfg.indexDir}）` }
            }
            const words = segs.reduce((a, x) => a + (x.words || 0), 0)
            const chars = segs.reduce((a, x) => a + (x.chars || 0), 0)
            const lines = segs.map((x) => {
              const eng = engineOfSegment(x.stats)
              return `  ${x.segmentId}  ${x.words} 词  ${x.chars} 字符  (${eng})`
            })
            return {
              kind: 'success',
              text: `HSH-64 索引：${segs.length} 段 / ${words} 词 / ${chars} 字符 / ${use.bytes} 字节（${cfg.indexDir}）\n` + lines.join('\n'),
            }
          } catch (e) {
            return { kind: 'error', text: `hsh-stats 失败：${e.message}` }
          }
        },
      })
    },
  })

  // ---------------- /hsh-clear
  ctx.plugin({
    apply(ctx2) {
      return ctx2.commands.register({
        definitionId: CommandDefinitionId('dsh-hsh64/clear'),
        name: 'hsh-clear',
        description: 'Delete the local HSH-64 index for this session',
        handler: async (invocation) => {
          // 之前这里写死 'default'，导致 /hsh-clear 永远只清 default 会话 ——
          // 用户看到「已清空」但索引还在。改成用当前会话 id。
          const agent = invocation?.agent ?? invocation?.exec?.agent
          const sid = agent?.session?.id || 'default'
          try {
            await cfg.store.clear(sid)
            return { kind: 'success', text: `HSH-64 索引已清空（会话 ${sid}）。` }
          } catch (e) {
            return { kind: 'error', text: `clear failed: ${e.message}` }
          }
        },
      })
    },
  })

  // 退出时关掉边车
  ctx.on?.('dispose', () => { sidecar.stop().catch(() => {}) })

  log(`[hsh64] ready v${packageVersion()} mode=${live(cfg.mode, DEFAULTS.mode)} engine=${live(cfg.engine, DEFAULTS.engine)} model=${cfg.embedModel} index=${cfg.indexDir}`)
}

// 注意：不要加 export default。
// cordis-plugin-loader 的 unwrapExports 会优先取 default：
//     exports = exports.default ?? exports
// 一旦存在 default 导出，它就是整个 plugin 对象，命名空间里的 Config 会被丢掉，
// 于是 fiber.runtime.Config 为 undefined，设置服务就认为本插件没有配置 schema
// （settings 的 write() 会抛 "No configurable plugin entry"）。
// 官方 DSH 插件都只用命名导出：name / inject / apply / Config。
