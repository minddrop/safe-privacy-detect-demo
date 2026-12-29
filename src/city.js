// 水辺の街の遠景を描く。写真ではなく、霧に沈んだ輪郭だけ。
// 文字を読む邪魔をしないよう、中央は低く明るく、両端ほど高く近い。

function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const css = (c, alpha = 1) => `rgb(${c[0]} ${c[1]} ${c[2]} / ${alpha})`;

export const HAZE = [226, 226, 211];
const ZENITH = [158, 178, 172];
const NEAR = [96, 120, 115];

export function drawCity(width, height, scale) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const g = canvas.getContext("2d");
  g.scale(scale, scale);
  const rnd = random(1129);
  const unit = Math.max(0.62, Math.min(1.25, width / 1200));

  const sky = g.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, css(ZENITH));
  sky.addColorStop(0.55, css(mix(ZENITH, HAZE, 0.72)));
  sky.addColorStop(1, css(HAZE));
  g.fillStyle = sky;
  g.fillRect(0, 0, width, height);
  const sun = g.createRadialGradient(width * 0.6, height * 0.62, 0, width * 0.6, height * 0.62, width * 0.42);
  sun.addColorStop(0, "rgb(246 236 212 / .85)");
  sun.addColorStop(1, "rgb(246 236 212 / 0)");
  g.fillStyle = sun;
  g.fillRect(0, 0, width, height);

  const LAYERS = 5;
  for (let layer = 0; layer < LAYERS; layer++) {
    const near = layer / (LAYERS - 1);
    const body = mix(HAZE, NEAR, 0.1 + near ** 1.5 * 0.8);
    const roofs = [];
    let x = -30;
    while (x < width + 30) {
      const w = (24 + rnd() * 46 + near * 38) * unit;
      const side = Math.abs(((x + w / 2) / width) * 2 - 1.12); // 開けた所を、少し右へ寄せる
      const edge = Math.min(1, Math.max(0, (side - 0.22 - near * 0.34) / 0.6));
      const tall = (0.13 + 0.17 * rnd()) * (1 - near * 0.62) + edge ** 1.25 * (0.34 + near * 0.42 + rnd() * 0.24);
      const h = Math.max(near > 0.6 ? 7 : 12, tall * height);
      building(x, w, h, near, body, edge);
      roofs.push([x + w / 2, height - h]);
      x += w * (0.9 + rnd() * (0.12 + near * 0.35));
    }
    if (near > 0.45) cables(roofs, body, near);
    // 層のあいだに溜まる霧
    const fog = g.createLinearGradient(0, height * 0.25, 0, height);
    fog.addColorStop(0, css(HAZE, 0));
    fog.addColorStop(1, css(HAZE, 0.62 - near * 0.34));
    g.fillStyle = fog;
    g.fillRect(0, 0, width, height);
    // 高い所は、低い雲に消えていく
    const cloud = g.createLinearGradient(0, 0, 0, height * 0.66);
    cloud.addColorStop(0, css(mix(ZENITH, HAZE, 0.2), 0.5));
    cloud.addColorStop(0.45, css(mix(ZENITH, HAZE, 0.5), 0.34));
    cloud.addColorStop(1, css(HAZE, 0));
    g.fillStyle = cloud;
    g.fillRect(0, 0, width, height * 0.66);
  }
  shore();

  /** 岸の杭と、つながれた舟。街の大きさは、これで分かる。 */
  function shore() {
    const dark = mix(NEAR, [30, 46, 47], 0.4);
    g.strokeStyle = css(dark, 0.9);
    g.lineCap = "round";
    const pile = (x, h, lean) => {
      g.lineWidth = 2.6 * unit;
      g.beginPath();
      g.moveTo(x, height + 2);
      g.lineTo(x + lean, height - h * unit);
      g.stroke();
    };
    const x = width * 0.8;
    pile(x - 78 * unit, 24, 1);
    pile(x + 96 * unit, 31, -2);
    pile(x + 110 * unit, 20, 1);
    g.lineWidth = 0.8;
    g.beginPath();
    g.moveTo(x - 77 * unit, height - 20 * unit);
    g.quadraticCurveTo(x - 64 * unit, height - 5 * unit, x - 46 * unit, height - 10 * unit);
    g.stroke();
    g.fillStyle = css(dark);
    g.beginPath();
    g.moveTo(x - 50 * unit, height - 11 * unit);
    g.quadraticCurveTo(x, height - 4 * unit, x + 56 * unit, height - 13 * unit);
    g.quadraticCurveTo(x + 46 * unit, height + 1, x + 34 * unit, height + 2);
    g.lineTo(x - 36 * unit, height + 2);
    g.closePath();
    g.fill();
    g.beginPath();
    g.moveTo(x - 6 * unit, height - 6 * unit);
    g.lineTo(x - 4 * unit, height - 17 * unit);
    g.quadraticCurveTo(x + 14 * unit, height - 23 * unit, x + 36 * unit, height - 19 * unit);
    g.lineTo(x + 38 * unit, height - 7 * unit);
    g.closePath();
    g.fill();
    g.fillStyle = css(mix(HAZE, NEAR, 0.35), 0.9);
    g.fillRect(x + 3 * unit, height - 15.5 * unit, 8 * unit, 5 * unit);
    g.lineWidth = 1.4 * unit;
    g.beginPath();
    g.moveTo(x - 26 * unit, height - 8 * unit);
    g.lineTo(x - 26 * unit, height - 30 * unit);
    g.stroke();
  }

  function building(x, w, h, near, body, edge) {
    const top = height - h;
    const shade = mix(body, [46, 66, 66], 0.12 + near * 0.12);
    const light = mix(body, HAZE, 0.22);
    g.fillStyle = css(body);
    g.fillRect(x, top, w, h);
    if (rnd() < 0.45) {
      const inset = w * (0.14 + rnd() * 0.2);
      const rise = (8 + rnd() * 26) * unit;
      g.fillRect(x + inset, top - rise, w - inset * 2, rise + 1);
      g.fillStyle = css(shade);
      g.fillRect(x + w - inset - (w - inset * 2) * 0.32, top - rise, (w - inset * 2) * 0.32, rise);
    }
    g.fillStyle = css(shade);
    g.fillRect(x + w * 0.68, top, w * 0.32, h);
    g.fillStyle = css(light);
    g.fillRect(x, top, Math.max(1, w * 0.03), h);

    // 窓。遠い層では帯、近い層では粒
    const rowGap = (7 + near * 5) * unit;
    const cell = (5 + near * 4) * unit;
    for (let y = top + rowGap; y < height - 6; y += rowGap) {
      if (near < 0.3) {
        g.fillStyle = css(shade, 0.28);
        g.fillRect(x + 2, y, w - 4, 1);
        continue;
      }
      for (let c = x + cell * 0.7; c < x + w - cell * 0.7; c += cell) {
        const lit = rnd();
        if (lit < 0.3) continue;
        g.fillStyle = lit > 0.985 ? "rgb(255 226 182 / .85)" : css(mix(shade, [38, 56, 57], 0.4), 0.2 + near * 0.26);
        g.fillRect(c, y, cell * 0.5, rowGap * 0.44);
      }
    }
    if (rnd() < 0.5) {
      g.strokeStyle = css(shade);
      g.lineWidth = Math.max(0.8, near * 1.6);
      const ax = x + w * (0.2 + rnd() * 0.6);
      const mast = (14 + rnd() * 40) * unit;
      g.beginPath();
      g.moveTo(ax, top);
      g.lineTo(ax, top - mast);
      for (let i = 1; i < 4; i++) {
        g.moveTo(ax - 5 * unit, top - mast * (0.35 + i * 0.16));
        g.lineTo(ax + 5 * unit, top - mast * (0.35 + i * 0.16));
      }
      g.stroke();
    }
    if (near > 0.4 && edge > 0.25 && rnd() < 0.62) signboard(x + (rnd() < 0.5 ? -7 : w - 3) * unit, top + h * (0.14 + rnd() * 0.3), near);
  }

  /** 縦の看板。何が書いてあるかは、霧で読めない。 */
  function signboard(x, y, near) {
    const w = (9 + rnd() * 7) * unit;
    const h = (44 + rnd() * 74) * unit;
    const paint = [[158, 88, 72], [190, 170, 128], [96, 126, 120], [203, 202, 184]][Math.floor(rnd() * 4)];
    const color = mix(HAZE, paint, 0.35 + near * 0.45);
    g.fillStyle = css(color);
    g.fillRect(x, y, w, h);
    g.fillStyle = css(mix(color, [40, 50, 50], 0.34), 0.62);
    for (let k = y + w * 0.4; k < y + h - w * 0.8; k += w * 0.98) {
      const s = w * 0.64;
      for (let n = 3 + Math.floor(rnd() * 3); n > 0; n--) {
        const [a, b] = [rnd(), rnd()];
        if (rnd() < 0.55) g.fillRect(x + w * 0.18 + a * s * 0.3, k + b * s * 0.9, s * (0.45 + rnd() * 0.5), w * 0.09);
        else g.fillRect(x + w * 0.18 + a * s * 0.9, k + b * s * 0.3, w * 0.09, s * (0.4 + rnd() * 0.5));
      }
    }
  }

  function cables(roofs, body, near) {
    g.strokeStyle = css(mix(body, [40, 58, 58], 0.35), 0.55);
    g.lineWidth = 0.6 + near * 0.6;
    for (let i = 0; i + 3 < roofs.length; i += 2) {
      if (rnd() < 0.45) continue;
      const [ax, ay] = roofs[i];
      const [bx, by] = roofs[i + 2 + Math.floor(rnd() * 2)];
      g.beginPath();
      g.moveTo(ax, ay);
      g.quadraticCurveTo((ax + bx) / 2, Math.max(ay, by) + (18 + rnd() * 34) * unit, bx, by);
      g.stroke();
    }
  }

  return canvas;
}
