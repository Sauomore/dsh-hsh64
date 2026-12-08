/**
 * 验证索引存储的路径安全：会话 id / 段 id 不能跑出索引目录，
 * 也不能跨会话读别人的段。
 *
 * 背景：issue polang233/dsh-plugin-index#1021 —
 *   「请让原文提取只接受当前会话中已登记的片段，并在读取前核对路径仍在该会话索引目录内。」
 */
import { mkdirSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const { Store, assertSafeId } = await import(
  'file:///F:/Cabinet-BNN/plugins/dsh-hsh64/lib/store.js'
)

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  OK  ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`  XX  ${name}${detail ? '  ' + detail : ''}`) }
}
const rejects = async (name, fn) => {
  try { await fn(); check(name, false, '（竟然没报错）') }
  catch (e) { check(name, true, e.message.slice(0, 62)) }
}

const root = mkdtempSync(join(tmpdir(), 'hsh64-safety-'))
const INDEX = '.hsh'
const store = new Store(root, INDEX)

// 造两份真实数据：会话 A 的段、会话 B 的段
const mkSeg = (sid, segId, text) => {
  mkdirSync(join(root, INDEX, sid, segId), { recursive: true })
  writeFileSync(join(root, INDEX, sid, segId, 'text.txt'), text, 'utf8')
  writeFileSync(join(root, INDEX, sid, segId, 'words.jsonl'),
    JSON.stringify({ w: text.slice(0, 2), simHex: '0'.repeat(13), codeHex: '0'.repeat(16), start: 0, end: 2 }) + '\n', 'utf8')
  writeFileSync(join(root, INDEX, sid, segId, 'manifest.json'),
    JSON.stringify({ sessionId: sid, segmentId: segId, createdAt: 1, chars: text.length, words: 1, stats: {} }, null, 2), 'utf8')
}
mkSeg('sess-a', 'seg-a1', '会话A的原文：传统手工艺面临传承断层。')
mkSeg('sess-b', 'seg-b1', '会话B的原文：这是另一个会话的私密内容。')

// 索引目录之外放一个诱饵：如果穿越成功，就能读到它
const OUTSIDE = join(root, 'outside')
mkdirSync(OUTSIDE, { recursive: true })
writeFileSync(join(OUTSIDE, 'text.txt'), 'THIS FILE IS OUTSIDE THE INDEX ROOT', 'utf8')

console.log('=== 1) assertSafeId 直接校验：必须拒绝的 ===')
for (const bad of ['..', '.', '', 'a/b', 'a\\b', 'C:\\Windows', 'C:/Windows', '/etc/passwd',
                   'seg-../x', 'x'.repeat(200), 'seg\u0000x', 'seg\u001f', 'tail.',
                   'tail ', null, undefined, 42]) {
  let threw = false
  try { assertSafeId(bad, 'segment id') } catch { threw = true }
  check(`拒绝 ${JSON.stringify(bad)?.slice(0, 28)}`, threw)
}

// 这一组是回归防线：1.0.4 第一版用纯 ASCII 白名单，把这些真实存在于
// 用户磁盘上的段 id 全部判成非法，loadAll 静默跳过 → 等于丢数据。
console.log('\n=== 1b) 必须放行的（非 ASCII 不得被误杀）===')
for (const good of ['seg-abc123', 'seg_a.b-c', 'news-传承-mx88q38j', 'news-测试-mx88u91i',
                    '日本語-テスト-1', '带 空格 的段', 'emoji-🔍-seg']) {
  let ok = false
  try { ok = assertSafeId(good, 'segment id') === good } catch { ok = false }
  check(`放行 ${JSON.stringify(good).slice(0, 26)}`, ok)
}

