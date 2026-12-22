// SCC potluck: a waterfall of particles pouring over black quads that mask
// real objects on the table, with an occasional grid sweep behind it.
//
// Everything is drawn into a square 1080x1080 offscreen canvas, which is
// projection mapped onto the main canvas with p5.mapper (like 044/045).
//
// The particles are a small 2D fluid: Clavet et al.'s "double density
// relaxation" (Particle-based Viscoelastic Fluid Simulation, 2005) with a
// spatial hash. They bounce off the quads, pool on flat tops and pour off
// the edges. Each particle draws a streak into a trail buffer that fades a
// little every frame.
//
// A three-line message cycles on the gold-patterned page (see TEXT and
// MESSAGES): left-justified Joystix letters in solid white blocks.
//
// Keys
//   TAB    quad edit mode on/off
//   C      projection calibration on/off (drag the 4 corners)
//   S      download quads + projection map as scc-potluck.json
//          (drop that file on the page to load it back)
//   F      fullscreen
// In quad edit mode
//   drag a vertex           move it (and select it)
//   drag inside a quad      move the quad (and select it)
//   drag on empty space     draw a rectangle quad
//   click on empty space    start a quad by clicking its 4 corners
//   arrow keys              nudge the selected vertex, or the selected quad
//                           (tap = 1px, hold = glide, SHIFT = faster)
//   DELETE / BACKSPACE      delete the selected quad
//   ESC                     cancel / deselect
//   R                       reset quads to the defaults below
//
// Quads and the projection map auto-save to localStorage.

import { QuadTree } from "./lumic/quadtree.js";
import { vec4 } from "./lumic/common.js";

// ═══════════════════════ CONFIG ═══════════════════════

const CANVAS = 1080; // offscreen canvas size (square)

// The grid always shows at lineAlpha/dotAlpha. Every so often a sweep runs
// top to bottom with a noisy front, brightening it to the peak values for a
// bit, then dimming back in the same order.
const GRID = {
  cells: 20,
  lineAlpha: 0.25, // always-on brightness
  dotAlpha: 0.75,
  peakLineAlpha: 0.75, // brightness while the sweep is passing
  peakDotAlpha: 1,
  lineWeight: 1,
  dotSize: 4,
  restSec: 4, // time between sweeps
  sweepSec: 1, // every cell brightens within this window
  showSec: 1.5, // each cell stays bright this long
  fadeInSec: 0.08,
  fadeOutSec: 0.3,
  direction: 0.7, // 0 = pure noise order, 1 = strict top-to-bottom rows
  noiseScale: 0.006,
};

const SPAWN = {
  rate: 700, // particles per second
  above: 120, // spawn in a band this tall above the canvas...
  marginX: 120, // ...and this far past its left/right edges
  speed: 150, // px/s initial downward speed
  wind: 0, // px/s initial sideways speed, + = right
  streams: 0.6, // 0 = even rain, 1 = a few narrow falls
  streamScale: 0.005, // noise scale of where the falls are
  streamDrift: 0.08, // how fast the falls wander
};

const FLUID = {
  maxParticles: 5000,
  stepHz: 180, // fixed simulation steps per second
  gravity: 800, // px/s^2
  maxSpeed: 700, // px/s
  airDrag: 0.2, // fraction of velocity lost per second
  radius: 9, // px, interaction radius between particles
  restDensity: 3, // higher = particles pack tighter
  stiffness: 0.3, // pressure toward rest density
  nearStiffness: 0.8, // short-range push that keeps particles apart
  restitution: 0.3, // 0..1 bounce off quads
  friction: 0.05, // 0..1 tangential slow-down on contact
  lifeMin: 4, // s, particles fade out and vanish after this long...
  lifeMax: 8, // ...(random per particle), so pools drain and keep moving
  fadeSec: 1, // s, fade-out at the end of a particle's life
};

const TRAIL = {
  fade: 0.12, // 0..1 how much of the trail buffer is blacked out per frame
  width: 2, // px, streak width
  alpha: 0.9,
};

// Rotating three-line message on the gold-patterned page: Joystix glyphs
// drawn as solid white blocks, one per font pixel. Block sizes and positions
// are whole pixels, so the blocks stay sharp (point-filtered, no smoothing).
const TEXT = {
  font: "../assets/fonts/joystix/joystix monospace.otf",

  // ── position & size ──
  left: 554, // x of every line's left edge (lines are left-justified)
  lineY: [550, 644, 738], // base line centers, top to bottom; the middle one stays put
  rowGap: 0.5, // empty space between rows, relative to that base spacing
  pairPx: 5, // block size (px per font pixel) for pairing words; BOOKS = 39 blocks wide
  plusPx: 4, // block size for the plus sign in pairings
  trioPx: 3, // block size for three-word messages; CREATIVE = 61 blocks wide
  maxWidth: 222, // console warning if a line gets wider than this

  holdMs: 3000, // each message holds this long...
  fadeMs: 250, // ...then fades out + the next fades in, over this long total
  tracking: 1, // empty font pixels between letters
  color: [255, 255, 255],
};

const PROJECTION = {
  // true = sample the whole projected canvas with point filtering. Makes the
  // text blocks razor sharp on the projector, but thin grid lines and trails
  // can alias when the map is warped/scaled. false = smooth (linear).
  nearest: false,
};

// "/" = line break. Lines that are just "+" are drawn as the small plus.
// Pairings use TEXT.pairPx, three-word messages TEXT.trioPx; write an entry
// as { text, px } to give that message its own block size.
const MESSAGES = [
  "ART/+/CODE",
  { text: "TINY/ART/SWAP", px: TEXT.pairPx }, // same size as ART + CODE
  { text: "WED./JAN 6/2027", px: TEXT.pairPx },
  "ART/+/FOOD",
  "FOOD/+/CODE",
  "ART/+/BOOKS",
  "CODE/+/BOOKS",
  "FOOD/+/BOOKS",
  "CREATIVE/CODING/MEETUP",
  "HAPPY/NEW/YEAR!",
];

