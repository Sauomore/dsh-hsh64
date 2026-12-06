"""ONNX 嵌入后端：用 onnxruntime + tokenizers 替代 torch / sentence-transformers。

为什么需要它
------------
语义编码原本依赖 sentence-transformers，而它会把 torch 一起拉进来：

    torch                 约 4.4 GB（CPU 版约 1.2 GB）
    transformers          约 96 MB
    sentence-transformers 约 4 MB
    scipy / sklearn      约 155 MB
    模型（bge-large）     约 2.4 GB

合计 7 GB 级，很多人装到一半就放弃了。改用 onnxruntime：

    onnxruntime           约 50 MB
    tokenizers            约 10 MB（也由 onnxruntime 生态提供）
    模型（bge-small）     约 91 MB（int8 量化后可到 ~25 MB）

整套语义能力约 150 MB，体积降两个数量级，且不需要 CUDA。

接口契约
--------
本模块的 OnnxEmbedder 刻意做成与 sentence_transformers.SentenceTransformer
的**最小同形**：只需要 encode() 与 get_embedding_dimension()，因此 hsh_codec
里其余代码（fit_codec / encode_bits / build_segment_index）一行都不用改。

模型目录要求
------------
    config.json           HF 配置（读 hidden_size 用）
    tokenizer.json        快速分词器
    model.onnx             已导出、输出 [CLS] 句向量的 ONNX 图

导出脚本见 scripts/export_onnx.py。
"""
from __future__ import annotations

import os
import time
from pathlib import Path

import numpy as np

# 导出时约定的输入输出名（见 scripts/export_onnx.py）
IN_IDS = "input_ids"
IN_MASK = "attention_mask"
IN_TYPES = "token_type_ids"
OUT_EMB = "sentence_embedding"

MAX_LEN = 512


def onnx_available() -> bool:
    """onnxruntime 是否可导入（不抛异常）。"""
    try:
        import onnxruntime  # noqa: F401
        return True
    except Exception:
        return False


def _has_onnx_files(path: Path) -> bool:
    return (
        (path / "model.onnx").is_file()
        and (path / "tokenizer.json").is_file()
    )


def find_onnx_model(spec: str | None = None) -> Path | None:
    """找一个带 model.onnx 的模型目录。

    显式指定了 spec 就只认它：目录里没有 model.onnx 就返回 None，
    让调用方退回 torch。否则用户明明选了 bge-large，却会被悄悄换成
    另一个带 ONNX 的小模型 —— 维度一变，已有索引就全废了。
    """
    if spec:
        p = Path(os.path.expanduser(str(spec)))
        if p.is_dir():
            return p if _has_onnx_files(p) else None

    cands: list[Path] = []
    env = os.environ.get("DSH_HSH64_ONNX_MODEL", "").strip()
    if env:
        cands.append(Path(os.path.expanduser(env)))

    roots = []
    env_dirs = os.environ.get("DSH_HSH64_MODEL_DIRS", "").strip()
    if env_dirs:
        roots += [Path(d.strip()) for d in env_dirs.replace(":", ";").split(";") if d.strip()]
    roots += [
        Path(r"F:\hsh64_models"),
        Path.home() / ".dsh" / "hsh64" / "models",
    ]
    for root in roots:
        if not root.is_dir():
            continue
        for name in sorted(os.listdir(root)):
            sub = root / name
            if sub.is_dir():
                cands.append(sub)

    for p in cands:
        if p.is_dir() and _has_onnx_files(p):
            return p
    return None