console.log('\n=== 2) 路径穿越：读索引外文件 ===')
await rejects('segment="../../outside"', () => store.loadSegment('sess-a', '../../outside'))
await rejects('segment="../../../etc"', () => store.loadSegment('sess-a', '../../../etc'))
await rejects('segment="..\\\\..\\\\outside"', () => store.loadSegment('sess-a', '..\\..\\outside'))
await rejects('segment="C:\\\\Windows"', () => store.loadSegment('sess-a', 'C:\\Windows'))
await rejects('segment="/etc/passwd"', () => store.loadSegment('sess-a', '/etc/passwd'))
await rejects('segment="a/b"', () => store.loadSegment('sess-a', 'a/b'))

console.log('\n=== 3) 跨会话读取 ===')
await rejects('会话A 读 会话B 的段', () => store.loadSegment('sess-a', 'seg-b1'))
await rejects('会话B 读 会话A 的段', () => store.loadSegment('sess-b', 'seg-a1'))

console.log('\n=== 4) 未登记的段 ===')
await rejects('不存在的段 id', () => store.loadSegment('sess-a', 'seg-does-not-exist'))
await rejects('空段 id', () => store.loadSegment('sess-a', ''))
await rejects('会话 id 含穿越', () => store.loadSegment('../sess-a', 'seg-a1'))

console.log('\n=== 5) manifest 与请求不一致（伪造登记）===')
const forged = join(root, INDEX, 'sess-a', 'seg-forged')
mkdirSync(forged, { recursive: true })
writeFileSync(join(forged, 'text.txt'), 'FORGED', 'utf8')
writeFileSync(join(forged, 'manifest.json'),
  JSON.stringify({ sessionId: 'sess-other', segmentId: 'seg-forged', stats: {} }), 'utf8')
await rejects('manifest.sessionId 不匹配', () => store.loadSegment('sess-a', 'seg-forged'))

const noManifest = join(root, INDEX, 'sess-a', 'seg-nomanifest')
mkdirSync(noManifest, { recursive: true })
writeFileSync(join(noManifest, 'text.txt'), 'NO MANIFEST', 'utf8')
await rejects('缺 manifest.json', () => store.loadSegment('sess-a', 'seg-nomanifest'))

console.log('\n=== 6) 合法路径必须仍然可用（不能修坏了）===')
const a = await store.loadSegment('sess-a', 'seg-a1')
check('读到自己会话的段', a.text.includes('传承'), `${a.text.length} 字`)
const b = await store.loadSegment('sess-b', 'seg-b1')
check('各会话读各自的段', b.text.includes('私密') && !b.text.includes('传承'))
const all = await store.loadAll('sess-a')
check('loadAll 只列本会话', all.length === 1 && all[0].segmentId === 'seg-a1', `${all.length} 段`)
const usage = await store.usage('sess-a')
check('usage 正常', usage.segments >= 1, `${usage.segments} 段 / ${usage.bytes} 字节`)

console.log('\n=== 6b) 非 ASCII 段 id 的读写往返 ===')
await store.writeSegment('sess-a', 'news-传承-mx1', { text: '中文段 id 的原文', words: [], stats: {} })
const zh = await store.loadSegment('sess-a', 'news-传承-mx1')
check('中文段 id 可写可读', zh.text === '中文段 id 的原文')
const allZh = await store.loadAll('sess-a')
check('loadAll 列出中文段', allZh.some((v) => v.segmentId === 'news-传承-mx1'), `${allZh.length} 段`)

console.log('\n=== 7) 写入侧：label 穿越 ===')
const w1 = await store.writeSegment('sess-a', 'seg-legit', { text: 'x', words: [], stats: {} })
check('合法写入', w1.segmentId === 'seg-legit')
await rejects('writeSegment 段 id 含 ..', () => store.writeSegment('sess-a', '../escape', { text: 'x', words: [], stats: {} }))
await rejects('writeSegment 段 id 绝对路径', () => store.writeSegment('sess-a', 'C:\\evil', { text: 'x', words: [], stats: {} }))
check('索引外没有产生 escape 目录', !existsSync(join(root, 'escape')) && !existsSync(join(root, INDEX, 'escape')))

rmSync(root, { recursive: true, force: true })
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
