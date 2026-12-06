# -*- coding: utf-8 -*-
"""评估 int8 量化是否值得：体积只是代价，检索质量才是判据。

四层指标，从软到硬：

  1. 嵌入余弦        fp32 与 int8 的句向量有多接近（>0.99 才算无损）
  2. 相似度排序相关  两两相似度矩阵的 Spearman 相关（>0.95 才算结构保住）
  3. 码位差异        同一个词在两种模型下的 52 位码差几位
  4. 检索召回        真实查询下 recall@k —— 唯一真正重要的指标

第 4 项才是结论。前三项只用来解释第 4 项为什么好或不好。
"""
import json
import os
import sys
import time

import numpy as np

sys.path.insert(0, r"F:\Cabinet-BNN\plugins\dsh-hsh64\python")

SRC_DIR = r"F:\hsh64_models\bge-small-zh-v1.5"
CODEC = os.path.expanduser("~/.dsh/hsh64/codec-d512.npz")

# 评估语料：一段自洽的中文文档
DOC = [
    "传统手工艺在当代面临传承断层的问题。师父带徒弟的方式效率很低，年轻人更愿意去城市工作。",
    "一些团队开始用短视频记录工序，把老师傅的手法拆解成可以反复观看的片段，让学习不再依赖见面。",
    "数据库设计里也有类似的问题：文档写得很细，但没人愿意读完，最后还是要靠口头传递。",
    "压缩算法处理的正是同一件事：信息密度越高，越需要一种能按需展开的方式。",
]

# 查询 → 期望命中的词（同义/相关，不要求字面相同）
QUERIES = [
    ("传承", ["传承", "师父", "徒弟", "手工艺"]),
    ("学习方式", ["学习", "徒弟", "手法", "观看"]),
    ("文档没人读", ["文档", "读完", "细"]),
    ("信息太多", ["密度", "压缩", "信息"]),
    ("视频记录", ["视频", "记录", "片段"]),
    ("数据库", ["数据库", "设计", "问题"]),
]

# 额外的句对：用于相似度矩阵排序相关性
SENTENCES = [
    "传统手工艺在当代面临传承断层的问题",
    "师父带徒弟的方式效率很低",
    "年轻人更愿意去城市工作",
    "一些团队用短视频记录工序",
    "老师傅的手法被拆解成片段",
    "学习不再依赖见面",
    "数据库设计里也有类似的问题",
    "文档写得很细但没人读完",
    "最后还是要靠口头传递",
    "压缩算法处理的正是同一件事",
    "信息密度越高越需要按需展开",
    "一种能按需展开的方式",
]


def load_model(path, tag):
    """用 onnxruntime 直接跑，避免依赖 sentence-transformers 的封装差异。"""
    import onnxruntime as ort
    from tokenizers import Tokenizer

    tok = Tokenizer.from_file(os.path.join(SRC_DIR, "tokenizer.json"))
    tok.enable_truncation(max_length=512)
    tok.enable_padding(pad_id=0, pad_token="[PAD]")

    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    sess = ort.InferenceSession(path, sess_options=so, providers=["CPUExecutionProvider"])
    names = {i.name for i in sess.get_inputs()}

    def encode(texts, batch=32):
        out = None
        for s in range(0, len(texts), batch):
            chunk = texts[s:s + batch]
            encs = tok.encode_batch(chunk)
            ids = np.array([e.ids for e in encs], dtype=np.int64)
            mask = np.array([e.attention_mask for e in encs], dtype=np.int64)
            feed = {"input_ids": ids, "attention_mask": mask}
            if "token_type_ids" in names:
                feed["token_type_ids"] = np.zeros_like(ids)
            v = sess.run(None, feed)[0]
            out = v if out is None else np.vstack([out, v])
        v = np.asarray(out, dtype=np.float64)
        n = np.linalg.norm(v, axis=1, keepdims=True)
        return v / np.maximum(n, 1e-12)

    return encode, os.path.getsize(path) / 1024 / 1024


def spearman(a, b):
    """两两相似度矩阵的排序相关性（只取上三角）。"""
    iu = np.triu_indices(len(a), k=1)
    x = a[iu]
    y = b[iu]
    rx = np.argsort(np.argsort(x))
    ry = np.argsort(np.argsort(y))
    return float(np.corrcoef(rx, ry)[0, 1])


