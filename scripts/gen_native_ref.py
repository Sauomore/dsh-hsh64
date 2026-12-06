# -*- coding: utf-8 -*-
"""生成 JS 端验证用的参考数据：同一批向量在 Python 下的中间量与最终码。

产物 scripts/native-ref.json：
    vectors   n×D 的嵌入（float，C 顺序）
    sim       n×n 的相似度矩阵
    w1        权重矩阵（第一轮）
    delta1    翻转增量（第一轮）
    bareHex   裸码
    postHex1  后处理 1 轮后的码
    postHex   后处理 10 轮后的码
"""
import io
import json
import os
import sys

sys.path.insert(0, r"F:\Cabinet-BNN\plugins\dsh-hsh64\python")
import numpy as np

import hsh_codec as hc
import _post_optimize as po

CODEC = os.path.expanduser("~/.dsh/hsh64/codec-d512.npz")
OUT = r"F:\Cabinet-BNN\plugins\dsh-hsh64\scripts\native-ref.json"

WORDS = [
    "传承", "手工艺", "师父", "徒弟", "视频", "工序", "片段", "学习",
    "数据库", "文档", "压缩", "算法", "信息", "密度", "检索", "索引",
    "上下文", "记忆", "向量", "模型", "训练", "推理", "部署", "接口",
    "今天", "天气", "散步", "城市", "年轻人", "效率",
]

PARAMS = dict(pos_k=10, k=10, pos_weight=1.0, neg_weight=1.0)

print(f"载入编码器 {CODEC}")
codec = hc.load_codec(CODEC)
print(f"  bits={codec['bits']} in_dim={codec['in_dim']}")

print(f"嵌入 {len(WORDS)} 个词…", end="", flush=True)
X = hc.embed(WORDS)
print(f" shape={X.shape}")

bare = hc.encode_bits(codec, X)
n = len(WORDS)
S64 = X.astype(np.float64) @ X.astype(np.float64).T

print("第一轮中间量…", end="", flush=True)
w1 = po.build_recall_weight_matrix(bare, S64, **PARAMS)
d1 = po.greedy_flip_deltas(bare, w1)
print(" 完成")

post1 = po.greedy_flip_optimize(bare, S64, max_iters=1, verbose=False, **PARAMS)
post = po.greedy_flip_optimize(bare, S64, max_iters=10, verbose=False, **PARAMS)

ref = {
    "count": n,
    "words": WORDS,
    "params": {"posK": 10, "k": 10, "posWeight": 1.0, "negWeight": 1.0, "iters": 10},
    "vectors": np.asarray(X, dtype=np.float64).reshape(-1).tolist(),
    "sim": np.asarray(S64, dtype=np.float64).reshape(-1).tolist(),
    "w1": np.asarray(w1, dtype=np.float64).reshape(-1).tolist(),
    "delta1": np.asarray(d1, dtype=np.float64).reshape(-1).tolist(),
    "bareHex": [hc.bits_to_sim_hex(bare[i]) for i in range(n)],
    "postHex1": [hc.bits_to_sim_hex(post1[i]) for i in range(n)],
    "postHex": [hc.bits_to_sim_hex(post[i]) for i in range(n)],
}

io.open(OUT, "w", encoding="utf-8").write(json.dumps(ref, ensure_ascii=False))
print(f"\n已写入 {OUT}（{os.path.getsize(OUT) / 1024:.0f} KB）")
print(f"  keys: {list(ref.keys())}")
for i in range(3):
    print(f"  {WORDS[i]:<8} bare={ref['bareHex'][i]}  p1={ref['postHex1'][i]}  post={ref['postHex'][i]}")
print(f"  1 轮后翻转行数: {int(np.sum(np.any(post1 != bare, axis=1)))}")
print(f"  10 轮后翻转行数: {int(np.sum(np.any(post != bare, axis=1)))}")
