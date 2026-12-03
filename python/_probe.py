# -*- coding: utf-8 -*-
"""
HSH-64 插件编码器可行性验证

目标：验证「任意文本 → 词级 64 位码 → 语义检索 → 召回近义词」这条链路。
用用户给的新闻段落做真实测试：查询词「继承」，期望召回「传承」。

不依赖 DSH，纯 Python 跑通，作为边车（sidecar）内核的原型。
"""
from __future__ import annotations

import sys
import time
from pathlib import Path

import numpy as np

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

HSH = Path(r"F:\HSH_64_dev")
BNN = Path(r"F:\Cabinet-BNN")
sys.path.insert(0, str(BNN))
sys.path.insert(0, str(HSH))

import jieba.posseg as pseg  # noqa: E402

# ---------------------------------------------------------------- 词性 → feat
ZH_POS_TO_FEAT = {}


def _reg(feat: int, tags: str):
    for t in tags.split():
        ZH_POS_TO_FEAT[t] = feat


_reg(0x0, "n nr ns nt nz ng nl s f")          # 名词/处所/方位
_reg(0x1, "v vd vn vg")                        # 动词
_reg(0x2, "a ad an ag b")                      # 形容词/区别词
_reg(0x3, "d df dg")                           # 副词
_reg(0x4, "r rr rz rg")                        # 代词
_reg(0x5, "p")                                 # 介词
_reg(0x6, "c cc")                              # 连词
_reg(0x7, "u ud ug uj ul uv uz y z zg")         # 助词/语气
_reg(0x8, "m mq")                              # 数词
_reg(0x9, "q qv qt")                           # 量词
_reg(0xA, "j nrt nrf")                         # 简称/人名/音译
_reg(0xB, "i l")                               # 成语/习用语
_reg(0xC, "t")                                 # 时间词
_reg(0xD, "x w ws")                            # 标点/非语素字
_reg(0xE, "e o h k")                           # 叹词/拟声/前缀/后缀
_reg(0xF, "eng")                               # 英文/其他


def pos_to_feat(flag: str) -> int:
    return ZH_POS_TO_FEAT.get(flag, 0xF)


# ---------------------------------------------------------------- 嵌入
MODEL_PATHS = {
    "bge-large-zh-v1.5": r"F:\hsh64_models\bge-large-zh-v1.5",
    "bge-m3": r"F:\bge-m3",
}


def load_embedder(name: str = "bge-large-zh-v1.5"):
    from sentence_transformers import SentenceTransformer
    path = MODEL_PATHS.get(name, name)
    t0 = time.time()
    m = SentenceTransformer(path, device="cuda")
    dim = (m.get_sentence_embedding_dimension()
           if hasattr(m, "get_sentence_embedding_dimension") else m.get_embedding_dimension())
    print(f"  嵌入模型 {name} 载入 {time.time()-t0:.1f}s  维度 {dim}")
    return m


def embed(model, texts: list[str], batch: int = 256) -> np.ndarray:
    v = model.encode(texts, batch_size=batch, normalize_embeddings=True,
                     show_progress_bar=False, convert_to_numpy=True)
    return v.astype(np.float32)


# ---------------------------------------------------------------- 编码器（PCA + ITQ）
def fit_codec(X: np.ndarray, r: int = 52, iters: int = 50, seed: int = 0):
    """在嵌入上拟合 PCA(r) + ITQ 旋转。返回可复用的编码器参数。"""
    from sklearn.decomposition import PCA
    pca = PCA(n_components=r, random_state=seed)
    Y = pca.fit_transform(X.astype(np.float64))
    # ITQ：交替优化 B = sign(Y R) 与 R = UVᵀ
    R = np.eye(r)
    rng = np.random.default_rng(seed)
    for _ in range(iters):
        B = np.sign(Y @ R)
        B[B == 0] = 1.0
        U, _, Vt = np.linalg.svd(Y.T @ B)
        R = U @ Vt
    err0 = np.mean((Y - np.sign(Y) * np.abs(Y).mean(0)) ** 2)
    err1 = np.mean((Y @ R - np.sign(Y @ R) * np.abs(Y @ R).mean(0)) ** 2)
    return dict(mean=pca.mean_.astype(np.float32),
                comps=pca.components_.astype(np.float32),
                R=R.astype(np.float32),
                explain=float(pca.explained_variance_ratio_.sum()),
                quant_err_raw=float(err0), quant_err_itq=float(err1))


