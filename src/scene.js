// 文が立っている水面。映り込み、波紋、透けた言葉を WebGL で描く。
// 使えない環境では何も描かず、画面は CSS だけで成り立つ。
import { drawCity } from "./city.js";

const DROPS = 20;
const VERTEX = `#version 300 es
layout(location = 0) in vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 size;      // 画面（CSS px）
uniform float dpr, level, time, squash, cityHeight, still;
uniform sampler2D city, glyphs;   // glyphs: r=ふつうの言葉 g=効いている言葉 b=透けた言葉
uniform vec4 drops[${DROPS}];     // x, 奥行き, 生まれた時刻, 強さ
uniform vec3 lamps[6];            // 浮かんだ対象の x, y, 明るさ
out vec4 color;

const vec3 WARM = vec3(1., .80, .67);

vec3 town(vec2 p, float blur) {
  return textureLod(city, vec2(p.x / size.x, 1. - (level - p.y) / cityHeight), blur).rgb;
}
vec3 letters(vec2 p) {
  if (p.y > level || p.y < 0.) return vec3(0.);
  return texture(glyphs, vec2(p.x / size.x, p.y / level)).rgb;
}
float grain(vec2 p) {
  uvec2 v = uvec2(p) * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  return float((v.x ^ (v.x >> 16u)) & 65535u) / 65535.;
}

// 言葉を厚みのあるガラスとみなし、向こうの街を屈折させる
vec4 glass(vec2 p) {
  float here = letters(p).b;
  vec2 slope = vec2(0.);
  float body = here;
  for (int i = 1; i <= 3; i++) {
    float r = float(i) * 1.7;
    float l = letters(p - vec2(r, 0.)).b, q = letters(p + vec2(r, 0.)).b;
    float u = letters(p - vec2(0., r)).b, d = letters(p + vec2(0., r)).b;
    slope += vec2(q - l, d - u) / float(i);
    body += l + q + u + d;
  }
  return vec4(slope, body / 13., here);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y * dpr - gl_FragCoord.y) / dpr;
  vec3 c;
  if (p.y < level) {
    c = town(p, 0.);
    vec4 g = glass(p);
    if (g.w > .004) {
      // 向こうの景色が、文字の形のぶんだけずれて見える
      vec2 bend = vec2(19., -27.) + g.xy * 20. + vec2(sin(p.y * .11 + time * .8), cos(p.x * .09 + time * .6)) * 2.4;
      vec3 through = vec3(town(p + bend * 1.03, .6).r, town(p + bend, .6).g, town(p + bend * .97, .6).b);
      float rim = dot(g.xy, vec2(.55, .83));
      through += max(rim, 0.) * vec3(.17, .18, .17);
      through -= max(-rim, 0.) * vec3(.26, .22, .21);
      c = mix(c, through * vec3(.955, .985, .98), g.w);
    }
  } else {
    float d = p.y - level;
    float reach = max(size.y - level, 1.);
    // 水面を、遠くへ続く平らな面として扱う
    float z = 1500. / (d + 16.);
    vec2 w = vec2((p.x - size.x * .5) * z / 90., z);
    vec2 n = vec2(0.);
    n.x += sin(w.y * 1.7 + time * .55 + sin(w.x * .32) * 1.6) * .32;
    n.y += sin(w.y * 3.1 - time * .8 + w.x * .22) * .34 + sin(w.y * .9 + w.x * .5 + time * .4) * .34;
    float ring = 0.;
    for (int i = 0; i < ${DROPS}; i++) {
      vec4 k = drops[i];
      float age = time - k.z;
      if (k.w <= 0. || age < 0. || age > 5.) continue;
      vec2 v = vec2(p.x - k.x, (d - k.y) * (2.4 + 90. / (k.y + 24.)));
      float r = length(v) + .001;
      float x = (r - age * 46.) / 7.;
      float wave = k.w * exp(-x * x * .32) * sin(x * 2.1) * exp(-age * .95);
      n += v / r * wave * 2.4;
      ring += wave;
    }
    float sway = min(1.4 + d * .055, 9.);
    vec2 m = vec2(p.x + n.x * sway, level - d / squash + n.y * sway * 1.5);
    float fade = 1. - smoothstep(0., 1., d / (reach * .62));
    vec3 deep = mix(vec3(.165, .262, .258), vec3(.050, .108, .112), smoothstep(0., .8, d / reach));
    vec3 sky = town(vec2(m.x, min(m.y, level - 1.)), 1.2 + d * .012) ;
    c = mix(deep, sky * vec3(.80, .90, .88), .06 + .50 * pow(fade, 2.6));
    c += ring * vec3(.13, .15, .14) * (.5 + fade);
    vec3 t = letters(m);
    float keep = 1. - smoothstep(.15, 1., d / (reach * .60));
    c = mix(c, vec3(.045, .10, .105), t.r * keep * .62);
    c = mix(c, WARM, t.g * keep * .96);
    vec3 halo = letters(m + vec2(3., 2.)) + letters(m - vec2(3., 2.)) + letters(m + vec2(-4., 3.)) + letters(m + vec2(4., -3.));
    c += WARM * halo.g * .045 * keep;
    c = mix(c, c * 1.25 + .03, t.b * keep * .28);
    for (int i = 0; i < 6; i++) {
      vec2 q = (p - lamps[i].xy) * vec2(1., .62);
      c += WARM * lamps[i].z * .17 * exp(-dot(q, q) / 5200.);
    }
    c = mix(vec3(.90, .92, .86), c, smoothstep(-.5, 2.2, d + n.y * .5));
  }
  c += (grain(gl_FragCoord.xy + floor(fract(time) * 24.) * 57. * still) - .5) * .018;
  color = vec4(c, 1.);
}`;

