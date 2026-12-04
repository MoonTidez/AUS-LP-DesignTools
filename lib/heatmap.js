/* ============================================================================
   lib/heatmap.js — the Heatmap engine (IGNITE backgrounds).

   The same three steps a designer would take in Photoshop:
     1. SHAPES  Each structure is drawn as crisp grayscale geometry — tapered
                strokes (stars, ribbons, orbits, plumes) or clusters of
                circles (clouds). Overlapping shapes add together, so where
                arms or clouds meet they get hotter and merge.
     2. BLUR    A real two-pass Gaussian blur smooths everything.
     3. MAP     The blurred value is normalised, put through levels
                (coverage, contrast, heat bias) and a thermal gradient map.

   Steps 1–2 happen once into a small floating-point "field" texture whose
   size depends only on the frame's aspect ratio and the blur, never on the
   output size. Step 3 samples that field with smooth B-spline interpolation
   for every output pixel. So the preview and a 300 dpi A0 are the same
   picture, and big exports can be drawn in tiles without seams.

   HM.STRUCTURES, HM.PALETTES, HM.defaults(), HM.randomize(state, opts)
   HM.createRenderer(canvas) → { render(state, W, H, x0, y0, w, h), dispose() }
   HM.exportPNG(state, W, H, dpi, onProgress) → Promise<Blob>
   ========================================================================= */
