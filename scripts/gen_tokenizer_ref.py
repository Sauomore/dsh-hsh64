# -*- coding: utf-8 -*-
"""生成分词器参考数据：同一批文本在 HuggingFace 下的 token id。

产物 scripts/tokenizer-ref.json
"""
import io
import json
import os

from transformers import AutoTokenizer

MODEL_DIR = r"F:\hsh64_models\bge-small-zh-v1.5"
OUT = r"F:\Cabinet-BNN\plugins\dsh-hsh64\scripts\tokenizer-ref.json"

TEXTS = [
    "传统手工艺在当代面临传承断层的问题。",
    "师父带徒弟的方式效率很低，年轻人更愿意去城市工作。",
    "一些团队开始用短视频记录工序，把老师傅的手法拆解成可以反复观看的片段。",
    "数据库设计里也有类似的问题：文档写得很细，但没人愿意读完。",
    "压缩算法处理的正是同一件事：信息密度越高，越需要一种能按需展开的方式。",
    "传承，发展；创新！",
    "123 456 7890 数字测试",
    "Hello World",
    "some lowercase english words",
    "混合 TEXT 与 中文 内容 ONNX bge-small",
    "  前后有空格  ",
    "换行\n和\t制表符",
    "标点符号：、（）、【】《》——…",
    "空字符串以外的极端：",
    "abcdefghijklmnopqrstuvwxyz",
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    "传统手工艺" * 60,          # 超过 512，触发截断
    "a",
    "中",
    "用ONNX跑bge-small模型",
]

tok = AutoTokenizer.from_pretrained(MODEL_DIR, use_fast=True)
print("  tokenizer:", type(tok).__name__)

cases = []
for t in TEXTS:
    enc = tok(t, truncation=True, max_length=512, add_special_tokens=True)
    cases.append({"text": t, "ids": list(enc["input_ids"])})

ref = {
    "tokenizerJson": os.path.join(MODEL_DIR, "tokenizer.json"),
    "maxLength": 512,
    "vocabSize": len(tok.get_vocab()),
    "special": {
        "cls": tok.cls_token_id,
        "sep": tok.sep_token_id,
        "unk": tok.unk_token_id,
        "pad": tok.pad_token_id,
    },
    "opts": {
        "lowercase": bool(getattr(tok, "do_lower_case", False)),
        "handleChineseChars": True,
    },
    "cases": cases,
}

io.open(OUT, "w", encoding="utf-8").write(json.dumps(ref, ensure_ascii=False))
print(f"  已写入 {OUT}（{os.path.getsize(OUT)/1024:.0f} KB，{len(cases)} 条）")
print(f"  词表 {ref['vocabSize']}  特殊 id {ref['special']}")
for c in cases[:4]:
    print(f"    {c['text'][:26]!r:<32} → {len(c['ids'])} tokens")
