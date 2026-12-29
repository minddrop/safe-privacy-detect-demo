import { createScene } from "./scene.js";
import { MISS, PAIRS, SAMPLES } from "./samples.js";

const DETECTED = 0;
const NOT_DETECTED = 1;
const ABSTAIN = 2;
const LABELS = ["明記あり", "明記なし", "保留"];
const TARGETS = [
  { name: "氏名", phrase: "氏名", missed: 0.5 },
  { name: "健康", phrase: "健康のこと", missed: 3.7 },
  { name: "犯罪歴", phrase: "犯罪歴", missed: 3.0 },
  { name: "本籍", phrase: "本籍", missed: 3.8 },
  { name: "労働組合", phrase: "労働組合のこと", missed: 5.03, over: true },
  { name: "信条", phrase: "信条", missed: 4.4 },
];
const SCOPE = {
  empty: "まだ、何も書かれていません。",
  not_japanese: "日本語の文だけを読みます。",
  too_long: "長すぎて読めません。800文字までです。",
};

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const surface = $("surface");
const message = $("message");
const mirror = $("mirror");
const field = $("text");
const depth = $("depth");
const calm = matchMedia("(prefers-reduced-motion: reduce)");

const state = {
  text: "",
  words: [], // {start, text, solid, node, lit, clear, blink}
  known: false, // words がモデルの切り方になっているか
  hidden: new Map(),
  result: null,
  evidence: new Map(),
  chosen: null,
  round: 0,
  settled: true,
  ms: null,
  job: 0,
};
let baked = {};
let engine = "idle"; // idle → loading → ready
let waiting = false; // モデルの読み込みを待っている文がある
const manner = () => document.querySelector("input[name=manner]:checked").value;
const hiding = () => message.classList.contains("hiding");

/* ── モデル ── */

const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });

function wake() {
  if (engine !== "idle") return;
  engine = "loading";
  $("load").hidden = true;
  $("engine-bar").hidden = false;
  $("engine-text").textContent = "モデルを読み込んでいます。";
  worker.postMessage({ type: "load" });
}

worker.onmessage = ({ data }) => {
  if (data.type === "cached" && data.yes) wake();
  if (data.type === "progress") {
    const mb = (n) => Math.round(n / 1e6);
    $("engine-bar").value = data.received / data.total;
    $("engine-text").textContent = `モデルを読み込んでいます。${mb(data.received)} / ${mb(data.total)} MB`;
  }
  if (data.type === "waking") {
    $("engine-bar").value = 1;
    $("engine-text").textContent = "モデルを起こしています。";
  }
  if (data.type === "ready") {
    engine = "ready";
    $("engine-bar").hidden = true;
    describeEngine();
    if (waiting) read();
  }
  if (data.type === "failed") {
    engine = "idle";
    $("engine-bar").hidden = true;
    $("load").hidden = false;
    $("load").textContent = "もう一度読み込む";
    $("engine-text").textContent = `モデルを読み込めませんでした（${data.reason}）。見本の文は、このまま読めます。`;
  }
  if (data.id !== state.job) return;
  if (data.type === "result") {
    state.ms = data.result.scope ? null : data.ms;
    show(data.result);
    describeEngine();
  }
  if (data.type === "probe") blink(data.probes.map((p) => p.start));
  if (data.type === "evidence") support(data.evidence);
  if (data.type === "settled") settle();
  if (data.type === "error") $("finding").textContent = "読む途中で止まりました。もう一度書いてみてください。";
};

function describeEngine() {
  if (engine !== "ready") return;
  const time = state.ms == null ? "" : `いまの文は ${Math.round(state.ms)} ミリ秒で読みました。`;
  $("engine-text").textContent = `モデルは、この端末の中で動いています。${time}`;
}

