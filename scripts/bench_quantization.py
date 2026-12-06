# -*- coding: utf-8 -*-
"""对比 fp32 / int8 的推理速度（同一台 CPU、同一批文本）。"""
import os
import time

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

SRC = r"F:\hsh64_models\bge-small-zh-v1.5"
TEXTS = [
    "传统手工艺在当代面临传承断层的问题",
    "师父带徒弟的方式效率很低",
    "数据库设计里也有类似的问题",
    "压缩算法处理信息密度",
]
# 真实场景是「一个段落里的所有词」，所以再用一批短词测
WORDS = ["传承", "手工艺", "师父", "徒弟", "视频", "工序", "片段", "学习",
         "数据库", "文档", "压缩", "算法", "信息", "密度", "检索", "索引"] * 4

tok = Tokenizer.from_file(os.path.join(SRC, "tokenizer.json"))
tok.enable_truncation(max_length=512)
tok.enable_padding(pad_id=0, pad_token="[PAD]")

VARIANTS = [
    ("fp32", "model.onnx"),
    ("int8-matmul", "model-int8-matmul.onnx"),
    ("int8-all", "model-int8-all.onnx"),
]


def bench(path, texts, rounds=5, batch=32):
    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    sess = ort.InferenceSession(path, sess_options=so, providers=["CPUExecutionProvider"])
    names = {i.name for i in sess.get_inputs()}

    def run():
        out = []
        for s in range(0, len(texts), batch):
            chunk = texts[s:s + batch]
            encs = tok.encode_batch(chunk)
            ids = np.array([e.ids for e in encs], dtype=np.int64)
            mask = np.array([e.attention_mask for e in encs], dtype=np.int64)
            feed = {"input_ids": ids, "attention_mask": mask}
            if "token_type_ids" in names:
                feed["token_type_ids"] = np.zeros_like(ids)
            out.append(sess.run(None, feed)[0])
        return out

    run()  # 预热
    t0 = time.time()
    for _ in range(rounds):
        run()
    dt = (time.time() - t0) / rounds
    return dt, os.path.getsize(path) / 1024 / 1024


print(f"  {'变体':<14} {'体积':>9} {'句子/秒':>10} {'短词/秒':>10}")
print("  " + "-" * 46)
rows = []
for name, fname in VARIANTS:
    p = os.path.join(SRC, fname)
    if not os.path.exists(p):
        continue
    dt_s, size = bench(p, TEXTS)
    dt_w, _ = bench(p, WORDS)
    sps = len(TEXTS) / dt_s
    wps = len(WORDS) / dt_w
    rows.append((name, size, sps, wps))
    print(f"  {name:<14} {size:>7.1f} MB {sps:>10.0f} {wps:>10.0f}")

if rows:
    base = rows[0]
    print("\n  相对 fp32：")
    for name, size, sps, wps in rows[1:]:
        print(f"  {name:<14} 体积 {size/base[1]:.2f}×  "
              f"句子速度 {sps/base[2]:.2f}×  短词速度 {wps/base[3]:.2f}×")
