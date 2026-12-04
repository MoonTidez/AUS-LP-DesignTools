/* ============================================================================
   lib/heatmap.js — the Heatmap engine (IGNITE backgrounds).
   A WebGL fragment shader builds a scalar "heat" field from one of five
   structures, then maps it through a thermal gradient. Everything is defined
   in resolution-independent coordinates (short side = 1), so the on-screen
   preview and a 300 dpi poster render the same picture, and large exports can
   be drawn tile by tile without seams.

   HM.STRUCTURES, HM.PALETTES, HM.defaults(), HM.randomize(state, opts)
   HM.createRenderer(canvas) → { render(state, W, H, x0, y0, w, h), dispose() }
   HM.exportPNG(state, W, H, dpi, onProgress) → Promise<Blob>
   ========================================================================= */
(function (HM) {

/* ---- structures ----------------------------------------------------------
   Each has a count range (elements the generator places), a label for the
   per-structure "shape" control, and ranges the randomizer draws from.     */
HM.STRUCTURES = [
  { id:'clouds',  name:'Clouds',  note:'IGNITE 2026', mode:0, count:[2, 8],  shape:'Billow',
    blurb:'Domain-warped vapour masses.',
    rand:{ zoom:[0.8,1.5], warp:[0.2,0.6], soft:[0.35,0.8], shape:[0.2,0.8], coverage:[0.4,0.7], count:[3,6] } },
  { id:'stars',   name:'Stars',   note:'IGNITE 2027', mode:1, count:[1, 7],  shape:'Arm sharpness',
    blurb:'Four-point flares with long, bending arms.',
    rand:{ zoom:[0.75,1.3], warp:[0.05,0.35], soft:[0.2,0.6], shape:[0.4,0.85], coverage:[0.35,0.6], count:[1,4] } },
  { id:'ribbons', name:'Ribbons', note:'',            mode:2, count:[1, 10], shape:'Waviness',
    blurb:'Flowing bands of heat, like silk or sound.',
    rand:{ zoom:[0.7,1.3], warp:[0.05,0.45], soft:[0.25,0.75], shape:[0.2,0.9], coverage:[0.35,0.6], count:[2,6] } },
  { id:'orbits',  name:'Orbits',  note:'',            mode:3, count:[2, 12], shape:'Arc gaps',
    blurb:'Glowing bodies and tilted orbital rings.',
    rand:{ zoom:[0.7,1.4], warp:[0.0,0.3], soft:[0.2,0.65], shape:[0.1,0.9], coverage:[0.35,0.6], count:[3,8] } },
  { id:'plumes',  name:'Plumes',  note:'',            mode:4, count:[1, 8],  shape:'Spread',
    blurb:'Rising exhaust plumes — liftoff from the pad.',
    rand:{ zoom:[0.8,1.4], warp:[0.15,0.55], soft:[0.3,0.75], shape:[0.2,0.8], coverage:[0.3,0.5], count:[1,4] } }
];
HM.structure = id => HM.STRUCTURES.find(s => s.id === id) || HM.STRUCTURES[0];

/* ---- palettes ------------------------------------------------------------
   Thermal-camera style gradient maps. Stop 0 is the "cold" background.     */
HM.PALETTES = [
  { id:'ironbow', name:'Ironbow', note:'Classic thermal',
    stops:[[0,'#050208'],[0.14,'#1B0A45'],[0.30,'#5E0F8C'],[0.46,'#B2187C'],[0.60,'#E4402A'],[0.74,'#F7880F'],[0.88,'#FCD03A'],[1,'#FFFBE6']] },
  { id:'spectra', name:'Spectra', note:'IGNITE 2027',
    stops:[[0,'#141217'],[0.10,'#24100F'],[0.24,'#B3170F'],[0.38,'#EA4012'],[0.52,'#F9960E'],[0.65,'#F4D814'],[0.80,'#9ACB4E'],[1,'#12ADA9']] },
  { id:'arctic', name:'Arctic', note:'IGNITE 2026',
    stops:[[0,'#06060C'],[0.15,'#0E1550'],[0.30,'#1F55E0'],[0.42,'#6EC1FF'],[0.50,'#CFE8F2'],[0.60,'#FF6A3A'],[0.74,'#FF9A26'],[0.88,'#FFD54A'],[1,'#FFF6DA']] },
  { id:'rainbow', name:'Rainbow HC', note:'High contrast',
    stops:[[0,'#000000'],[0.12,'#1B0B6E'],[0.26,'#1E4BE6'],[0.40,'#14C8E0'],[0.52,'#2EE07A'],[0.64,'#D8EE1E'],[0.76,'#FFB000'],[0.88,'#FF3B14'],[1,'#FFFFFF']] }
];
HM.palette = id => HM.PALETTES.find(p => p.id === id) || HM.PALETTES[0];

const hexRGB = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
/* 256-entry RGBA lookup table, linear interpolation in sRGB like a gradient map. */
HM.lut = paletteId => {
  const stops = HM.palette(paletteId).stops.map(([t, h]) => [t, hexRGB(h)]);
  const out = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 0;
    while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
    const [t0, c0] = stops[k], [t1, c1] = stops[k + 1];
    const f = Math.min(1, Math.max(0, (t - t0) / (t1 - t0 || 1)));
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(c0[c] + (c1[c] - c0[c]) * f);
    out[i * 4 + 3] = 255;
  }
  return out;
};
HM.cssGradient = paletteId =>
  'linear-gradient(90deg,' + HM.palette(paletteId).stops.map(([t, h]) => `${h} ${(t * 100).toFixed(1)}%`).join(',') + ')';

/* ---- state ------------------------------------------------------------- */
HM.defaults = () => ({
  structure:'stars', palette:'spectra', seed:2027,
  count:3, zoom:1, rotation:0, warp:0.2, soft:0.4, detail:5, shape:0.65,
  coverage:0.5, contrast:0.5, heat:0.5, grain:0.2, invert:false
});

function rng(seed) {           // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const lerp = (a, b, t) => a + (b - a) * t;
const round = (v, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

/* Randomize: new seed and parameters drawn from the structure's ranges.
   opts.keepStructure / opts.keepPalette hold those choices. */
HM.randomize = (state, opts = {}) => {
  const r = Math.random;
  const pick = a => a[Math.floor(r() * a.length)];
  const s = { ...state };
  if (!opts.keepStructure) s.structure = pick(HM.STRUCTURES).id;
  if (!opts.keepPalette) s.palette = pick(HM.PALETTES).id;
  const st = HM.structure(s.structure), R = st.rand;
  const between = ([a, b]) => lerp(a, b, r());
  s.seed = Math.floor(r() * 99999) + 1;
  s.count = Math.round(between(R.count));
  s.zoom = round(between(R.zoom), 2);
  s.warp = round(between(R.warp), 2);
  s.soft = round(between(R.soft), 2);
  s.shape = round(between(R.shape), 2);
  s.coverage = round(between(R.coverage), 2);
  s.contrast = round(lerp(0.3, 0.7, r()), 2);
  s.heat = round(lerp(0.35, 0.65, r()), 2);
  s.detail = Math.round(lerp(3, 6, r()));
  s.grain = round(lerp(0.1, 0.35, r()), 2);
  s.rotation = s.structure === 'plumes'
    ? Math.round(pick([0, 0, 0, 180, 90, -90]) + lerp(-20, 20, r()))
    : Math.round(lerp(-180, 180, r()));
  s.invert = false;
  return s;
};

/* ---- element generators -------------------------------------------------
   Per-structure layout from the seed. Returns two Float32Arrays of 12 vec4s.
   Positions are in [-1, 1] and the shader scales them by the half-extent of
   the frame, so layouts adapt to portrait, landscape and square.          */
const MAX_EL = 12;
function elements(state) {
  const R = rng(state.seed * 7919 + HM.structure(state.structure).mode * 104729);
  const A = new Float32Array(MAX_EL * 4), B = new Float32Array(MAX_EL * 4);
  const st = HM.structure(state.structure);
  const n = Math.max(st.count[0], Math.min(st.count[1], state.count | 0));
  const u = (a, b) => lerp(a, b, R());
  const set = (i, a, b) => { A.set(a, i * 4); B.set(b, i * 4); };

  switch (st.id) {
    case 'clouds':
      for (let i = 0; i < n; i++)
        set(i, [u(-1.1, 1.1), u(-1.1, 1.1), u(0.2, 0.55), u(0.6, 1)], [0, 0, 0, 0]);
      break;
    case 'stars':
      for (let i = 0; i < n; i++) {
        const big = i === 0;
        // The hero star sits off-centre, often partly out of frame.
        const x = big ? u(-0.8, 0.8) : u(-1.1, 1.1), y = big ? u(-0.9, 0.6) : u(-1.1, 1.1);
        const size = big ? u(1.0, 1.7) : u(0.3, 0.9) * (1 - i / (n + 2));
        set(i, [x, y, u(-0.6, 0.6), size], [u(0.5, 1.9), u(0.5, 1.9), u(0.5, 1.9), u(0.5, 1.9)]);
      }
      break;
    case 'ribbons':
      for (let i = 0; i < n; i++) {
        const y = n === 1 ? u(-0.3, 0.3) : lerp(-0.85, 0.85, (i + u(-0.3, 0.3)) / (n - 1));
        set(i, [y, u(0.06, 0.35), u(0.8, 3.5), u(0, 6.283)], [u(0.02, 0.14), u(2.5, 7), u(0, 6.283), u(0.5, 1.6)]);
      }
      break;
    case 'orbits': {
      const centres = n > 5 && R() > 0.4 ? 2 : 1;
      const sys = [];
      for (let c = 0; c < centres; c++)
        sys.push({ x:u(-0.7, 0.7), y:u(-0.7, 0.7), tilt:u(0.25, 1), rot:u(-1.5, 1.5) });
      for (let i = 0; i < n; i++) {
        const s = sys[i % centres], first = i < centres;
        const radius = first ? u(0.12, 0.35) : u(0.3, 1.3);
        set(i, [s.x, s.y, radius, s.tilt], [s.rot, first ? 1 : 0, u(0, 6.283), u(0.4, 1)]);
      }
      break;
    }
    case 'plumes':
      for (let i = 0; i < n; i++) {
        const x = n === 1 ? u(-0.4, 0.4) : lerp(-0.9, 0.9, (i + u(-0.35, 0.35)) / (n - 1));
        set(i, [x, -1.0, u(-0.35, 0.35), u(0.7, 1.8)], [u(0.04, 0.12), u(0.15, 0.5), u(0, 6.283), u(0.75, 1)]);
      }
      break;
  }
  return { A, B, n };
}

/* ---- shader -------------------------------------------------------------- */
const VERT = `
attribute vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = `
precision highp float;
uniform vec2 uFull, uOffset, uTile, uHalf, uSeedOff;
uniform int uMode, uCount, uInvert;
uniform float uZoom, uRot, uWarp, uSoft, uOct, uShape;
uniform float uLow, uHigh, uGamma, uGrain;
uniform vec4 uA[${MAX_EL}];
uniform vec4 uB[${MAX_EL}];
uniform sampler2D uLut;

// Hash without Sine — David Hoskins, MIT (see THIRD-PARTY-NOTICES.md).
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }

float gnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 g00 = hash22(i) * 2.0 - 1.0, g10 = hash22(i + vec2(1, 0)) * 2.0 - 1.0;
  vec2 g01 = hash22(i + vec2(0, 1)) * 2.0 - 1.0, g11 = hash22(i + vec2(1, 1)) * 2.0 - 1.0;
  return mix(mix(dot(g00, f), dot(g10, f - vec2(1, 0)), u.x),
             mix(dot(g01, f - vec2(0, 1)), dot(g11, f - vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p){
  float a = 0.5, s = 0.0;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 8; i++){
    if (float(i) >= uOct) break;
    s += a * gnoise(p);
    p = m * p + vec2(3.1, 1.7);
    a *= 0.5;
  }
  return s;
}
mat2 rot2(float a){ float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
float soft(float acc, float h){ h = clamp(h, 0.0, 1.0); return acc + h - acc * h; }

float fClouds(vec2 q){
  vec2 r = vec2(fbm(q * 0.75 + uSeedOff + vec2(1.7, 9.2)), fbm(q * 0.75 + uSeedOff + vec2(8.3, 2.8)));
  float n = fbm(q * 0.8 + (0.5 + 1.3 * uShape) * r + uSeedOff.yx);
  float mask = 0.0;
  for (int i = 0; i < ${MAX_EL}; i++){
    if (i >= uCount) break;
    vec2 d = q - uA[i].xy * uHalf;
    mask = soft(mask, uA[i].w * exp(-dot(d, d) / (uA[i].z * uA[i].z)));
  }
  float w = 0.25 + 0.55 * uSoft;
  // Masses carry the heat; the noise breaks their edges into billows.
  return smoothstep(-w, w, mask * 1.2 + n * 1.15 - 0.84);
}

float fStars(vec2 q){
  float acc = 0.0;
  float k = mix(0.95, 0.34, uShape);
  float w = 0.10 + 0.45 * uSoft;
  for (int i = 0; i < ${MAX_EL}; i++){
    if (i >= uCount) break;
    vec2 d = rot2(uA[i].z) * (q - uA[i].xy * uHalf) / uA[i].w;
    vec2 L = vec2(d.x > 0.0 ? uB[i].x : uB[i].z, d.y > 0.0 ? uB[i].y : uB[i].w);
    vec2 e = abs(d) / L + 1e-5;
    float r = pow(pow(e.x, k) + pow(e.y, k), 1.0 / k);
    acc = soft(acc, 1.0 / (1.0 + (r * r) / (w * w)));
  }
  return acc;
}

float fRibbons(vec2 q){
  float acc = 0.0;
  float wav = 0.25 + 1.5 * uShape;
  for (int i = 0; i < ${MAX_EL}; i++){
    if (i >= uCount) break;
    vec4 a = uA[i], b = uB[i];
    float y0 = a.x * uHalf.y + wav * (a.y * sin(a.z * q.x + a.w) + b.x * sin(b.y * q.x + b.z));
    float w = (0.02 + 0.14 * uSoft) * b.w * (1.0 + 0.5 * sin(q.x * 1.9 + a.w * 3.0));
    float dy = (q.y - y0) / w;
    acc = soft(acc, exp(-dy * dy) * (0.7 + 0.3 * sin(q.x * 1.3 + b.z * 2.0)));
  }
  return acc;
}

float fOrbits(vec2 q){
  float acc = 0.0;
  float w = 0.012 + 0.09 * uSoft;
  for (int i = 0; i < ${MAX_EL}; i++){
    if (i >= uCount) break;
    vec4 a = uA[i], b = uB[i];
    vec2 d = rot2(b.x) * (q - a.xy * uHalf);
    d.y /= a.w;
    float r = length(d);
    float ang = atan(d.y, d.x + 1e-6);
    float rr = (r - a.z) / w;
    float ring = exp(-rr * rr);
    float arc = 1.0 - uShape * b.w * (0.5 + 0.5 * cos(ang - b.z));
    float g = r / (a.z * 0.9 + 1e-3);
    acc = soft(acc, mix(ring * arc, exp(-g * g) + 0.35 * exp(-g * g * 0.12), b.y));
  }
  return acc;
}

float fPlumes(vec2 q){
  float acc = 0.0;
  for (int i = 0; i < ${MAX_EL}; i++){
    if (i >= uCount) break;
    vec4 a = uA[i], b = uB[i];
    vec2 d = rot2(a.z) * (q - a.xy * uHalf);
    float v = d.y, t = max(v, 0.0) / a.w;
    float wv = (b.x + b.y * (0.25 + 0.8 * uShape) * t) * (0.35 + 0.6 * uSoft);
    float u = (d.x + 0.1 * t * sin(v * 4.0 + b.z)) / wv;
    float core = exp(-u * u) / (1.0 + t * 0.55);
    acc = soft(acc, 1.15 * pow(core, 0.85) * smoothstep(-0.3, 0.0, v) * b.w);
  }
  return acc;
}

void main(){
  // Global pixel position in the full image, top-left origin.
  vec2 px = vec2(uOffset.x + gl_FragCoord.x, uOffset.y + (uTile.y - gl_FragCoord.y));
  float m = min(uFull.x, uFull.y);
  vec2 p = (px - 0.5 * uFull) / m;
  p.y = -p.y;
  vec2 q = rot2(uRot) * p / uZoom;
  q += uWarp * vec2(fbm(q * 1.3 + uSeedOff + vec2(4.1, 7.7)), fbm(q * 1.3 + uSeedOff + vec2(2.9, 0.4)));

  float h;
  if (uMode == 0) h = fClouds(q);
  else if (uMode == 1) h = fStars(q);
  else if (uMode == 2) h = fRibbons(q);
  else if (uMode == 3) h = fOrbits(q);
  else h = fPlumes(q);

  float n = clamp((h - uLow) / max(uHigh - uLow, 1e-3), 0.0, 1.0);
  n = pow(n, uGamma);
  if (uInvert == 1) n = 1.0 - n;
  vec3 col = texture2D(uLut, vec2(n * (255.0 / 256.0) + 0.5 / 256.0, 0.5)).rgb;

  // Grain is tied to the frame, not the pixel, so it reads the same at any size.
  col += gnoise(px * (1050.0 / m) + uSeedOff * 13.0) * uGrain * 0.35;
  // Dither to stop 8-bit banding in smooth gradients.
  col += (hash12(px + uSeedOff * 91.0) - 0.5) / 255.0;
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

/* ---- renderer ------------------------------------------------------------ */
HM.createRenderer = (canvas, opts = {}) => {
  const gl = canvas.getContext('webgl', {
    antialias:false, alpha:false, depth:false, stencil:false,
    preserveDrawingBuffer:!!opts.preserve, premultipliedAlpha:false
  });
  if (!gl) throw new Error('WebGL is not available in this browser.');

  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const U = {};
  ['uFull','uOffset','uTile','uHalf','uSeedOff','uMode','uCount','uInvert','uZoom','uRot','uWarp',
   'uSoft','uOct','uShape','uLow','uHigh','uGamma','uGrain','uA','uB','uLut']
    .forEach(n => { U[n] = gl.getUniformLocation(prog, n); });

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.uniform1i(U.uLut, 0);
  let lutFor = null;

  const maxVP = gl.getParameter(gl.MAX_VIEWPORT_DIMS);

  /* Draws the tile (x0, y0, w, h) of a W × H image into the canvas's
     bottom-left corner. The canvas must be at least w × h. */
  function render(state, W, H, x0 = 0, y0 = 0, w = W, h = H) {
    if (lutFor !== state.palette) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, HM.lut(state.palette));
      lutFor = state.palette;
    }
    const st = HM.structure(state.structure);
    const el = elements(state);
    const m = Math.min(W, H);
    const seed = state.seed;
    gl.viewport(0, 0, w, h);
    gl.uniform2f(U.uFull, W, H);
    gl.uniform2f(U.uOffset, x0, y0);
    gl.uniform2f(U.uTile, w, h);
    gl.uniform2f(U.uHalf, W / m / 2, H / m / 2);
    gl.uniform2f(U.uSeedOff, (seed * 0.6180339) % 1 * 60 + 5, (seed * 0.4142135) % 1 * 60 + 5);
    gl.uniform1i(U.uMode, st.mode);
    gl.uniform1i(U.uCount, el.n);
    gl.uniform1i(U.uInvert, state.invert ? 1 : 0);
    gl.uniform1f(U.uZoom, state.zoom);
    gl.uniform1f(U.uRot, state.rotation * Math.PI / 180);
    gl.uniform1f(U.uWarp, state.warp * 0.9);
    gl.uniform1f(U.uSoft, state.soft);
    gl.uniform1f(U.uOct, state.detail);
    gl.uniform1f(U.uShape, state.shape);
    // Coverage moves the black point; contrast narrows the heat band; heat bends it.
    const low = 0.55 - state.coverage * 0.55;
    gl.uniform1f(U.uLow, low);
    gl.uniform1f(U.uHigh, low + lerp(1.25, 0.3, state.contrast));
    gl.uniform1f(U.uGamma, lerp(1.9, 0.5, state.heat));
    gl.uniform1f(U.uGrain, state.grain);
    gl.uniform4fv(U.uA, el.A);
    gl.uniform4fv(U.uB, el.B);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function dispose() {
    const ext = gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
  }
  return { gl, canvas, render, dispose, maxViewport: Math.min(maxVP[0], maxVP[1]) };
};

/* ---- export -------------------------------------------------------------- */
const nextFrame = () => new Promise(r => setTimeout(r, 0));

HM.exportPNG = async (state, W, H, dpi, onProgress = () => {}) => {
  const canvas = document.createElement('canvas');

  if (!LP.canStreamPNG()) {
    // Old browser fallback: one canvas, limited size, no dpi metadata.
    if (W * H > 16e6) throw new Error('This browser cannot export images this large. Use a current version of Chrome, Edge, Safari or Firefox.');
    canvas.width = W; canvas.height = H;
    const r = HM.createRenderer(canvas, { preserve:true });
    r.render(state, W, H);
    const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
    r.dispose();
    onProgress(1);
    return blob;
  }

  const r = HM.createRenderer(canvas), gl = r.gl;
  const T = Math.min(2048, r.maxViewport);
  const tileW = Math.min(W, T), stripH = Math.min(H, 256);
  canvas.width = tileW; canvas.height = stripH;
  const png = new LP.PNGWriter(W, H, dpi);
  const strip = new Uint8Array(W * stripH * 3);
  const px = new Uint8Array(tileW * stripH * 4);

  try {
    for (let y0 = 0; y0 < H; y0 += stripH) {
      const h = Math.min(stripH, H - y0);
      for (let x0 = 0; x0 < W; x0 += tileW) {
        const w = Math.min(tileW, W - x0);
        r.render(state, W, H, x0, y0, w, h);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        // readPixels rows run bottom-up; the PNG wants top-down.
        for (let rr = 0; rr < h; rr++) {
          let s = (h - 1 - rr) * w * 4, d = (rr * W + x0) * 3;
          for (let i = 0; i < w; i++, s += 4, d += 3) {
            strip[d] = px[s]; strip[d + 1] = px[s + 1]; strip[d + 2] = px[s + 2];
          }
        }
      }
      await png.writeRows(strip.subarray(0, h * W * 3), h);
      onProgress((y0 + h) / H);
      await nextFrame();
    }
    return await png.finish();
  } finally {
    r.dispose();
  }
};

})(window.HM = window.HM || {});