/* ── 読む ── */

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function read() {
  const job = ++state.job;
  const hidden = [...state.hidden].sort((a, b) => a[0] - b[0]);
  const saved = baked[JSON.stringify([state.text, hidden])];
  waiting = false;
  if (saved) {
    state.ms = null;
    show(saved.result);
    replay(job, saved.evidence);
  } else if (engine === "ready") {
    worker.postMessage({ type: "read", id: job, text: state.text, hidden, explain: true });
  } else if (!state.text.trim()) {
    show({ scope: "empty", given: "", words: [], pieces: [], verdicts: [] });
    settle();
  } else {
    waiting = true;
    surface.classList.add("stale");
    $("finding").textContent = "モデルを待っています。";
    $("because").textContent = "読み込みが終わると、この文を読みます。";
    $("hide-evidence").hidden = $("manner").hidden = true;
    wake();
  }
}

/** 計算済みの見本でも、言葉を一つずつ外して確かめた順をそのまま見せる。 */
async function replay(job, evidence) {
  for (const found of evidence) {
    for (const round of calm.matches ? [] : found.rounds) {
      for (const { start } of round.scores) {
        if (job !== state.job) return;
        blink([start]);
        await wait(38);
      }
    }
    if (job !== state.job) return;
    support(found);
  }
  if (job === state.job) settle();
}

function show(result) {
  state.result = result;
  state.evidence = new Map();
  state.settled = false;
  state.round = 0;
  state.chosen = result.verdicts.findIndex((v) => v.label !== NOT_DETECTED);
  if (state.chosen < 0) state.chosen = null;
  setWords(result.words, true);
  surface.classList.remove("stale");
  render();
}

function support(found) {
  state.evidence.set(found.target, found);
  render();
}

function settle() {
  state.settled = true;
  render();
}

/* ── 言葉 ── */

function setWords(words, known) {
  const before = new Map(state.words.map((w) => [`${w.start}:${w.text}`, w]));
  state.known = known;
  state.words = words.map((w) => {
    const old = before.get(`${w.start}:${w.text}`);
    return { ...w, lit: old?.lit ?? 0, clear: old?.clear ?? 0, blink: 0 };
  });
  mirror.replaceChildren(
    ...state.words.map((w) => (w.node = el("span", { textContent: w.text }))),
    "\u200b",
  );
  dress();
  measure();
}

/** 隠すときだけ、言葉を押せるようにする。 */
function dress() {
  const active = hiding();
  mirror.toggleAttribute("aria-hidden", !active);
  if (!active) mirror.setAttribute("aria-hidden", "true");
  for (const w of state.words) {
    w.node.dataset.start = w.start;
    w.node.toggleAttribute("data-hidden", state.hidden.has(w.start));
    if (active && w.solid && state.known) {
      w.node.setAttribute("role", "button");
      w.node.tabIndex = 0;
      w.node.setAttribute("aria-pressed", state.hidden.has(w.start));
      w.node.setAttribute("aria-label", `${w.text}${state.hidden.has(w.start) ? "を戻す" : "を隠す"}`);
    } else {
      for (const name of ["role", "tabindex", "aria-pressed", "aria-label"]) w.node.removeAttribute(name);
    }
  }
}

function blink(starts) {
  for (const w of state.words) if (starts.includes(w.start)) w.blink = 1;
}

function toggle(start) {
  if (state.hidden.has(start)) state.hidden.delete(start);
  else state.hidden.set(start, manner());
  const w = state.words.find((x) => x.start === start);
  if (w?.x != null) ripple(w.x, 14, 1.1);
  dress();
  read();
}

mirror.addEventListener("click", ({ target }) => {
  const node = target.closest("[role=button]");
  if (node) toggle(Number(node.dataset.start));
});
mirror.addEventListener("keydown", (event) => {
  const node = event.target.closest("[role=button]");
  if (!node || (event.key !== "Enter" && event.key !== " ")) return;
  event.preventDefault();
  toggle(Number(node.dataset.start));
});

/* ── 書く ── */

let timer = 0;
let composing = false;

