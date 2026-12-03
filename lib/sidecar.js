/**
 * Python 边车生命周期管理。
 *
 * 启动 `python/server.py --port 0`，读 stdout 的 `READY <port>` 拿端口。
 * 之后所有请求走 127.0.0.1:<port>，只在「编码」时往返（检索在 Node 内存里做）。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PY_DIR = join(HERE, '..', 'python')

function pythonExe() {
  return process.env.DSH_HSH64_PYTHON || process.env.PYTHON || 'python'
}

export class Sidecar {
  constructor({ model, python }) {
    this.model = model
    this.python = python || pythonExe()
    this.proc = null
    this.port = 0
    this.starting = null
    this.logs = []
  }

  _pushLog(s) {
    this.logs.push(s)
    if (this.logs.length > 200) this.logs.shift()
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
    if (!existsSync(script)) throw new Error(`找不到边车脚本: ${script}`)

    this.proc = spawn(this.python, [script, '--port', '0'], {
      cwd: PY_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
    })
    this.proc.stderr.setEncoding('utf-8')
    this.proc.stderr.on('data', (d) => this._pushLog(d))

    const port = await new Promise((resolve, reject) => {
      let buf = ''
      const timer = setTimeout(() => reject(new Error('边车启动超时（60s）\n' + this.logs.join(''))), 60_000)
      this.proc.stdout.setEncoding('utf-8')
      this.proc.stdout.on('data', (d) => {
        buf += d
        const m = buf.match(/READY (\d+)/)
        if (m) {
          clearTimeout(timer)
          resolve(Number(m[1]))
        }
      })
      this.proc.on('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`边车退出 code=${code}\n` + this.logs.join('')))
      })
    })
    this.port = port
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
        throw new Error(`边车 ${path} 失败: ${json.error || res.status}\n${(json.trace || '').slice(-800)}`)
      }
      return json
    } finally {
      clearTimeout(timer)
    }
  }

  async codecEnsure(codecPath, vocabPath) {
    return this.request('/codec_ensure', {
      path: codecPath, vocab: vocabPath, model: this.model,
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
