"""把一个 sentence-transformers 模型导出成 ONNX，供 onnx_embedder 使用。

为什么单独给个脚本
------------------
ONNX 后端只需要 onnxruntime（约 50 MB）+ 一个 90 MB 的 model.onnx，
而 torch 那条路要装 4 GB 级依赖。但模型得先导出一次 —— 导出需要 torch，
所以这个脚本是**一次性**的：谁有 torch 谁导出，导出的产物可以分发给别人。

用法
----
    # 1) 导出本地已有模型
    python export_onnx.py --model "F:\\hsh64_models\\bge-small-zh-v1.5"

    # 2) 没本地模型时，先从 hf-mirror 下载 bge-small 再导出
    python export_onnx.py --download bge-small-zh-v1.5 --out "F:\\hsh64_models\\bge-small-zh-v1.5"

产物：<模型目录>/model.onnx。之后设 DSH_HSH64_BACKEND=auto（默认）即可自动选用。
"""
from __future__ import annotations

import argparse
import os
import sys
import time
import urllib.request
from pathlib import Path

DEFAULT_MIRROR = os.environ.get("HSH64_HF_MIRROR", "https://hf-mirror.com")
FILES = [
    "config.json", "tokenizer.json", "tokenizer_config.json", "vocab.txt",
    "special_tokens_map.json", "model.safetensors", "1_Pooling/config.json",
    "modules.json", "sentence_bert_config.json",
]


def download(repo: str, dest: Path, mirror: str = DEFAULT_MIRROR) -> None:
    """从镜像拉取模型文件（已存在的不覆盖）。"""
    dest.mkdir(parents=True, exist_ok=True)
    for rel in FILES:
        out = dest / rel
        if out.exists() and out.stat().st_size > 0:
            print(f"  已存在 {rel}")
            continue
        url = f"{mirror}/{repo}/resolve/main/{rel}"
        print(f"  下载 {rel} …", end="", flush=True)
        t0 = time.time()
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_suffix(out.suffix + ".part")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "hsh64-export"})
            with urllib.request.urlopen(req, timeout=300) as r, open(tmp, "wb") as f:
                while True:
                    chunk = r.read(1024 * 256)
                    if not chunk:
                        break
                    f.write(chunk)
            tmp.replace(out)
            print(f" {out.stat().st_size / 1024 / 1024:.1f} MB / {time.time() - t0:.1f}s")
        except Exception as e:
            if tmp.exists():
                tmp.unlink(missing_ok=True)
            print(f" 失败（{e}）—— 该文件可能可选，继续")
            if rel in ("model.safetensors", "tokenizer.json", "config.json"):
                raise


def quantize_int8(src: Path, out: Path) -> dict:
    """动态量化到 int8。

    只压 MatMul 时体积只降到 1.7×（embedding 表占近一半，它不走 MatMul），
    所以这里把 Gather 也压上，能到 4×。实测（bge-small-zh）：

        fp32  90.5 MB  3004 短词/秒
        int8  22.9 MB  5552 短词/秒   ← 快 1.85×
        检索 recall@10 完全一致

    动态量化不需要校准集：只压权重，激活运行时按需量化。
    """
    from onnxruntime.quantization import quantize_dynamic, QuantType

    t0 = time.time()
    quantize_dynamic(
        model_input=str(src),
        model_output=str(out),
        weight_type=QuantType.QInt8,
        op_types_to_quantize=["MatMul", "Gather"],
        per_channel=True,
    )
    return {
        "path": str(out),
        "mb": round(out.stat().st_size / 1024 / 1024, 1),
        "seconds": round(time.time() - t0, 1),
    }