function setText(text) {
  state.text = text;
  if (field.value !== text) field.value = text;
  state.hidden.clear();
  const count = [...text].length;
  message.classList.toggle("long", count > 40 && count <= 100);
  message.classList.toggle("longer", count > 100);
  for (const button of $("samples").children) button.setAttribute("aria-pressed", button.value === text);
}

field.addEventListener("input", () => {
  setText(field.value);
  state.evidence = new Map();
  setWords(field.value ? [{ start: 0, text: field.value, solid: false }] : [], false);
  const last = glyphs.at(-1);
  if (last) ripple(last.x + 14, 10 + Math.random() * 14, 0.8);
  state.job++;
  surface.classList.add("stale");
  clearTimeout(timer);
  if (!composing) timer = setTimeout(read, 280);
});
field.addEventListener("compositionstart", () => {
  composing = true;
  clearTimeout(timer);
  message.classList.add("composing");
});
field.addEventListener("compositionend", () => {
  composing = false;
  message.classList.remove("composing");
  clearTimeout(timer);
  timer = setTimeout(read, 280);
});

function setMode(hide) {
  message.classList.toggle("hiding", hide);
  $("mode-write").setAttribute("aria-pressed", !hide);
  $("mode-hide").setAttribute("aria-pressed", hide);
  dress();
  measure();
  render();
}
$("mode-write").onclick = () => {
  setMode(false);
  field.focus();
};
$("mode-hide").onclick = () => setMode(true);

function open(text) {
  clearTimeout(timer);
  setText(text);
  setMode(false);
  read();
}

$("samples").append(
  ...SAMPLES.map(({ name, text }) => el("button", { type: "button", textContent: name, value: text, onclick: () => open(text) })),
);

$("hide-evidence").onclick = () => {
  const found = state.evidence.get(state.chosen);
  if (!found) return;
  for (const start of found.starts) {
    state.hidden.set(start, manner());
    const w = state.words.find((x) => x.start === start);
    if (w?.x != null) ripple(w.x, 14, 1.2);
  }
  setMode(true);
  read();
};
$("restore").onclick = () => {
  state.hidden.clear();
  dress();
  read();
};
$("manner").onchange = () => {
  if (!state.hidden.size) return;
  for (const start of state.hidden.keys()) state.hidden.set(start, manner());
  read();
};
$("load").onclick = wake;
$("forget").onclick = async () => {
  await globalThis.caches?.delete("safe-privacy-detect-ja-70m").catch(() => {});
  $("forget").textContent = "消しました";
  $("forget").disabled = true;
};

/* ── 見せる ── */

const quote = (starts) =>
  starts
    .slice()
    .sort((a, b) => a - b)
    .map((s) => state.words.find((w) => w.start === s)?.text ?? "");
const list = (items) => items.join(items.length > 2 ? "、" : "と");

const labels = TARGETS.map((target, i) => {
  const button = el("button", { type: "button", onclick: () => choose(i) });
  button.append(el("b", { textContent: target.name }), el("span"));
  depth.append(button);
  return button;
});

function choose(i) {
  state.chosen = i;
  state.round = 0;
  render();
}