const EDIT = {
  pickRadius: 18, // canvas px
  color: [0, 220, 255],
  selColor: [255, 200, 0],
};

const NUDGE = {
  speed: 100, // px/s while an arrow key is held (10 s per 1000 px)
  fastMul: 5, // SHIFT multiplier
  holdDelay: 250, // ms before a held arrow starts gliding (taps move 1px)
};

// Default quads: [x, y, width, height, angle] — center, size, rotation.
const OBSTACLES = [
  [315.0, 308.5, 208.8, 154.2, -0.65452], // Mesh print
  [497.2, 274.2, 68.1, 303.0, -0.70336], // Red-blue glasses
  [926.0, 289.5, 148.0, 129.0, 0.0], // Folded paper
  [815.5, 415.2, 140.6, 170.0, -0.32277], // Striped print
  [652.8, 614.0, 482.5, 639.0, -0.0058], // Black line-art sheet
  [671.2, 685.0, 308.5, 429.0, -0.00339], // Gold-patterned sheet
  [516.5, 562.5, 57.0, 57.0, 0.0], // Small ring
  [256.0, 770.5, 77.1, 396.7, 0.05702], // Feather
  [349.0, 768.8, 317.4, 38.9, -0.43917], // Internet Explorer strip
  [592.0, 925.2, 214.9, 211.1, 0.21167], // Art + Code card
  [375.2, 944.0, 232.2, 246.2, 0.48842], // Risograph card
  [880.2, 880.0, 236.8, 255.9, -0.30827], // Woven panel
  [119.5, 1032.0, 25.6, 167.4, -0.66422], // Meetup label
  [140.5, 1023.0, 45.9, 169.1, -0.27319], // Seattle address label
];

const STORE = { quads: "scc-potluck.quads.v1", map: "scc-potluck.map.v1" };

// ═══════════════════════ STATE ═══════════════════════

const W = CANVAS;
const H = CANVAS;

let pg; // the offscreen canvas
let trail; // particle trails, faded a bit every frame
let gridEls = []; // grid lines and dots, each with its own switch-on time
let gridBase; // the always-on grid, prerendered
let pMapper, quadMap;

// particles, structure-of-arrays
const MAXP = FLUID.maxParticles;
const PX = new Float32Array(MAXP); // position
const PY = new Float32Array(MAXP);
const VX = new Float32Array(MAXP); // velocity
const VY = new Float32Array(MAXP);
const OX = new Float32Array(MAXP); // position before this step
const OY = new Float32Array(MAXP);
const FX = new Float32Array(MAXP); // position at the start of this frame
const FY = new Float32Array(MAXP);
const LIFE = new Float32Array(MAXP); // seconds left
let count = 0;
let spawnDebt = 0;
let stepDebt = 0;
let simTime = 0;

// spatial hash over the canvas plus the spawn margins
const HX0 = -SPAWN.marginX - 64;
const HY0 = -SPAWN.above - 64;
const HCOLS = Math.ceil((W - 2 * HX0) / FLUID.radius);
const HROWS = Math.ceil((H - HY0 + 64) / FLUID.radius);
const cellStart = new Int32Array(HCOLS * HROWS + 1);
const cellOfP = new Int32Array(MAXP);
const sorted = new Int32Array(MAXP);

let font;
let messages = []; // { lines, img, ox, oy } prerendered per message
let textStart = 0; // millis() when the cycle started

let quads = []; // { pts: [{x, y} x4], col: collision data }
let quadEdit = false;
let helpEl;
let vertexTree;
let sel = null; // selected quad
let selVertex = null; // { quad, idx } selected vertex (arrow keys move it)
let hover = null; // { quad, idx } vertex under the mouse
let drag = null; // { type: "vertex" | "quad" | "pending" | "rect", ... }
let pendingPts = []; // quad being drawn click by click
let nudgeStart = 0;

const ARROWS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];

// ═══════════════════════ SKETCH ═══════════════════════

window.preload = function () {
  font = loadFont(TEXT.font);
};