def main():
    import hsh_codec as hc

    codec = hc.load_codec(CODEC)

    variants = [("fp32", os.path.join(SRC_DIR, "model.onnx"))]
    for name, fname in (
        ("int8-matmul", "model-int8-matmul.onnx"),
        ("int8-all", "model-int8-all.onnx"),
    ):
        path = os.path.join(SRC_DIR, fname)
        if os.path.exists(path):
            variants.append((name, path))

    print("=== 载入各变体 ===")
    loaded = []
    for name, path in variants:
        if not os.path.exists(path):
            print(f"  跳过 {name}（不存在）")
            continue
        t0 = time.time()
        enc, size = load_model(path, name)
        print(f"  {name:<12} {size:>7.1f} MB   载入 {time.time()-t0:.1f}s")
        loaded.append((name, enc, size))

    if len(loaded) < 2:
        print("\n  至少要两个变体才能对比")
        return 1

    base_name, base_enc, base_size = loaded[0]
    print(f"\n  基准：{base_name}（{base_size:.1f} MB）")

    # 先跑一次预热
    base_enc(["预热"])

    print("\n=== 1) 嵌入余弦 ===")
    emb_base = base_enc(SENTENCES)
    embs = {}
    for name, enc, size in loaded[1:]:
        e = enc(SENTENCES)
        embs[name] = e
        cos = np.sum(emb_base * e, axis=1)
        print(f"  {name:<12} 均值 {cos.mean():.6f}  最低 {cos.min():.6f}  "
              f"{'OK' if cos.min() > 0.99 else 'WARNING'}")

    print("\n=== 2) 相似度结构（Spearman 相关）===")
    S_base = emb_base @ emb_base.T
    for name, e in embs.items():
        S = e @ e.T
        r = spearman(S_base, S)
        print(f"  {name:<12} {r:.6f}  {'OK' if r > 0.95 else 'WARNING'}")

    print("\n=== 3) 52 位码差异 ===")
    X_base = emb_base.astype(np.float32)
    bits_base = hc.encode_bits(codec, X_base)
    for name, e in embs.items():
        bits = hc.encode_bits(codec, e.astype(np.float32))
        diff = (bits != bits_base).sum(axis=1)
        print(f"  {name:<12} 平均差 {diff.mean():.1f}/52 位  "
              f"最大 {diff.max()} 位  {'OK' if diff.mean() < 5 else 'WARNING'}")

    # ---------------------------------------------------------------- 检索
    print("\n=== 4) 检索召回（真正重要的指标）===")
    # 建索引：把文档里的词编码（含后处理），查询用裸码
    import hsh_codec as hc2
    words = []
    for line in DOC:
        toks = hc2.segment(line)
        words.extend([t["w"] for t in toks])
    # 去掉重复，保持顺序
    seen = set()
    uniq = []
    for w in words:
        if w not in seen:
            seen.add(w)
            uniq.append(w)

    print(f"  索引词表 {len(uniq)} 个词")

    results = {}
    for name, enc, _size in loaded:
        X = enc(uniq).astype(np.float32)
        bits = hc.encode_bits(codec, X)
        # 后处理（与真实流程一致）
        import _post_optimize as po
        S = X.astype(np.float64) @ X.astype(np.float64).T
        if len(uniq) >= 12:
            bits = po.greedy_flip_optimize(bits, S, pos_k=10, k=10,
                                           pos_weight=1.0, neg_weight=1.0,
                                           max_iters=10, verbose=False)
        code_by_word = {w: bits[i] for i, w in enumerate(uniq)}

        # 查询
        qtexts = [q for q, _ in QUERIES]
        qX = enc(qtexts).astype(np.float32)
        qbits = hc.encode_bits(codec, qX)

        recalls = []
        detail = []
        for qi, (q, expect) in enumerate(QUERIES):
            d = (code_by_word_arr(uniq, code_by_word, qbits[qi]))
            order = np.argsort(d)
            topk = [uniq[j] for j in order[:10]]
            hit = sum(1 for w in expect if w in topk)
            recalls.append(hit / len(expect))
            detail.append((q, hit, len(expect), topk[:5]))
        results[name] = (float(np.mean(recalls)), detail)
        print(f"  {name:<12} recall@10 = {np.mean(recalls):.3f}")

    print("\n  逐条（fp32 → 各变体）")
    base_detail = results[base_name][1]
    for qi, (q, hit, total, top5) in enumerate(base_detail):
        line = f"    {q:<10} fp32 {hit}/{total}  "
        for name in embs:
            d = results[name][1][qi]
            line += f"{name} {d[1]}/{d[2]}  "
        print(line)

    print("\n=== 结论 ===")
    for name in embs:
        r_base = results[base_name][0]
        r_var = results[name][0]
        delta = r_var - r_base
        verdict = "可用" if delta >= -0.05 else "不建议"
        print(f"  {name:<12} recall {r_var:.3f} vs 基准 {r_base:.3f} "
              f"（{delta:+.3f}）→ {verdict}")

    return 0


def code_by_word_arr(uniq, code_by_word, query_bits):
    """查询码与每个词的汉明距离。"""
    out = np.empty(len(uniq), dtype=np.int32)
    for i, w in enumerate(uniq):
        out[i] = int(np.sum(code_by_word[w] != query_bits))
    return out


if __name__ == "__main__":
    sys.exit(main())