(function (HM) {

/* ---- structures ----------------------------------------------------------
   controls: which Shape sliders the structure uses (the Heat sliders apply
   to all). rand: ranges the randomizer draws from.                        */
HM.STRUCTURES = [
  { id:'clouds',  name:'Clouds',  note:'IGNITE 2026', count:[1, 8], shape:'Billow',
    controls:['count','shape','zoom','rotation','warp','soft','detail'],
    blurb:'Soft cumulus masses spread across the frame.',
    rand:{ zoom:[0.8,1.4], warp:[0.1,0.5], soft:[0.4,0.75], shape:[0.2,0.8], coverage:[0.4,0.65], count:[2,6] } },
  { id:'stars',   name:'Stars',   note:'IGNITE 2027', count:[2, 8], shape:'Corner rounding',
    controls:['count','shape','zoom','rotation','soft'],
    blurb:'Crossing streaks with rounded corners, thick where they come towards you and thin where they recede.',
    rand:{ zoom:[0.8,1.2], warp:[0,0], soft:[0.3,0.55], shape:[0.4,0.85], coverage:[0.4,0.6], count:[3,6] } },
  { id:'ribbons', name:'Ribbons', note:'',            count:[1, 8], shape:'Waviness',
    controls:['count','shape','zoom','rotation','warp','soft'],
    blurb:'Flowing bands that swell and pinch, like a brush stroke.',
    rand:{ zoom:[0.8,1.3], warp:[0.05,0.4], soft:[0.15,0.45], shape:[0.2,0.8], coverage:[0.4,0.6], count:[2,5] } },
  { id:'orbits',  name:'Orbits',  note:'',            count:[1, 10], shape:'Arc gaps',
    controls:['count','shape','zoom','rotation','soft'],
    blurb:'Tilted orbital rings around a dark centre.',
    rand:{ zoom:[0.8,1.4], warp:[0,0], soft:[0.15,0.45], shape:[0.2,0.9], coverage:[0.4,0.6], count:[3,7] } },
  { id:'plumes',  name:'Plumes',  note:'',            count:[1, 7], shape:'Spread',
    controls:['count','shape','zoom','rotation','warp','soft'],
    blurb:'Rising exhaust plumes — liftoff from the pad.',
    rand:{ zoom:[0.8,1.3], warp:[0.05,0.4], soft:[0.25,0.6], shape:[0.2,0.8], coverage:[0.35,0.55], count:[1,4] } }
];
HM.structure = id => HM.STRUCTURES.find(s => s.id === id) || HM.STRUCTURES[0];

/* ---- palettes ------------------------------------------------------------
   Thermal-camera style gradient maps. Stop 0 is the "cold" background.     */
/* Every ramp starts at Deep Space, the core brand black, so the empty
   background is always exactly the brand colour. */
const BG = '#12121A';
HM.PALETTES = [
  { id:'ironbow', name:'Ironbow', note:'Classic thermal',
    stops:[[0,BG],[0.14,'#1B0A45'],[0.30,'#5E0F8C'],[0.46,'#B2187C'],[0.60,'#E4402A'],[0.74,'#F7880F'],[0.88,'#FCD03A'],[1,'#FFFBE6']] },
  { id:'spectra', name:'Spectra', note:'IGNITE 2027',
    stops:[[0,BG],[0.10,'#24100F'],[0.24,'#B3170F'],[0.38,'#EA4012'],[0.52,'#F9960E'],[0.65,'#F4D814'],[0.80,'#9ACB4E'],[1,'#12ADA9']] },
  { id:'arctic', name:'Arctic', note:'IGNITE 2026',
    stops:[[0,BG],[0.15,'#0E1550'],[0.30,'#1F55E0'],[0.42,'#6EC1FF'],[0.50,'#CFE8F2'],[0.60,'#FF6A3A'],[0.74,'#FF9A26'],[0.88,'#FFD54A'],[1,'#FFF6DA']] },
  { id:'rainbow', name:'Rainbow HC', note:'High contrast',
    stops:[[0,BG],[0.12,'#1B0B6E'],[0.26,'#1E4BE6'],[0.40,'#14C8E0'],[0.52,'#2EE07A'],[0.64,'#D8EE1E'],[0.76,'#FFB000'],[0.88,'#FF3B14'],[1,'#FFFFFF']] }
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
  count:4, zoom:1, rotation:0, warp:0.2, soft:0.4, detail:2, shape:0.65,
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
  const R = HM.structure(s.structure).rand;
  const between = ([a, b]) => lerp(a, b, r());
  s.seed = Math.floor(r() * 99999) + 1;
  s.count = Math.round(between(R.count));
  s.zoom = round(between(R.zoom), 2);
  s.warp = round(between(R.warp), 2);
  s.soft = round(between(R.soft), 2);
  s.shape = round(between(R.shape), 2);
  s.coverage = round(between(R.coverage), 2);
  s.contrast = round(lerp(0.35, 0.65, r()), 2);
  s.heat = round(lerp(0.4, 0.6, r()), 2);
  s.detail = Math.round(lerp(1, 3, r()));
  s.grain = round(lerp(0.1, 0.3, r()), 2);
  s.rotation = s.structure === 'plumes'
    ? Math.round(pick([0, 0, 0, 180, 90, -90]) + lerp(-15, 15, r()))
    : Math.round(lerp(-180, 180, r()));
  s.invert = false;
  return s;
};

/* ---- geometry -----------------------------------------------------------
   Everything lives in "q-space": the frame's short side is 1 at Scale 1,
   centred on 0, y up. A structure returns groups:
     { type:0, gain, pts:[[x, y, radius, intensity], …] }  tapered polyline(s);
                                                           a point with intensity -1 breaks the line
     { type:1, gain, pts:[[x, y, radius, intensity], …] }  union of circles
     { type:2, gain, pts:[[x, y, radius, intensity], …] }  circles that add up
     { type:3, … }  tapered polyline merged with every other type-3 line by a
                    smooth union (rounded, concave corners where they cross)
   Within a group shapes merge (union); groups add together.            */

/* Mitchell's best-candidate sampling: spreads points evenly over a box. */
function spread(R, n, bx, by) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    let best = null, bd = -1;
    for (let c = 0; c < 16; c++) {
      const x = lerp(-bx, bx, R()), y = lerp(-by, by, R());
      let d = Infinity;
      for (const p of pts) d = Math.min(d, Math.hypot((x - p[0]) / bx, (y - p[1]) / by));
      if (d > bd) { bd = d; best = [x, y]; }
    }
    pts.push(best);
  }
  return pts;
}
const bezier = (p0, p1, p2, p3, t) => {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return [a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]];
};
/* Samples a cubic Bézier into a tapered polyline. widthAt(t), heatAt(t). */
const LINE_PEAK = 0.62, CROSS_BOOST = 0.45;
const lerp2 = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
function curve(p0, p1, p2, p3, steps, widthAt, heatAt = () => 1) {
  const pts = [];
  for (let k = 0; k <= steps; k++) {
    const t = k / steps, [x, y] = bezier(p0, p1, p2, p3, t);
    pts.push([x, y, widthAt(t), heatAt(t)]);
  }
  return pts;
}
const gauss = R => Math.sqrt(-2 * Math.log(R() + 1e-9)) * Math.cos(2 * Math.PI * R());
const angDiff = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

