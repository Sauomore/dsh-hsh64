/**
 * Python 边车生命周期管理。
 *
 * 启动 `python/server.py --port 0`，读 stdout 的 `READY <port>` 拿端口。
 * 之后所有请求走 127.0.0.1:<port>，只在「编码」时往返（检索在 Node 内存里做）。
 *
 * 硬化要点（v0.1.5 事故后加）：
 *   1. 不再盲信 process.env.PYTHON —— 宿主的 PYTHON 可能指向不存在的 pythonw.exe
 *      （实测为 F:\pythonw.exe）。改为按候选列表探测，绝对路径必须存在，
 *      裸名字必须能真正跑通 `import sys`。
 *   2. **必须监听子进程的 'error' 事件**。spawn 失败（ENOENT）只会触发 'error'，
 *      不会触发 'exit'；无人监听时 Node 会抛 uncaught exception，
 *      结果是整个 DSH 宿主进程崩溃。这是 v0.1.4 崩溃的直接原因。
 *   3. 任何启动失败都向上抛成普通 Error，由工具层转成 isError 结果。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PY_DIR = join(HERE, '..', 'python')

/** 探测一个候选解释器是否真的可用。返回真实 sys.executable 或 null。 */
function probePython(name) {
  try {
    const r = spawnSync(name, ['-c', 'import sys;print(sys.executable)'], {
      encoding: 'utf8',
      timeout: 20_000,
      windowsHide: true,
    })
    if (r.status === 0 && r.stdout) {
      const line = r.stdout.trim().split(/\r?\n/).pop()
      if (line) return line
    }
  } catch { /* 候选不可用 */ }
  return null
}

function looksAbsolute(p) {
  return isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\')
}

export class Sidecar {
  constructor({ model, python }) {
    this.model = model
    this.configuredPython = python || ''
    this.exe = ''
    this.proc = null
    this.port = 0
    this.starting = null
    this.logs = []
    this.resolveError = null
  }

  _pushLog(s) {
    this.logs.push(s)
    if (this.logs.length > 300) this.logs.shift()
  }

  _tail(n = 40) {
    return this.logs.slice(-n).join('')
  }

  /** 解析可用的 Python 解释器；结果缓存。失败时抛可读错误。 */
  resolvePython() {
    if (this.exe) return this.exe
    if (this.resolveError) throw this.resolveError

    const cands = [
      this.configuredPython,
      process.env.DSH_HSH64_PYTHON,
      process.env.PYTHON,
      'python',
      'python3',
      'py',
    ].filter(Boolean)

    const tried = []
    for (const cand of cands) {
      if (tried.includes(cand)) continue
      tried.push(cand)
      // 绝对路径：先确认存在，再确认能跑（存在但坏掉的情况也要挡住）
      if (looksAbsolute(cand)) {
        if (!existsSync(cand)) continue
        const real = probePython(cand)
        if (real) {
          this.exe = cand
          return this.exe
        }
        continue
      }
      const real = probePython(cand)
      if (real) {
        this.exe = cand
        return this.exe
      }
    }

    this.resolveError = new Error(
      '找不到可用的 Python 解释器。已尝试：' + tried.join(' / ') +
      '。请在插件设置里填 pythonPath（例如 F:\\python311\\python.exe）。',
    )
    throw this.resolveError
  }

  async start() {
    if (this.starting) return this.starting
    this.starting = this._start()
    try {
      await this.starting
    } finally {
      this.starting = null
    }
    return this.port
  }

  async _start() {
    if (this.port) return

    const script = join(PY_DIR, 'server.py')
    if (!existsSync(script)) {
      throw new Error(`找不到边车脚本：${script}（插件包不完整？）`)
    }
    const exe = this.resolvePython()

    this.proc = spawn(exe, [script, '--port', '0', '--warm-embedder', '--model', this.model], {
      cwd: PY_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
    })

    this.proc.stderr?.setEncoding('utf-8')
    this.proc.stderr?.on('data', (d) => this._pushLog(d))
    this.proc.stdout?.setEncoding('utf-8')

    const port = await new Promise((resolve, reject) => {
      let settled = false
      let buf = ''

      const finish = (fn, v) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        fn(v)
      }

      const timer = setTimeout(() => {
        finish(reject, new Error(
          `Python 边车启动超时（90s，解释器 ${exe}）。输出：\n${this._tail()}`,
        ))
      }, 90_000)

      // ⚠️ 关键：spawn 失败只会触发 'error'，不会触发 'exit'。
      // 没有这个监听器时 Node 会抛 uncaught exception，直接崩掉宿主进程。
      this.proc.on('error', (e) => {
        finish(reject, new Error(
          `无法启动 Python 边车（解释器 ${exe}）：${e.message}。` +
          '请在插件设置里填 pythonPath 指向真实的 python.exe。',
        ))
      })

      this.proc.on('exit', (code, signal) => {
        finish(reject, new Error(
          `Python 边车提前退出（code=${code} signal=${signal}）。输出：\n${this._tail()}`,
        ))
      })

      this.proc.stdout?.on('data', (d) => {
        buf += d
        const m = buf.match(/READY (\d+)/)
        if (m) finish(resolve, Number(m[1]))
      })
    })

    this.port = port
    return port
  }

  async request(path, payload, timeoutMs = 300_000) {
    await this.start()
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload ?? {}),
        signal: ctrl.signal,
      })
      const json = await res.json()
      if (!res.ok || json.ok === false) {
        throw new Error(`边车 ${path} 失败：${json.error || res.status}\n${(json.trace || '').slice(-800)}`)
      }
      return json
    } finally {
      clearTimeout(timer)
    }
  }

  /** 列出本机可用嵌入模型（服务端自动发现）。 */
  async models() {
    return this.request('/models', {}, 60_000)
  }

  async codecEnsure(codecPath, vocabPath, model) {
    return this.request('/codec_ensure', {
      path: codecPath, vocab: vocabPath, model: model || this.model,
    })
  }

  async encodeSegment(text, opts = {}) {
    return this.request('/encode_segment', {
      text,
      pos_k: opts.posK ?? 10,
      iters: opts.iters ?? 10,
      postproc: opts.postproc !== false,
    })
  }

  /**
   * 精排打分（CrossEncoder）。模型由用户指定目录；未指定时服务端返回可读指导。
   * @param {string} model - 模型目录绝对路径，可为空
   * @param {string[]} queries - 查询变体
   * @param {Array<[string,string]>} passages - [id, 文本] 列表
   * @returns {Promise<{ok:boolean, order?:Array<[string,number]>, reason?:string, message?:string}>}
   */
  async rerank(model, queries, passages) {
    return this.request('/rerank', { model, queries, passages }, 600_000)
  }

  async encodeQueries(queries) {
    const r = await this.request('/encode_queries', { queries })
    return r.codes
  }

  async stop() {
    if (!this.proc) return
    try {
      await this.request('/shutdown', {}, 3000)
    } catch { /* 忽略 */ }
    const p = this.proc
    this.proc = null
    this.port = 0
    setTimeout(() => { try { p.kill() } catch { /* 已退出 */ } }, 1500)
  }
}
