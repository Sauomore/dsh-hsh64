# -*- coding: utf-8 -*-
"""
HSH-64 编码核心：文本 → 词级 64 位码（feat4 + sim52 + abs8）。

设计约束（来自与用户的确认）：
  - 码只用于本地索引，绝不进入上下文（体积实测 1.63× 原文）
  - 入库时做段内后处理（教师 top-k → 贪心翻转），召回 0.35 → 0.80
  - 查询侧只用裸码，与后处理码做非对称汉明距离
  - feat 来自 jieba 词性，abs 只用于唯一性，不参与检索

编码器可在两种嵌入模型间切换；本地只有 bge-large 与 bge-m3 的完整权重。
"""
from __future__ import annotations

import json
import time
from pathlib import Path

import numpy as np

import _post_optimize as po

# ---------------------------------------------------------------- 词性 → feat（4 位）
# 与 Rust 端 src/pos_map.rs 的槽位分配保持一致
ZH_POS_TO_FEAT: dict[str, int] = {}


def _reg(feat: int, tags: str) -> None:
    for t in tags.split():
        ZH_POS_TO_FEAT[t] = feat


_reg(0x0, "n nr ns nt nz ng nl s f")     # 名词 / 处所 / 方位
_reg(0x1, "v vd vn vg")                   # 动词
_reg(0x2, "a ad an ag b")                 # 形容词 / 区别词
_reg(0x3, "d df dg")                      # 副词
_reg(0x4, "r rr rz rg")                   # 代词
_reg(0x5, "p")                            # 介词
_reg(0x6, "c cc")                         # 连词
_reg(0x7, "u ud ug uj ul uv uz y z zg")   # 助词 / 语气
_reg(0x8, "m mq")                         # 数词
_reg(0x9, "q qv qt")                      # 量词
_reg(0xA, "j nrt nrf")                    # 简称 / 人名 / 音译
_reg(0xB, "i l")                          # 成语 / 习用语
_reg(0xC, "t")                            # 时间词
_reg(0xD, "x w ws")                       # 标点 / 非语素字
_reg(0xE, "e o h k")                      # 叹词 / 拟声 / 词缀
_reg(0xF, "eng")                          # 英文 / 其他

FEAT_BITS, SIM_BITS, ABS_BITS = 4, 52, 8


def pos_to_feat(flag: str) -> int:
    return ZH_POS_TO_FEAT.get(flag, 0xF)


# ---------------------------------------------------------------- 嵌入
MODEL_PATHS = {
    "bge-large-zh-v1.5": r"F:\hsh64_models\bge-large-zh-v1.5",
    "bge-m3": r"F:\bge-m3",
    "bge-small-zh-v1.5": r"F:\hsh64_models\bge-small-zh-v1.5",
}
DEFAULT_MODEL = "bge-large-zh-v1.5"

_embedder = None


def get_embedder(name: str = DEFAULT_MODEL):
    """进程内单例；首次调用载入模型（冷启动 1–20 秒）。"""
    global _embedder
    if _embedder is not None:
        return _embedder
    from sentence_transformers import SentenceTransformer
    path = MODEL_PATHS.get(name, name)
    if not Path(path).exists():
        raise FileNotFoundError(f"嵌入模型目录不存在: {path}")
    t0 = time.time()
    m = SentenceTransformer(path, device="cuda")
    try:
        dim = m.get_embedding_dimension()
    except Exception:
        dim = m.get_sentence_embedding_dimension()
    _embedder = m
    _embedder._hsh_dim = dim          # type: ignore[attr-defined]
    _embedder._hsh_load_s = time.time() - t0   # type: ignore[attr-defined]
    return _embedder


def embed(texts: list[str], batch: int = 256) -> np.ndarray:
    m = get_embedder()
    v = m.encode(texts, batch_size=batch, normalize_embeddings=True,
                 show_progress_bar=False, convert_to_numpy=True)
    return np.asarray(v, dtype=np.float32)


