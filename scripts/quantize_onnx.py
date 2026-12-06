# -*- coding: utf-8 -*-
"""把一个 ONNX 句向量模型量化成 int8 / int4，并报告体积与压缩率。

为什么用动态量化（quantize_dynamic）而不是静态量化：
  静态量化需要一批有代表性的校准语料，而且要把校准数据喂给模型跑前向。
  动态量化只压权重（MatMul 的 W），激活在运行时按需量化，不需要校准集 ——
  对「把模型分发给用户」这种场景，省掉了一个很难做对的前置步骤。

int8 通常只影响 MatMul 权重，嵌入质量下降很小；int4 更激进，需要实测。
"""
import argparse
import os
import sys
import time

SRC = r"F:\hsh64_models\bge-small-zh-v1.5\model.onnx"
OUT_DIR = r"F:\hsh64_models\bge-small-zh-v1.5"

VARIANTS = {
    "int8": "QInt8",
    "uint8": "QUInt8",
    "int4": "QInt4",
}


def quantize(weight_type: str, out_path: str) -> dict:
    from onnxruntime.quantization import quantize_dynamic, QuantType

    t0 = time.time()
    quantize_dynamic(
        model_input=SRC,
        model_output=out_path,
        weight_type=getattr(QuantType, weight_type),
        # 只量化矩阵乘：LayerNorm / Softmax / Embedding 保持 fp32，
        # 这几处对精度最敏感，量化收益也最小。
        op_types_to_quantize=["MatMul"],
        per_channel=True,
        reduce_range=False,
        extra_options={"MatMulConstBOnly": True},
    )
    return {
        "path": out_path,
        "seconds": round(time.time() - t0, 1),
        "bytes": os.path.getsize(out_path),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--variants", default="int8",
                    help="逗号分隔：int8,uint8,int4")
    a = ap.parse_args()

    if not os.path.exists(SRC):
        print(f"  源模型不存在：{SRC}")
        return 1

    src_mb = os.path.getsize(SRC) / 1024 / 1024
    print(f"  源模型 {src_mb:.1f} MB  （fp32）\n")

    results = []
    for name in a.variants.split(","):
        name = name.strip()
        if name not in VARIANTS:
            print(f"  跳过未知变体：{name}")
            continue
        out = os.path.join(OUT_DIR, f"model-{name}.onnx")
        print(f"  量化 {name}（weight_type={VARIANTS[name]}）…", end="", flush=True)
        try:
            r = quantize(VARIANTS[name], out)
            mb = r["bytes"] / 1024 / 1024
            print(f" {mb:.1f} MB / {r['seconds']}s / {src_mb / mb:.1f}× 压缩")
            results.append((name, mb, src_mb / mb))
        except Exception as e:
            print(f" 失败：{type(e).__name__}: {str(e)[:160]}")
            continue

    print("\n  === 汇总 ===")
    print(f"  {'变体':<8} {'体积':>10} {'压缩比':>8}")
    for name, mb, ratio in results:
        print(f"  {name:<8} {mb:>8.1f} MB {ratio:>7.1f}×")
    return 0


if __name__ == "__main__":
    sys.exit(main())
