# safe-privacy-detect-demo

[LegacyTools/safe-privacy-detect-ja-70m](https://huggingface.co/LegacyTools/safe-privacy-detect-ja-70m) のデモ。
日本語の文を書くと、氏名・健康・犯罪歴・本籍・労働組合・信条の六つについて「明記あり／明記なし／保留」を返す。
推論はブラウザの中（WebAssembly）で行い、書いた文はどこにも送らない。

## 開く

```bash
python3 tools/serve.py      # http://localhost:8070/
```

ビルドは要らない。静的なファイルを置くだけで動く。`_headers`（Netlify / Cloudflare Pages の形式）の COOP / COEP が付くと
4 スレッドで動き、付かない所では 1 スレッドで動く（数倍遅い）。

## 中身

| 場所 | 役割 |
| --- | --- |
| `index.html` `style.css` `src/main.js` | 画面 |
| `src/scene.js` `src/city.js` | 水面と街（WebGL2。使えなければ CSS だけで表示） |
| `src/detector.js` | 判定。`predict.py` と同じ規則・温度。画面に依存しない |
| `src/worker.js` | モデルの読み込み、端末への保存、推論 |
| `src/samples.js` | 見本の文 |
| `model/` | 重み（24 MiB ごとに分割）、語彙、`samples.json`（見本の判定） |
| `vendor/` `fonts/` | ONNX Runtime Web 1.31.1、@huggingface/tokenizers 0.1.3、Zen Kaku Gothic New |

書体を同梱しているのは、外部の配信だと、書いた文字に応じて細切れの書体が取り寄せられ、文の中身が通信に表れるため。

## モデルについて

- `model/weights-*.bin` は、公開版の ONNX の重みを 16bit で格納しなおしたもの（281 MB → 141 MB）。計算は 32bit のまま。
- モデルは該当箇所を返さない。画面で光る言葉は、言葉を一つずつ外して読み直し、判定が変わるまで繰り返して求めている（`Detector.explain`）。

## 作り直す

```bash
hf download LegacyTools/safe-privacy-detect-ja-70m --local-dir <フォルダ>
uv run --with onnx --with numpy tools/build_model.py <フォルダ>
uv run --python 3.12 --with onnxruntime --with "tokenizers<1" --with numpy tools/check_weights.py <フォルダ>
node tools/bake_samples.mjs   # 見本の文を変えたとき（1 分ほど）
```