def encode(codec, X: np.ndarray) -> np.ndarray:
    Y = (X.astype(np.float64) - codec["mean"]) @ codec["comps"].T
    Z = Y @ codec["R"]
    return (Z >= 0).astype(np.uint8)


def hamming(A: np.ndarray, B: np.ndarray) -> np.ndarray:
    """A: (n,r) uint8, B: (m,r) uint8 → (n,m) 汉明距离（用矩阵乘加速）。"""
    Af = A.astype(np.float32)
    Bf = B.astype(np.float32)
    ones_a = Af.sum(1, keepdims=True)
    ones_b = Bf.sum(1, keepdims=True).T
    inter = Af @ Bf.T
    # dist = ones_a + ones_b - 2*inter  （0/1 向量的汉明距离）
    return (ones_a + ones_b - 2 * inter)


# ---------------------------------------------------------------- 分词（带字符偏移）
def segment(text: str):
    """返回 [(word, feat, char_start, char_end)]，偏移以原文字符计。"""
    out = []
    pos = 0
    for w, flag in pseg.cut(text):
        if not w:
            continue
        idx = text.find(w, pos)
        if idx < 0:
            idx = pos
        start, end = idx, idx + len(w)
        out.append((w, pos_to_feat(flag), start, end, flag))
        pos = end
    return out


# ---------------------------------------------------------------- 后处理（复用仓库实现）
def postprocess(bits: np.ndarray, teacher: np.ndarray, pos_k: int = 10, iters: int = 10):
    from cabinet_bnn.hsh.post_optimize import greedy_flip_optimize
    sim = teacher @ teacher.T
    pos = np.argsort(-sim, axis=1, kind="stable")[:, 1:pos_k + 1]
    opt = greedy_flip_optimize(bits, sim, pos_k=pos_k, k=10, pos_weight=1.0,
                               neg_weight=1.0, max_iters=iters, verbose=False)
    return opt


def recall_against_teacher(query_vec, idx_vecs, index_bits, k=10, pos_k=10):
    """查询词向量 → 用裸码与索引码比汉明 → top-k，与教师余弦 top-k 比对。"""
    return None


# ---------------------------------------------------------------- 主流程
TEXT = """2026年2月10日，习近平总书记来到隆福寺街区，走进沿街的北京老字号稻香村糕点店，观看糕点现场制作，希望店主把这一北京老字号传承发展好。

习近平总书记指出：“我一直关注北京的老字号，现在一些老字号传承发展也面临挑战，怎么激发活力？这并不是简单地改头换面，要保留住真正的内涵，同时提升各方面的服务。”

当时正值小年，在隆福寺商业街，浓浓的年味扑面而来。步行街两侧，老字号商品、非遗产品、京味美食等年货摊位一溜排开。糖画，棉花糖，糖葫芦，糖炒栗子，手工布艺，银饰，剪纸，金漆镶嵌……习近平总书记饶有兴致地在一个个摊位前驻足察看，向大家讲起年少时多次到隆福寺的情景，还购买了几份特色食品和文创产品。

“隆福寺烟火气很浓。”习近平总书记说，“这里的历史文化积淀是很深的，我们一定要传承弘扬好。特别是北京，作为千年古都，要把传统和现代有机融合在一起。”

“让民族特色在利用中更加鲜亮”

贵州省黔东南州黎平县肇兴侗寨，有“侗乡第一寨”之誉。2025年3月17日下午，习近平总书记来到这里考察。

歌声乐曲声，从寨门口传来。身着民族盛装的侗族乡亲们，吹起芦笙，弹起牛腿琴，唱着热情的侗族大歌，欢迎习近平总书记的到来。总书记不时询问侗族大歌艺术起源、曲调特点、演唱形式等情况。"""

R = 52
SEED = 0