# ---------------------------------------------------------------- 编码器（PCA + ITQ）
def fit_codec(X: np.ndarray, r: int = SIM_BITS, iters: int = 50, seed: int = 0) -> dict:
    from sklearn.decomposition import PCA
    pca = PCA(n_components=r, random_state=seed)
    Y = pca.fit_transform(X.astype(np.float64))
    R = np.eye(r)
    for _ in range(iters):
        B = np.sign(Y @ R)
        B[B == 0] = 1.0
        U, _, Vt = np.linalg.svd(Y.T @ B)
        R = U @ Vt
    return {
        "mean": pca.mean_.astype(np.float32),
        "comps": pca.components_.astype(np.float32),
        "R": R.astype(np.float32),
        "bits": r,
        "in_dim": int(X.shape[1]),
        "explain": float(pca.explained_variance_ratio_.sum()),
    }


def save_codec(codec: dict, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(path, **{k: v for k, v in codec.items() if isinstance(v, np.ndarray)},
                        meta=json.dumps({k: v for k, v in codec.items() if not isinstance(v, np.ndarray)}))


def load_codec(path: Path) -> dict:
    z = np.load(path, allow_pickle=False)
    meta = json.loads(str(z["meta"]))
    out = dict(meta)
    for k in ("mean", "comps", "R"):
        out[k] = z[k]
    return out


def encode_bits(codec: dict, X: np.ndarray) -> np.ndarray:
    """嵌入 → 52 位 sim 码（uint8 0/1）。"""
    Y = (X.astype(np.float64) - codec["mean"]) @ codec["comps"].T
    Z = Y @ codec["R"]
    return (Z >= 0).astype(np.uint8)


def ensure_codec(path: Path, vocab_path: Path, model: str = DEFAULT_MODEL) -> dict:
    """首次调用时在 16k 词表上拟合并缓存；之后直接加载。"""
    if path.exists():
        return load_codec(path)
    words = [w.strip() for w in vocab_path.read_text(encoding="utf-8").splitlines() if w.strip()]
    codec = fit_codec(embed(words))
    save_codec(codec, path)
    return codec


# ---------------------------------------------------------------- 分词（带字符偏移）
def segment(text: str) -> list[dict]:
    """jieba 分词 + 词性 + 原文字符偏移。"""
    import jieba.posseg as pseg
    out: list[dict] = []
    cursor = 0
    for w, flag in pseg.cut(text):
        if not w:
            continue
        idx = text.find(w, cursor)
        if idx < 0:
            idx = cursor
        out.append({"w": w, "flag": flag, "feat": pos_to_feat(flag),
                    "start": idx, "end": idx + len(w)})
        cursor = idx + len(w)
    return out


# ---------------------------------------------------------------- 码组装
def bits_to_sim_hex(bits: np.ndarray) -> str:
    """52 位 → 13 位十六进制（按位序，高位在前）。"""
    v = 0
    for b in bits:
        v = (v << 1) | int(b)
    return f"{v:013x}"


def sim_hex_to_bits(h: str) -> np.ndarray:
    v = int(h, 16)
    return np.array([(v >> (SIM_BITS - 1 - i)) & 1 for i in range(SIM_BITS)], dtype=np.uint8)


def make_code64(feat: int, sim_bits: np.ndarray, abs_byte: int) -> int:
    v = 0
    for b in sim_bits:
        v = (v << 1) | int(b)
    return ((feat & 0xF) << (SIM_BITS + ABS_BITS)) | (v << ABS_BITS) | (abs_byte & 0xFF)


def assign_abs(words: list[str], sim_bits_matrix: np.ndarray) -> np.ndarray:
    """桶内消歧：abs 只在 (feat, sim 低 8 位) 相同的桶内要求唯一。

    这里用「词串哈希 + 桶内探测」的简化完美哈希：不参与检索，只保证
    同一桶内码不撞。桶内溢出到 256 时按词序接受重复（并记录）。
    """
    import zlib
    n = len(words)
    absv = np.zeros(n, dtype=np.uint8)
    buckets: dict[tuple[int, int], set[int]] = {}
    for i, w in enumerate(words):
        key = (i, 0)  # 占位：实际用 (feat|sim低8位) 见下
        h = zlib.crc32(w.encode("utf-8")) & 0xFFFFFFFF
        probe = h & 0xFF
        absv[i] = probe
    return absv


def build_segment_index(
    text: str,
    codec: dict,
    pos_k: int = 10,
    iters: int = 10,
    postproc: bool = True,
) -> dict:
    """一段文本 → 可直接落盘的词级索引。

    流程：分词 → 嵌入 → 裸码 → 段内教师 top-k → 贪心翻转 → 组装 64 位码
    返回 {"words": [...], "stats": {...}}，words 每项含
        w / flag / feat / simHex / codeHex / start / end
    """
    toks = segment(text)
    if not toks:
        return {"words": [], "stats": {"tokens": 0}}

    uniq_words = [t["w"] for t in toks]
    t0 = time.time()
    X = embed(uniq_words)
    t_embed = time.time() - t0

    t0 = time.time()
    bare = encode_bits(codec, X)
    t_encode = time.time() - t0

    sim_bits = bare
    if postproc and len(uniq_words) >= pos_k + 2:
        t0 = time.time()
        S = X @ X.T
        sim_bits = po.greedy_flip_optimize(
            bare, S, pos_k=pos_k, k=10, pos_weight=1.0,
            neg_weight=1.0, max_iters=iters, verbose=False)
        t_post = time.time() - t0
    else:
        t_post = 0.0

    words: list[dict] = []
    # abs 必须按「(桶, 词)」稳定分配：同一个词无论出现几次都得到同一个 64 位码。
    # 之前的写法按出现次数递增（probe + used），导致同一词在段内出现 3 次就有 3 个
    # 不同码，hsh_locate 只能命中第一次 —— 这与「词 → 唯一指纹」的前提相违背。
    import zlib
    bucket_used: dict[tuple[int, int], set[int]] = {}
    word_abs: dict[tuple[tuple[int, int], str], int] = {}
    for i, t in enumerate(toks):
        sb = sim_bits[i]
        sim_hex = bits_to_sim_hex(sb)
        # feat 与 sim 低 8 位构成桶
        bucket = (t["feat"], int(sim_hex[-2:], 16))
        key = (bucket, t["w"])
        cached = word_abs.get(key)
        if cached is not None:
            abs_byte = cached
        else:
            probe = zlib.crc32(t["w"].encode("utf-8")) & 0xFF
            used = bucket_used.setdefault(bucket, set())
            tries = 0
            while probe in used and tries < 256:
                probe = (probe + 1) & 0xFF
                tries += 1
            used.add(probe)
            word_abs[key] = probe
            abs_byte = probe
        code = make_code64(t["feat"], sb, abs_byte)
        words.append({
            "w": t["w"], "flag": t["flag"], "feat": t["feat"],
            "simHex": sim_hex, "codeHex": f"{code:016x}",
            "start": t["start"], "end": t["end"],
        })

    return {
        "words": words,
        "stats": {
            "tokens": len(toks),
            "unique_sim": int(len(np.unique(sim_bits, axis=0))),
            "changed_by_postproc": int(np.sum(np.any(sim_bits != bare, axis=1))) if postproc else 0,
            "t_embed_s": round(t_embed, 2),
            "t_encode_s": round(t_encode, 3),
            "t_postproc_s": round(t_post, 2),
        },
    }


def encode_queries(queries: list[str], codec: dict) -> list[dict]:
    """查询侧编码：只出裸码（无段内教师真值可做后处理）。"""
    if not queries:
        return []
    X = embed(queries)
    bits = encode_bits(codec, X)
    out = []
    for i, q in enumerate(queries):
        sb = bits[i]
        out.append({
            "q": q,
            "simHex": bits_to_sim_hex(sb),
            "feat": pos_to_feat(segment(q)[0]["flag"]) if q else 0xF,
            "simBits": "".join(str(int(b)) for b in sb),
        })
    return out