const BUILD = {
  /* Clouds: each cloud is a cluster of overlapping circles (lumps), with
     smaller lumps budding off the edges for each extra level of Detail.
     Cloud centres are spread across the whole frame. */
  clouds(st, R, g) {
    const centres = spread(R, st.count, g.bx * 0.85, g.by * 0.85);
    const groups = [];
    centres.forEach(([cx, cy]) => {
      const size = lerp(0.13, 0.24, R());
      const ang = R() * Math.PI, stretch = lerp(1.1, 1.7, R());
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const lumps = Math.round(lerp(6, 16, st.shape));
      let level = [];
      for (let l = 0; l < lumps; l++) {
        const ox = gauss(R) * size * 0.55 * stretch, oy = gauss(R) * size * 0.4;
        const r = size * lerp(0.4, 0.75, R()) * (1 - 0.35 * st.shape * R());
        level.push([cx + ox * ca - oy * sa, cy + ox * sa + oy * ca, r, 1]);
      }
      const pts = level.slice();
      for (let d = 1; d < st.detail && pts.length < 70; d++) {
        const next = [];
        level.forEach(p => {
          const buds = R() < 0.75 ? 1 + (R() < 0.4) : 0;
          for (let b = 0; b < buds; b++) {
            const a = R() * Math.PI * 2, rr = p[2] * lerp(0.4, 0.6, R()), k = p[2] * lerp(0.75, 1.0, R());
            next.push([p[0] + Math.cos(a) * k, p[1] + Math.sin(a) * k, rr, 1]);
          }
        });
        pts.push(...next);
        level = next;
      }
      groups.push({ type:2, gain:lerp(0.35, 0.5, R()), pts });
    });
    return groups;
  },

  /* Stars: a few long, nearly straight lines that cross, mostly at close to
     right angles. Lines are merged with a smooth union, which fills each
     crossing's corners with concave curves — that fill is the star body.
     Lines thin out towards their ends, so after the blur the crossings are
     hottest and the segments between them read as connecting arms. */
  /* Stars: straight streaks that cross in pairs, smooth-unioned so every
     corner where lines meet is rounded. Width changes linearly along each
     line, as if the lines sat at an angle to the page: the near end is
     thick, the far end thins away. Two parts make up that slope:
       - the scene is a tilted plane (direction u, strength K), so every
         line gets thicker towards the same near side;
       - each line also tips in or out of the page on its own (k), pivoting
         on its crossing, so lines that cross keep the same width there.
     An arm that stops short is always receding: it thins to a point.
     Heat does not follow width: lines stay warm, crossings are hottest. */
  stars(st, R, g) {
    const n = st.count, groups = [];
    const th0 = R() * Math.PI, ut = R() * 2 * Math.PI;
    const ux = Math.cos(ut), uy = Math.sin(ut), K = lerp(0.4, 0.85, R());
    const W = lerp(0.011, 0.018, R()), MIN = 0.06, MAX = 2.4;
    // Heat per point: after the blur a stroke peaks at about erf(r / σ√2),
    // so thick stretches would read as hot as the crossings. Scaling heat by
    // LINE_PEAK / that peak keeps every stretch of line at or below
    // LINE_PEAK; only the crossings (boosted in the shader) reach the top.
    const anchors = spread(R, Math.ceil(n / 2), g.bx * 0.7, g.by * 0.7);
    const lines = [];
    for (let i = 0; i < n; i++) {
      const [ax, ay] = anchors[Math.floor(i / 2)];
      const a = th0 + (i % 2) * Math.PI / 2 + lerp(-0.28, 0.28, R());
      const dx = Math.cos(a), dy = Math.sin(a);
      const cx = ax + lerp(-0.04, 0.04, R()), cy = ay + lerp(-0.04, 0.04, R());
      // Width at the crossing comes from the scene plane alone.
      const wc = Math.max(0.35, 1 + K * (ux * cx + uy * cy));
      // Slope per unit length along the line: plane part + the line's own tip.
      let slope = K * (ux * dx + uy * dy) + lerp(-1.1, 1.1, R());
      let L1 = 4, L2 = 4;
      if (R() < 0.4) {
        // One arm stops short and recedes to a point at its tip.
        const Ls = lerp(0.3, 0.9, R()), drop = (wc - MIN) / Ls;
        if (R() < 0.5) { L1 = Ls; slope = drop; } else { L2 = Ls; slope = -drop; }
      }
      const p0 = [cx - dx * L1, cy - dy * L1], p3 = [cx + dx * L2, cy + dy * L2];
      const len = L1 + L2;
      const wAt = t => W * Math.min(MAX, Math.max(MIN, wc + slope * (t * len - L1)));
      groups.push({ type:3, gain:1, pts: curve(p0, lerp2(p0, p3, 1 / 3), lerp2(p0, p3, 2 / 3), p3, 160,
        wAt, t => Math.min(1, LINE_PEAK / Math.tanh(1.2 * wAt(t) / (g.sigma * Math.SQRT2)))) });
      lines.push({ cx, cy, dx, dy, L1, L2, len, wAt });
    }
    // Hot spots where two lines genuinely cross (not where near-parallel
    // lines merely run together), sized to the wider line plus the fillet.
    const fillet = lerp(0.02, 0.22, st.shape), hot = [];
    for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
      const A = lines[i], B = lines[j];
      const cr = A.dx * B.dy - A.dy * B.dx;
      if (Math.abs(cr) < 0.5) continue;                       // under ~30°
      const ex = B.cx - A.cx, ey = B.cy - A.cy;
      const sa = (ex * B.dy - ey * B.dx) / cr, sb = (ex * A.dy - ey * A.dx) / cr;
      if (sa < -A.L1 || sa > A.L2 || sb < -B.L1 || sb > B.L2) continue;
      const x = A.cx + A.dx * sa, y = A.cy + A.dy * sa;
      if (Math.abs(x) > g.bx + 0.3 || Math.abs(y) > g.by + 0.3) continue;
      const w = Math.max(A.wAt((sa + A.L1) / A.len), B.wAt((sb + B.L1) / B.len));
      hot.push([x, y, w * 1.25 + fillet * 0.3, 1]);
    }
    if (hot.length) groups.push({ type:2, gain:CROSS_BOOST, pts: hot });
    return groups;
  },

  /* Ribbons: smooth wave centrelines across the frame. Width swells and
     pinches along each ribbon: the visible span holds 2–3 half-waves of the
     width cycle, with a peak or a pinch at the frame edge, so every ribbon
     reads thick–thin–thick or thin–thick–thin (never just thick to thin).
     The thinnest point keeps 45–60% of the full width. */
  ribbons(st, R, g) {
    const n = st.count, groups = [];
    const wav = lerp(0.3, 1.8, st.shape);
    const x0 = -g.bx * 1.3, x1 = g.bx * 1.3;
    for (let i = 0; i < n; i++) {
      const y0 = n === 1 ? lerp(-0.2, 0.2, R()) * g.by : lerp(-0.8, 0.8, (i + lerp(-0.3, 0.3, R())) / (n - 1)) * g.by;
      const A1 = lerp(0.08, 0.22, R()), f1 = lerp(0.8, 1.9, R()), q1 = R() * 6.283;
      const A2 = lerp(0.02, 0.06, R()), f2 = lerp(2.0, 3.4, R()), q2 = R() * 6.283;
      const rMax = lerp(0.03, 0.065, R()), minF = lerp(0.45, 0.6, R());
      const halves = R() < 0.6 ? 2 : 3, fw = Math.PI * halves / (2 * g.bx);
      const qw = fw * g.bx + (R() < 0.5 ? 1 : -1) * Math.PI / 2 + lerp(-0.35, 0.35, R());
      const pts = [];
      for (let k = 0; k <= 120; k++) {
        const x = lerp(x0, x1, k / 120);
        const y = y0 + wav * (A1 * Math.sin(f1 * x + q1) + A2 * Math.sin(f2 * x + q2));
        const m = 0.5 + 0.5 * Math.sin(fw * x + qw);
        pts.push([x, y, rMax * (minF + (1 - minF) * m * m * (3 - 2 * m)), 1]);
      }
      groups.push({ type:0, gain:1, pts });
    }
    return groups;
  },

  /* Orbits: concentric tilted ellipses. The innermost ring is kept far
     enough out that the blur never fills the centre, so it stays dark.
     Each ring is thick on one side and thin on the other; Arc gaps thins
     part of each ring away completely. */
  orbits(st, R, g) {
    const n = st.count, groups = [];
    const systems = n >= 6 && R() > 0.45 ? 2 : 1;
    const centres = spread(R, systems, g.bx * 0.5, g.by * 0.5);
    for (let s = 0; s < systems; s++) {
      const [cx, cy] = centres[s];
      const tilt = lerp(0.32, 0.85, R()), rot = R() * Math.PI;
      const cr = Math.cos(rot), sr = Math.sin(rot);
      const rings = Math.floor(n / systems) + (s < n % systems ? 1 : 0);
      // Minor semi-axis must clear the blur so the centre stays black.
      let r = Math.max(0.12, 3.2 * g.sigma + 0.04) / tilt * lerp(1, 1.3, R());
      for (let k = 0; k < rings; k++) {
        const w = lerp(0.008, 0.024, R()), ph = R() * 6.283, gp = R() * 6.283, gap = st.shape * lerp(0.6, 1, R());
        const pts = [];
        for (let j = 0; j <= 128; j++) {
          const th = j / 128 * Math.PI * 2;
          const ex = r * Math.cos(th), ey = r * tilt * Math.sin(th);
          const thick = 0.25 + 0.75 * (0.5 + 0.5 * Math.cos(th - ph));
          const keep = Math.max(0, 1 - gap * Math.pow(0.5 + 0.5 * Math.cos(th - gp), 2));
          pts.push([cx + ex * cr - ey * sr, cy + ex * sr + ey * cr, w * thick * keep + 0.0008, 1]);
        }
        groups.push({ type:0, gain:1, pts });
        r += lerp(0.07, 0.22, R());
      }
    }
    return groups;
  },

  /* Plumes: paths rising from below the frame and running out past the
     top, like the original version: they widen steadily with height and
     cool slowly (about half heat by the top edge), so every plume crosses
     the whole picture. Spread sets how fast they widen. */
  plumes(st, R, g) {
    const n = st.count, groups = [];
    for (let i = 0; i < n; i++) {
      const x = n === 1 ? lerp(-0.3, 0.3, R()) * g.bx : lerp(-0.75, 0.75, (i + lerp(-0.3, 0.3, R())) / (n - 1)) * g.bx;
      const base = [x, -g.by - 0.05];
      const a = Math.PI / 2 + lerp(-0.25, 0.25, R());
      const H = 2 * g.by + 0.1, L = H / Math.sin(a) + 0.5;      // always clears the top edge
      const dx = Math.cos(a), dy = Math.sin(a), bend = lerp(-0.1, 0.1, R()) * L;
      const r0 = lerp(0.025, 0.05, R());
      const grow = lerp(0.1, 0.28, R()) * lerp(0.4, 1.7, st.shape);   // extra radius per frame height
      const k = lerp(0.6, 1.2, R());                                  // cooling rate
      const top = H / L;                                              // t where it leaves the frame
      groups.push({ type:0, gain:lerp(0.85, 1, R()), pts: curve(
        base,
        [base[0] + dx * L * 0.33 - dy * bend, base[1] + dy * L * 0.33 + dx * bend],
        [base[0] + dx * L * 0.66 + dy * bend, base[1] + dy * L * 0.66 - dx * bend],
        [base[0] + dx * L, base[1] + dy * L], 64,
        t => r0 + grow * (t / top),
        t => 1 / (1 + k * t / top)) });
    }
    return groups;
  }
};

