// モデルを動かす部分。画面のことは何も知らない。
// 判定の手順は、公開されている predict.py に合わせてある（対象外の規則、対象ごとの softmax、温度）。

const MAX_CHARS = 800;
const MAX_TOKENS = 512;
const MIN_JAPANESE = 0.3;
const PAD = 3;
const EOS = 2;
const REDACTION = "〇〇";

export const DETECTED = 0;
export const NOT_DETECTED = 1;
export const ABSTAIN = 2;

const isJapanese = (ch) =>
  /[\u3040-\u30ff\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/u.test(ch) || "ー々〆ヶ".includes(ch);

/** 本文が対象外なら理由を返す。対象内なら null。 */
export function outOfScope(text) {
  const chars = [...text.normalize("NFKC").trim()];
  const letters = chars.filter((ch) => /[\p{L}\p{M}]/u.test(ch));
  if (!letters.length) return chars.some((ch) => /\p{N}/u.test(ch)) ? "not_japanese" : "empty";
  if (letters.filter(isJapanese).length / letters.length < MIN_JAPANESE) return "not_japanese";
  if (chars.length > MAX_CHARS) return "too_long";
  return null;
}

/**
 * 隠した言葉を反映した、モデルに渡す文を作る。
 * hidden は「言葉の開始位置 → 隠し方」。redact は伏せ字に置きかえ、remove は取りのぞく。
 */
export function conceal(words, hidden) {
  let out = "";
  let redacting = false;
  for (const word of words) {
    const manner = hidden.get(word.start);
    if (!manner) out += word.text;
    else if (manner === "redact" && !redacting) out += REDACTION; // 続けて隠した言葉は、ひと続きの伏せ字にする
    redacting = manner === "redact";
  }
  return out;
}

export class Detector {
  constructor({ ort, session, tokenizer, manifest }) {
    this.ort = ort;
    this.session = session;
    this.tokenizer = tokenizer;
    this.targets = manifest.targets;
    this.temperature = manifest.targets.map((t) => manifest.temperature[t]);
    this.segmenter = globalThis.Intl?.Segmenter ? new Intl.Segmenter("ja", { granularity: "word" }) : null;
    this.memo = new Map();
  }

  encode(text) {
    const { ids, tokens } = this.tokenizer.encode(text);
    const cut = ids.length > MAX_TOKENS;
    return { ids: cut ? [...ids.slice(0, MAX_TOKENS - 1), EOS] : ids, tokens };
  }

  /** モデルが読む単位（トークン）を、本文の位置つきで返す。バイトに割れた文字はまとめる。 */
  pieces(text) {
    const { ids, tokens } = this.encode(text);
    const encoder = new TextEncoder();
    const bounds = []; // バイト位置 → 文字位置
    let index = 0;
    for (const ch of text) {
      for (let k = encoder.encode(ch).length, first = true; k > 0; k--, first = false) bounds.push(first ? index : -1);
      index += ch.length;
    }
    bounds.push(text.length);
    const out = [];
    let at = 0;
    for (let i = 1; i < tokens.length - 1; i++) {
      const byte = /^<0x[0-9A-F]{2}>$/.test(tokens[i]);
      const size = byte ? 1 : encoder.encode(tokens[i].replaceAll("▁", " ")).length;
      if (bounds[at] === -1 && out.length) out.at(-1).ids.push(ids[i]);
      else out.push({ start: bounds[at], ids: [ids[i]] });
      at += size;
    }
    out.forEach((piece, i) => {
      piece.end = out[i + 1]?.start ?? text.length;
      piece.text = text.slice(piece.start, piece.end);
    });
    return out;
  }

  /** 画面で扱う「言葉」。トークンの切れ目と、辞書による単語の切れ目が一致する所だけで切る。 */
  words(text) {
    let cuts = new Set(this.pieces(text).map((p) => p.start));
    if (this.segmenter) {
      const dictionary = new Set([...this.segmenter.segment(text)].map((s) => s.index));
      cuts = new Set([...cuts].filter((c) => dictionary.has(c)));
    }
    const starts = [...cuts].sort((a, b) => a - b);
    return starts.map((start, i) => {
      const part = text.slice(start, starts[i + 1] ?? text.length);
      return { start, text: part, solid: /[\p{L}\p{N}]/u.test(part) };
    });
  }

  async logits(texts) {
    const need = [...new Set(texts)].filter((t) => !this.memo.has(t));
    if (need.length) {
      const encoded = need.map((t) => this.encode(t).ids);
      const width = Math.max(...encoded.map((e) => e.length));
      const ids = new BigInt64Array(need.length * width).fill(BigInt(PAD));
      const mask = new BigInt64Array(need.length * width);
      encoded.forEach((row, r) =>
        row.forEach((id, c) => {
          ids[r * width + c] = BigInt(id);
          mask[r * width + c] = 1n;
        }),
      );
      const shape = [need.length, width];
      const { logits } = await this.session.run({
        input_ids: new this.ort.Tensor("int64", ids, shape),
        attention_mask: new this.ort.Tensor("int64", mask, shape),
      });
      need.forEach((t, r) => {
        const row = logits.data.subarray(r * 18, r * 18 + 18);
        this.memo.set(t, this.targets.map((_, k) => Array.from(row.subarray(k * 3, k * 3 + 3))));
      });
      logits.dispose?.();
    }
    const out = texts.map((t) => this.memo.get(t));
    if (this.memo.size > 600) this.memo.clear(); // 本文を長く持ち続けない
    return out;
  }

  /** 一度だけ通読して、六つの対象それぞれの確率を返す。hidden があれば、隠したあとの文を読む。 */
  async read(text, hidden = new Map()) {
    const words = this.words(text);
    const given = conceal(words, hidden);
    const scope = outOfScope(given);
    if (scope) return { scope, given, words, pieces: [], verdicts: [] };
    const pieces = this.pieces(given).map(({ ids, text }) => ({ ids, text }));
    const [rows] = await this.logits([given]);
    const verdicts = rows.map((row, k) => {
      const scaled = row.map((v) => v / this.temperature[k]);
      const top = Math.max(...scaled);
      const exp = scaled.map((v) => Math.exp(v - top));
      const sum = exp.reduce((a, b) => a + b);
      return { label: row.indexOf(Math.max(...row)), probs: exp.map((v) => v / sum) };
    });
    return { scope: null, given, words, pieces, verdicts };
  }

  /**
   * 判定を支えている言葉を探す。
   * モデルは該当箇所を返さないので、言葉を一つ外しては読み直し、判定がいちばん弱まるものを選ぶ。
   * それで判定が変わらなければ、外したまま次の一つを探す。
   */
  async explain(text, target, { hidden = new Map(), alive = () => true, onProbe = () => {}, batch = 4, limit = 4 } = {}) {
    const words = this.words(text);
    const [base] = await this.logits([conceal(words, hidden)]);
    const label = base[target].indexOf(Math.max(...base[target]));
    const margin = (rows) => rows[target][label] - Math.max(...rows[target].filter((_, j) => j !== label));
    const removed = new Set();
    const rounds = [];
    const without = (starts) =>
      conceal(words, new Map([...hidden, ...[...removed, ...starts].map((s) => [s, "remove"])]));
    const open = (w) => w.solid && !removed.has(w.start) && !hidden.has(w.start);

    const scan = async (groups, report) => {
      const scores = [];
      for (let i = 0; i < groups.length; i += batch) {
        if (!alive()) return null;
        const part = groups.slice(i, i + batch);
        const texts = part.map(without);
        // 外した結果が空になる文は、モデルに読ませない
        const usable = texts.filter((t) => !outOfScope(t));
        const results = new Map(usable.length ? (await this.logits(usable)).map((r, j) => [usable[j], r]) : []);
        part.forEach((g, j) => scores.push(results.has(texts[j]) ? margin(results.get(texts[j])) : Infinity));
        if (report) onProbe(part.map((g, j) => ({ start: g[0], margin: scores[i + j] })));
        await new Promise((r) => setTimeout(r)); // 途中で新しい文が来たら、そちらを先に読む
      }
      return scores;
    };
    const lowest = (scores) => scores.indexOf(Math.min(...scores));

    for (let step = 0; step < limit; step++) {
      let pool = words.filter(open).map((w) => [w.start]);
      if (pool.length > 18) {
        // 長い文は、句読点で区切ったまとまりを先に外して、効いている所をしぼる
        const clauses = [[]];
        for (const w of words) {
          if (open(w)) clauses.at(-1).push(w.start);
          if (/[、。！？!?\n]/.test(w.text) && clauses.at(-1).length) clauses.push([]);
        }
        const groups = clauses.filter((c) => c.length);
        if (groups.length > 1) {
          const scores = await scan(groups, false);
          if (!scores) return null;
          pool = groups[lowest(scores)].map((s) => [s]);
        }
      }
      if (!pool.length) break;
      const scores = await scan(pool, true);
      if (!scores) return null;
      const best = lowest(scores);
      if (!Number.isFinite(scores[best])) break;
      rounds.push({
        before: margin((await this.logits([without([])]))[0]),
        scores: pool.map(([start], i) => ({ start, margin: scores[i] })),
        removed: pool[best][0],
      });
      removed.add(pool[best][0]);
      if (scores[best] < 0) return { target, label, starts: [...removed], rounds, settled: true };
    }
    return { target, label, starts: [...removed], rounds, settled: false };
  }
}
