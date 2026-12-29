// モデルの読み込みと推論を、画面とは別の場所で行う。
import * as ort from "../vendor/ort/ort.wasm.min.mjs";
import { Tokenizer } from "../vendor/tokenizers/tokenizers.min.mjs";
import { Detector, NOT_DETECTED } from "./detector.js";

const root = new URL("../", import.meta.url);
const CACHE = "safe-privacy-detect-ja-70m";
const RUNTIME = "vendor/ort/ort-wasm-simd-threaded.wasm";
const RUNTIME_BYTES = 14848852;
let detector = null;
let loading = null;
let latest = 0;

const openCache = () => globalThis.caches?.open(CACHE).catch(() => null) ?? null;

/** 受け取ったバイト数を数えながらファイルを読む。二度目からは端末の保存分を使う。 */
async function fetchBytes(path, slot, onBytes) {
  const url = new URL(path, root);
  const cache = await openCache();
  const saved = await cache?.match(slot).catch(() => null);
  const response = saved ?? (await fetch(url));
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  const chunks = [];
  let size = 0;
  for (const reader = response.body.getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    onBytes(value.length);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  if (!saved) await cache?.put(slot, new Response(bytes)).catch(() => {});
  return bytes;
}

const readManifest = async () => (await fetch(new URL("model/manifest.json", root))).json();
const slotOf = (path, manifest) => `${new URL(path, root).href}?v=${manifest.sha256.slice(0, 12)}`;

/** 前に読み込んだモデルが、端末にそろっているか。 */
async function isCached() {
  const [manifest, cache] = await Promise.all([readManifest(), openCache()]);
  if (!cache) return false;
  const found = await Promise.all(manifest.parts.map((p) => cache.match(slotOf(`model/${p.file}`, manifest))));
  return found.every(Boolean);
}

async function load() {
  const manifest = await readManifest();
  const total = manifest.bytes + manifest.tokenizer_bytes + RUNTIME_BYTES;
  let received = 0;
  const onBytes = (n) => {
    received += n;
    postMessage({ type: "progress", received, total });
  };
  const weights = new Uint8Array(manifest.bytes);
  const get = (path) => fetchBytes(path, slotOf(path, manifest), onBytes);
  const text = async (path) => new TextDecoder().decode(await get(path));
  const parts = async () => {
    let at = 0;
    for (const part of manifest.parts) {
      weights.set(await get(`model/${part.file}`), at);
      at += part.bytes;
    }
  };
  const [vocabulary, runtime] = await Promise.all([text("model/tokenizer.json"), get(RUNTIME), parts()]);
  postMessage({ type: "waking" });
  const config = await (await fetch(new URL("model/tokenizer_config.json", root))).json();
  ort.env.wasm.wasmBinary = runtime;
  ort.env.wasm.wasmPaths = new URL("vendor/ort/", root).href;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  const session = await ort.InferenceSession.create(weights, { executionProviders: ["wasm"] });
  detector = new Detector({ ort, session, tokenizer: new Tokenizer(JSON.parse(vocabulary), config), manifest });
  await detector.read("こんにちは。"); // 一度目は遅いので、先に済ませておく
  postMessage({ type: "ready", threads: ort.env.wasm.numThreads });
}

async function read({ id, text, hidden: pairs, explain }) {
  const hidden = new Map(pairs);
  const started = performance.now();
  const result = await detector.read(text, hidden);
  if (id !== latest) return;
  postMessage({ type: "result", id, result, ms: performance.now() - started });
  if (!explain || result.scope) return;
  const alive = () => id === latest;
  for (const [target, verdict] of result.verdicts.entries()) {
    if (verdict.label === NOT_DETECTED) continue;
    const onProbe = (probes) => alive() && postMessage({ type: "probe", id, target, probes });
    const evidence = await detector.explain(text, target, { hidden, alive, onProbe });
    if (!evidence || !alive()) return;
    postMessage({ type: "evidence", id, evidence });
  }
  postMessage({ type: "settled", id });
}

// 推論は一つずつ。順番待ちの間に新しい文が来たら、古いものは読まない。
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  if (data.type === "cached") isCached().then((yes) => postMessage({ type: "cached", yes }), () => {});
  if (data.type === "load") {
    loading ??= load().catch((error) => {
      loading = null;
      postMessage({ type: "failed", reason: String(error?.message ?? error) });
    });
  }
  if (data.type === "read") {
    latest = data.id;
    queue = queue
      .then(() => (data.id === latest ? read(data) : null))
      .catch((error) => postMessage({ type: "error", id: data.id, reason: error?.name ?? "Error" }));
  }
};