/* Packs groups into a float texture: two header texels per group
   (type, start, count, gain) and (bbox), then all points. */
const DATA_W = 1024;
function pack(groups) {
  const headers = groups.length * 2;
  const total = headers + groups.reduce((s, g) => s + g.pts.length, 0);
  const rows = Math.max(1, Math.ceil(total / DATA_W));
  const data = new Float32Array(DATA_W * rows * 4);
  let ptr = headers;
  groups.forEach((g, i) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    g.pts.forEach(([x, y, r, h], k) => {
      data.set([x, y, r, h], (ptr + k) * 4);
      if (h < 0) return;   // polyline break
      x0 = Math.min(x0, x - r); y0 = Math.min(y0, y - r); x1 = Math.max(x1, x + r); y1 = Math.max(y1, y + r);
    });
    data.set([g.type, ptr, g.pts.length, g.gain], i * 8);
    data.set([x0, y0, x1, y1], i * 8 + 4);
    ptr += g.pts.length;
  });
  return { data, rows, groups: groups.length };
}

/* ---- shaders ------------------------------------------------------------- */
const VERT = `#version 300 es
in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }`;

const COMMON = `#version 300 es
precision highp float;
precision highp int;
out vec4 outColor;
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
mat2 rot2(float a){ float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
`;

