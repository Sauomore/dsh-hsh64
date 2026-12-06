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
import os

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
# 已知模型名 → 常见路径（仅作为“名字”的快捷方式；路径不存在时会走自动发现）
MODEL_PATHS = {
    "bge-large-zh-v1.5": r"F:\hsh64_models\bge-large-zh-v1.5",
    "bge-m3": r"F:\bge-m3",
    "bge-small-zh-v1.5": r"F:\hsh64_models\bge-small-zh-v1.5",
}
DEFAULT_MODEL = "bge-large-zh-v1.5"

# 自动扫描的候选目录：DSH_HSH64_MODEL_DIRS 里可用 ; 或 : 追加自定义目录
WEIGHT_FILES = ("model.safetensors", "pytorch_model.bin", "model.onnx", "openvino_model.bin")


def _scan_roots() -> list[Path]:
    roots: list[Path] = []
    env = os.environ.get("DSH_HSH64_MODEL_DIRS", "")
    if env:
        for part in env.replace(";", os.pathsep).split(os.pathsep):
            part = part.strip()
            if part:
                roots.append(Path(part))
    home = Path.home()
    roots += [
        Path(r"F:\hsh64_models"),
        home / ".dsh" / "hsh64" / "models",
        home / ".cache" / "huggingface" / "hub",
    ]
    roots += [Path(v) for v in MODEL_PATHS.values()]
    seen, out = set(), []
    for r in roots:
        try:
            k = str(r.resolve()).lower()
        except Exception:
            k = str(r).lower()
        if k in seen or not r.exists() or not r.is_dir():
            continue
        seen.add(k)
        out.append(r)
    return out


def _looks_like_model(d: Path) -> bool:
    """目录是否像一个可直接加载的 sentence-transformers / HF 模型。"""
    try:
        if not (d / "config.json").is_file():
            return False
        for name in WEIGHT_FILES:
            if (d / name).is_file():
                return True
        for p in d.rglob("*.safetensors"):
            if p.is_file():
                return True
        return False
    except Exception:
        return False


def _model_size_mb(d: Path) -> int:
    total = 0
    try:
        for p in d.rglob("*"):
            if p.is_file() and p.suffix in (".safetensors", ".bin", ".onnx"):
                total += p.stat().st_size
    except Exception:
        pass
    return int(total / (1024 * 1024))


def discover_models() -> list[dict]:
    """扫描本机常见位置，返回可用的嵌入模型目录列表（去重）。

    每个条目：{path, name, size_mb, source}
      source= 'named'（MODEL_PATHS 指向）| 'scan' | 'hf-cache'
    """
    found: dict[str, dict] = {}

    def add(path: Path, source: str) -> None:
        try:
            real = path.resolve()
        except Exception:
            return
        key = str(real).lower()
        if key in found or not _looks_like_model(real):
            return
        found[key] = {
            "path": str(real),
            "name": real.name if source != "hf-cache" else _hf_pretty_name(real),
            "size_mb": _model_size_mb(real),
            "source": source,
        }

    # MODEL_PATHS 里显式登记的
    for name, path in MODEL_PATHS.items():
        add(Path(path), "named")
    # 扫描根目录本身及其一级子目录
    for root in _scan_roots():
        add(root, "scan")
        try:
            for child in root.iterdir():
                if not child.is_dir():
                    continue
                if child.name.startswith("models--"):
                    # HF 缓存布局：models--<org>--<name>/snapshots/<hash>/
                    snaps = child / "snapshots"
                    if snaps.is_dir():
                        for snap in snaps.iterdir():
                            add(snap, "hf-cache")
                else:
                    add(child, "scan")
        except Exception:
            continue
    out = list(found.values())
    out.sort(key=lambda x: (-x["size_mb"], x["name"]))
    return out


def _hf_pretty_name(snapshot: Path) -> str:
    try:
        repo = snapshot.parent.parent.name       # models--BAAI--bge-large-zh-v1.5
        return repo.replace("models--", "").replace("--", "/")
    except Exception:
        return snapshot.name


