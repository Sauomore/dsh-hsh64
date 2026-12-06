# -*- coding: utf-8 -*-
"""从 hf-mirror 补齐 bge-small-zh-v1.5 权重，并导出 ONNX。

产物（F:\\hsh64_models\\bge-small-zh-v1.5\\）：
  model.safetensors       原始权重（也让它成为完整 sentence-transformers 模型）
  model.onnx              ONNX 图（供 onnxruntime 用）
  1_Pooling/config.json   池化配置
  modules.json            sentence-transformers 模块声明
"""
import os
import sys
import time
import urllib.request

MIRROR = "https://hf-mirror.com"
REPO = "BAAI/bge-small-zh-v1.5"
DEST = r"F:\hsh64_models\bge-small-zh-v1.5"
FILES = ["model.safetensors", "1_Pooling/config.json", "modules.json",
         "config.json", "tokenizer.json", "tokenizer_config.json", "vocab.txt"]


def download(rel):
    url = f"{MIRROR}/{REPO}/resolve/main/{rel}"
    out = os.path.join(DEST, rel)
    os.makedirs(os.path.dirname(out) or DEST, exist_ok=True)
    if os.path.exists(out) and os.path.getsize(out) > 0:
        print(f"  已存在 {rel} ({os.path.getsize(out)/1024:.0f} KB)")
        return out
    print(f"  下载 {rel} …", end="", flush=True)
    t0 = time.time()
    req = urllib.request.Request(url, headers={"User-Agent": "hsh64-setup"})
    tmp = out + ".part"
    with urllib.request.urlopen(req, timeout=300) as r, open(tmp, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
        got = 0
        while True:
            chunk = r.read(1024 * 256)
            if not chunk:
                break
            f.write(chunk)
            got += len(chunk)
    os.replace(tmp, out)
    mb = os.path.getsize(out) / 1024 / 1024
    print(f" {mb:.1f} MB / {time.time() - t0:.1f}s")
    return out


os.makedirs(DEST, exist_ok=True)
print("=== 1) 补齐模型文件 ===")
for rel in FILES:
    try:
        download(rel)
    except Exception as e:
        print(f"  ❌ {rel}: {str(e)[:80]}")

print("\n=== 2) 导出 ONNX ===")
onnx_path = os.path.join(DEST, "model.onnx")
if os.path.exists(onnx_path):
    print(f"  已存在 model.onnx ({os.path.getsize(onnx_path)/1024/1024:.1f} MB)")
else:
    import torch
    from transformers import AutoModel, AutoTokenizer

    print("  载入 PyTorch 模型…", end="", flush=True)
    tok = AutoTokenizer.from_pretrained(DEST)
    model = AutoModel.from_pretrained(DEST)
    model.eval()
    print(" 完成")

    class Wrapper(torch.nn.Module):
        """只导出 [CLS] 池化后的句向量（bge 用 CLS，不需要 pooling 层）。"""
        def __init__(self, m):
            super().__init__()
            self.m = m

        def forward(self, input_ids, attention_mask, token_type_ids):
            out = self.m(input_ids=input_ids,
                         attention_mask=attention_mask,
                         token_type_ids=token_type_ids)
            return out.last_hidden_state[:, 0, :]

    wrapper = Wrapper(model).eval()
    dummy = tok(["测试句子"], padding=True, truncation=True, max_length=512, return_tensors="pt")
    args = (dummy["input_ids"], dummy["attention_mask"],
            dummy.get("token_type_ids", torch.zeros_like(dummy["input_ids"])))

    print("  导出 ONNX…", end="", flush=True)
    t0 = time.time()
    torch.onnx.export(
        wrapper, args, onnx_path,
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
    print(f" {os.path.getsize(onnx_path)/1024/1024:.1f} MB / {time.time()-t0:.1f}s")

print("\n=== 3) 结果 ===")
for f in sorted(os.listdir(DEST)):
    p = os.path.join(DEST, f)
    if os.path.isfile(p):
        print(f"  {f:<26} {os.path.getsize(p)/1024/1024:>7.2f} MB")
total = sum(os.path.getsize(os.path.join(DEST, f)) for f in os.listdir(DEST)
            if os.path.isfile(os.path.join(DEST, f)))
print(f"  合计 {total/1024/1024:.1f} MB")