/* 1. Shapes → field buffer (pixel space of the padded buffer). */
const SHAPE_FS = COMMON + `
uniform sampler2D uData;
uniform int uGroups;
uniform vec2 uBuf, uSeedOff;
uniform float uRes, uZoom, uRot, uWarp, uFieldScale, uSmooth;
vec4 fetchD(int i){ return texelFetch(uData, ivec2(i & 1023, i >> 10), 0); }
void main(){
  vec2 p = (gl_FragCoord.xy - 0.5 * uBuf) / uRes;
  vec2 q = rot2(uRot) * p / uZoom;
  if (uWarp > 0.0) {
    // Low-detail warp: two broad octaves only, so curves bend but stay smooth.
    vec2 a = q * 0.8 + uSeedOff, b = q * 0.8 + uSeedOff.yx + vec2(5.2, 1.3);
    q += uWarp * 0.5 * vec2(gnoise(a) + 0.4 * gnoise(a * 2.0 + 3.1), gnoise(b) + 0.4 * gnoise(b * 2.0 + 7.7));
  }
  float pxq = 1.0 / (uRes * uZoom);
  float sum = 0.0, ds = 1e9, hs = 0.0;
  bool anyS = false;
  for (int g = 0; g < uGroups; g++){
    vec4 hd = fetchD(2 * g), bb = fetchD(2 * g + 1);
    if (hd.x < 2.5 && (q.x < bb.x - pxq || q.y < bb.y - pxq || q.x > bb.z + pxq || q.y > bb.w + pxq)) continue;
    int st = int(hd.y), cnt = int(hd.z);
    float best = 1e9, bi = 0.0, br = 0.0;
    if (hd.x < 0.5 || hd.x > 2.5) {
      vec4 a = fetchD(st);
      for (int k = 1; k < cnt; k++){
        vec4 b = fetchD(st + k);
        if (a.w < 0.0 || b.w < 0.0) { a = b; continue; }   // break between polylines
        vec2 pa = q - a.xy, ba = b.xy - a.xy;
        float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-12), 0.0, 1.0);
        float r = mix(a.z, b.z, h);
        float d = length(pa - ba * h) - r;
        if (d < best) { best = d; bi = mix(a.w, b.w, h); br = r; }
        a = b;
      }
    } else if (hd.x < 1.5) {
      for (int k = 0; k < cnt; k++){
        vec4 c = fetchD(st + k);
        float d = length(q - c.xy) - c.z;
        if (d < best) { best = d; bi = c.w; br = c.z; }
      }
    } else {
      for (int k = 0; k < cnt; k++){
        vec4 c = fetchD(st + k);
        float d = length(q - c.xy) - c.z;
        sum += clamp(0.5 - d / pxq, 0.0, 1.0) * c.w * hd.w;
      }
      continue;
    }
    if (hd.x > 2.5) {
      // Smooth union: rounds the corners where lines meet into concave fillets.
      float h = max(uSmooth - abs(ds - best), 0.0) / uSmooth;
      hs = mix(hs, bi, clamp(0.5 + 0.5 * (ds - best) / uSmooth, 0.0, 1.0));
      ds = min(ds, best) - h * h * uSmooth * 0.25;
      anyS = true;
      continue;
    }
    // Antialiased coverage; strokes thinner than a pixel keep their weight.
    float cov = clamp(0.5 - best / pxq, 0.0, 1.0) * min(1.0, 2.0 * br / pxq);
    sum += cov * bi * hd.w;
  }
  if (anyS) sum += clamp(0.5 - ds / pxq, 0.0, 1.0) * hs;
  outColor = vec4(sum * uFieldScale, 0.0, 0.0, 1.0);
}`;

