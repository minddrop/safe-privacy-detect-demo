#!/usr/bin/env python3
"""16bit で格納しなおした重みと、公開されている重みの判定を比べる。

使い方:
  uv run --python 3.12 --with onnxruntime --with "tokenizers<1" --with numpy tools/check_weights.py <モデルのフォルダ>

文は、モデルに同梱の examples.jsonl と、その中の文を二つずつつないだもの。
"""
import itertools, json, re, sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

SRC = Path(sys.argv[1])
OURS = Path(__file__).resolve().parent.parent / "model"
manifest = json.loads((OURS / "manifest.json").read_text(encoding="utf-8"))
temperature = np.array([manifest["temperature"][t] for t in manifest["targets"]])[None, :, None]
tokenizer = Tokenizer.from_file(str(SRC / "tokenizer.json"))


def session(source):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    return ort.InferenceSession(source, options, providers=["CPUExecutionProvider"])


def probabilities(model, texts):
    rows = [tokenizer.encode(t).ids for t in texts]
    ids = np.full((len(rows), max(map(len, rows))), 3, np.int64)
    mask = np.zeros_like(ids)
    for i, row in enumerate(rows):
        ids[i, : len(row)], mask[i, : len(row)] = row, 1
    logits = model.run(None, {"input_ids": ids, "attention_mask": mask})[0].astype(np.float64).reshape(-1, 6, 3)
    scaled = logits / temperature
    exp = np.exp(scaled - scaled.max(-1, keepdims=True))
    return exp / exp.sum(-1, keepdims=True)


examples = [json.loads(line)["text"] for line in (SRC / "examples.jsonl").read_text(encoding="utf-8").splitlines()]
base = [t for t in examples if re.search("[ぁ-ん]", t)]
sentences = [s for t in base for s in re.findall("[^。]+。?", t)]
texts = base + [a + b for a, b in itertools.permutations(sentences, 2)]
published = session(str(SRC / "onnx" / "model.onnx"))
ours = session(b"".join((OURS / p["file"]).read_bytes() for p in manifest["parts"]))
flips, gap = 0, 0.0
for i in range(0, len(texts), 16):
    a, b = probabilities(published, texts[i : i + 16]), probabilities(ours, texts[i : i + 16])
    flips += int((a.argmax(-1) != b.argmax(-1)).sum())
    gap = max(gap, float(np.abs(a - b).max()))
print(f"{len(texts)} 文、{len(texts) * 6} 判定：判定の違い {flips}、確率の差の最大 {gap:.4f}")
sys.exit(flips > 0)
