# -*- coding: utf-8 -*-
"""边车端到端测试：拉起进程 → 拟合编码器 → 编码段 → 查询编码 → 校验。"""
from __future__ import annotations

import json
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

HERE = Path(__file__).resolve().parent
VOCAB = Path(r"F:\HSH_64_dev\data\natural_vocab_16000.txt")
CODEC = Path(r"F:\Cabinet-BNN\.hsh\codec.npz")

TEXT = """习近平总书记指出：“我一直关注北京的老字号，现在一些老字号传承发展也面临挑战，怎么激发活力？这并不是简单地改头换面，要保留住真正的内涵，同时提升各方面的服务。”"""


def call(port: int, path: str, payload: dict | None = None, timeout: float = 300):
    url = f"http://127.0.0.1:{port}{path}"
    if payload is None:
        req = urllib.request.Request(url, method="GET")
    else:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(url, data=data, method="POST",
                                     headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def main() -> int:
    print("=" * 84)
    print("  边车端到端测试")
    print("=" * 84)

    t0 = time.time()
    proc = subprocess.Popen(
        [sys.executable, str(HERE / "server.py"), "--port", "0"],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        encoding="utf-8", bufsize=1,
    )
    # 读 READY 行
    port = None
    deadline = time.time() + 60
    while time.time() < deadline:
        line = proc.stdout.readline()
        if not line:
            break
        line = line.strip()
        if line.startswith("READY "):
            port = int(line.split()[1])
            break
    if port is None:
        print("  ❌ 边车没起来")
        err = proc.stderr.read()
        print(err[-2000:])
        return 1
    print(f"  [1] 进程启动 {time.time()-t0:.1f}s  端口 {port}")

    print(f"  [2] 健康检查 {call(port, '/health')}")

    t1 = time.time()
    r = call(port, "/codec_ensure", {"path": str(CODEC), "vocab": str(VOCAB)})
    print(f"  [3] 编码器就绪 {time.time()-t1:.1f}s  bits={r['bits']} in_dim={r['in_dim']} "
          f"解释方差={r['explain']:.3f}")

    t1 = time.time()
    seg = call(port, "/encode_segment", {"text": TEXT, "pos_k": 10, "iters": 10})
    st = seg["stats"]
    print(f"  [4] 段编码 {time.time()-t1:.1f}s  {st}")
    print(f"      前 8 个词：")
    for w in seg["words"][:8]:
        print(f"        {w['w']:<6} feat={w['feat']:2d} sim={w['simHex']} code={w['codeHex']} "
              f"[{w['start']}:{w['end']}]")

    t1 = time.time()
    q = call(port, "/encode_queries", {"queries": ["继承", "老字号"]})
    print(f"  [5] 查询编码 {time.time()-t1:.1f}s")
    for c in q["codes"]:
        print(f"        {c['q']:<6} feat={c['feat']:2d} sim={c['simHex']}")

    # ---------- 在本地做一次检索，验证链路
    print(f"  [6] 检索验证（Node 侧会做的汉明扫描）")
    words = seg["words"]
    import numpy as np

    def hex2bits(h):
        v = int(h, 16)
        return np.array([(v >> (51 - i)) & 1 for i in range(52)], dtype=np.uint8)

    idx = np.stack([hex2bits(w["simHex"]) for w in words])
    for c in q["codes"]:
        qb = hex2bits(c["simHex"])
        d = np.sum(idx != qb, axis=1)
        order = np.argsort(d, kind="stable")[:6]
        hits = [f"{words[i]['w']}({d[i]})" for i in order]
        print(f"        查询「{c['q']}」top-6: {' '.join(hits)}")

    # ---------- 精确扫描
    print(f"  [7] 精确扫描：拿「传承」的 codeHex 全段匹配")
    target = next((w for w in words if w["w"] == "传承"), None)
    if target:
        hits = [w for w in words if w["codeHex"] == target["codeHex"]]
        print(f"        code={target['codeHex']}  命中 {len(hits)} 处  偏移 {[h['start'] for h in hits]}")

    # ---------- 按句号截取
    if target:
        pos = target["start"]
        tail = TEXT[pos:]
        i = tail.find("。")
        sent = tail[: i + 1] if i >= 0 else tail[:100]
        print(f"  [8] 按「。」截取：{sent}")

    call(port, "/shutdown", {})
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()
    print(f"\n  总耗时 {time.time()-t0:.1f}s  ✅")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