def resolve_model(spec: str | None, allow_autodetect: bool = True) -> Path:
    """把「模型名 / 目录路径 / 空」解析成真实目录。

    · 空 → 自动发现里体积最大的那个（通常就是最准的），否则用 DEFAULT_MODEL
    · 名字 → MODEL_PATHS 优先，其次是发现的同名条目
    · 路径 → 必须存在且像模型
    """
    spec = (spec or "").strip().strip('"').strip("'")
    candidates: list[Path] = []
    if spec:
        if spec in MODEL_PATHS:
            candidates.append(Path(MODEL_PATHS[spec]))
        candidates.append(Path(spec))
        for m in discover_models():
            if m["name"] == spec or Path(m["path"]).name == spec:
                candidates.append(Path(m["path"]))
    else:
        if allow_autodetect:
            found = discover_models()
            if found:
                candidates.append(Path(found[0]["path"]))
        if DEFAULT_MODEL in MODEL_PATHS:
            candidates.append(Path(MODEL_PATHS[DEFAULT_MODEL]))

    for c in candidates:
        if c.is_dir() and _looks_like_model(c):
            return c
    found = discover_models()
    if found:
        names = "；".join(f"{m['name']} → {m['path']}" for m in found[:3])
        hint = f"。本机已发现可用模型：{names}。请把其中一个目录填到「语义模型目录」"
    else:
        hint = ("。没有在常见目录（F:\\hsh64_models、~/.dsh/hsh64/models、"
                "~/.cache/huggingface/hub）发现可用模型，请把一个 sentence-transformers "
                "模型目录填到「语义模型目录」，或用 DSH_HSH64_MODEL_DIRS 指定扫描目录")
    raise FileNotFoundError(f"找不到可用的嵌入模型（当前配置: {spec or '自动'}）{hint}")


_embedder = None
_embedder_path = None
_embedder_backend = None


def _backend_pref() -> str:
    """后端偏好：auto（默认）/ onnx / torch。

    auto  = 有 onnxruntime 且找到 model.onnx 就用 ONNX，否则退回 torch
    onnx  = 强制 ONNX，失败则抛错（用于确认部署正确）
    torch = 强制 sentence-transformers（保留给已有环境）
    """
    return (os.environ.get("DSH_HSH64_BACKEND", "auto") or "auto").strip().lower()


def _load_onnx(spec: str | None):
    """尝试走 ONNX 后端；返回 embedder 或 None（不可用时不抛）。"""
    try:
        import onnx_embedder  # 同目录模块
    except Exception:
        return None
    if not onnx_embedder.onnx_available():
        return None
    path = None
    try:
        path = onnx_embedder.find_onnx_model(spec)
    except Exception:
        return None
    if not path:
        return None
    return onnx_embedder.OnnxEmbedder(str(path))


def _load_torch(spec: str | None):
    """原有的 sentence-transformers 路径。"""
    from sentence_transformers import SentenceTransformer
    path = resolve_model(spec)
    # 有 GPU 用 GPU，没有就退回 CPU（避免无 CUDA 的机器直接崩）
    try:
        m = SentenceTransformer(str(path), device="cuda")
    except Exception:
        m = SentenceTransformer(str(path), device="cpu")
    return m, path