function render() {
  const { result, evidence, chosen } = state;
  if (!result) return;
  const { verdicts, scope } = result;

  labels.forEach((button, i) => {
    const verdict = verdicts[i];
    button.dataset.label = verdict?.label ?? NOT_DETECTED;
    button.disabled = !verdict;
    button.setAttribute("aria-pressed", chosen === i);
    button.lastChild.replaceChildren(verdict ? LABELS[verdict.label] : "—", ...(verdict ? [el("i", { textContent: percent(verdict.probs[verdict.label]) })] : []));
  });

  // 見つかったこと
  const of = (label) => TARGETS.filter((_, i) => verdicts[i]?.label === label).map((t) => t.phrase);
  const [found, unsure] = [of(DETECTED), of(ABSTAIN)];
  let finding = SCOPE[scope] ?? "";
  if (!scope) {
    if (found.length) finding = `${list(found)}が書かれています。`;
    if (found.length && unsure.length) finding += `${list(unsure)}にも触れていますが、決められません。`;
    else if (unsure.length) finding = `${list(unsure)}に触れています。けれど、文面だけでは決められません。`;
    else if (!found.length) finding = "六つのうち、書かれているものは見つかりません。";
  }
  if ($("finding").textContent !== finding) $("finding").textContent = finding;

  // その理由
  const because = $("because");
  const reason = evidence.get(chosen);
  const mark = (words) => words.flatMap((w, i) => [i ? "と" : "", "「", el("mark", { textContent: w }), "」"]);
  because.replaceChildren();
  if (scope) because.textContent = "";
  else if (!found.length && !unsure.length) because.textContent = "見つからないことは、書かれていないことの保証ではありません。";
  else if (chosen != null && verdicts[chosen].label === NOT_DETECTED) because.textContent = `${TARGETS[chosen].phrase}は、書かれているとは読まれませんでした。`;
  else if (!reason) because.textContent = state.settled ? "" : "言葉を一つずつ外して、確かめています。";
  else if (reason.settled) because.append(...mark(quote(reason.starts)), `を外すと、${TARGETS[chosen].name}の判定は変わります。`);
  else if (!reason.rounds.length) because.textContent = "これ以上外すと、読む言葉が残りません。";
  else because.textContent = `いくつかの言葉を外しても、${TARGETS[chosen].name}の判定は変わりません。`;
  const long = [...state.text].length;
  if (!scope && long > 200) because.append(` 200文字を超えています（${long}文字）。この長さでの精度は、確かめられていません。`);

  const ready = Boolean(reason?.settled && verdicts[chosen]?.label !== NOT_DETECTED);
  $("hide-evidence").hidden = !ready;
  $("restore").hidden = !state.hidden.size;
  $("manner").hidden = !ready && !state.hidden.size;
  $("given").hidden = !state.hidden.size;
  $("given").textContent = `モデルが読んだ文：${result.given || "（何も残っていません）"}`;

  // 効いている言葉
  const lit = new Set([...evidence.values()].flatMap((e) => (e.settled ? e.starts : [])));
  mirror.classList.toggle("known", lit.size > 0);
  for (const w of state.words) {
    w.target = lit.has(w.start) ? 1 : 0;
    w.node.classList.toggle("lit", lit.has(w.start));
  }
  drawTokens();
  drawMatrix();
  drawHang();
  hangThreads();
  stir();
}

const percent = (p) => (p > 0.999 ? "99.9%+" : `${(p * 100).toFixed(1)}%`);

function drawTokens() {
  const { pieces } = state.result;
  const item = (text, id, edge) => el("li", { className: edge ? "edge" : "" }, text, el("i", { textContent: id }));
  $("tokens").replaceChildren(
    item("始", 1, true),
    ...pieces.map((p) => item(p.text.replaceAll("\n", "↵"), p.ids.join(" "))),
    item("終", 2, true),
  );
}

function drawMatrix() {
  const rows = TARGETS.map((target, i) => {
    const verdict = state.result.verdicts[i];
    const row = el("tr", {}, el("th", { scope: "row", textContent: target.name }));
    for (let j = 0; j < 3; j++) {
      const p = verdict?.probs[j] ?? 0;
      const top = verdict?.label === j;
      const cell = el("td", { textContent: verdict ? p.toFixed(3) : "—", className: top ? `top${j === NOT_DETECTED ? "" : " person"}` : "" });
      cell.style.setProperty("--p", p);
      row.append(cell);
    }
    return row;
  });
  $("matrix").tBodies[0].replaceChildren(...rows);
}

