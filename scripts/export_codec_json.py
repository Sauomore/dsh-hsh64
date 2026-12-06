# -*- coding: utf-8 -*-
"""把已拟合的 codec 导出成 JSON，随包内置。

为什么需要：native 后端（纯 Node）需要 codec 把 512 维嵌入投影到 52 位，
而拟合 codec 依赖 sklearn。用户如果完全没有 Python，就没人能生成它。
内置一份 bge-small 的 codec 后，「装 onnxruntime-node + 模型」即可直接工作。

codec 只是投影基底，不同基底产出的码不一样但各自自洽 —— 只要用户自己的
索引统一用同一份 codec，检索就正常。
"""
import base64
import io
import json
import os

import numpy as np

SRC = os.path.expanduser("~/.dsh/hsh64/codec-d512.npz")
OUT = r"F:\Cabinet-BNN\plugins\dsh-hsh64\data\codec-bge-small-d512.json"

z = np.load(SRC)
mean = z["mean"].astype(np.float32)
comps = z["comps"].astype(np.float32)
R = z["R"].astype(np.float32)
meta = str(z["meta"]) if "meta" in z.files else ""

payload = {
    "format": 1,
    "bits": int(comps.shape[0]),
    "in_dim": int(mean.shape[0]),
    "source": "bge-small-zh-v1.5",
    "note": "预拟合编码器：PCA + ITQ。导出脚本 scripts/export_codec_json.py",
    "meta": meta,
    # float32 小端，base64 —— 比 JSON 数字数组小 4 倍左右
    "mean": base64.b64encode(mean.tobytes()).decode("ascii"),
    "comps": base64.b64encode(comps.tobytes()).decode("ascii"),
    "R": base64.b64encode(R.tobytes()).decode("ascii"),
}

os.makedirs(os.path.dirname(OUT), exist_ok=True)
io.open(OUT, "w", encoding="utf-8").write(json.dumps(payload, ensure_ascii=False))
size = os.path.getsize(OUT)
print(f"  已写入 {OUT}")
print(f"  体积 {size/1024:.0f} KB  bits={payload['bits']} in_dim={payload['in_dim']}")

# 自检：解出来的数值与 npz 完全一致
back = json.loads(io.open(OUT, encoding="utf-8").read())
for name, arr in (("mean", mean), ("comps", comps), ("R", R)):
    got = np.frombuffer(base64.b64decode(back[name]), dtype=np.float32)
    ok = np.array_equal(got, arr.reshape(-1))
    print(f"  {'OK ' if ok else 'BAD'} {name} 往返一致（{got.size} 个 float32）")
