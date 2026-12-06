# -*- coding: utf-8 -*-
"""权威核验：模型请求头里的工具清单是否包含 hsh64 的工具。

`data.header.tools` 是宿主实际发给模型工具定义，这是「插件有没有加载」最直接的证据，
不受我们自己写的源码或聊天内容干扰。
"""
import io
import json
import os
import sys

import zstandard

SESS_ROOT = os.path.expanduser("~/.dsh/sessions")
HSH = ["hsh_index", "hsh_search", "hsh_locate", "hsh_extract",
       "hsh_clear", "hsh_stats", "hsh_models", "hsh_diag", "hsh_doctor"]


def newest_session():
    best = None
    for dirpath, _d, filenames in os.walk(SESS_ROOT):
        if "session.v4.jsonl.zstd" in filenames:
            p = os.path.join(dirpath, "session.v4.jsonl.zstd")
            m = os.path.getmtime(p)
            if not best or m > best[0]:
                best = (m, p)
    return best


mtime, path = newest_session()
dctx = zstandard.ZstdDecompressor()
with open(path, "rb") as fh:
    text = io.TextIOWrapper(dctx.stream_reader(fh), encoding="utf-8", errors="replace").read()

lines = [l for l in text.split("\n") if l.strip()]
print(f"  会话记录 {len(lines)} 条\n")

# 从后往前找第一个带 tools 列表的记录
latest = None
latest_idx = -1
for i in range(len(lines) - 1, -1, -1):
    if '"tools"' not in lines[i]:
        continue
    try:
        o = json.loads(lines[i])
    except Exception:
        continue
    tools = (((o.get("data") or {}).get("header") or {}).get("tools"))
    if isinstance(tools, list) and tools:
        latest = tools
        latest_idx = i
        ts = o.get("time")
        at = ""
        if isinstance(ts, (int, float)):
            import datetime
            at = datetime.datetime.fromtimestamp(ts / 1000 if ts > 1e11 else ts).strftime("%H:%M:%S")
        print(f"  最近一次工具清单：第 {i+1} 条记录（{at}），共 {len(tools)} 个工具\n")
        break

if latest is None:
    print("  找不到工具清单记录")
    sys.exit(1)

names = []
for t in latest:
    if isinstance(t, dict):
        names.append(t.get("name") or (t.get("function") or {}).get("name"))

print("=== 插件工具是否在清单里 ===")
hit = 0
for h in HSH:
    if h in names:
        hit += 1
    print(f"  {'OK ' if h in names else '-- '} {h}")

print(f"\n  命中 {hit}/{len(HSH)}\n")

# 对照：其他插件工具是否也在（说明清单机制正常）
print("=== 对照：其他已知工具 ===")
for probe in ["office_render", "blender_rt_cmd", "ego_click", "subagent", "workflow"]:
    print(f"  {'OK ' if probe in names else '-- '} {probe}")

print("\n=== 清单末尾 12 个（看收录顺序）===")
for n in names[-12:]:
    print(f"  {n}")

print("\n=== 结论 ===")
if hit == len(HSH):
    print("  插件已完全加载：9 个工具全部注册并被宿主发给模型")
    sys.exit(0)
if hit > 0:
    print(f"  插件部分加载：{hit}/{len(HSH)} 个工具注册")
    sys.exit(2)
print("  插件未加载：清单里没有 hsh64 的工具")
sys.exit(1)