function drawHang() {
  const found = state.evidence.get(state.chosen);
  const title = $("hang-title");
  $("hang-scroll").hidden = !found?.rounds.length;
  $("rounds").replaceChildren();
  if (!found) {
    const { verdicts } = state.result;
    if (!verdicts.some((v) => v.label !== NOT_DETECTED)) title.textContent = "いまの文には、支えを確かめる判定がありません。見本を選ぶと、ここに出ます。";
    else if (verdicts[state.chosen]?.label === NOT_DETECTED) title.textContent = `${TARGETS[state.chosen].name}は「明記なし」なので、支えている言葉はありません。`;
    else title.textContent = "言葉を一つずつ外しています。";
    return;
  }
  const verdict = LABELS[found.label];
  title.textContent = `${TARGETS[found.target].name}の「${verdict}」`;
  if (!found.rounds.length) {
    title.textContent += "。これ以上外すと、読む言葉が残りません。";
    return;
  }
  if (found.rounds.length > 1) {
    $("rounds").append(
      ...found.rounds.map((_, i) => {
        const button = el("button", { type: "button", textContent: `${i + 1}語め`, onclick: () => ((state.round = i), drawHang()) });
        button.setAttribute("aria-pressed", state.round === i);
        return button;
      }),
    );
  }
  const round = found.rounds[Math.min(state.round, found.rounds.length - 1)];
  const scores = round.scores.filter((s) => Number.isFinite(s.margin));
  const deepest = Math.max(round.before * 1.18, ...scores.map((s) => round.before - s.margin));
  const line = el("li", { className: "line" }, el("span", { textContent: "ここを越えると、判定が変わる" }));
  line.style.setProperty("--at", round.before / deepest);
  $("hang").replaceChildren(
    ...scores.map((s) => {
      const text = state.words.find((w) => w.start === s.start)?.text ?? "";
      const name = [...text].length > 8 ? `${[...text].slice(0, 7).join("")}…` : text;
      const node = el("li", { className: s.start === round.removed ? "lit" : "" }, el("b", { textContent: name }), el("i"));
      node.style.setProperty("--d", Math.max(0, round.before - s.margin) / deepest);
      const effect = s.margin < 0 ? "外すと判定が変わる" : `外すと判定の余裕は ${round.before.toFixed(1)} から ${s.margin.toFixed(1)} へ`;
      node.title = `「${text}」を${effect}`;
      return node;
    }),
    line,
  );
}

const attempt = (text, target) => {
  const verdicts = baked[JSON.stringify([text, []])].result.verdicts;
  const label = verdicts[target].label;
  const button = el("button", { type: "button", className: "try", onclick: () => (open(text), scrollTo({ top: 0 })) });
  const tag = el("em", { textContent: LABELS[label] });
  tag.dataset.label = label;
  button.append(el("span", { textContent: text }), tag);
  return button;
};

function drawPages() {
  $("pairs").append(
    ...PAIRS.map(({ title, note, texts }) => {
      const spoken = texts.flatMap((t) => baked[JSON.stringify([t, []])].result.verdicts.map((v, i) => (v.label === NOT_DETECTED ? -1 : i)));
      const target = spoken.find((i) => i >= 0);
      return el("article", { className: "pair" }, el("h3", { textContent: title }), el("p", { textContent: note }), ...texts.map((t) => attempt(t, target)));
    }),
  );
  $("miss").append(attempt(MISS, 1));
  const goal = el("li", { className: "goal" }, el("span"), el("div", { className: "track" }, el("span", { textContent: "目標 5%" })));
  $("rates").append(
    goal,
    ...TARGETS.map(({ name, missed, over }) => {
      const row = el("li", { className: over ? "over" : "" }, el("span", { textContent: name }), el("div", { className: "track" }), el("b", { textContent: `${missed.toFixed(1)}%` }));
      row.style.setProperty("--r", missed);
      return row;
    }),
  );
}

/* ── 水面 ── */

