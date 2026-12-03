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

export function makeEngineClass(Base) {
  return class HshCompactionEngine extends Base {
    /** 由插件注入：{ sidecar, store, cfg, log } */
    static hshDeps = null

    async summarize(input, agent, signal) {
      // 1) 官方 LLM 摘要（必须保留：Q2=B 混合模式）
      const base = await super.summarize(input, agent, signal)
      const deps = HshCompactionEngine.hshDeps
      if (!deps) return base

      const { sidecar, store, cfg, log } = deps
      if (cfg.mode === 'summary') return base

      let text = ''
      try {
        text = extractText(input)
      } catch (e) {
        log?.(`[hsh64] extractText failed: ${e.message}`)
      }
      if (!text || text.length < 40) {
        log?.(`[hsh64] 该区域取不到文本（${text.length} 字符），本次只做官方摘要`)
        return base
      }

      // 2) 编码入库（失败不影响摘要结果）
      let pointer = ''
      try {
        const sessionId = agent?.session?.id || 'default'
        const segmentId = 'seg-' + createHash('sha1').update(text).digest('hex').slice(0, 10)
        const r = await sidecar.encodeSegment(text, {
          posK: cfg.postprocPosK, iters: cfg.postprocIters, postproc: cfg.postproc,
        })
        const m = await store.writeSegment(sessionId, segmentId, {
          text, words: r.words, stats: r.stats,
        })
        const kb = Math.round(text.length / 512) / 2
        pointer =
          `\n\n---\n` +
          `This region (${m.chars} chars, ${m.words} words) was also encoded into a local ` +
          `HSH-64 index as segment \`${segmentId}\`. The codes are NOT in this message — they ` +
          `stay on disk. To recover exact text from it later:\n` +
          `1. \`hsh_search\` with 2-4 short query variants (semantic word match, returns words only)\n` +
          `2. \`hsh_locate\` with a returned word (exact 64-bit code scan, returns offsets)\n` +
          `3. \`hsh_extract\` with segment + offset and your own cut rule (default stops at 。)\n` +
          `Prefer short query words over long phrases; a long phrase usually matches nothing.`
        log?.(`[hsh64] indexed segment ${segmentId}: ${m.words} words / ${m.chars} chars`)
      } catch (e) {
        log?.(`[hsh64] indexing failed, keeping summary only: ${e.message}`)
        return base
      }

      // 3) 把指针附在官方摘要之后（表层仍是一条 user/message）
      try {
        const blocks = Array.isArray(base?.summary) ? base.summary : null
        if (blocks) {
          blocks.push({ type: 'text', text: pointer })
          return { ...base, summary: blocks }
        }
      } catch (e) {
        log?.(`[hsh64] append pointer failed: ${e.message}`)
      }
      return base
    }
  }
}