window.setup = function () {
  createCanvas(windowWidth, windowHeight, WEBGL);
  pixelDensity(1);

  pg = createGraphics(CANVAS, CANVAS);
  pg.pixelDensity(1);
  trail = createGraphics(CANVAS, CANVAS);
  trail.pixelDensity(1);
  trail.background(0);
  buildGrid();

  pMapper = createProjectionMapper(this);
  quadMap = pMapper.createQuadMap(CANVAS, CANVAS);
  if (!loadMapLocal()) fitMapToWindow();
  fixMeshUVs();

  quads = loadQuadsLocal() ?? defaultQuads();
  quadsMoved();

  buildMessages();
  textStart = millis();
  window.potluckDebug = { messages, quads: () => quads, count: () => count }; // for testing

  helpEl = createDiv("");
  helpEl.style("position", "fixed");
  helpEl.style("left", "4px");
  helpEl.style("top", "4px");
  helpEl.style("padding", "8px 10px");
  helpEl.style("font", "12px/1.5 monospace");
  // half size, tucked into the top-left corner so it doesn't block the show
  helpEl.style("transform", "scale(0.5)");
  helpEl.style("transform-origin", "top left");
  helpEl.style("color", "#ddd");
  helpEl.style("background", "rgba(0,0,0,0.7)");
  helpEl.style("white-space", "pre");
  helpEl.style("pointer-events", "none");
  updateHelp();

  // p5 swallows key repeats, so stop the browser acting on them too
  window.addEventListener("keydown", (e) => {
    if (e.key === "Tab" || ARROWS.includes(e.key)) e.preventDefault();
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", onFileDrop);
};

window.draw = function () {
  const dt = Math.min(deltaTime / 1000, 1 / 20);
  simulate(dt);

  if (quadEdit) {
    applyHeldNudge(dt);
    hover = drag ? null : pickVertex(mouseCanvas());
  }
  renderScene();

  background(0);
  // texW/H = the surface size, so the whole 1080 texture fills it even when
  // p5.mapper clamped the surface to a smaller window.
  quadMap.displayTexture(pg, 0, 0, quadMap.width, quadMap.height);
  if (frameCount === 1) {
    const f = PROJECTION.nearest ? NEAREST : LINEAR;
    _renderer.getTexture(pg).setInterpolation(f, f);
  }

  if (isCalibratingMapper() && frameCount % 30 === 0) saveMapLocal();
};

window.windowResized = function () {
  resizeCanvas(windowWidth, windowHeight);
};

// ═══════════════════════ FLUID ═══════════════════════

function simulate(dt) {
  for (let i = 0; i < count; i++) {
    FX[i] = PX[i];
    FY[i] = PY[i];
    LIFE[i] -= dt;
  }
  spawn(dt);

  // fixed-size steps, so the fluid behaves the same at any frame rate
  const h = 1 / FLUID.stepHz;
  stepDebt = Math.min(stepDebt + dt, 6 * h);
  while (stepDebt >= h) {
    stepDebt -= h;
    simTime += h;
    step(h);
  }
  cull();
}

// Rejection-sample x so particles fall in noise-placed streams.
function spawnX() {
  const span = W + 2 * SPAWN.marginX;
  let x = 0;
  for (let tries = 0; tries < 24; tries++) {
    x = -SPAWN.marginX + Math.random() * span;
    const n = noise(x * SPAWN.streamScale, simTime * SPAWN.streamDrift);
    const p = Math.pow(constrain((n - 0.25) / 0.5, 0, 1), 1 + 8 * SPAWN.streams);
    if (Math.random() < p) break;
  }
  return x;
}

function spawn(dt) {
  spawnDebt += SPAWN.rate * dt;
  while (spawnDebt >= 1) {
    spawnDebt -= 1;
    if (count >= MAXP) continue;
    const i = count++;
    PX[i] = FX[i] = spawnX();
    PY[i] = FY[i] = -Math.random() * SPAWN.above;
    VX[i] = SPAWN.wind;
    VY[i] = SPAWN.speed * (0.8 + 0.4 * Math.random());
    LIFE[i] = FLUID.lifeMin + Math.random() * (FLUID.lifeMax - FLUID.lifeMin);
  }
}

function step(dt) {
  const g = FLUID.gravity * dt;
  const drag = 1 - FLUID.airDrag * dt;
  for (let i = 0; i < count; i++) {
    VY[i] += g;
    VX[i] *= drag;
    VY[i] *= drag;
    OX[i] = PX[i];
    OY[i] = PY[i];
    PX[i] += VX[i] * dt;
    PY[i] += VY[i] * dt;
  }

  buildHash();
  relax();

  const vmax = FLUID.maxSpeed;
  for (let i = 0; i < count; i++) {
    VX[i] = (PX[i] - OX[i]) / dt;
    VY[i] = (PY[i] - OY[i]) / dt;
    collide(i);
    const s = Math.hypot(VX[i], VY[i]);
    if (s > vmax) {
      VX[i] *= vmax / s;
      VY[i] *= vmax / s;
    }
  }
}

const hashCell = (x, y) => {
  const cx = Math.min(HCOLS - 1, Math.max(0, Math.floor((x - HX0) / FLUID.radius)));
  const cy = Math.min(HROWS - 1, Math.max(0, Math.floor((y - HY0) / FLUID.radius)));
  return cy * HCOLS + cx;
};

// Counting sort of particle indices by hash cell.
function buildHash() {
  cellStart.fill(0);
  for (let i = 0; i < count; i++) {
    const c = hashCell(PX[i], PY[i]);
    cellOfP[i] = c;
    cellStart[c + 1]++;
  }
  for (let c = 0; c < HCOLS * HROWS; c++) cellStart[c + 1] += cellStart[c];
  const fill = cellStart.slice(0, HCOLS * HROWS);
  for (let i = 0; i < count; i++) sorted[fill[cellOfP[i]]++] = i;
}

// Double density relaxation: each particle pushes its neighbors apart
// (or pulls them in, below rest density) by a pressure from how crowded it
// is, plus a near-pressure that stops clumping.
const nbJ = new Int32Array(256);
const nbQ = new Float32Array(256);
const nbX = new Float32Array(256);
const nbY = new Float32Array(256);

function relax() {
  const h = FLUID.radius;
  const h2 = h * h;
  const maxD = 0.5 * h;
  for (let i = 0; i < count; i++) {
    const xi = PX[i];
    const yi = PY[i];
    const c = cellOfP[i];
    const cx = c % HCOLS;
    const cy = (c / HCOLS) | 0;
    let rho = 0;
    let rhoN = 0;
    let n = 0;
    for (let y = Math.max(0, cy - 1); y <= Math.min(HROWS - 1, cy + 1); y++) {
      for (let x = Math.max(0, cx - 1); x <= Math.min(HCOLS - 1, cx + 1); x++) {
        const cc = y * HCOLS + x;
        for (let k = cellStart[cc]; k < cellStart[cc + 1]; k++) {
          const j = sorted[k];
          if (j === i) continue;
          const dx = PX[j] - xi;
          const dy = PY[j] - yi;
          const r2 = dx * dx + dy * dy;
          if (r2 >= h2 || n >= 256) continue;
          const r = Math.sqrt(r2);
          const q = 1 - r / h;
          rho += q * q;
          rhoN += q * q * q;
          nbJ[n] = j;
          nbQ[n] = q;
          if (r > 1e-4) {
            nbX[n] = dx / r;
            nbY[n] = dy / r;
          } else {
            const a = Math.random() * Math.PI * 2;
            nbX[n] = Math.cos(a);
            nbY[n] = Math.sin(a);
          }
          n++;
        }
      }
    }
    if (n === 0) continue;

    const P = FLUID.stiffness * (rho - FLUID.restDensity);
    const PN = FLUID.nearStiffness * rhoN;
    let ddx = 0;
    let ddy = 0;
    for (let m = 0; m < n; m++) {
      const q = nbQ[m];
      let D = 0.5 * h * (P * q + PN * q * q);
      D = Math.max(-maxD, Math.min(maxD, D)) * 0.5;
      const j = nbJ[m];
      PX[j] += D * nbX[m];
      PY[j] += D * nbY[m];
      ddx -= D * nbX[m];
      ddy -= D * nbY[m];
    }
    PX[i] += ddx;
    PY[i] += ddy;
  }
}

// Push a particle that ended up inside a quad out through the nearest edge,
// bouncing the normal part of its velocity and damping the tangential part.
function collide(i) {
  const x = PX[i];
  const y = PY[i];
  for (const q of quads) {
    const c = q.col;
    if (x < c.minX || x > c.maxX || y < c.minY || y > c.maxY) continue;
    if (!pointInQuad(q.pts, x, y)) continue;

    let best = Infinity;
    let bx = 0, by = 0, bnx = 0, bny = 0;
    for (const e of c.edges) {
      const t = Math.max(0, Math.min(1, ((x - e.ax) * e.dx + (y - e.ay) * e.dy) / e.len2));
      const px = e.ax + t * e.dx;
      const py = e.ay + t * e.dy;
      const d = (x - px) ** 2 + (y - py) ** 2;
      if (d < best) {
        best = d;
        bx = px;
        by = py;
        bnx = e.nx;
        bny = e.ny;
      }
    }
    PX[i] = bx + bnx * 0.5;
    PY[i] = by + bny * 0.5;

    const vn = VX[i] * bnx + VY[i] * bny;
    if (vn < 0) {
      const tx = VX[i] - vn * bnx;
      const ty = VY[i] - vn * bny;
      VX[i] = tx * (1 - FLUID.friction) - vn * FLUID.restitution * bnx;
      VY[i] = ty * (1 - FLUID.friction) - vn * FLUID.restitution * bny;
    }
    return;
  }
}

// Drop particles that fell off the canvas (swap-remove).
function cull() {
  const xMin = -SPAWN.marginX - 40;
  const xMax = W + SPAWN.marginX + 40;
  for (let i = count - 1; i >= 0; i--) {
    if (LIFE[i] > 0 && PY[i] < H + 10 && PX[i] > xMin && PX[i] < xMax && PY[i] > HY0) continue;
    const l = --count;
    PX[i] = PX[l]; PY[i] = PY[l];
    VX[i] = VX[l]; VY[i] = VY[l];
    FX[i] = FX[l]; FY[i] = FY[l];
    LIFE[i] = LIFE[l];
  }
}

// ═══════════════════════ GRID ═══════════════════════

// Every line segment and dot gets a switch-on time within the sweep: mostly
// by height (top first), partly by smooth noise, so the front is ragged.
function buildGrid() {
  const s = W / GRID.cells;
  const raw = [];
  for (let i = 0; i <= GRID.cells; i++) {
    for (let j = 0; j <= GRID.cells; j++) {
      const x = i * s;
      const y = j * s;
      raw.push({ dot: true, x1: x, y1: y });
      if (i < GRID.cells) raw.push({ x1: x, y1: y, x2: x + s, y2: y });
      if (j < GRID.cells) raw.push({ x1: x, y1: y, x2: x, y2: y + s });
    }
  }
  noiseSeed(59);
  const ns = raw.map((e) => {
    const mx = e.dot ? e.x1 : (e.x1 + e.x2) / 2;
    const my = e.dot ? e.y1 : (e.y1 + e.y2) / 2;
    e.my = my;
    return noise(mx * GRID.noiseScale, my * GRID.noiseScale) + 0.15 * Math.random();
  });
  const lo = Math.min(...ns);
  const hi = Math.max(...ns);
  raw.forEach((e, k) => {
    const n = (ns[k] - lo) / (hi - lo);
    e.tOn = GRID.sweepSec * (GRID.direction * (e.my / H) + (1 - GRID.direction) * n);
  });
  gridEls = raw;

  // the always-on grid, drawn once
  gridBase = document.createElement("canvas");
  gridBase.width = W;
  gridBase.height = H;
  const ctx = gridBase.getContext("2d");
  for (const e of gridEls) drawGridEl(ctx, e, GRID.lineAlpha, GRID.dotAlpha);
}

function drawGridEl(ctx, e, lineA, dotA) {
  if (e.dot) {
    ctx.fillStyle = `rgba(255,255,255,${dotA})`;
    ctx.beginPath();
    ctx.arc(e.x1, e.y1, GRID.dotSize / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.strokeStyle = `rgba(255,255,255,${lineA})`;
    ctx.lineWidth = GRID.lineWeight;
    ctx.lineCap = "butt";
    ctx.beginPath();
    ctx.moveTo(e.x1, e.y1);
    ctx.lineTo(e.x2, e.y2);
    ctx.stroke();
  }
}

function drawGrid() {
  const ctx = pg.drawingContext;
  ctx.drawImage(gridBase, 0, 0);

  const period = GRID.restSec + GRID.sweepSec + GRID.showSec + GRID.fadeOutSec;
  const t = (millis() / 1000) % period - GRID.restSec;
  if (t < 0) return;

  // Sweep: add light on top of the base, up to the peak brightness. The
  // background is black, so additive alpha lands exactly on base + boost.
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const boostLine = GRID.peakLineAlpha - GRID.lineAlpha;
  const boostDot = GRID.peakDotAlpha - GRID.dotAlpha;
  for (const e of gridEls) {
    const u = t - e.tOn;
    if (u < 0) continue;
    let a;
    if (u < GRID.fadeInSec) a = u / GRID.fadeInSec;
    else if (u < GRID.showSec) a = 1;
    else a = 1 - (u - GRID.showSec) / GRID.fadeOutSec;
    if (a <= 0) continue;
    drawGridEl(ctx, e, a * boostLine, a * boostDot);
  }
  ctx.restore();
}

// ═══════════════════════ MESSAGE ═══════════════════════

// Joystix is a pixel font on a 1/10 em grid (caps are 7 font pixels tall).
// Each glyph is drawn from its outline at a large size and sampled at the
// center of every font pixel, giving a bitmap we can draw at any block size.
const FONT_PX_PER_EM = 10;
const SPACE_COLS = 4; // width of a space, in font pixels (plus tracking either side)
const glyphCache = new Map();

function glyph(ch) {
  if (glyphCache.has(ch)) return glyphCache.get(ch);
  const S = 200;
  const unit = S / FONT_PX_PER_EM;
  const cw = 2 * S;
  const c = document.createElement("canvas");
  c.width = cw;
  c.height = cw;
  const g = c.getContext("2d", { willReadFrequently: true });
  const base = 1.5 * S; // baseline
  const path = font.font.getPath(ch, unit, base, S);
  path.fill = "#fff";
  path.draw(g);
  const d = g.getImageData(0, 0, cw, cw).data;
  const on = (x, y) => d[(Math.floor(y) * cw + Math.floor(x)) * 4 + 3] > 127;

  let x0 = cw, x1 = -1, y0 = cw, y1 = -1;
  for (let y = 0; y < cw; y++) {
    for (let x = 0; x < cw; x++) {
      if (!on(x, y)) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) {
    // no ink (a space): just a gap, ignored for the line's height
    const gap = { cols: SPACE_COLS, rows: 0, top: null, bits: [] };
    glyphCache.set(ch, gap);
    return gap;
  }
  const cols = Math.max(1, Math.round((x1 - x0 + 1) / unit));
  const rows = Math.max(1, Math.round((y1 - y0 + 1) / unit));
  const bits = [];
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      if (on(x0 + (k + 0.5) * unit, y0 + (r + 0.5) * unit)) bits.push([k, r]);
    }
  }
  const out = { cols, rows, top: Math.round((y0 - base) / unit), bits };
  glyphCache.set(ch, out);
  return out;
}

// A line of text as font-pixel cells, trimmed to its ink.
function lineCells(str) {
  const gs = [...str].map(glyph);
  const inked = gs.filter((g) => g.rows > 0);
  const top = Math.min(...inked.map((g) => g.top));
  const bottom = Math.max(...inked.map((g) => g.top + g.rows));
  const cellsOut = [];
  let x = 0;
  gs.forEach((g, i) => {
    for (const [k, r] of g.bits) cellsOut.push([x + k, g.top - top + r]);
    x += g.cols + (i < gs.length - 1 ? TEXT.tracking : 0);
  });
  return { str, cols: x, rows: bottom - top, cells: cellsOut };
}

function buildMessages() {
  const defs = MESSAGES.map((m) => (typeof m === "string" ? { text: m } : m));
  const parsed = defs.map((d) => d.text.split("/").map(lineCells));
  const isPair = (lines) => lines[1].str === "+";
  const px = (v) => Math.max(1, Math.round(v)); // whole-pixel blocks only

  messages = parsed.map((lines, mi) => {
    const wordPx = defs[mi].px ?? (isPair(lines) ? TEXT.pairPx : TEXT.trioPx);
    const cellOf = (l) => px(l.str === "+" ? TEXT.plusPx : wordPx);
    const hts = lines.map((l) => l.rows * cellOf(l));

    // Base centers are TEXT.lineY; the outer rows then slide toward the
    // middle one so the empty space between rows is scaled by rowGap.
    const ys = TEXT.lineY.slice();
    const gapAbove = ys[1] - hts[1] / 2 - (ys[0] + hts[0] / 2);
    const gapBelow = ys[2] - hts[2] / 2 - (ys[1] + hts[1] / 2);
    ys[0] += gapAbove * (1 - TEXT.rowGap);
    ys[2] -= gapBelow * (1 - TEXT.rowGap);

    const placed = lines.map((l, li) => {
      const cell = cellOf(l);
      const x0 = Math.round(TEXT.left);
      const y0 = Math.round(ys[li] - hts[li] / 2);
      const w = l.cols * cell;
      if (w > TEXT.maxWidth) console.warn(`"${l.str}" is ${w}px wide, over TEXT.maxWidth (${TEXT.maxWidth})`);
      return { str: l.str, cell, x0, y0, x1: x0 + w, y1: y0 + hts[li], cells: l.cells };
    });

    // Prerender into a canvas just big enough for this message.
    const ox = Math.min(...placed.map((l) => l.x0));
    const oy = Math.min(...placed.map((l) => l.y0));
    const img = document.createElement("canvas");
    img.width = Math.max(...placed.map((l) => l.x1)) - ox;
    img.height = Math.max(...placed.map((l) => l.y1)) - oy;
    const g = img.getContext("2d");
    g.fillStyle = `rgb(${TEXT.color.join(",")})`;
    for (const l of placed) {
      for (const [k, r] of l.cells) g.fillRect(l.x0 - ox + k * l.cell, l.y0 - oy + r * l.cell, l.cell, l.cell);
    }
    return { text: defs[mi].text, lines: placed, img, ox, oy };
  });
}

// Elapsed-time cycle: hold, then fade out + fade in over fadeMs in total.
function drawMessage() {
  const half = TEXT.fadeMs / 2;
  const period = TEXT.holdMs + TEXT.fadeMs;
  const t = millis() - textStart + half; // start fully faded in
  const local = t % period;
  const m = messages[Math.floor(t / period) % messages.length];
  let a = 1;
  if (local < half) a = local / half;
  else if (local > period - half) a = (period - local) / half;

  const ctx = pg.drawingContext;
  ctx.save();
  ctx.globalAlpha = a;
  ctx.imageSmoothingEnabled = false; // 1:1 at whole pixels anyway; keep it blocky
  ctx.drawImage(m.img, m.ox, m.oy);
  ctx.restore();
}

// ═══════════════════════ QUADS ═══════════════════════

function defaultQuads() {
  return OBSTACLES.map(([cx, cy, w, h, a]) => {
    const c = Math.cos(a);
    const s = Math.sin(a);
    const corners = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
    return makeQuad(corners.map(([x, y]) => ({ x: cx + x * c - y * s, y: cy + x * s + y * c })));
  });
}

function makeQuad(pts) {
  return { pts: pts.map((p) => ({ x: p.x, y: p.y })), col: null };
}

// Bounding box and edges with outward normals, for particle collisions.
function quadCollider(pts) {
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    area2 += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  const edges = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const s = area2 > 0 ? 1 : -1;
    edges.push({ ax: a.x, ay: a.y, dx, dy, len2: len * len, nx: (s * dy) / len, ny: (-s * dx) / len });
  }
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys), edges };
}

