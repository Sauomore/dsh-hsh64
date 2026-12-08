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
import { join, resolve, sep } from 'node:path'

const SIM_BITS = 52

/**
 * 会话 id 与段 id 都会直接拼进文件路径（<root>/<indexDir>/<session>/<segment>/text.txt）。
 * 如果放任 `..`、`/`、`\` 或绝对路径进来，一次工具调用就能读到索引目录之外的文件，
 * 而 `segment` 参数是助手自己填的 —— 被索引的原文里藏一句提示注入就够了。
 *
 * 所以这里只放行受控字符集，并且把 `.` / `..` 单独挡掉（它们在字符集里合法）。
 */
const MAX_ID_LEN = 128
// 控制字符（含 NUL）：任何平台都不该出现在文件名里
const ID_CONTROL = /[\u0000-\u001f\u007f]/

/**
 * 只挡「会让路径解析偏离预期」的字符，不挡非 ASCII ——
 * 已经落盘的索引里有中文段 id（如 `news-传承-mx88q38j`），
 * 用纯 ASCII 白名单会把它们全部变成不可读，等于静默丢数据。
 */
export function assertSafeId(value, kind = 'id') {
  const bad = (why) =>
    new Error(`invalid ${kind} (${why}): ${JSON.stringify(String(value)).slice(0, 60)}`)
  if (typeof value !== 'string') throw bad('not a string')
  if (value === '') throw bad('empty')
  if (value.length > MAX_ID_LEN) throw bad(`longer than ${MAX_ID_LEN}`)
  if (value === '.' || value === '..') throw bad('dot segment')
  if (value.includes('/') || value.includes('\\')) throw bad('path separator')
  if (ID_CONTROL.test(value)) throw bad('control character')
  if (/^[A-Za-z]:/.test(value)) throw bad('drive prefix')
  // Windows 会吞掉结尾的点和空格，`seg.` 与 `seg` 指向同一处
  if (/[. ]$/.test(value)) throw bad('trailing dot or space')
  return value
}

/**
 * 在 base 目录下解析一个子项，并确认解析结果没有跑出 base。
 * 白名单已经挡掉了绝大部分情况，这一步是纵深防御：
 * 万一将来有人放松了字符集，路径包含检查仍然守着。
 */
function childPath(base, name, kind) {
  assertSafeId(name, kind)
  const baseAbs = resolve(base)
  const target = resolve(baseAbs, name)
  if (target !== baseAbs && !target.startsWith(baseAbs + sep)) {
    throw new Error(`${kind} escapes its root: ${JSON.stringify(String(name)).slice(0, 60)}`)
  }
  return target
}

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
    assertSafeId(sessionId, 'session id')
    return join(this.root, this.indexDir, sessionId)
  }

  segmentDir(sessionId, segmentId) {
    return childPath(this.sessionDir(sessionId), segmentId, 'segment id')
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
    assertSafeId(segmentId, 'segment id')
    const key = `${sessionId}/${segmentId}`
    if (!this._cache) this._cache = new Map()
    const hit = this._cache.get(key)
    if (hit) return hit
    const dir = this.segmentDir(sessionId, segmentId)

    // 只接受「本会话里已登记」的段：manifest 必须存在，且它记录的 sessionId/segmentId
    // 要和本次请求一致。没有这一步，带上别的会话的段 id 就能跨会话读原文。
    let mf = null
    try { mf = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) } catch { mf = null }
    if (!mf || mf.sessionId !== sessionId || mf.segmentId !== segmentId) {
      throw new Error(`segment is not registered in this session: ${JSON.stringify(segmentId).slice(0, 60)}`)
    }

    const text = await readFile(join(dir, 'text.txt'), 'utf8')
    const raw = await readFile(join(dir, 'words.jsonl'), 'utf8')
    const words = raw.split('\n').filter(Boolean).map((l) => JSON.parse(l))
    for (const w of words) w.bits = bitsFromHex(w.simHex)
    // manifest 里的 stats 带上编码引擎（semantic / lexical）。
    // 两种码不可比，检索时必须按引擎分组，否则距离全无意义。
    const stats = (mf && mf.stats) || {}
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
