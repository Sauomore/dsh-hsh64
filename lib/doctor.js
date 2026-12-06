/**
 * 运行环境自检：告诉用户「现在能不能用、缺什么、下一步点哪里」。
 *
 * P0 让插件在没有 Python 时也能工作；这个模块解决另一半问题 ——
 * 想升级到语义模式的人不知道自己缺什么，报错也看不懂。
 *
 * 只做只读检查，不安装任何东西、不改任何配置。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

const DEPS = ['numpy', 'sklearn', 'jieba', 'sentence_transformers']

/** 读本包版本号，用于在自检里显示（beta 版会带上后缀）。 */
export function packageVersion() {
  try {
    const d = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8'))
    return String(d.version || '?')
  } catch {
    return '?'
  }
}

/** Python 侧依赖检查：一次进程内 importlib 扫描，避免逐个 import 的开销。 */
function checkPyDeps(python) {
  const code = `import importlib.util as u;print(",".join(m for m in [${DEPS
    .map((d) => `'${d}'`).join(',')}] if u.find_spec(m)))`
  try {
    const r = spawnSync(python, ['-c', code], { encoding: 'utf8', timeout: 20_000, windowsHide: true })
    if (r.status !== 0) return { ok: false, present: [], error: (r.stderr || '').trim().split('\n')[0] }
    const present = String(r.stdout || '').trim().split(',').filter(Boolean)
    return { ok: present.length === DEPS.length, present }
  } catch (e) {
    return { ok: false, present: [], error: e.message }
  }
}

/** 静态扫描常见位置的语义模型目录（不启动 Python，毫秒级）。 */
function scanModels() {
  const roots = []
  const env = String(process.env.DSH_HSH64_MODEL_DIRS || '').trim()
  if (env) roots.push(...env.split(/[;:]/).map((s) => s.trim()).filter(Boolean))
  roots.push('F:\\hsh64_models', join(homedir(), '.dsh', 'hsh64', 'models'))
  const hf = join(homedir(), '.cache', 'huggingface', 'hub')
  if (existsSync(hf)) {
    try {
      for (const n of readdirSync(hf)) {
        if (!n.startsWith('models--')) continue
        const snap = join(hf, n, 'snapshots')
        if (!existsSync(snap)) continue
        for (const s of readdirSync(snap)) roots.push(join(snap, s))
      }
    } catch { /* 忽略 */ }
  }

  const found = []
  for (const root of roots) {
    const candidates = []
    if (!existsSync(root)) continue
    if (existsSync(join(root, 'config.json'))) candidates.push(root)
    try {
      for (const name of readdirSync(root)) {
        const sub = join(root, name)
        if (existsSync(join(sub, 'config.json'))) candidates.push(sub)
      }
    } catch { /* 忽略 */ }
    for (const p of candidates) {
      if (found.some((x) => x.path === p)) continue
      if (found.length >= 6) break
      let onnx = false
      let onnxMb = 0
      try {
        const f = join(p, 'model.onnx')
        if (existsSync(f)) {
          onnx = true
          onnxMb = Math.round(statSync(f).size / 1024 / 1024)
        }
      } catch { /* 忽略 */ }
      found.push({ path: p, name: p.split(/[\\/]/).pop(), onnx, onnxMb })
    }
  }
  return found
}

