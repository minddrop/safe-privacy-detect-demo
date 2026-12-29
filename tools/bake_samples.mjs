// 見本の文の判定を、実際のモデルで計算して model/samples.json に書き出す。
// 使い方: node tools/bake_samples.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as ort from "../vendor/ort/ort.wasm.min.mjs";
import { Tokenizer } from "../vendor/tokenizers/tokenizers.min.mjs";
import { Detector, NOT_DETECTED } from "../src/detector.js";
import { MISS, PAIRS, SAMPLES } from "../src/samples.js";

const file = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const json = (path) => JSON.parse(readFileSync(file(path), "utf8"));

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmBinary = readFileSync(file("vendor/ort/ort-wasm-simd-threaded.wasm"));
ort.env.wasm.wasmPaths = new URL("../vendor/ort/", import.meta.url).href;
const manifest = json("model/manifest.json");
const weights = new Uint8Array(Buffer.concat(manifest.parts.map((p) => readFileSync(file(`model/${p.file}`)))));
const session = await ort.InferenceSession.create(weights, { executionProviders: ["wasm"] });
const tokenizer = new Tokenizer(json("model/tokenizer.json"), json("model/tokenizer_config.json"));
const detector = new Detector({ ort, session, tokenizer, manifest });

const baked = {};
const round = (v) => (Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : null);

async function bake(text, hidden = new Map()) {
  const key = JSON.stringify([text, [...hidden].sort((a, b) => a[0] - b[0])]);
  if (baked[key]) return baked[key];
  const result = await detector.read(text, hidden);
  const evidence = [];
  for (const [target, verdict] of result.verdicts.entries()) {
    verdict.probs = verdict.probs.map(round);
    if (verdict.label === NOT_DETECTED) continue;
    const found = await detector.explain(text, target, { hidden });
    for (const r of found.rounds) {
      r.before = round(r.before);
      r.scores = r.scores.map((s) => ({ start: s.start, margin: round(s.margin) }));
    }
    evidence.push(found);
  }
  return (baked[key] = { result, evidence });
}

for (const { text } of SAMPLES) {
  for (const manner of ["redact", "remove"]) {
    // 「効いている言葉を隠して読み直す」を、どの順で押しても答えられるように、続きも計算しておく
    const walk = async (hidden, depth) => {
      const { evidence } = await bake(text, hidden);
      if (depth === 0) return;
      for (const e of evidence) await walk(new Map([...hidden, ...e.starts.map((s) => [s, manner])]), depth - 1);
    };
    await walk(new Map(), 3);
  }
}
for (const { texts } of PAIRS) for (const text of texts) await bake(text);
await bake(MISS);

const names = ["明記あり", "明記なし", "保留"];
for (const [key, { result, evidence }] of Object.entries(baked)) {
  const verdicts = result.verdicts.map((v, i) => (v.label === 1 ? "" : `${manifest.targets[i]}=${names[v.label]}`));
  const words = (e) => e.starts.map((s) => result.words.find((w) => w.start === s).text).join("+") + (e.settled ? "" : "?");
  console.log(`${result.given}  ${verdicts.filter(Boolean).join(" ") || result.scope || "—"}  [${evidence.map(words).join(" / ")}]${JSON.parse(key)[1].length ? " *" : ""}`);
}
writeFileSync(file("model/samples.json"), JSON.stringify(baked));
process.exit(0);