const scene = createScene($("scene"));
document.documentElement.classList.toggle("flat", !scene);
let glyphs = [];
let font = "";
let ascent = 0.88;
let dirty = true;
let layout = { width: 0, height: 0, level: 0, squash: 1 };
const lamps = TARGETS.map(() => ({ x: 0, y: 0, now: 0 }));
const clock = () => performance.now() / 1000;
const ripple = (x, d, strength) => !calm.matches && scene?.drop(x, d, clock(), strength);

/** 文字の位置を画面から測り、同じ場所に映り込みを描けるようにする。 */
function measure() {
  const frame = surface.getBoundingClientRect();
  const box = message.getBoundingClientRect();
  const style = getComputedStyle(mirror);
  font = `900 ${style.fontSize} ${style.fontFamily}`;
  const pen = (measure.pen ??= document.createElement("canvas").getContext("2d"));
  pen.font = font;
  const m = pen.measureText("水");
  ascent = m.fontBoundingBoxAscent / (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent);

  glyphs = [];
  const range = document.createRange();
  for (const w of state.words) {
    const node = w.node.firstChild;
    let index = 0;
    let [left, right, top] = [Infinity, -Infinity, Infinity];
    for (const ch of w.text) {
      range.setStart(node, index);
      range.setEnd(node, (index += ch.length));
      const r = range.getClientRects()[0];
      if (!r || !r.width || !ch.trim()) continue;
      const x = r.left - frame.left;
      const y = r.top - frame.top;
      glyphs.push({ ch, x, y: y + r.height * ascent, word: w });
      // 糸は、言葉の最後の行から垂らす
      if (y > top + 4) [left, right] = [Infinity, -Infinity];
      [left, right, top] = [Math.min(left, x), Math.max(right, r.right - frame.left), y];
    }
    w.x = Number.isFinite(left) ? (left + right) / 2 : null;
    w.top = top;
  }

  const level = Math.round(box.bottom - frame.top);
  const pool = Math.min(132, Math.max(84, innerHeight * 0.13));
  const lines = box.height - parseFloat(getComputedStyle(message).paddingTop);
  const squash = Math.min(0.9, pool / Math.max(1, lines));
  const next = { width: Math.round(frame.width), height: Math.round(frame.height), level, squash };
  if (Object.keys(next).some((k) => next[k] !== layout[k])) {
    layout = next;
    surface.style.setProperty("--level", `${level}px`);
    scene?.resize(next.width, next.height, level, squash);
  }
  dirty = true;
  stir();
}

function labelTop(i) {
  // 浮き沈みの途中ではなく、落ち着く先を使う
  const button = labels[i];
  const sink = { 0: 0, 1: 1, 2: 0.42 }[button.dataset.label];
  const travel = parseFloat(getComputedStyle(depth).getPropertyValue("--travel"));
  const zone = depth.getBoundingClientRect();
  const frame = surface.getBoundingClientRect();
  return { x: zone.left - frame.left + button.offsetLeft - depth.offsetLeft + button.offsetWidth / 2, y: zone.top - frame.top + sink * travel };
}

function hangThreads() {
  const paths = [];
  for (const [target, found] of state.evidence) {
    if (!found.settled) continue;
    const end = labelTop(target);
    for (const start of found.starts) {
      const w = state.words.find((x) => x.start === start);
      if (w?.x == null) continue;
      const y = layout.level + (layout.level - w.top) * layout.squash + 2;
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      const drop = Math.max(12, end.y - 8 - y);
      path.setAttribute("d", `M${w.x} ${y}C${w.x} ${y + drop * 0.62} ${end.x} ${end.y - 8 - drop * 0.55} ${end.x} ${end.y - 8}`);
      path.setAttribute("pathLength", 1);
      if (target === state.chosen) path.setAttribute("class", "chosen");
      paths.push(path);
    }
  }
  const key = paths.map((p) => p.outerHTML).join("");
  if (hangThreads.key !== key) $("threads").replaceChildren(...paths);
  hangThreads.key = key;
  labels.forEach((_, i) => Object.assign(lamps[i], labelTop(i)));
}

