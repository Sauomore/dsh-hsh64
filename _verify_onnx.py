# -*- coding: utf-8 -*-
"""验证 ONNX 后端与 torch 后端输出是否等价，并测速。"""
import os
import sys
import time

sys.path.insert(0, r"F:\Cabinet-BNN\plugins\dsh-hsh64\python")
import numpy as np

MODEL_DIR = r"F:\hsh64_models\bge-small-zh-v1.5"
TEXTS = [
    "传统手工艺在当代面临传承断层的问题",
    "师父带徒弟的方式效率很低",
    "数据库设计要考虑到未来的扩展性",
    "今天的天气不错，适合出门散步",
    "压缩算法需要在高密度信息里保留可检索性",
    "Some English sentences should also work fine.",
    "短",
    "这是一段比较长的文本，用来测试分词器在超过模型最大长度时的截断行为。" * 12,
]

print("=== 1) 加载 ONNX 后端 ===")
from onnx_embedder import OnnxEmbedder
t0 = time.time()
onnx_m = OnnxEmbedder(MODEL_DIR)
print(f"  ✅ 载入耗时 {time.time()-t0:.2f}s  维度 {onnx_m.get_embedding_dimension()}")

print("\n=== 2) 加载 torch 后端（同一份权重）===")
from sentence_transformers import SentenceTransformer
t0 = time.time()
torch_m = SentenceTransformer(MODEL_DIR, device="cpu")
print(f"  ✅ 载入耗时 {time.time()-t0:.2f}s  维度 {torch_m.get_embedding_dimension()}")

print("\n=== 3) 逐条对比余弦相似度 ===")
v_onnx = onnx_m.encode(TEXTS, batch_size=8, normalize_embeddings=True)
v_torch = torch_m.encode(TEXTS, batch_size=8, normalize_embeddings=True,
                         show_progress_bar=False, convert_to_numpy=True)
print(f"  ONNX  shape {v_onnx.shape}    torch shape {v_torch.shape}")
cos = np.sum(v_onnx * v_torch, axis=1)
for i, c in enumerate(cos):
    label = TEXTS[i][:24].replace("\n", " ")
    print(f"    [{i}] cos={c:.6f}  {label}{'…' if len(TEXTS[i])>24 else ''}")
worst = float(np.min(cos))
print(f"\n  最低余弦 {worst:.6f}  {'✅ 等价' if worst > 0.999 else '⚠️ 有偏差' if worst > 0.99 else '❌ 不一致'}")

print("\n=== 4) 语义排序是否一致（同义句应该更近）===")
q = "如何把手艺传下去"
allt = TEXTS[:5] + [q]
vo = onnx_m.encode(allt, normalize_embeddings=True)
vt = torch_m.encode(allt, normalize_embeddings=True, show_progress_bar=False, convert_to_numpy=True)
ro = np.argsort(-(vo[:-1] @ vo[-1]))
rt = np.argsort(-(vt[:-1] @ vt[-1]))
print(f"  ONNX 排序: {ro.tolist()}")
print(f"  torch 排序: {rt.tolist()}")
print(f"  {'✅ 排序完全一致' if ro.tolist() == rt.tolist() else '⚠️ 排序不同'}")

print("\n=== 5) 速度对比（32 条短句 × 3 轮）===")
batch = (TEXTS * 4)[:32]
for name, m in (("ONNX", onnx_m), ("torch", torch_m)):
    m.encode(batch[:4], normalize_embeddings=True)  # 预热
    t0 = time.time()
    for _ in range(3):
        m.encode(batch, batch_size=32, normalize_embeddings=True,
                 **({"show_progress_bar": False} if name == "torch" else {}))
    dt = (time.time() - t0) / 3
    print(f"  {name:<6} {dt*1000:>7.0f} ms / 32 条   单条约 {dt/32*1000:.1f} ms")

print("\n=== 6) 空串 / 单条 / 中文标点 ===")
for case in ([""], ["。"], ["测试"], ["a", "", "b"]):
    try:
        v = onnx_m.encode(case, normalize_embeddings=True)
        print(f"  {str(case):<20} → shape {v.shape}  norm={np.linalg.norm(v,axis=1).round(3).tolist()}")
    except Exception as e:
        print(f"  {str(case):<20} → ❌ {e}")