def main() -> int:
    print("=" * 90)
    print("  HSH-64 插件编码器可行性验证")
    print("=" * 90)

    model = load_embedder("bge-large-zh-v1.5")

    # ---------- 1. 拟合编码器（在 16k 自然词表上）
    vocab_path = HSH / "data" / "natural_vocab_16000.txt"
    vocab = [w.strip() for w in vocab_path.read_text(encoding="utf-8").splitlines() if w.strip()]
    print(f"\n  [1] 拟合编码器：词表 {len(vocab):,} 词，目标 {R} 位")
    t0 = time.time()
    VX = embed(model, vocab)
    codec = fit_codec(VX, r=R, seed=SEED)
    print(f"      PCA 解释方差 {codec['explain']:.3f}   ITQ 量化误差 "
          f"{codec['quant_err_raw']:.4f} → {codec['quant_err_itq']:.4f}"
          f"   耗时 {time.time()-t0:.1f}s")

    # ---------- 2. 分词
    toks = segment(TEXT)
    words = [t[0] for t in toks]
    print(f"\n  [2] 分段：{len(TEXT)} 字符 → {len(toks)} 个词（jieba）")
    print("      前 20 个：", " / ".join(f"{w}({flag})" for w, _, _, _, flag in toks[:20]))

    # ---------- 3. 嵌入 + 编码
    print(f"\n  [3] 嵌入 {len(words)} 个词")
    WX = embed(model, words)
    bare = encode(codec, WX)
    print(f"      裸码唯一数 {len(np.unique(bare, axis=0))}/{len(words)}")

    # ---------- 4. 后处理
    print(f"\n  [4] 段内后处理（教师 top-10 → 贪心翻转）")
    t0 = time.time()
    post = postprocess(bare, WX, pos_k=10, iters=10)
    flip = np.mean((post != bare).any(1))
    print(f"      改了码的词占比 {flip:.1%}   耗时 {time.time()-t0:.1f}s")

    # ---------- 5. 检索测试
    print(f"\n  [5] 检索测试")
    queries = ["继承", "老字号", "非物质文化遗产", "传统技艺"]
    qv = embed(model, queries)

    for qi, q in enumerate(queries):
        q_bare = encode(codec, qv[qi:qi + 1])          # 查询侧：裸码
        # (a) 索引为裸码
        d_bare = hamming(q_bare, bare)[0]
        # (b) 索引为后处理码
        d_post = hamming(q_bare, post)[0]
        # 教师真值
        tsim = (WX @ qv[qi])
        t_rank = np.argsort(-tsim, kind="stable")[:10]

        def topk(d, k=8):
            order = np.argsort(d, kind="stable")[:k]
            return [words[i] for i in order]

        print(f"\n    查询「{q}」")
        print(f"      教师 top-8 : {' / '.join(words[i] for i in t_rank[:8])}")
        print(f"      裸码  top-8: {' / '.join(topk(d_bare))}")
        print(f"      后处理 top-8: {' / '.join(topk(d_post))}")

        # overlap@10：与教师 top-10 的重合
        for tag, d in (("裸码", d_bare), ("后处理", d_post)):
            top10 = set(np.argsort(d, kind="stable")[:10])
            ov = len(top10 & set(t_rank.tolist())) / 10
            print(f"        {tag:<5} overlap@10 {ov:.2f}")

    # ---------- 6. 精确扫描验证（用「传承」的码）
    print(f"\n  [6] 精确扫描验证")
    if "传承" in words:
        i = words.index("传承")
        code_word = post[i]
        hits = [j for j in range(len(post)) if np.array_equal(post[j], code_word)]
        print(f"      「传承」码 {''.join(map(str, code_word))}  在段内出现 {len(hits)} 次"
              f"  位置 {[toks[h][3] for h in hits]}")
    else:
        print("      ⚠️ 段内没有「传承」")

    # ---------- 7. 体积核对
    print(f"\n  [7] 体积")
    raw_bytes = len(TEXT.encode("utf-8"))
    code_bytes = len(words) * 8
    print(f"      原文 {raw_bytes:,} B   码 {code_bytes:,} B（{len(words)}×8B）  "
          f"比值 {code_bytes/raw_bytes:.2f}×")
    print(f"      结论：码若进上下文会膨胀，必须留本地 —— 与 Q1=A 一致")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
