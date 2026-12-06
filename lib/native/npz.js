/**
 * 纯 JS 的 .npz 读取器。
 *
 * npz 就是一个 ZIP，里面每个 key 是一个 .npy。这里只实现读取所需的子集：
 *   - ZIP：中央目录 + stored/deflate 两种压缩
 *   - NPY：v1.0/v2.0/v3.0 头，dtype 支持 float32/float64/int32/uint8，C 顺序
 *
 * 为什么不用 npm 包：P2 的目标就是「不装东西也能跑」，为读一个文件引入
 * 一个依赖不划算；而 ZIP local header + NPY header 的格式很稳定。
 */
import { inflateRawSync } from 'node:zlib'

/** 解析 ZIP，返回 { 文件名: Buffer }。 */
function unzip(buf) {
  // 从尾部找 End of Central Directory（0x06054b50）
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66_000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('不是有效的 ZIP（找不到 EOCD）')

  const count = buf.readUInt16LE(eocd + 10)
  let off = buf.readUInt32LE(eocd + 16)

  const out = {}
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('ZIP 中央目录损坏')
    const method = buf.readUInt16LE(off + 10)
    const compSize = buf.readUInt32LE(off + 20)
    const nameLen = buf.readUInt16LE(off + 28)
    const extraLen = buf.readUInt16LE(off + 30)
    const commentLen = buf.readUInt16LE(off + 32)
    const localOff = buf.readUInt32LE(off + 42)
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen)

    // 本地头：30 字节 + 文件名 + 扩展区
    const lNameLen = buf.readUInt16LE(localOff + 26)
    const lExtraLen = buf.readUInt16LE(localOff + 28)
    const dataStart = localOff + 30 + lNameLen + lExtraLen
    const raw = buf.subarray(dataStart, dataStart + compSize)
    out[name] = method === 0 ? Buffer.from(raw) : inflateRawSync(raw)

    off += 46 + nameLen + extraLen + commentLen
  }
  return out
}

const DTYPE = {
  '<f4': { bytes: 4, read: (b, o) => b.readFloatLE(o) },
  '<f8': { bytes: 8, read: (b, o) => b.readDoubleLE(o) },
  '<i4': { bytes: 4, read: (b, o) => b.readInt32LE(o) },
  '<i8': { bytes: 8, read: (b, o) => Number(b.readBigInt64LE(o)) },
  '|u1': { bytes: 1, read: (b, o) => b.readUInt8(o) },
  '|i1': { bytes: 1, read: (b, o) => b.readInt8(o) },
  '<u2': { bytes: 2, read: (b, o) => b.readUInt16LE(o) },
  '<i2': { bytes: 2, read: (b, o) => b.readInt16LE(o) },
}

/** 解析 .npy，返回 { dtype, shape, data: Float64Array|string }。 */
function parseNpy(buf) {
  // 魔数 \x93NUMPY：按小端读成 uint32 是 0x4d554e93
  if (buf.readUInt32LE(0) !== 0x4d_55_4e_93) throw new Error('不是有效的 NPY')
  const major = buf[6]
  let headerLen
  let headerStart
  if (major === 1) {
    headerLen = buf.readUInt16LE(8)
    headerStart = 10
  } else {
    headerLen = buf.readUInt32LE(8)
    headerStart = 12
  }
  const header = buf.toString('latin1', headerStart, headerStart + headerLen)

  const dtMatch = header.match(/'descr':\s*'([^']+)'/)
  const shMatch = header.match(/'shape':\s*\(([^)]*)\)/)
  const fortran = /'fortran_order':\s*True/.test(header)
  if (!dtMatch || !shMatch) throw new Error('NPY 头无法解析')

  const dtype = dtMatch[1]
  const shape = shMatch[1].split(',').map((s) => s.trim()).filter(Boolean).map(Number)
  const dataStart = headerStart + headerLen
  // 字符串数组：返回数组；数值：返回 Float64Array
  if (/^[<|]U/.test(dtype) || dtype === '<U' || /U\d+$/.test(dtype)) {
    const itemsize = Number(dtype.replace(/^.*U/, '')) * 4
    const total = shape.reduce((a, b) => a * b, 1) || 1
    const out = []
    for (let i = 0; i < total; i++) {
      // numpy 的 U 类型是 UTF-32LE；Node 没有 utf32 解码器，手动拼 BMP
      let s = ''
      const base = dataStart + i * itemsize
      for (let c = 0; c < itemsize; c += 4) {
        const cp = buf.readUInt32LE(base + c)
        if (cp === 0) break
        s += String.fromCodePoint(cp)
      }
      out.push(s)
    }
    return { dtype, shape, data: total === 1 ? out[0] : out }
  }

  const spec = DTYPE[dtype]
  if (!spec) throw new Error('不支持的 dtype：' + dtype)
  const total = shape.reduce((a, b) => a * b, 1) || 1
  const flat = new Float64Array(total)
  for (let i = 0; i < total; i++) flat[i] = spec.read(buf, dataStart + i * spec.bytes)

  // numpy 的 savez 常常写入 Fortran 顺序（列优先）。2 维时转成行优先，
  // 让上层拿到的永远是 C 顺序 —— 否则矩阵乘法会静默算错。
  if (fortran && shape.length === 2) {
    const [rows, cols] = shape
    const c = new Float64Array(total)
    for (let r = 0; r < rows; r++) {
      for (let k = 0; k < cols; k++) c[r * cols + k] = flat[k * rows + r]
    }
    return { dtype, shape, data: c, fortran }
  }
  return { dtype, shape, data: flat, fortran }
}

/**
 * 读取 npz。
 * @param {Buffer} buf
 * @returns {Record<string, {shape: number[], data: Float64Array|string}>}
 */
export function readNpz(buf) {
  const files = unzip(buf)
  const out = {}
  for (const [name, content] of Object.entries(files)) {
    if (!name.endsWith('.npy')) continue
    out[name.replace(/\.npy$/, '')] = parseNpy(content)
  }
  return out
}
