# -*- coding: utf-8 -*-
"""
dsh-hsh64 编码边车（sidecar）

Node 插件用子进程启动本服务，读 stdout 的 `READY <port>` 拿到端口后即可调用。

接口
----
GET  /health
POST /codec_ensure   {path, vocab, model}   → 确保编码器存在（首次在 16k 词表上拟合）
POST /encode_segment {text, pos_k, iters, postproc}
                                            → {words:[{w,flag,feat,simHex,codeHex,start,end}], stats}
POST /encode_queries {queries:[str]}        → [{q, simHex, feat, simBits}]
POST /shutdown

设计要点
--------
* 码只离开本进程去写盘，绝不进入模型上下文（体积 1.63× 原文）。
* 编码器进程内单例，冷启动一次。
* 检索（汉明距离扫描）不在这里做 —— 由 Node 侧读索引后直接在内存里算，
  查一次不需要 Python 往返（只有查询词编码需要）。
"""
from __future__ import annotations

import argparse
import json
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import hsh_codec  # noqa: E402

STATE: dict = {"codec": None, "codec_path": None, "model": hsh_codec.DEFAULT_MODEL}
LOCK = threading.Lock()


def log(msg: str) -> None:
    print(f"[hsh64-sidecar] {msg}", file=sys.stderr, flush=True)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:  # 静音默认访问日志
        pass

    # ---------------- 工具
    def _send(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            return {}
        return json.loads(self.rfile.read(n).decode("utf-8"))

    def do_GET(self) -> None:
        if self.path == "/health":
            c = STATE["codec"]
            self._send(200, {
                "ok": True,
                "model": STATE["model"],
                "codec_ready": c is not None,
                "bits": c.get("bits") if c else None,
                "in_dim": c.get("in_dim") if c else None,
                "explain": c.get("explain") if c else None,
                "codec_path": str(STATE["codec_path"]) if STATE["codec_path"] else None,
            })
        else:
            self._send(404, {"ok": False, "error": "not found"})

    def do_POST(self) -> None:
        try:
            body = self._read()
            if self.path == "/codec_ensure":
                self._codec_ensure(body)
            elif self.path == "/encode_segment":
                self._encode_segment(body)
            elif self.path == "/encode_queries":
                self._encode_queries(body)
            elif self.path == "/shutdown":
                self._send(200, {"ok": True})
                threading.Thread(target=self.server.shutdown, daemon=True).start()
            else:
                self._send(404, {"ok": False, "error": "not found"})
        except Exception as e:
            log(f"ERROR {self.path}: {e}\n{traceback.format_exc()}")
            self._send(500, {"ok": False, "error": str(e), "trace": traceback.format_exc()[-1200:]})

    # ---------------- 端点
    def _codec_ensure(self, body: dict) -> None:
        path = Path(body["path"])
        vocab = Path(body["vocab"])
        model = body.get("model") or hsh_codec.DEFAULT_MODEL
        with LOCK:
            if STATE["codec"] is not None:
                c = STATE["codec"]
            else:
                t0 = time.time()
                c = hsh_codec.ensure_codec(path, vocab, model)
                STATE["codec"] = c
                STATE["codec_path"] = path
                STATE["model"] = model
                log(f"codec ready in {time.time()-t0:.1f}s (bits={c['bits']} in_dim={c['in_dim']})")
        self._send(200, {"ok": True, "bits": c["bits"], "in_dim": c["in_dim"],
                         "explain": c["explain"], "path": str(path)})

    def _require_codec(self) -> dict:
        if STATE["codec"] is None:
            raise RuntimeError("编码器尚未就绪，请先调用 /codec_ensure")
        return STATE["codec"]

    def _encode_segment(self, body: dict) -> None:
        codec = self._require_codec()
        text = body["text"]
        pos_k = int(body.get("pos_k", 10))
        iters = int(body.get("iters", 10))
        pp = bool(body.get("postproc", True))
        t0 = time.time()
        res = hsh_codec.build_segment_index(text, codec, pos_k=pos_k, iters=iters, postproc=pp)
        res["stats"]["total_s"] = round(time.time() - t0, 2)
        self._send(200, {"ok": True, **res})

    def _encode_queries(self, body: dict) -> None:
        codec = self._require_codec()
        out = hsh_codec.encode_queries(list(body.get("queries") or []), codec)
        self._send(200, {"ok": True, "codes": out})


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=0, help="0 = 由系统分配")
    ap.add_argument("--codec", type=Path, default=None, help="启动时预载编码器")
    ap.add_argument("--vocab", type=Path, default=None)
    ap.add_argument("--model", default=hsh_codec.DEFAULT_MODEL)
    ap.add_argument("--warm-embedder", action="store_true", help="启动时就载入嵌入模型")
    args = ap.parse_args()

    if args.codec and args.vocab and args.codec.exists():
        t0 = time.time()
        STATE["codec"] = hsh_codec.load_codec(args.codec)
        STATE["codec_path"] = args.codec
        STATE["model"] = args.model
        log(f"codec preloaded in {time.time()-t0:.1f}s from {args.codec}")

    # 注意：不要在这里同步预热嵌入模型 —— 那会把 READY 握手推迟 11 秒以上。
    # 预热放到 READY 之后的后台线程里（见下）。

    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    port = srv.server_address[1]
    # Node 侧靠这一行拿端口
    print(f"READY {port}", flush=True)
    log(f"listening on 127.0.0.1:{port}")

    # READY 之后再预热：不拖慢握手，但让第一次工具调用不必等模型载入。
    # 实测 bge-large 首次载入约 11s，冷驱动环境下可达 50s。
    if args.warm_embedder:
        def _warm() -> None:
            try:
                t0 = time.time()
                hsh_codec.get_embedder(args.model)
                log(f"embedder warm in {time.time() - t0:.1f}s")
                # 再跑一次前向，触发 CUDA kernel 预热
                t1 = time.time()
                hsh_codec.embed(["预热"])
                log(f"forward warm in {time.time() - t1:.1f}s")
            except Exception as e:  # 预热失败不影响服务可用性
                log(f"warm-up failed: {e}")

        threading.Thread(target=_warm, daemon=True).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