// Geometry changed: refresh colliders and the vertex quadtree.
function quadsMoved() {
  for (const q of quads) q.col = quadCollider(q.pts);
  vertexTree = new QuadTree(6, vec4(-CANVAS, -CANVAS, 2 * CANVAS, 2 * CANVAS));
  for (const q of quads) {
    q.pts.forEach((p, idx) => vertexTree.Insert({ quad: q, idx }, vec4(p.x, p.y, p.x, p.y)));
  }
}

// ...and save (on mouse/key release, not every frame of a drag).
function quadsChanged() {
  quadsMoved();
  saveQuadsLocal();
}

function deleteQuad(q) {
  quads = quads.filter((o) => o !== q);
  if (sel === q) sel = null;
  if (selVertex && selVertex.quad === q) selVertex = null;
  quadsChanged();
}

function pointInQuad(pts, x, y) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

// ═══════════════════════ RENDER ═══════════════════════

function renderScene() {
  pg.background(0);
  drawGrid();

  // The message sits on the topmost quad under its center (the gold page), so
  // quads stacked above that page (ring, cards) still cover it.
  let textAfter = -1;
  for (let i = quads.length - 1; i >= 0 && textAfter < 0; i--) {
    if (pointInQuad(quads[i].pts, TEXT.left + TEXT.maxWidth / 2, TEXT.lineY[1])) textAfter = i;
  }

  pg.noStroke();
  pg.fill(0);
  if (textAfter < 0) drawMessage();
  quads.forEach((q, i) => {
    quadShape(q.pts);
    if (i === textAfter) drawMessage();
  });

  drawTrails();
  // black adds nothing, so the trail buffer can be added straight on top
  const ctx = pg.drawingContext;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.drawImage(trail.elt, 0, 0);
  ctx.restore();

  if (quadEdit) drawEditOverlay();
}