/** 扫描 profile 里的插件行：本插件是否注册、官方压缩后端是否停用。 */
function scanProfiles() {
  const base = join(homedir(), '.dsh', 'profiles')
  const out = []
  if (!existsSync(base)) return out
  let names = []
  try { names = readdirSync(base) } catch { return out }
  for (const name of names) {
    const patch = join(base, name, 'cordis.patch.yml')
    if (!existsSync(patch)) continue
    let text = ''
    try { text = readFileSync(patch, 'utf8') } catch { continue }
    const hasRow = /^\s*-?\s*id:\s*hsh64\s*$/m.test(text) || /id:\s*['"]?hsh64['"]?\s*$/m.test(text)
    const rowOff = /id:\s*hsh64[\s\S]{0,120}?mode:\s*off/m.test(text)
    const basicOff = /id:\s*compaction-basic[\s\S]{0,160}?disabled:\s*true/m.test(text)
    out.push({ profile: name, hasRow, modeOff: rowOff, basicDisabled: basicOff })
  }
  return out
}

/**
 * 生成自检报告。
 * @param {object} p
 * @param {object} p.cfg - 插件配置（含 store / indexDir）
 * @param {object} p.sidecar - Sidecar 实例
 * @param {object} p.encoder - Encoder 实例
 * @param {string} p.sessionId - 当前会话 id
 * @param {object|null} p.compaction - ctx.compaction 服务
 * @returns {Promise<{text: string, data: object}>}
 */
export async function runDoctor({ cfg, sidecar, encoder, sessionId, compaction }) {
  const data = { version: packageVersion(), checks: [] }
  const lines = []
  const add = (label, value, ok) => {
    data.checks.push({ label, value, ok })
    const mark = ok === true ? '✅' : ok === false ? '❌' : '•'
    lines.push(`${mark} ${label}：${value}`)
  }

  lines.push(`dsh-hsh64 ${data.version} · 运行环境自检`)
  lines.push('')

  // 1) 引擎
  const st = encoder.describe()
  data.engine = st
  const engineText = st.effective === 'native'
    ? '原生语义（纯 Node + ONNX，不需要 Python；能认同义词）'
    : st.effective === 'semantic'
      ? 'Python 语义（能认同义词）'
      : `轻量模式（零依赖，不认同义词）${st.semanticError ? ' — ' + st.semanticError : ''}`
  add('编码引擎', engineText, st.effective === 'lexical' ? null : true)

  // 1b) 原生后端（Node 侧 ONNX）：语义能力的首选路径
  try {
    const nativeState = st.native || 'absent'
    if (nativeState === 'ready') {
      add('原生后端', 'onnxruntime-node 可用，语义编码不经过 Python', true)
    } else if (nativeState === 'failed') {
      add('原生后端', `不可用：${st.nativeError || '原因未知'}`, null)
    } else if (nativeState === 'absent') {
      add('原生后端', '本环境下未启用（需要 onnxruntime-node 与 ONNX 模型）', null)
    } else {
      add('原生后端', '尚未探测（首次编码时自动加载）', null)
    }
  } catch { /* 诊断不应中断 */ }

  // 2) Python
  let python = null
  try {
    python = sidecar.resolvePython()
    add('Python', python, true)
  } catch (e) {
    add('Python', '未找到 —— 轻量模式不需要它；想升级语义模式才需要', false)
    data.pythonError = e.message
  }

  // 3) Python 依赖
  if (python) {
    const deps = checkPyDeps(python)
    data.deps = deps
    if (deps.ok) add('依赖', 'numpy / scikit-learn / jieba / sentence-transformers 齐全', true)
    else {
      const missing = DEPS.filter((d) => !deps.present.includes(d))
      add('依赖', `缺少 ${missing.join(' / ')}`, false)
    }
  } else {
    add('依赖', '跳过（没有 Python）', null)
  }

  // 3c) 语义模型（静态扫描，不启进程；放在后端判断之前，两处都要用）
  const models = scanModels()
  data.models = models

  // 3b) 语义后端：ONNX 比 torch 轻两个数量级，值得单独报一行
  let onnxPy = false
  if (python) {
    try {
      const r = spawnSync(python, ['-c', 'import onnxruntime'], {
        encoding: 'utf8', timeout: 20_000, windowsHide: true,
      })
      onnxPy = r.status === 0
    } catch { /* 视为不可用 */ }
  }
  const onnxModel = (models || []).find((m) => m.onnx)
  data.semanticBackend = onnxPy && onnxModel ? 'onnx' : (python ? 'torch' : null)
  if (onnxPy && onnxModel) {
    const q = onnxModel.quantized ? '，int8 量化' : ''
    add('语义后端', `ONNX（${onnxModel.name}，${onnxModel.onnxMb} MB${q}）—— 不需要 torch，装起来小得多`, true)
  } else if (onnxPy && !onnxModel) {
    add('语义后端', '装了 onnxruntime，但没找到 model.onnx —— 加一个 ONNX 模型可省下 torch 的几个 GB', null)
  } else if (python) {
    add('语义后端', 'torch（sentence-transformers）—— 可用，但需要 4 GB 级依赖', null)
  } else {
    add('语义后端', '无（没有 Python）', null)
  }

  // 4) 语义模型结论
  if (models.length) {
    const withOnnx = models.filter((m) => m.onnx)
    add('语义模型',
      withOnnx.length
        ? `发现 ${models.length} 个，其中 ${withOnnx.length} 个带 ONNX（${withOnnx[0].name}，${withOnnx[0].onnxMb} MB）`
        : `发现 ${models.length} 个，例如 ${models[0].name}`,
      true)
  } else {
    add('语义模型', '未在常见目录发现 —— 语义模式需要它', false)
  }

  // 5) profile 注册
  const profiles = scanProfiles()
  data.profiles = profiles
  if (!profiles.length) add('profile', '未找到 ~/.dsh/profiles 下的配置', null)
  else {
    const withRow = profiles.filter((p) => p.hasRow)
    const withBasicOff = profiles.filter((p) => p.basicDisabled)
    if (withRow.length) add('profile', `${withRow.map((p) => p.profile).join(' / ')} 已注册 hsh64 行`, true)
    else add('profile', '没有 profile 注册 hsh64 行 —— 设置页将无法保存配置', false)
    if (withBasicOff.length) add('压缩后端', `官方 compaction-basic 已停用（${withBasicOff.map((p) => p.profile).join(' / ')}），本插件可接管`, true)
    else add('压缩后端', '官方 compaction-basic 仍在运行 —— 本插件未接管压缩，只会做摘要', false)
  }

  // 6) 索引现状
  try {
    const segs = await cfg.store.listSegments(sessionId)
    const use = await cfg.store.usage(sessionId)
    add('本会话索引', segs.length ? `${segs.length} 段 / ${(use.bytes / 1024 / 1024).toFixed(2)} MB（${cfg.indexDir}）` : `空（${cfg.indexDir}）`,
      segs.length ? true : null)
  } catch (e) {
    add('本会话索引', '读取失败：' + e.message, false)
  }

  // 7) 下一步：只在「还有得可做」时才给建议。
  //    已经跑在 native 或 semantic 上却还劝人装依赖，是不对的。
  const advice = []
  const ready = st.effective === 'native' || st.effective === 'semantic'

  if (!ready) {
    advice.push('现在就能用：轻量模式无需任何依赖，按词检索原句已可用。')

    // 首选建议：原生后端（不需要 Python，体积最小）
    for (const a of [
      '想升级到语义模式（能认同义词），最省事的路径是原生后端：',
      '  1) npm i onnxruntime-node',
      '  2) 准备一个含 model.onnx 与 tokenizer.json 的模型目录，例如 F:\\hsh64_models\\bge-small-zh-v1.5',
      '  3) 重启后自动接管（不需要 Python）',
    ]) advice.push(a)

    if (!onnxModel) {
      advice.push('没有现成的 ONNX 模型时，可以一次性导出：python python/export_onnx.py --download BAAI/bge-small-zh-v1.5（这一步需要 torch）')
    }

    // 备选：Python 路径
    if (!python) {
      advice.push('备选（需要 Python）：安装 Python 3.10+ → pip install numpy scikit-learn jieba sentence-transformers')
    } else if (data.deps && !data.deps.ok) {
      advice.push('备选（需要 Python）：依赖不全，pip install numpy scikit-learn jieba sentence-transformers')
    }
    if (!models.length) {
      advice.push('语义模型缺失：把模型目录放到 F:\\hsh64_models 或 ~/.dsh/hsh64/models（也可设 DSH_HSH64_MODEL_DIRS）')
    }
  } else if (st.effective === 'semantic' && st.native !== 'ready') {
    // 已经在语义模式，但还能更省
    advice.push('当前已能认同义词。想彻底摆脱 Python：npm i onnxruntime-node 并准备 model.onnx，重启后原生后端会自动接管。')
  }
  const noRow = profiles.length && !profiles.some((p) => p.hasRow)
  if (noRow) {
    advice.push('在 profile 的 cordis.patch.yml 里加一行（设置页才能保存配置）：')
    advice.push('  - id: hsh64')
    advice.push('    name: dsh-hsh64')
    advice.push('    config: { mode: hsh }')
  }
  const basicOn = profiles.length && !profiles.some((p) => p.basicDisabled)
  if (basicOn) {
    advice.push('若要让本插件接管压缩：在同一文件里给 compaction-basic 加 disabled: true，然后重启。')
  }

  if (advice.length) {
    lines.push('')
    lines.push('下一步：')
    for (const a of advice) lines.push('  · ' + a)
  } else {
    lines.push('')
    lines.push('全部就绪，可以正常使用。')
  }

  data.ok = data.checks.every((c) => c.ok !== false)
  return { text: lines.join('\n'), data }
}