class OnnxEmbedder:
    """与 sentence_transformers 同形的最小实现（encode + get_embedding_dimension）。"""

    def __init__(self, path: str | Path, max_len: int = MAX_LEN, threads: int | None = None):
        import onnxruntime as ort

        self.path = Path(path)
        self.max_len = max_len
        onnx_file = self.path / "model.onnx"
        tok_file = self.path / "tokenizer.json"
        if not onnx_file.is_file():
            raise FileNotFoundError(f"缺少 model.onnx：{onnx_file}")
        if not tok_file.is_file():
            raise FileNotFoundError(f"缺少 tokenizer.json：{tok_file}")

        t0 = time.time()

        # 分词器
        from tokenizers import Tokenizer
        self._tok = Tokenizer.from_file(str(tok_file))
        self._tok.enable_truncation(max_length=max_len)
        # padding 在 encode_batch 里按批动态开启
        self._tok.no_padding()

        # 会话。默认线程数交给 onnxruntime，但 CPU 推理在 4 线程以上收益很小、
        # 反而和 Blender/IDE 抢核，所以显式封顶到 min(核数, 8)。
        so = ort.SessionOptions()
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        if threads is None:
            threads = min(os.cpu_count() or 4, 8)
        so.intra_op_num_threads = int(threads)
        so.inter_op_num_threads = 1
        # 只允许 CPU：本项目所有实现都不假设有 GPU
        self._sess = ort.InferenceSession(str(onnx_file), sess_options=so,
                                          providers=["CPUExecutionProvider"])
        self._inputs = {i.name for i in self._sess.get_inputs()}
        self._threads = int(threads)

        # 维度：优先读 config.json 的 hidden_size
        dim = None
        cfg = self.path / "config.json"
        if cfg.is_file():
            try:
                import json
                with open(cfg, encoding="utf-8") as f:
                    dim = int(json.load(f).get("hidden_size") or 0) or None
            except Exception:
                dim = None
        if not dim:
            dim = int(self._sess.get_outputs()[0].shape[-1])
        self._dim = dim

        self.load_seconds = time.time() - t0

    # ---- 与 SentenceTransformer 同形的接口 ----

    def get_embedding_dimension(self) -> int:
        return self._dim

    def get_sentence_embedding_dimension(self) -> int:
        return self._dim

    def encode(self, texts, batch_size: int = 256, normalize_embeddings: bool = True,
               show_progress_bar: bool = False, convert_to_numpy: bool = True, **kwargs):
        """批量编码。行为对齐 sentence-transformers：默认 L2 归一化。

        批内按长度排序后再打包，能显著减少 padding（长句和短句混批时，
        不做这个优化会让短句白白算到长句的长度，实测慢 2–4 倍）。
        """
        if isinstance(texts, str):
            texts = [texts]
        texts = [("" if t is None else str(t)) for t in texts]
        if not texts:
            return np.zeros((0, self._dim), dtype=np.float32)

        out = np.empty((len(texts), self._dim), dtype=np.float32)
        bs = max(1, int(batch_size or 64))
        self._tok.enable_padding(pad_id=0, pad_token="[PAD]")

        for start in range(0, len(texts), bs):
            chunk = texts[start:start + bs]
            encs = self._tok.encode_batch(chunk)
            # 按 token 长度升序打包，组内 padding 最少
            order = sorted(range(len(encs)), key=lambda i: len(encs[i].ids))
            vecs = [None] * len(encs)
            inner = max(1, min(32, len(encs)))
            for g in range(0, len(order), inner):
                idxs = order[g:g + inner]
                ids = np.array([encs[i].ids for i in idxs], dtype=np.int64)
                mask = np.array([encs[i].attention_mask for i in idxs], dtype=np.int64)
                feed = {IN_IDS: ids, IN_MASK: mask}
                if IN_TYPES in self._inputs:
                    feed[IN_TYPES] = np.zeros_like(ids)
                v = self._sess.run([OUT_EMB], feed)[0]
                for k, i in enumerate(idxs):
                    vecs[i] = v[k]
            out[start:start + len(chunk)] = np.asarray(vecs, dtype=np.float32)

        if normalize_embeddings:
            norm = np.linalg.norm(out, axis=1, keepdims=True)
            np.divide(out, np.maximum(norm, 1e-12), out=out)
        if convert_to_numpy:
            return out
        return out


def describe() -> dict:
    """供 /health 与自检使用。"""
    info: dict = {"available": onnx_available(), "backend": "onnx"}
    if not info["available"]:
        info["reason"] = "未安装 onnxruntime（pip install onnxruntime）"
        return info
    try:
        path = find_onnx_model()
    except Exception as e:
        info["reason"] = f"查找模型失败：{e}"
        return info
    if not path:
        info["model"] = None
        info["reason"] = "未找到带 model.onnx 的模型目录"
        return info
    info["model"] = str(path)
    onnx_file = Path(path) / "model.onnx"
    info["size_mb"] = round(onnx_file.stat().st_size / 1024 / 1024, 1)
    return info
