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
POST /rerank         {model, queries, passages:[[id, text]]} → {ok, order:[[id, score]], reason?}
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
import os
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
            payload = {
                "ok": True,
                "model": STATE["model"],
                "codec_ready": c is not None,
                "bits": c.get("bits") if c else None,
                "in_dim": c.get("in_dim") if c else None,
                "explain": c.get("explain") if c else None,
                "codec_path": str(STATE["codec_path"]) if STATE["codec_path"] else None,
            }
            # 嵌入后端信息：让 /hsh-doctor 能说清当前走 ONNX 还是 torch
            try:
                import hsh_codec
                payload["embedder"] = hsh_codec.embedder_info()
            except Exception as e:
                payload["embedder"] = {"error": str(e)[:200]}
            self._send(200, payload)
        else:
            self._send(404, {"ok": False, "error": "not found"})

    def do_POST(self) -> None:
        try:
            body = self._read()
            if self.path == "/models":
                self._models()
            elif self.path == "/codec_ensure":
                self._codec_ensure(body)
            elif self.path == "/encode_segment":
                self._encode_segment(body)
            elif self.path == "/rerank":
                self._rerank(body)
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
    def _models(self) -> None:
        """列出本机自动发现的嵌入模型，供设置页与 hsh_models 工具使用。"""
        try:
            found = hsh_codec.discover_models()
            current = None
            try:
                current = str(hsh_codec.resolve_model(None))
            except Exception:
                current = None
            self._send(200, {"ok": True, "models": found, "current": current,
                             "scan_note": "扫描：DSH_HSH64_MODEL_DIRS、F:\\hsh64_models、"
                                          "~/.dsh/hsh64/models、~/.cache/huggingface/hub"})
        except Exception as e:
            self._send(200, {"ok": False, "error": str(e)})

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
                try:
                    c = dict(c)
                    c["model_path"] = str(hsh_codec.resolve_model(model))
                except Exception:
                    pass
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
        # 把「这一段是谁编的」写进段统计：段索引要和编码器一起搬家，
        # 否则换后端后旧段会被拿去和新查询比码距，结果全是噪声。
        try:
            be = (hsh_codec.embedder_info().get("backend") or "").lower()
            res["stats"]["engine"] = "semantic" if be in ("onnx", "torch") else "lexical"
            res["stats"]["embedder"] = be
        except Exception:
            pass
        self._send(200, {"ok": True, **res})

    # ---- 精排：CrossEncoder 打分 ----
    _rerank_cache: dict = {}

    def _rerank(self, body: dict) -> None:
        """对候选段落做精排打分。

        请求：{model: str, queries: [str], passages: [[id, text], ...], max_length?: int}
        响应：{ok: true, order: [[id, score], ...]}
              {ok: false, reason: "no-model" | "load-failed", message: 中文指导}
        """
        model_path = str(body.get("model") or "").strip()
        queries = [str(q) for q in (body.get("queries") or []) if str(q).strip()]
        raw_passages = body.get("passages") or []
        passages = [(str(p[0]), str(p[1])) for p in raw_passages if len(p) >= 2 and str(p[1]).strip()]

        if not model_path:
            self._send(200, {
                "ok": False, "reason": "no-model",
                "message": "未配置精排模型。请把 bge-reranker 之类的 CrossEncoder 模型目录填到「精排模型目录」里"
                           "（目录内应含 config.json 与权重文件），例如 F:\\hsh64_models\\bge-reranker-v2-m3。",
            })
            return
        if not queries or not passages:
            self._send(200, {"ok": True, "order": [[pid, 0.0] for pid, _ in passages]})
            return

        key = os.path.abspath(model_path)
        entry = self._rerank_cache.get(key)
        if entry is not None and entry.get("error"):
            self._send(200, {"ok": False, "reason": "load-failed", "message": entry["error"]})
            return
        if entry is None:
            if not os.path.isdir(key):
                msg = (f"精排模型目录不存在：{key}。请检查「精排模型目录」设置，"
                       f"或留空以仅按指纹排序。")
                self._rerank_cache[key] = {"error": msg}
                self._send(200, {"ok": False, "reason": "no-model", "message": msg})
                return
            try:
                from sentence_transformers import CrossEncoder  # 延迟导入，未启用精排时不占内存

                t0 = time.time()
                entry = {"model": CrossEncoder(key)}
                self._rerank_cache[key] = entry
                log(f"rerank model loaded in {time.time() - t0:.1f}s from {key}")
            except Exception as e:  # 权重缺失、依赖不全等
                msg = (f"精排模型加载失败（{key}）：{e}. "
                       f"建议确认目录内是完整 CrossEncoder 权重，或先关闭精排。")
                self._rerank_cache[key] = {"error": msg}
                self._send(200, {"ok": False, "reason": "load-failed", "message": msg})
                return

        try:
            model = entry["model"]
            pairs = [(q, text) for pid, text in passages for q in queries]
            scores = model.predict(pairs, batch_size=16, show_progress_bar=False)
            best: dict = {}
            i = 0
            for pid, _text in passages:
                top = None
                for _q in queries:
                    v = float(scores[i])
                    top = v if top is None or v > top else top
                    i += 1
                prev = best.get(pid)
                best[pid] = top if prev is None or (top or 0) > prev else prev
            order = sorted(best.items(), key=lambda kv: kv[1], reverse=True)
            self._send(200, {"ok": True, "order": [[pid, sc] for pid, sc in order]})
        except Exception as e:
            self._send(200, {"ok": False, "reason": "load-failed", "message": f"精排推理失败：{e}"})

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
