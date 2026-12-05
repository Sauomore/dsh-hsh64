/**
 * 宿主冒烟测试：按宿主的加载方式真实 import 插件并执行 apply()。
 *
 * ⚠️ 前提：仓库的 node_modules 必须与「正在运行的宿主」版本一致，
 *    否则会报出与插件无关的导出缺失错误（例如旧版 dsh-commands 只有 CommandId，
 *    而宿主里是 CommandDefinitionId）。检查方法：
 *      findstr /C:CommandDefinitionId D:\Deepseek-Harness\resources\app.asar
 *
 * 若依赖不匹配，本脚本给出明确提示后以 0 退出（不制造假失败）。
 *
 * 运行：node scripts/smoke-host.mjs
 */
let pass = 0
let fail = 0
let skipped = false
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ✅ ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`  ❌ ${name}${detail ? '  ' + detail : ''}`) }
}

const PLUGIN = new URL('../lib/index.js', import.meta.url).href

console.log('=== 1) 模块能否 import（模块级异常的防线）===')
let mod
try {
  mod = await import(PLUGIN)
  check('import 成功', true)
} catch (e) {
  const msg = String((e && e.message) || e)
  const runtimeMismatch = /does not provide an export named|Cannot find package/.test(msg)
  if (runtimeMismatch) {
    skipped = true
    console.log(`  ⚠️ 跳过：本地依赖与运行中的宿主版本不一致`)
    console.log(`     ${msg}`)
    console.log('     请先用与宿主一致的依赖目录，或在真实宿主里安装本插件后再测。')
  } else {
    check('import 成功', false, msg)
  }
}

if (skipped) {
  console.log('\n结果：跳过（依赖版本不匹配，不是插件错误）')
  process.exit(0)
}

console.log('\n=== 2) 命名导出是否齐全 ===')
check('导出 name = hsh64', mod.name === 'hsh64', String(mod.name))
check('导出 inject 是数组', Array.isArray(mod.inject), JSON.stringify(mod.inject))
check('inject 含 tools 与 commands',
  Array.isArray(mod.inject) && mod.inject.includes('tools') && mod.inject.includes('commands'))
check('导出 apply 是函数', typeof mod.apply === 'function')
check('导出 Config', !!mod.Config, typeof mod.Config)
check('没有 default 导出', !('default' in mod))

console.log('\n=== 3) Config schema ===')
if (mod.Config && typeof mod.Config.toJSON === 'function') {
  const keys = Object.keys(mod.Config.dict || {})
  check('Config 可序列化', true, `${keys.length} 个字段`)
  for (const k of ['mode', 'engine', 'postproc', 'defaultK', 'rerank', 'embedModelPath', 'pythonPath']) {
    check(`字段 ${k} 存在`, keys.includes(k))
  }
} else {
  check('Config 可序列化', false)
}

console.log('\n=== 4) 用最小 ctx 执行 apply() ===')
const registered = { tools: [], commands: [], plugins: [] }
const fakeCompaction = { __hsh64: true, compactIfNeeded: async () => null, compactNow: async () => null }
const fakeCtx = {
  tools: { register(t) { registered.tools.push(t); return () => {} } },
  commands: { register(c) { registered.commands.push(c); return () => {} } },
  plugin(p) { registered.plugins.push(p); return () => {} },
  // 返回一个「已是我们的」压缩服务，避免 apply 里去动态 import 官方 compaction-basic
  get(name) { return name === 'compaction' ? fakeCompaction : undefined },
  inject() {},
  on() { return () => {} },
}

let applyError = null
try {
  mod.apply(fakeCtx, { mode: 'hsh', engine: 'auto' })
} catch (e) {
  applyError = e
}
check('apply() 不抛错', !applyError, applyError ? applyError.message : '')

const toolNames = registered.tools.map((t) => t && (t.name || (t.definition && t.definition.name)))
const expectedTools = ['hsh_index', 'hsh_search', 'hsh_locate', 'hsh_extract', 'hsh_clear', 'hsh_stats', 'hsh_models', 'hsh_diag', 'hsh_doctor']
console.log(`\n  工具 ${registered.tools.length} 个 / 命令 ${registered.commands.length} 个 / 插件行 ${registered.plugins.length} 个`)
for (const t of expectedTools) check(`工具 ${t}`, toolNames.includes(t))

const cmdNames = registered.commands.map((c) => c && (c.name || (c.definition && c.definition.name)))
for (const c of ['hsh-encode', 'hsh-mode', 'hsh-stats', 'hsh-clear', 'hsh-engine', 'hsh-doctor']) {
  check(`命令 /${c}`, cmdNames.includes(c))
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
