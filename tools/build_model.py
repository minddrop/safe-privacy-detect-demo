#!/usr/bin/env python3
"""公開モデルの ONNX を、ブラウザへ配る形に変える。

やること:
  1. 32bit の重みを 16bit で格納しなおす。計算は 32bit のまま（読み込むときに Cast で戻す）。
  2. 24 MiB ごとに分割する（1 ファイルの大きさに上限がある置き場所でも配れるように）。
  3. model/manifest.json に、分割の一覧・ハッシュ・対象・ラベル・温度を書く。

使い方:
  uv run --with onnx --with numpy tools/build_model.py <モデルのフォルダ>
"""
import hashlib, json, sys
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

SRC = Path(sys.argv[1])
OUT = Path(__file__).resolve().parent.parent / "model"
PART = 24 * 1024 * 1024
MIN_ELEMENTS = 1024  # これより小さい重みは 32bit のまま


def main() -> None:
    source = (SRC / "onnx" / "model.onnx").read_bytes()
    model = onnx.load_from_string(source)
    graph = model.graph
    casts, late = [], []
    for init in graph.initializer:
        if init.data_type != TensorProto.FLOAT or np.prod(init.dims) < MIN_ELEMENTS:
            continue
        half = numpy_helper.to_array(init).astype(np.float16)
        if not np.isfinite(half).all():
            raise SystemExit(f"16bit に収まらない重みがあります: {init.name}")
        name = init.name
        users = [n for n in graph.node if name in n.input]
        init.CopyFrom(numpy_helper.from_array(half, name + "_f16"))
        if len(users) == 1 and users[0].op_type == "Gather" and users[0].input[0] == name:
            # 埋め込み表は、引いた行だけを 32bit に戻す（メモリを増やさない）
            gather = users[0]
            out = gather.output[0]
            gather.input[0] = name + "_f16"
            gather.output[0] = out + "_f16"
            late.append((gather, helper.make_node("Cast", [out + "_f16"], [out], to=TensorProto.FLOAT)))
        else:
            casts.append(helper.make_node("Cast", [name + "_f16"], [name], to=TensorProto.FLOAT))
    nodes = casts[:]
    for node in graph.node:
        nodes.append(node)
        nodes += [cast for gather, cast in late if gather is node]
    copied = [onnx.NodeProto.FromString(n.SerializeToString()) for n in nodes]
    del graph.node[:]
    graph.node.extend(copied)
    onnx.checker.check_model(model)
    data = model.SerializeToString()

    OUT.mkdir(exist_ok=True)
    for old in OUT.glob("weights-*.bin"):
        old.unlink()
    parts = []
    for i, start in enumerate(range(0, len(data), PART)):
        chunk = data[start : start + PART]
        name = f"weights-{i}.bin"
        (OUT / name).write_bytes(chunk)
        parts.append({"file": name, "bytes": len(chunk)})

    info = json.loads((SRC / "config.json").read_text(encoding="utf-8"))["sensitive_info"]
    tokenizer = json.loads((SRC / "tokenizer.json").read_text(encoding="utf-8"))
    (OUT / "tokenizer.json").write_text(
        json.dumps(tokenizer, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    (OUT / "tokenizer_config.json").write_bytes((SRC / "tokenizer_config.json").read_bytes())
    (OUT / "LICENSE").write_bytes((SRC / "LICENSE").read_bytes())
    manifest = {
        "model": "LegacyTools/safe-privacy-detect-ja-70m",
        "version": info["version"],
        "source_sha256": hashlib.sha256(source).hexdigest(),
        "sha256": hashlib.sha256(data).hexdigest(),
        "bytes": len(data),
        "parts": parts,
        "tokenizer_bytes": (OUT / "tokenizer.json").stat().st_size,
        "targets": info["targets"],
        "labels": info["labels"],
        "temperature": info["temperature"],
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{len(source) / 1e6:.1f} MB -> {len(data) / 1e6:.1f} MB, {len(parts)} parts")


if __name__ == "__main__":
    main()
