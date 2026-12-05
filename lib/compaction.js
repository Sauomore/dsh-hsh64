/**
 * 压缩后端：继承官方 BasicCompactionEngine，只覆盖唯一钩子 summarize()。
 *
 * 这样阈值、保留比例、锁、溢出恢复、区域事务全部原样继承；
 * 我们只在「替换消息的内容」上动手：官方 LLM 摘要 + 一段 HSH 指针。
 *
 * 注意：本文件对 SummarizationInput 的取文本做了防御式处理 —— 不同 DSH 版本
 * 的输入形状可能不同，取不到文本时退回纯官方摘要（不会破坏压缩流程）。
 */
import { createHash } from 'node:crypto'

/** 从 SummarizationInput 里尽力抽取文本。返回 '' 表示抽不到。 */
export function extractText(input) {
  const chunks = []
  const seen = new Set()

  const push = (s) => {
    if (typeof s === 'string' && s.trim()) chunks.push(s)
  }

  const walk = (node, depth = 0) => {
    if (!node || depth > 5 || seen.has(node)) return
    if (typeof node === 'string') return push(node)
    if (Array.isArray(node)) {
      for (const n of node) walk(n, depth + 1)
      return
    }
    if (typeof node !== 'object') return
    seen.add(node)
    // 常见承载文本的字段
    for (const k of ['text', 'content', 'body', 'message', 'messages', 'blocks', 'items', 'surface', 'value']) {
      if (k in node) walk(node[k], depth + 1)
    }
  }

  for (const k of ['messages', 'surface', 'input', 'region', 'content', 'text']) {
    if (input && k in input) walk(input[k], 0)
  }
  return chunks.join('\n\n')
}

/** 读 Config 字段：volatile 字段是 Volatile<T> 引用（有 .get()），普通字段是值。 */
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

/**
 * 最近一次 summarize 的诊断记录。
 * 「摘要没有比被压缩内容更小」这类失败发生在 summarize 之外（提交前校验），
 * 光看命令报错无法判断我们的代码有没有参与，所以把每次尝试记下来给 hsh_diag 读。
 */
export const hshLast = {
  at: null, textChars: 0, encoded: false, segmentId: null,
  engine: null, returnedBase: true, skipped: null, error: null,
}

export function makeEngineClass(Base) {
  return class HshCompactionEngine extends Base {
    /** 由插件注入：{ sidecar, store, cfg, log } */
    static hshDeps = null

    async summarize(input, agent, signal) {
      hshLast.at = new Date().toISOString()
      hshLast.textChars = 0
      hshLast.encoded = false
      hshLast.segmentId = null
      hshLast.returnedBase = true
      hshLast.skipped = 'started'
      hshLast.error = null
      // 1) 官方 LLM 摘要（必须保留：Q2=B 混合模式）
      const base = await super.summarize(input, agent, signal)
      const deps = HshCompactionEngine.hshDeps
      if (!deps) { hshLast.skipped = 'no hshDeps'; return base }

      const { sidecar, encoder, store, cfg, log } = deps
      // mode 是 volatile 字段，必须走 .get()，否则拿到的是引用对象、永远不等于 'summary'
      // 关闭状态下完全透传官方实现：官方算法、官方阈值照常压缩，本插件不建索引。
      if (live(cfg.mode, 'hsh') !== 'hsh') { hshLast.skipped = 'plugin off: official passes through'; return base }

      let text = ''
      try {
        text = extractText(input)
      } catch (e) {
        log?.(`[hsh64] extractText failed: ${e.message}`)
      }
      if (!text || text.length < 40) {
        log?.(`[hsh64] 该区域取不到文本（${text.length} 字符），本次只做官方摘要`)
        hshLast.textChars = text.length
        hshLast.skipped = 'text too short'
        return base
      }
      // 小范围压缩不写索引：官方要求「新摘要 token < 被遮蔽内容 token」，
      // 区域小时连一句指针都可能顶破这条线，反而让整个压缩失败。
      // 区域小本来就没什么可检索的，跳过最稳。
      hshLast.textChars = text.length
      if (text.length < 3000) {
        log?.(`[hsh64] 区域较小（${text.length} 字符），只做官方摘要，不写索引`)
        hshLast.skipped = 'region < 3000 chars'
        return base
      }

      // 2) 编码入库（失败不影响摘要结果）
      let pointer = ''
      try {
        const sessionId = agent?.session?.id || 'default'
        const segmentId = 'seg-' + createHash('sha1').update(text).digest('hex').slice(0, 10)
        // 走引擎选择层：装不上 Python/模型时自动用纯 JS 轻量编码器，
        // 保证「压缩后仍然可检索」这个核心承诺不因环境缺失而失效。
        const r = encoder
          ? await encoder.encodeSegment(text, {
            posK: live(cfg.postprocPosK, 10),
            iters: live(cfg.postprocIters, 10),
            postproc: live(cfg.postproc, true),
          })
          : await sidecar.encodeSegment(text, {
            posK: live(cfg.postprocPosK, 10),
            iters: live(cfg.postprocIters, 10),
            postproc: live(cfg.postproc, true),
          })
        const m = await store.writeSegment(sessionId, segmentId, {
          text, words: r.words, stats: r.stats,
        })
        // 指针必须极短：官方在提交前会比较「摘要 token 数 < 被遮蔽内容 token 数」，
        // 长指针会把小范围压缩顶到超限，直接抛
        // 「manual compaction could not produce a smaller summary」。
        const usedEngine = (r.stats && r.stats.engine) === 'lexical' ? '轻量' : '语义'
        pointer = `\n\n[HSH-64] 本段已存为本地索引段 ${segmentId}（${usedEngine}模式）；需要原文时用 hsh_search → hsh_locate → hsh_extract 取回。`
        hshLast.encoded = true
        hshLast.segmentId = segmentId
        hshLast.engine = (r.stats && r.stats.engine) || null
        hshLast.skipped = null
        log?.(`[hsh64] indexed segment ${segmentId}: ${m.words} words / ${m.chars} chars`)
      } catch (e) {
        hshLast.error = String(e && e.message || e)
        hshLast.skipped = 'encode failed'
        log?.(`[hsh64] indexing failed, keeping summary only: ${e.message}`)
        return base
      }

      // 3) 把指针附在官方摘要之后（表层仍是一条 user/message）
      try {
        const blocks = Array.isArray(base?.summary) ? base.summary : null
        if (blocks) {
          blocks.push({ type: 'text', text: pointer })
          hshLast.returnedBase = false
          return { ...base, summary: blocks }
        }
      } catch (e) {
        log?.(`[hsh64] append pointer failed: ${e.message}`)
      }
      return base
    }
  }
}
