/**
 * 段索引的落盘与检索。
 *
 * 目录：<workdir>/<indexDir>/<sessionId>/<segmentId>/
 *   text.txt      原文（用于按需截取）
 *   words.jsonl   每行一个词：{w,flag,feat,simHex,codeHex,start,end}
 *   manifest.json 段元信息
 *
 * 检索在 Node 内存里做：把 simHex 解析成 52 位，算汉明距离；
 * 每次检索随机采样 sampleBits 位（Q4-C），多查询变体取并集（Q4-A）。
 */
import { mkdir, readFile, readdir, writeFile, appendFile, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const SIM_BITS = 52

export function bitsFromHex(hex) {
  const v = BigInt('0x' + hex)
  const out = new Uint8Array(SIM_BITS)
  for (let i = 0; i < SIM_BITS; i++) {
    out[i] = Number((v >> BigInt(SIM_BITS - 1 - i)) & 1n)
  }
  return out
}

/** 一组随机位下标（缓存到该段生命周期内由调用方持有）。 */
export function sampleBitIndices(count) {
  const idx = Array.from({ length: SIM_BITS }, (_, i) => i)
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[idx[i], idx[j]] = [idx[j], idx[i]]
  }
  return idx.slice(0, Math.min(count, SIM_BITS)).sort((a, b) => a - b)
}

export function hammingOnIndices(a, b, indices) {
  let d = 0
  for (const i of indices) if (a[i] !== b[i]) d++
  return d
}

export class Store {
  constructor(root, indexDir) {
    this.root = root
    this.indexDir = indexDir
  }

  sessionDir(sessionId) {
    return join(this.root, this.indexDir, sessionId)
  }

  segmentDir(sessionId, segmentId) {
    return join(this.sessionDir(sessionId), segmentId)
  }

  async listSegments(sessionId) {
    const dir = this.sessionDir(sessionId)
    if (!existsSync(dir)) return []
    const names = await readdir(dir)
    const out = []
    for (const name of names) {
      const mf = join(dir, name, 'manifest.json')
      if (!existsSync(mf)) continue
      try {
        out.push(JSON.parse(await readFile(mf, 'utf8')))
      } catch { /* 跳过损坏段 */ }
    }
    return out.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
  }

  async writeSegment(sessionId, segmentId, { text, words, stats }) {
    const dir = this.segmentDir(sessionId, segmentId)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'text.txt'), text, 'utf8')
    const lines = words.map((w) => JSON.stringify(w)).join('\n')
    await writeFile(join(dir, 'words.jsonl'), lines + (lines ? '\n' : ''), 'utf8')
    const manifest = {
      sessionId, segmentId,
      createdAt: Date.now(),
      chars: text.length,
      words: words.length,
      stats: stats || {},
    }
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
    return manifest
  }

  /** 载入一段的检索视图（词 + 位数组），带进程内缓存。 */
  async loadSegment(sessionId, segmentId) {
    const key = `${sessionId}/${segmentId}`
    if (!this._cache) this._cache = new Map()
    const hit = this._cache.get(key)
    if (hit) return hit
    const dir = this.segmentDir(sessionId, segmentId)
    const text = await readFile(join(dir, 'text.txt'), 'utf8')
    const raw = await readFile(join(dir, 'words.jsonl'), 'utf8')
    const words = raw.split('\n').filter(Boolean).map((l) => JSON.parse(l))
    for (const w of words) w.bits = bitsFromHex(w.simHex)
    // manifest 里的 stats 带上编码引擎（semantic / lexical）。
    // 两种码不可比，检索时必须按引擎分组，否则距离全无意义。
    let stats = {}
    try {
      const mf = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
      stats = (mf && mf.stats) || {}
    } catch { /* 老索引没有 manifest.stats */ }
    const view = { sessionId, segmentId, text, words, stats }
    this._cache.set(key, view)
    return view
  }

  async loadAll(sessionId) {
    const segs = await this.listSegments(sessionId)
    const views = []
    for (const s of segs) {
      try {
        views.push(await this.loadSegment(sessionId, s.segmentId))
      } catch { /* 跳过 */ }
    }
    return views
  }

  async clear(sessionId) {
    const dir = this.sessionDir(sessionId)
    if (existsSync(dir)) await rm(dir, { recursive: true, force: true })
    if (this._cache) this._cache.clear()
  }

  async usage(sessionId) {
    const dir = this.sessionDir(sessionId)
    if (!existsSync(dir)) return { segments: 0, bytes: 0 }
    let bytes = 0
    const segs = await this.listSegments(sessionId)
    for (const s of segs) {
      for (const f of ['text.txt', 'words.jsonl', 'manifest.json']) {
        try { bytes += (await stat(join(dir, s.segmentId, f))).size } catch { /* 缺文件 */ }
      }
    }
    return { segments: segs.length, bytes }
  }
}