/* 2. Separable Gaussian blur, one direction per pass. */
const BLUR_FS = COMMON + `
uniform sampler2D uSrc;
uniform ivec2 uDir, uSize;
uniform float uSigma;
void main(){
  ivec2 c = ivec2(gl_FragCoord.xy);
  int R = int(ceil(3.0 * uSigma));
  float acc = 0.0, wsum = 0.0, k = -0.5 / (uSigma * uSigma);
  for (int i = -R; i <= R; i++){
    ivec2 s = clamp(c + uDir * i, ivec2(0), uSize - 1);
    float w = exp(float(i * i) * k);
    acc += w * texelFetch(uSrc, s, 0).r;
    wsum += w;
  }
  outColor = vec4(acc / wsum, 0.0, 0.0, 1.0);
}`;

/* Max of the blurred field inside the frame, on a 16×16 grid of cells. */
const REDUCE_FS = COMMON + `
uniform sampler2D uSrc;
uniform vec4 uRect;
void main(){
  vec2 cell = floor(gl_FragCoord.xy);
  float m = 0.0;
  for (int j = 0; j < 16; j++) for (int i = 0; i < 16; i++){
    vec2 f = (cell + (vec2(i, j) + 0.5) / 16.0) / 16.0;
    m = max(m, texture(uSrc, mix(uRect.xy, uRect.zw, f)).r);
  }
  outColor = vec4(m, 0.0, 0.0, 1.0);
}`;