let visible = true;
let frameId = 0;
let last = 0;
let rain = 0;
let pulse = 0;
let slow = 0;

function tick(now) {
  frameId = 0;
  const step = Math.min(0.1, (now - last) / 1000);
  if (now - last < 30) return stir();
  // 描くのが追いつかない端末では、水面の細かさを落とす
  slow = now - last > 75 && now - last < 1000 ? slow + 1 : 0;
  last = now;
  if (slow > 8 && scene && scene.state.quality > 0.4) {
    slow = 0;
    scene.state.quality *= 0.7;
    layout.width = 0;
    measure();
  }
  const t = now / 1000;
  const ease = calm.matches ? 1 : 1 - Math.exp(-step * 5);
  let moving = false;
  for (const w of state.words) {
    const clear = state.hidden.has(w.start) ? 1 : 0;
    const lit = w.target ?? 0;
    w.blink = Math.max(0, w.blink - step * 4.5);
    const before = w.clear + w.lit + w.shown;
    w.clear += (clear - w.clear) * ease;
    w.lit += (lit - w.lit) * ease;
    if (Math.abs(clear - w.clear) < 0.004) w.clear = clear;
    if (Math.abs(lit - w.lit) < 0.004) w.lit = lit;
    w.shown = Math.max(w.clear, w.blink * 0.8);
    if (before !== w.clear + w.lit + w.shown) {
      moving = true;
      if (scene) w.node.style.opacity = 1 - w.shown;
    }
  }
  if (scene) {
    if (moving || dirty) {
      scene.write(font, glyphs.map((g) => ({ ch: g.ch, x: g.x, y: g.y, plain: (1 - g.word.lit) * (1 - g.word.shown), lit: g.word.lit * (1 - g.word.shown), clear: g.word.shown })));
      dirty = false;
    }
    if (!calm.matches && t > rain) {
      rain = t + 0.25 + Math.random() * 0.8;
      const reach = layout.height - layout.level;
      scene.drop(Math.random() * layout.width, 6 + Math.random() ** 1.6 * reach * 0.8, t, 0.25 + Math.random() * 0.4);
    }
    // 伏せても「保留」が残るとき、見えない言葉の足もとに波紋が立つ
    if (!calm.matches && t > pulse && state.hidden.size && state.result?.verdicts.some((v) => v.label === ABSTAIN)) {
      pulse = t + 1.5;
      for (const w of state.words) if (state.hidden.has(w.start) && w.x != null) scene.drop(w.x, 9, t, 1.15);
    }
    lamps.forEach((lamp, i) => {
      const goal = [1, 0, 0.4][labels[i].dataset.label] ?? 0;
      lamp.now += (goal - lamp.now) * ease * 0.6;
      scene.lamp(i, lamp.x, lamp.y + 56, lamp.now);
      if (Math.abs(goal - lamp.now) > 0.01) moving = true;
    });
    scene.draw(t, calm.matches);
  }
  if (moving || (scene && !calm.matches)) stir();
}
function stir() {
  if (!frameId && visible && !document.hidden) frameId = requestAnimationFrame(tick);
}
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
  stir();
}).observe(surface);
document.addEventListener("visibilitychange", stir);
const refit = () => {
  measure();
  if (state.result) hangThreads();
};
new ResizeObserver(refit).observe(surface);
calm.addEventListener("change", stir);

/* ── はじめる ── */

baked = await (await fetch(new URL("../model/samples.json", import.meta.url))).json();
drawPages();
setText(SAMPLES[0].text);
read();
document.fonts.ready.then(refit);
if (matchMedia("(hover: hover) and (pointer: fine)").matches) {
  // 書きかえられることが分かるように、文の終わりにカーソルを置いておく
  field.focus({ preventScroll: true });
  field.setSelectionRange(field.value.length, field.value.length);
}
worker.postMessage({ type: "cached" });