export function createScene(canvas) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
  if (!gl) return null;
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  };
  const program = gl.createProgram();
  try {
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  } catch (error) {
    console.warn("水面を描けません:", error.message);
    return null;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const at = Object.fromEntries(
    ["size", "dpr", "level", "time", "squash", "cityHeight", "still", "city", "glyphs", "drops", "lamps"].map((n) => [n, gl.getUniformLocation(program, n)]),
  );
  const texture = (unit, mip) => {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    return t;
  };
  const cityTexture = texture(0, true);
  const glyphTexture = texture(1, false);
  gl.uniform1i(at.city, 0);
  gl.uniform1i(at.glyphs, 1);

  const ink = document.createElement("canvas");
  const pen = ink.getContext("2d", { alpha: false });
  const drops = new Float32Array(DROPS * 4);
  const lamps = new Float32Array(18);
  const state = { width: 0, height: 0, level: 0, squash: 1, scale: 1, quality: 1, city: "" };
  let next = 0;

  return {
    state,
    resize(width, height, level, squash) {
      const scale = Math.min(devicePixelRatio || 1, width > 900 ? 1.5 : 2) * state.quality;
      Object.assign(state, { width, height, level, squash, scale });
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      ink.width = Math.round(width * scale);
      ink.height = Math.max(1, Math.round(level * scale));
      gl.viewport(0, 0, canvas.width, canvas.height);
      const tall = Math.max(level, 420);
      const key = `${width}x${tall}@${scale}`;
      if (key !== state.city) {
        state.city = key;
        state.cityHeight = tall;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, cityTexture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, drawCity(width, tall, scale));
        gl.generateMipmap(gl.TEXTURE_2D);
      }
    },
    /** 文字を、三つの状態を色に置きかえて描く。glyphs: {ch, x, y, plain, lit, clear}[] */
    write(font, glyphs) {
      pen.setTransform(1, 0, 0, 1, 0, 0);
      pen.globalCompositeOperation = "source-over";
      pen.fillStyle = "#000";
      pen.fillRect(0, 0, ink.width, ink.height);
      pen.scale(state.scale, state.scale);
      pen.globalCompositeOperation = "lighter";
      pen.font = font;
      pen.textBaseline = "alphabetic";
      for (const g of glyphs) {
        pen.fillStyle = `rgb(${Math.round(g.plain * 255)} ${Math.round(g.lit * 255)} ${Math.round(g.clear * 255)})`;
        pen.fillText(g.ch, g.x, g.y);
      }
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, glyphTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, ink);
    },
    drop(x, depth, time, strength) {
      drops.set([x, depth, time, strength], next * 4);
      next = (next + 1) % DROPS;
    },
    lamp(index, x, y, brightness) {
      lamps.set([x, y, brightness], index * 3);
    },
    draw(time, still) {
      gl.uniform2f(at.size, state.width, state.height);
      gl.uniform1f(at.dpr, state.scale);
      gl.uniform1f(at.level, state.level);
      gl.uniform1f(at.squash, state.squash);
      gl.uniform1f(at.cityHeight, state.cityHeight);
      gl.uniform1f(at.time, time);
      gl.uniform1f(at.still, still ? 0 : 1);
      gl.uniform4fv(at.drops, drops);
      gl.uniform3fv(at.lamps, lamps);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