/* 3. Final: smooth-sample the field, normalise, levels, gradient map, grain. */
const FINAL_FS = COMMON + `
uniform sampler2D uField, uLut;
uniform vec2 uFull, uOffset, uTile, uBuf, uSeedOff;
uniform float uRes, uMaxS, uLow, uHigh, uGamma, uGrain;
uniform int uInvert;
// Cubic B-spline weights: C2-continuous, so the gradient map shows no creases.
vec4 bsw(float t){
  float t2 = t * t, t3 = t2 * t, u = 1.0 - t;
  return vec4(u * u * u, 3.0 * t3 - 6.0 * t2 + 4.0, -3.0 * t3 + 3.0 * t2 + 3.0 * t + 1.0, t3) / 6.0;
}
float field(vec2 bc){
  vec2 s = bc - 0.5, i = floor(s), f = s - i;
  vec4 wx = bsw(f.x), wy = bsw(f.y);
  vec2 g0 = vec2(wx.x + wx.y, wy.x + wy.y), g1 = vec2(wx.z + wx.w, wy.z + wy.w);
  vec2 h0 = (i - 0.5 + vec2(wx.y, wy.y) / g0) / uBuf;
  vec2 h1 = (i + 1.5 + vec2(wx.w, wy.w) / g1) / uBuf;
  return g0.y * (g0.x * texture(uField, h0).r + g1.x * texture(uField, vec2(h1.x, h0.y)).r)
       + g1.y * (g0.x * texture(uField, vec2(h0.x, h1.y)).r + g1.x * texture(uField, h1).r);
}
void main(){
  vec2 px = vec2(uOffset.x + gl_FragCoord.x, uOffset.y + (uTile.y - gl_FragCoord.y));
  float m = min(uFull.x, uFull.y);
  vec2 p = (px - 0.5 * uFull) / m;
  p.y = -p.y;
  float x = max(field(p * uRes + 0.5 * uBuf), 0.0) / uMaxS;
  // Gentle shoulder so overlaps get hotter without one spot flattening the rest.
  float h = (1.0 - exp(-1.6 * x)) / (1.0 - exp(-1.6));
  float n = clamp((h - uLow) / max(uHigh - uLow, 1e-3), 0.0, 1.0);
  n = pow(n, uGamma);
  // Grain and dither fade out at the cold end, so empty background stays
  // flat Deep Space (#12121A) instead of a noisy near-black.
  float tex = smoothstep(0.0, 0.06, n);
  if (uInvert == 1) n = 1.0 - n;
  vec3 col = texture(uLut, vec2(n * (255.0 / 256.0) + 0.5 / 256.0, 0.5)).rgb;
  col += gnoise(px * (1050.0 / m) + uSeedOff * 13.0) * uGrain * 0.35 * tex;
  col += (hash12(px + uSeedOff * 91.0) - 0.5) / 255.0 * tex;
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

/* ---- renderer ------------------------------------------------------------ */
HM.createRenderer = (canvas, opts = {}) => {
  const gl = canvas.getContext('webgl2', {
    antialias:false, alpha:false, depth:false, stencil:false,
    preserveDrawingBuffer:!!opts.preserve, premultipliedAlpha:false
  });
  if (!gl) throw new Error('WebGL 2 is not available in this browser.');
  // Float field keeps smooth gradients smooth; 8-bit is a banding fallback.
  const floatOK = !!gl.getExtension('EXT_color_buffer_float');

  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const vs = compile(gl.VERTEX_SHADER, VERT);
  const program = (fs, names) => {
    const p = gl.createProgram();
    gl.attachShader(p, vs); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    names.forEach(n => { u[n] = gl.getUniformLocation(p, n); });
    return { p, u };
  };
  const P = {
    shape:  program(SHAPE_FS, ['uData','uGroups','uBuf','uSeedOff','uRes','uZoom','uRot','uWarp','uFieldScale','uSmooth']),
    blur:   program(BLUR_FS, ['uSrc','uDir','uSize','uSigma']),
    reduce: program(REDUCE_FS, ['uSrc','uRect']),
    final:  program(FINAL_FS, ['uField','uLut','uFull','uOffset','uTile','uBuf','uSeedOff','uRes','uMaxS',
                               'uLow','uHigh','uGamma','uGrain','uInvert'])
  };

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const makeTex = (filter) => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };
  const dataTex = makeTex(gl.NEAREST), lutTex = makeTex(gl.LINEAR);
  const fieldA = makeTex(gl.LINEAR), fieldB = makeTex(gl.LINEAR), redTex = makeTex(gl.NEAREST);
  const fboA = gl.createFramebuffer(), fboB = gl.createFramebuffer(), fboR = gl.createFramebuffer();
  const allocField = (tex, fbo, w, h) => {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (floatOK) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  };
  allocField(redTex, fboR, 16, 16);
  const redBuf = floatOK ? new Float32Array(16 * 16 * 4) : new Uint8Array(16 * 16 * 4);

  let lutFor = null, fieldKey = null, bufSize = [0, 0];
  const F = {};   // current field: bw, bh, res, maxS, seedOff

  /* Steps 1–2: geometry, shapes, blur, normalisation. Cached by key. */
  function prepare(state, W, H) {
    const st = HM.structure(state.structure);
    const uses = c => st.controls.includes(c);
    const aspect = W / H;
    const key = JSON.stringify([state.structure, state.seed, state.count, state.zoom, state.rotation,
      uses('warp') ? state.warp : 0, state.soft, uses('detail') ? state.detail : 0, state.shape, aspect.toFixed(4)]);
    if (key === fieldKey) return;
    fieldKey = key;

    const m = Math.min(W, H), hx = W / m / 2, hy = H / m / 2;
    // Blur radius as a fraction of the short side, and a buffer resolution
    // that keeps it ~4 px wide there: bigger blur, smaller (cheaper) buffer.
    const sigFrac = 0.005 + 0.065 * state.soft;
    let res = Math.min(900, Math.max(160, 4 / sigFrac));
    let sigPx = sigFrac * res, pad = Math.ceil(3 * sigPx) + 2;
    const longest = 2 * Math.max(hx, hy);
    if (res * longest + 2 * pad > 4096) { res = (4096 - 2 * pad) / longest; sigPx = sigFrac * res; pad = Math.ceil(3 * sigPx) + 2; }
    const bw = Math.ceil(res * 2 * hx + 2 * pad), bh = Math.ceil(res * 2 * hy + 2 * pad);

    // Visible box in q-space (rotated frame, divided by zoom).
    const rad = state.rotation * Math.PI / 180, c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
    const g = { bx:(c * hx + s * hy) / state.zoom, by:(s * hx + c * hy) / state.zoom, sigma: sigFrac / state.zoom };
    const R = rng(state.seed * 7919 + HM.STRUCTURES.indexOf(st) * 104729);
    const st2 = { ...state, count: Math.max(st.count[0], Math.min(st.count[1], state.count | 0)) };
    const packed = pack(BUILD[st.id](st2, R, g));

    gl.bindTexture(gl.TEXTURE_2D, dataTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, DATA_W, packed.rows, 0, gl.RGBA, gl.FLOAT, packed.data);

    if (bufSize[0] !== bw || bufSize[1] !== bh) {
      allocField(fieldA, fboA, bw, bh);
      allocField(fieldB, fboB, bw, bh);
      bufSize = [bw, bh];
    }
    const seedOff = [(state.seed * 0.6180339) % 1 * 60 + 5, (state.seed * 0.4142135) % 1 * 60 + 5];
    const fieldScale = floatOK ? 1 : 0.25;

    // 1. Shapes into A.
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboA);
    gl.viewport(0, 0, bw, bh);
    gl.useProgram(P.shape.p);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, dataTex);
    gl.uniform1i(P.shape.u.uData, 2);
    gl.uniform1i(P.shape.u.uGroups, packed.groups);
    gl.uniform2f(P.shape.u.uBuf, bw, bh);
    gl.uniform2f(P.shape.u.uSeedOff, seedOff[0], seedOff[1]);
    gl.uniform1f(P.shape.u.uRes, res);
    gl.uniform1f(P.shape.u.uZoom, state.zoom);
    gl.uniform1f(P.shape.u.uRot, rad);
    gl.uniform1f(P.shape.u.uWarp, uses('warp') ? state.warp : 0);
    gl.uniform1f(P.shape.u.uFieldScale, fieldScale);
    gl.uniform1f(P.shape.u.uSmooth, lerp(0.02, 0.22, state.shape));
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2. Blur A → B (horizontal) → A (vertical).
    gl.useProgram(P.blur.p);
    gl.uniform2i(P.blur.u.uSize, bw, bh);
    gl.uniform1f(P.blur.u.uSigma, sigPx);
    gl.uniform1i(P.blur.u.uSrc, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboB);
    gl.bindTexture(gl.TEXTURE_2D, fieldA);
    gl.uniform2i(P.blur.u.uDir, 1, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboA);
    gl.bindTexture(gl.TEXTURE_2D, fieldB);
    gl.uniform2i(P.blur.u.uDir, 0, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Normalise to the hottest point inside the frame.
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboR);
    gl.viewport(0, 0, 16, 16);
    gl.useProgram(P.reduce.p);
    gl.bindTexture(gl.TEXTURE_2D, fieldA);
    gl.uniform1i(P.reduce.u.uSrc, 0);
    const fx = res * hx / bw, fy = res * hy / bh;
    gl.uniform4f(P.reduce.u.uRect, 0.5 - fx, 0.5 - fy, 0.5 + fx, 0.5 + fy);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(0, 0, 16, 16, gl.RGBA, floatOK ? gl.FLOAT : gl.UNSIGNED_BYTE, redBuf);
    let maxS = 0;
    for (let i = 0; i < 256; i++) maxS = Math.max(maxS, redBuf[i * 4] / (floatOK ? 1 : 255));

    Object.assign(F, { bw, bh, res, maxS: Math.max(maxS, 1e-4), seedOff });
  }

  /* Draws the tile (x0, y0, w, h) of a W × H image into the canvas's
     bottom-left corner. The canvas must be at least w × h. */
  function render(state, W, H, x0 = 0, y0 = 0, w = W, h = H) {
    prepare(state, W, H);
    if (lutFor !== state.palette) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, lutTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, HM.lut(state.palette));
      lutFor = state.palette;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    const u = P.final.u;
    gl.useProgram(P.final.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, fieldA);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.uniform1i(u.uField, 0);
    gl.uniform1i(u.uLut, 1);
    gl.uniform2f(u.uFull, W, H);
    gl.uniform2f(u.uOffset, x0, y0);
    gl.uniform2f(u.uTile, w, h);
    gl.uniform2f(u.uBuf, F.bw, F.bh);
    gl.uniform2f(u.uSeedOff, F.seedOff[0], F.seedOff[1]);
    gl.uniform1f(u.uRes, F.res);
    gl.uniform1f(u.uMaxS, F.maxS);
    // Coverage moves the black point; contrast narrows the heat band; heat bends it.
    const low = 0.55 - state.coverage * 0.55;
    gl.uniform1f(u.uLow, low);
    gl.uniform1f(u.uHigh, low + lerp(1.25, 0.3, state.contrast));
    gl.uniform1f(u.uGamma, lerp(1.9, 0.5, state.heat));
    gl.uniform1f(u.uGrain, state.grain);
    gl.uniform1i(u.uInvert, state.invert ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function dispose() {
    const ext = gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
  }
  const maxVP = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  return { gl, canvas, render, dispose, floatOK, maxViewport: Math.min(maxVP[0], maxVP[1]) };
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