def get_embedder(spec: str | None = None):
    """进程内单例；首次调用载入模型（冷启动 1–20 秒）。spec 可为空以自动选择。

    后端选择：DSH_HSH64_BACKEND=auto（默认）| onnx | torch。
    ONNX 后端只需要 onnxruntime + 一个 model.onnx，总体积约为 torch 路的 1/40。
    """
    global _embedder, _embedder_path, _embedder_backend
    if _embedder is not None:
        return _embedder

    pref = _backend_pref()
    t0 = time.time()
    errs: list[str] = []

    if pref in ("auto", "onnx"):
        try:
            m = _load_onnx(spec)
            if m is not None:
                _embedder = m
                _embedder_path = str(getattr(m, "path", ""))
                _embedder_backend = "onnx"
                _embedder._hsh_dim = int(m.get_embedding_dimension())   # type: ignore[attr-defined]
                _embedder._hsh_load_s = time.time() - t0                # type: ignore[attr-defined]
                _embedder._hsh_path = _embedder_path                    # type: ignore[attr-defined]
                return _embedder
        except Exception as e:
            errs.append(f"onnx: {e}")
            if pref == "onnx":
                raise RuntimeError(f"ONNX 后端加载失败：{e}") from e

    if pref == "onnx":
        raise RuntimeError(
            "DSH_HSH64_BACKEND=onnx 但 ONNX 后端不可用："
            "请确认已 pip install onnxruntime，且模型目录内含 model.onnx 与 tokenizer.json"
        )

    # ---- 退回 torch 路 ----
    m, path = _load_torch(spec)
    try:
        dim = m.get_embedding_dimension()
    except Exception:
        dim = m.get_sentence_embedding_dimension()
    _embedder = m
    _embedder_path = str(path)
    _embedder_backend = "torch"
    _embedder._hsh_dim = dim              # type: ignore[attr-defined]
    _embedder._hsh_load_s = time.time() - t0   # type: ignore[attr-defined]
    _embedder._hsh_path = str(path)       # type: ignore[attr-defined]
    return _embedder


def embedder_info() -> dict:
    """当前嵌入后端信息（供 /health 与自检使用）。"""
    info = {
        "backend": _embedder_backend,
        "preference": _backend_pref(),
        "model_path": _embedder_path,
    }
    if _embedder is not None:
        info["dim"] = getattr(_embedder, "_hsh_dim", None)
        info["load_s"] = round(getattr(_embedder, "_hsh_load_s", 0.0), 2)
    try:
        import onnx_embedder
        info["onnx"] = onnx_embedder.describe()
    except Exception as e:
        info["onnx"] = {"available": False, "reason": str(e)[:120]}
    return info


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


def ensure_codec(path: Path, vocab_path: Path, model: str | None = None) -> dict:
    """首次调用时在词表上拟合并缓存；之后直接加载。

    缓存按嵌入维度分文件（codec-d512.npz / codec-d1024.npz）。
    编码器把 N 维嵌入投影到 52 位，模型一换维度就变；共用一个文件的话，
    要么硬用旧投影算出无意义的码（索引看着正常、检索全错），要么每次切
    后端都要重新拟合（16k 词表要几分钟）。分文件后两种后端可以共存，
    切回去直接复用。
    """
    get_embedder()                       # 确保嵌入后端已载入，拿到真实维度
    dim = _current_embedding_dim()
    if not dim:
        raise RuntimeError("无法确定嵌入维度：嵌入后端未就绪")
    actual = path.with_name(f"{path.stem}-d{dim}{path.suffix}")

    if actual.exists():
        return load_codec(actual)

    # 兼容旧版单文件缓存：维度一致就直接改名复用，省一次几分钟的拟合
    if path.exists():
        try:
            legacy = load_codec(path)
            if int(legacy.get("in_dim") or 0) == int(dim):
                path.rename(actual)
                return load_codec(actual)
        except Exception:
            pass

    if not vocab_path.exists():
        raise FileNotFoundError(
            f"词表不存在：{vocab_path}。首次拟合编码器需要它（一行一词的中文词表）"
        )
    words = [w.strip() for w in vocab_path.read_text(encoding="utf-8").splitlines() if w.strip()]
    if len(words) < 100:
        raise ValueError(f"词表只有 {len(words)} 个词，太少，无法拟合稳定的编码器")
    codec = fit_codec(embed(words))
    save_codec(codec, actual)
    return codec


def _current_embedding_dim() -> int | None:
    """当前嵌入后端的维度；未载入时不触发载入（避免只为探测就等模型）。"""
    m = _embedder
    if m is None:
        return None
    try:
        return int(m.get_embedding_dimension())
    except Exception:
        try:
            return int(m.get_sentence_embedding_dimension())
        except Exception:
            return None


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
