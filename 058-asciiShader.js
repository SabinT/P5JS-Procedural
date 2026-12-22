// ASCII shader template — one full-canvas shader on a CP437 grid, via
// lumic/asciiShader.js. The field is the 056 poster's log-spiral SDF; swap
// spiralShader() for your own (or hand createAsciiCanvas a GLSL fragment
// string instead) and everything else stays put.
//
// renderFrame(u) is a pure function of loop phase u in [0,1), which is what
// lets the frame exporter re-render any phase and get a seamless loop.
// Keys: S save PNG, R cycle ramp (1-9 pick one), E export one loop as a PNG
// sequence.

import { loadCp437Sheet } from "./lumic/cp437.js";
import { createAsciiCanvas } from "./lumic/asciiShader.js";
import { exportFrameSequence } from "./lumic/frameExport.js";

// ═══════════════════════ CONFIG ═══════════════════════

const GRID = { cols: 80, rows: 45 }; // character cells; 9x16 px each
const SCALE = 2; // integer blit scale — 80x45 at 2x is 1440x1440
const DISPLAY_PX = 720; // on-screen CSS size

const BG = "#131110";
// null for no frame; a css color, or {color, weight: "single" | "double"}.
// The border lives in the outer ring of cells, so the shader gets the inside.
const BORDER = { color: "#6a5c40", weight: "double" };

// One ink per band step, dark -> bright (or a PALETTES preset name).
const COLORS = ["#2a2318", "#5a4526", "#a87c34", "#ffb642", "#ffe9b8"];
// Ramps: R cycles the list, keys 1-9 pick from it directly. Entries are preset
// names from lumic/asciiShader.js — blocks, shades, simple, ascii, dots,
// symbols, binary, long — or a literal ramp string like " .-o#", dark -> bright.
const RAMPS = ["blocks", "simple", "ascii", "dots", "shades", "symbols", "binary", "long"];

const ART = {
  zoom: 1, // >1 zooms into shader space
  tightness: 0.55, // spiral winding density (bands per radius octave)
  turns: 1, // band-periods advanced per loop — integer keeps the loop seamless
  centerSoften: 0.02, // added to r² so the center doesn't degenerate into noise
  rampIndex: 1,
};

const LOOP = { T: 480, fps: 60 }; // 8 s master period
const EXPORT = { prefix: "asciiShader_" };

// ═══════════════════════ SKETCH ═══════════════════════

let sheet;
let art;

window.preload = function () {
  sheet = loadCp437Sheet();
};

window.setup = function () {
  art = createAsciiCanvas(GRID.cols, GRID.rows, spiralShader, {
    sheet,
    ramp: RAMPS[ART.rampIndex],
    colors: COLORS, // colorMode "ramp": ink follows the band value
    border: BORDER,
    bg: BG,
    zoom: ART.zoom,
  });

  const cnv = createCanvas(art.pxWidth(SCALE), art.pxHeight(SCALE));
  pixelDensity(1); // 1 canvas pixel == 1 texture pixel
  noSmooth(); // nearest-neighbour scaling, no blur
  frameRate(LOOP.fps);
  cnv.elt.style.width = `${DISPLAY_PX}px`;
  cnv.elt.style.height = `${DISPLAY_PX}px`;
  cnv.elt.style.imageRendering = "pixelated";

  window.renderFrame = renderFrame; // debug/testing hook
};

window.draw = function () {
  renderFrame((frameCount % LOOP.T) / LOOP.T);
};

/** The whole frame at loop phase u in [0,1) — no state carried between frames. */
function renderFrame(u) {
  background(BG);
  art.draw(u, 0, 0, SCALE); // shade every cell, then blit the grid
}

window.keyPressed = function () {
  if (key === "s" || key === "S") save("058-asciiShader.png");
  if (key === "r" || key === "R") useRamp((ART.rampIndex + 1) % RAMPS.length);
  if (key >= "1" && key <= "9") useRamp(Number(key) - 1);
  if (key === "e" || key === "E") {
    exportFrameSequence({ frames: LOOP.T, fps: LOOP.fps, render: renderFrame, prefix: EXPORT.prefix });
  }
};

/** Switch to RAMPS[i]; a digit past the end of the list does nothing. */
function useRamp(i) {
  if (i < 0 || i >= RAMPS.length) return;
  ART.rampIndex = i;
  art.setRamp(RAMPS[i]);
}

// ─────────────────────── the shader ───────────────────────
// Called once per cell. x, y are shader space: y up, the shaded area's height
// spanning [-0.5, 0.5] and x widened by its pixel aspect, so circles are
// round. Return a value in [0,1] (or [r,g,b], or {v, color, char}).

/**
 * Log-spiral band value in [0,1): the shading ramp position within a band.
 * Adapted from the GLSL
 *   abs(fract(log(dot(p,p)) * t + atan(p.y, p.x) * 0.159))
 * with 0.159 replaced by exactly 1/2π (the approximation leaves a radial seam
 * where atan2 wraps) and rotation from `turns * u` inside the fract — an
 * integer number of band-periods per loop, so the loop is seamless.
 */
function spiralShader(x, y, u) {
  const r2 = x * x + y * y + ART.centerSoften;
  const angle = Math.atan2(y, x);
  const s = Math.log(r2) * ART.tightness + angle / TWO_PI + ART.turns * u;
  return s - Math.floor(s); // fract
}