def export(model_dir: Path) -> Path:
    """导出 [CLS] 句向量图。"""
    import torch
    from transformers import AutoModel, AutoTokenizer

    out = model_dir / "model.onnx"
    if out.exists():
        print(f"  已存在 {out}（{out.stat().st_size / 1024 / 1024:.1f} MB），跳过导出")
        return out

    print("  载入 PyTorch 模型…", end="", flush=True)
    tok = AutoTokenizer.from_pretrained(str(model_dir))
    model = AutoModel.from_pretrained(str(model_dir)).eval()
    print(" 完成")

    class ClsWrapper(torch.nn.Module):
        """只导出 CLS 句向量：bge 系列用 [CLS] 池化，不需要后面的 pooling 层。"""

        def __init__(self, m):
            super().__init__()
            self.m = m

        def forward(self, input_ids, attention_mask, token_type_ids):
            o = self.m(input_ids=input_ids, attention_mask=attention_mask,
                       token_type_ids=token_type_ids)
            return o.last_hidden_state[:, 0, :]

    dummy = tok(["测试"], padding=True, truncation=True, max_length=512, return_tensors="pt")
    args = (dummy["input_ids"], dummy["attention_mask"],
            dummy.get("token_type_ids", torch.zeros_like(dummy["input_ids"])))

    print("  导出 ONNX…", end="", flush=True)
    t0 = time.time()
    torch.onnx.export(
        ClsWrapper(model).eval(), args, str(out),
        input_names=["input_ids", "attention_mask", "token_type_ids"],
        output_names=["sentence_embedding"],
        dynamic_axes={
            "input_ids": {0: "batch", 1: "seq"},
            "attention_mask": {0: "batch", 1: "seq"},
            "token_type_ids": {0: "batch", 1: "seq"},
            "sentence_embedding": {0: "batch"},
        },
        opset_version=14,
        do_constant_folding=True,
    )
    print(f" {out.stat().st_size / 1024 / 1024:.1f} MB / {time.time() - t0:.1f}s")
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="导出 ONNX 句向量模型（供 onnx_embedder 使用）")
    ap.add_argument("--model", type=Path, default=None, help="本地模型目录")
    ap.add_argument("--download", default=None,
                    help="没有本地模型时，从镜像下载；值为仓库名，例如 BAAI/bge-small-zh-v1.5")
    ap.add_argument("--out", type=Path, default=None, help="输出目录（配合 --download）")
    ap.add_argument("--mirror", default=DEFAULT_MIRROR, help="模型镜像地址")
    ap.add_argument("--quantize", action="store_true",
                    help="导出后再做 int8 动态量化（体积约 1/4，速度约 1.8 倍，实测检索质量不变）")
    a = ap.parse_args()

    if a.download:
        repo = a.download if "/" in a.download else f"BAAI/{a.download}"
        dest = a.out or (Path.home() / ".dsh" / "hsh64" / "models" / repo.split("/")[-1])
        print(f"从 {a.mirror} 下载 {repo} → {dest}")
        download(repo, dest, a.mirror)
        model_dir = dest
    elif a.model:
        model_dir = a.model
    else:
        ap.print_help()
        return 2

    if not model_dir.is_dir():
        print(f"目录不存在：{model_dir}")
        return 1

    print(f"\n导出 {model_dir}")
    try:
        out = export(model_dir)
    except ImportError as e:
        print(f"\n缺少依赖：{e}\n导出需要 torch 与 transformers（一次性）：\n"
              f"  pip install torch transformers onnx")
        return 1

    if a.quantize:
        qpath = out.with_name("model-int8-all.onnx")
        print(f"\n量化 int8 → {qpath.name}")
        try:
            r = quantize_int8(out, qpath)
            src_mb = out.stat().st_size / 1024 / 1024
            print(f"  {src_mb:.1f} MB → {r['mb']} MB"
                  f"（{src_mb / max(r['mb'], 0.1):.1f}×，{r['seconds']}s）")
            print("  插件会自动优先使用这个文件。")
        except ImportError as e:
            print(f"  跳过：{e}")
        except Exception as e:
            print(f"  失败：{type(e).__name__}: {str(e)[:160]}")

    print(f"\n完成：{out}")
    print("验证：python -c \"import sys; sys.path.insert(0, '.'); from onnx_embedder import describe; print(describe())\"")
    return 0


if __name__ == "__main__":
    sys.exit(main())