function drawTrails() {
  const ctx = trail.drawingContext;
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = `rgba(0,0,0,${TRAIL.fade})`;
  ctx.fillRect(0, 0, W, H);
  // An 8-bit alpha fade stalls at a few levels above black, leaving faint
  // ghost trails. color-burn with near-white takes a small constant amount
  // off dark pixels, which clears that residue.
  ctx.globalCompositeOperation = "color-burn";
  ctx.fillStyle = "rgb(250,250,250)";
  ctx.fillRect(0, 0, W, H);

  // Streaks batched into a few brightness levels, so particles near the end
  // of their life fade out instead of blinking off.
  ctx.globalCompositeOperation = "source-over";
  ctx.lineWidth = TRAIL.width;
  ctx.lineCap = "round";
  const LEVELS = 4;
  for (let lv = 1; lv <= LEVELS; lv++) {
    ctx.strokeStyle = `rgba(255,255,255,${(TRAIL.alpha * lv) / LEVELS})`;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const f = Math.min(1, LIFE[i] / FLUID.fadeSec);
      if (Math.min(LEVELS, Math.ceil(f * LEVELS)) !== lv) continue;
      ctx.moveTo(FX[i], FY[i]);
      // a zero-length segment still draws a round dot
      ctx.lineTo(PX[i] + 0.01, PY[i]);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function quadShape(pts) {
  pg.beginShape();
  for (const p of pts) pg.vertex(p.x, p.y);
  pg.endShape(CLOSE);
}

function drawEditOverlay() {
  const m = mouseCanvas();
  pg.push();
  pg.noFill();
  pg.strokeWeight(2);
  for (const q of quads) {
    pg.stroke(...(q === sel ? EDIT.selColor : EDIT.color));
    quadShape(q.pts);
  }

  pg.noStroke();
  for (const q of quads) {
    pg.fill(...(q === sel ? EDIT.selColor : EDIT.color));
    for (const p of q.pts) pg.circle(p.x, p.y, 9);
  }

  pg.noFill();
  if (selVertex) {
    const p = selVertex.quad.pts[selVertex.idx];
    pg.stroke(...EDIT.selColor);
    pg.circle(p.x, p.y, 22);
  }
  if (hover) {
    const p = hover.quad.pts[hover.idx];
    pg.stroke(255);
    pg.circle(p.x, p.y, EDIT.pickRadius * 2);
  }

  pg.stroke(...EDIT.selColor);
  if (pendingPts.length) {
    pg.beginShape();
    for (const p of pendingPts) pg.vertex(p.x, p.y);
    pg.vertex(m.x, m.y);
    pg.endShape();
    for (const p of pendingPts) pg.circle(p.x, p.y, 9);
  }
  if (drag && drag.type === "rect") {
    pg.rect(drag.start.x, drag.start.y, drag.cur.x - drag.start.x, drag.cur.y - drag.start.y);
  }

  // crosshair, so the mouse is visible on the projection
  pg.stroke(255, 60, 120);
  pg.line(m.x - 14, m.y, m.x + 14, m.y);
  pg.line(m.x, m.y - 14, m.x, m.y + 14);
  pg.pop();
}

// ═══════════════════════ INPUT ═══════════════════════

// Mouse position in offscreen-canvas pixels, through the projection map.
function mouseCanvas() {
  const sx = mouseX - width / 2 - quadMap.x;
  const sy = mouseY - height / 2 - quadMap.y;
  const [u, v] = quadMap.perspT.transformInverse(sx, sy);
  return { x: (u * CANVAS) / quadMap.width, y: (v * CANVAS) / quadMap.height };
}

function pickVertex(m) {
  const r = EDIT.pickRadius;
  let best = null;
  let bestD = r;
  for (const o of vertexTree.GetOverlappingObjects(vec4(m.x - r, m.y - r, m.x + r, m.y + r))) {
    const p = o.quad.pts[o.idx];
    const d = Math.hypot(p.x - m.x, p.y - m.y);
    if (d <= bestD) {
      best = o;
      bestD = d;
    }
  }
  return best;
}

function pickQuad(m) {
  for (let i = quads.length - 1; i >= 0; i--) {
    if (pointInQuad(quads[i].pts, m.x, m.y)) return quads[i];
  }
  return null;
}

const canEdit = () => quadEdit && !isCalibratingMapper();

window.mousePressed = function () {
  if (!canEdit() || mouseButton !== LEFT) return;
  const m = mouseCanvas();

  if (pendingPts.length) {
    pendingPts.push(m);
    if (pendingPts.length === 4) {
      sel = makeQuad(pendingPts);
      selVertex = null;
      quads.push(sel);
      pendingPts = [];
      quadsChanged();
    }
    return;
  }

  const v = pickVertex(m);
  if (v) {
    sel = v.quad;
    selVertex = v;
    drag = { type: "vertex", quad: v.quad, idx: v.idx };
    return;
  }
  selVertex = null;
  const q = pickQuad(m);
  if (q) {
    sel = q;
    drag = { type: "quad", quad: q, last: m };
    return;
  }
  sel = null;
  drag = { type: "pending", start: m, cur: m };
};

window.mouseDragged = function () {
  if (!canEdit() || !drag) return;
  const m = mouseCanvas();

  if (drag.type === "vertex") {
    Object.assign(drag.quad.pts[drag.idx], { x: m.x, y: m.y });
    quadsMoved();
  } else if (drag.type === "quad") {
    moveQuad(drag.quad, m.x - drag.last.x, m.y - drag.last.y);
    drag.last = m;
    quadsMoved();
  } else {
    drag.cur = m;
    if (drag.type === "pending" && Math.hypot(m.x - drag.start.x, m.y - drag.start.y) > 6) {
      drag.type = "rect";
    }
  }
};

window.mouseReleased = function () {
  if (!drag) return;
  const d = drag;
  drag = null;

  if (d.type === "rect") {
    const { start: a, cur: b } = d;
    if (Math.abs(b.x - a.x) > 8 && Math.abs(b.y - a.y) > 8) {
      const x0 = Math.min(a.x, b.x);
      const x1 = Math.max(a.x, b.x);
      const y0 = Math.min(a.y, b.y);
      const y1 = Math.max(a.y, b.y);
      sel = makeQuad([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]);
      quads.push(sel);
    }
  } else if (d.type === "pending") {
    pendingPts = [d.start];
  }
  quadsChanged();
};

function moveQuad(q, dx, dy) {
  for (const p of q.pts) {
    p.x += dx;
    p.y += dy;
  }
}

// Arrow keys move the selected vertex if there is one, else the selected quad.
function nudge(dx, dy) {
  if (selVertex) {
    const p = selVertex.quad.pts[selVertex.idx];
    p.x += dx;
    p.y += dy;
  } else if (sel) {
    moveQuad(sel, dx, dy);
  } else {
    return;
  }
  quadsMoved();
}

function arrowDir() {
  return {
    dx: (keyIsDown(RIGHT_ARROW) ? 1 : 0) - (keyIsDown(LEFT_ARROW) ? 1 : 0),
    dy: (keyIsDown(DOWN_ARROW) ? 1 : 0) - (keyIsDown(UP_ARROW) ? 1 : 0),
  };
}

function applyHeldNudge(dt) {
  if (!canEdit() || !(sel || selVertex) || millis() - nudgeStart < NUDGE.holdDelay) return;
  const { dx, dy } = arrowDir();
  if (!dx && !dy) return;
  const v = NUDGE.speed * (keyIsDown(SHIFT) ? NUDGE.fastMul : 1) * dt;
  nudge(dx * v, dy * v);
}

window.keyPressed = function () {
  if (keyCode === TAB) {
    setQuadEdit(!quadEdit);
    return false;
  }
  const k = key.toLowerCase();
  if (k === "c") {
    if (quadEdit) setQuadEdit(false);
    pMapper.toggleCalibration();
    if (!isCalibratingMapper()) saveMapLocal();
    updateHelp();
  } else if (k === "f") {
    fullscreen(!fullscreen());
  } else if (k === "s") {
    saveJSON({ quads: quadsJSON(), map: mapJSON() }, "scc-potluck.json");
  }

  if (!canEdit()) return;
  if (ARROWS.includes(key)) {
    // a tap moves exactly 1px (SHIFT: fastMul px); holding glides
    nudgeStart = millis();
    const s = keyIsDown(SHIFT) ? NUDGE.fastMul : 1;
    const dx = key === "ArrowLeft" ? -s : key === "ArrowRight" ? s : 0;
    const dy = key === "ArrowUp" ? -s : key === "ArrowDown" ? s : 0;
    nudge(dx, dy);
    return false;
  }
  if (keyCode === ESCAPE) {
    pendingPts = [];
    sel = null;
    selVertex = null;
  } else if ((keyCode === DELETE || keyCode === BACKSPACE) && sel) {
    deleteQuad(sel);
    return false;
  } else if (k === "r" && confirm("Reset all quads to the defaults?")) {
    quads = defaultQuads();
    sel = null;
    selVertex = null;
    quadsChanged();
  }
};

window.keyReleased = function () {
  if (canEdit() && ARROWS.includes(key)) saveQuadsLocal();
};

function setQuadEdit(on) {
  if (on && isCalibratingMapper()) {
    pMapper.toggleCalibration();
    saveMapLocal();
  }
  quadEdit = on;
  drag = null;
  pendingPts = [];
  hover = null;
  if (!on) {
    sel = null;
    selVertex = null;
  }
  updateHelp();
}

// Help only shows while editing; the normal view is just the art.
function updateHelp() {
  const calib = isCalibratingMapper();
  if (calib || quadEdit) cursor();
  else noCursor();

  let txt = "";
  if (calib) {
    txt = "PROJECTION CALIBRATION\ndrag corners to fit · C done";
  } else if (quadEdit) {
    txt = [
      "QUAD EDIT",
      "drag vertex / quad      move + select",
      "drag empty space        new rectangle",
      "click empty space       new quad, 4 clicks",
      "arrows (+SHIFT)         nudge selected vertex / quad",
      "DEL / BACKSPACE         delete selected quad",
      "ESC                     cancel / deselect",
      "R                       reset to defaults",
      "S save file · TAB done",
    ].join("\n");
  }
  helpEl.html(txt);
  helpEl.style("display", txt ? "block" : "none");
}

// ═══════════════════════ SAVE / LOAD ═══════════════════════

const round1 = (v) => Math.round(v * 10) / 10;

function quadsJSON() {
  return quads.map((q) => q.pts.map((p) => [round1(p.x), round1(p.y)]));
}

function quadsFromJSON(arr) {
  return arr.map((pts) => makeQuad(pts.map(([x, y]) => ({ x, y }))));
}

function saveQuadsLocal() {
  localStorage.setItem(STORE.quads, JSON.stringify(quadsJSON()));
}

function loadQuadsLocal() {
  try {
    const raw = localStorage.getItem(STORE.quads);
    return raw ? quadsFromJSON(JSON.parse(raw)) : null;
  } catch (e) {
    console.warn("Couldn't load saved quads:", e);
    return null;
  }
}

function mapJSON() {
  return { surfaces: [quadMap.getJson()], lines: [] };
}

function saveMapLocal() {
  localStorage.setItem(STORE.map, JSON.stringify(mapJSON()));
}

function loadMapLocal() {
  try {
    const raw = localStorage.getItem(STORE.map);
    if (!raw) return false;
    pMapper.loadedJson(JSON.parse(raw));
    return true;
  } catch (e) {
    console.warn("Couldn't load saved projection map:", e);
    return false;
  }
}

// First run: a centered square filling most of the window.
function fitMapToWindow() {
  const s = 0.9 * Math.min(width, height);
  quadMap.x = -s / 2;
  quadMap.y = -s / 2;
  const m = quadMap.mesh;
  Object.assign(m[quadMap.TL], { x: 0, y: 0 });
  Object.assign(m[quadMap.TR], { x: s, y: 0 });
  Object.assign(m[quadMap.BR], { x: s, y: s });
  Object.assign(m[quadMap.BL], { x: 0, y: s });
  quadMap.calculateMesh();
}

// p5.mapper sets mesh UVs to i/res instead of i/(res-1), which crops the
// right and bottom 5% of the texture. Spread them over the full 0..1.
function fixMeshUVs() {
  const res = quadMap.res;
  quadMap.mesh.forEach((mp, i) => {
    mp.u = (i % res) / (res - 1);
    mp.v = Math.floor(i / res) / (res - 1);
  });
}

async function onFileDrop(e) {
  e.preventDefault();
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  try {
    const json = JSON.parse(await file.text());
    if (json.quads) {
      quads = quadsFromJSON(json.quads);
      sel = null;
      selVertex = null;
      quadsChanged();
    }
    const map = json.map ?? (json.surfaces ? json : null);
    if (map) {
      pMapper.loadedJson(map);
      fixMeshUVs();
      saveMapLocal();
    }
  } catch (err) {
    console.warn("Couldn't load dropped file:", err);
  }
}
