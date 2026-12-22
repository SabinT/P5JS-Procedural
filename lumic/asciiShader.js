/**
 * ASCII shader canvas — shade a grid of CP437 character cells with a shader.
 *
 * The shader runs once per cell; its value picks a glyph from an ASCII ramp
 * (dark -> bright) and the ink color comes either from the ramp position (one
 * color per ramp step) or from the shader itself. An optional `border` frames
 * the grid. Output goes through an AsciiBuffer, so it composes with everything
 * in asciiCanvas.js — text, panels, more lines — and can paint a pane inside a
 * bigger buffer.
 *
 * The shader is either a JS function
 *
 *   (x, y, t, ctx) => 0.5 + 0.5 * Math.sin(10 * x + t)
 *
 * or a GLSL fragment shader, run at one fragment per cell:
 *
 *   createAsciiCanvas(80, 45, { frag: `void main() { ... }` }, { sheet })
 *
 * Both see the same shader space: y up, the pane's height spanning
 * [-0.5, 0.5], x widened by the pane's *pixel* aspect ratio so circles come
 * out round despite the 9x16 cell. `zoom` and `center` move that window.
 * The two paths agree cell for cell, with one caveat: GLSL values come back
 * through an 8-bit render target, so they are quantized to 1/255 before they
 * pick a glyph, and a value sitting exactly on a ramp step can land either
 * side of it.
 *
 * Typical use:
 *   // preload()
 *   sheet = loadCp437Sheet();   // or setDefaultSheet(loadCp437Sheet()) once,
 *   // setup()                  // and then drop `sheet` from the opts below
 *   art = createAsciiCanvas(80, 45, spiral, {
 *     sheet, ramp: "blocks", colors: "amber", border: "#6a5c40",
 *   });
 *   createCanvas(art.pxWidth(2), art.pxHeight(2));
 *   pixelDensity(1);
 *   noSmooth();
 *   // draw()
 *   art.draw(millis() / 1000, 0, 0, 2);
 *
 * Color budget: asciiCanvas tints one copy of the glyph atlas per distinct ink
 * color, so shader colors are quantized to `colorLevels` steps per channel
 * before they get there. Ramp/fixed color modes use a handful of colors and
 * cost nothing; leave quantization on for shader colors unless the shader
 * provably makes only a few.
 */

import { CHAR_W, CHAR_H, codeToChar, hasChar } from "./cp437.js";
import { createBuffer } from "./asciiCanvas.js";
import { clamp01 } from "./easing.js";

/** Re-exported: set one atlas for every canvas instead of passing opts.sheet. */
export { setDefaultSheet } from "./asciiCanvas.js";

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

/**
 * ASCII ramps, dark -> bright. All characters exist in CP437. A leading space
 * means "leave the cell empty"; ramps without one ink every cell.
 */
export const RAMPS = {
  blocks: " ░▒▓█", // CP437 shade blocks — the default
  shades: "░▒▓█", // same without the blank: solid coverage
  simple: " .-o#",
  ascii: " .:-=+*#%@", // the classic 10-step ramp
  dots: " ·∙•█",
  symbols: " ·∙+*≡■█",
  binary: " █",
  long: " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$",
};

/** Ramp preset names, in cycling order (see nextRamp()). */
export const RAMP_NAMES = Object.keys(RAMPS);

/** Ink palettes for colorMode "ramp", dark -> bright. */
export const PALETTES = {
  mono: ["#ffffff"],
  amber: ["#2a2318", "#5a4526", "#a87c34", "#ffb642", "#ffe9b8"],
  phosphor: ["#0b2b12", "#177a2f", "#2fbf4c", "#7ee081", "#d8ffd0"],
  ice: ["#101c3c", "#20407a", "#3f7ad0", "#7fa3ff", "#dbe9ff"],
  ember: ["#2a0e08", "#7a1f10", "#d1441c", "#ff8a3d", "#ffd9a0"],
  paper: ["#3a3428", "#6e6450", "#a89b7c", "#d8c8a8", "#f4ecd8"],
};

/** Palette preset names, in cycling order (see nextPalette()). */
export const PALETTE_NAMES = Object.keys(PALETTES);

/** Color sources: ramp position, the shader's own color, or one fixed ink. */
export const COLOR_MODES = ["ramp", "shader", "fixed"];

const DEFAULTS = {
  sheet: null, // Cp437Sheet; null falls back to asciiCanvas's default sheet
  buffer: null, // paint into this AsciiBuffer instead of owning one
  originX: 0, // pane's top-left cell inside `buffer`
  originY: 0,
  ramp: "blocks", // preset name | literal string | array of characters
  invert: false, // flip the ramp (and the palette) bright <-> dark
  colorMode: "ramp",
  colors: "mono", // palette preset name | array of css colors, dark -> bright
  color: "#ffffff", // ink for colorMode "fixed"
  bg: null, // cell background; null preserves whatever is already there
  // Frame the pane with a box and inset the shader by one cell. null = none,
  // a css color, or {color, weight: "single" | "double"}.
  border: null,
  zoom: 1, // >1 zooms in (the visible window shrinks)
  center: [0, 0], // shader-space point at the middle of the pane
  skipBlank: true, // don't write cells whose glyph is a space
  channel: "luma", // GLSL value source: "luma" | "r" | "g" | "b" | "a"
  colorLevels: 6, // quantization steps per channel for shader colors
  uniforms: null, // GLSL only: {name: value | (t) => value}
  // GLSL only: prepend GLSL_PRELUDE, unless the fragment source declares vPos
  // itself. A fragment that redeclares a prelude uniform will not compile —
  // either rename it or set prelude: false and declare everything yourself.
  prelude: true,
  vert: null, // GLSL only: custom vertex shader (must output vPos/vUv)
};

// Distinct quantized colors before we grumble about the atlas cache.
const COLOR_BUDGET = 128;

// ---------------------------------------------------------------------------
// GLSL plumbing — one fragment per cell, drawn as a clip-space quad so the
// vertex stage stays a passthrough (no camera, no matrices).
// ---------------------------------------------------------------------------

/** Default vertex shader: passthrough, exporting clip-space and uv varyings. */
export const GLSL_VERT = `
precision highp float;
attribute vec3 aPosition;
varying vec2 vPos;
varying vec2 vUv;
void main() {
  vPos = aPosition.xy;
  vUv = aPosition.xy * 0.5 + 0.5;
  gl_Position = vec4(aPosition, 1.0);
}
`;

/**
 * Prepended to fragment sources (unless `prelude: false`, or the source
 * already declares vPos). Gives the same shader space as the JS path:
 * asciiPos() is y-up with the pane height spanning [-0.5, 0.5].
 */
export const GLSL_PRELUDE = `
precision highp float;
varying vec2 vPos;          // clip space, [-1,1], y up
varying vec2 vUv;           // [0,1], y up (0 at the bottom row)
uniform float uTime;        // t passed to render()/draw()
uniform vec2 uResolution;   // grid size in cells
uniform float uAspect;      // pane pixel aspect: (cols*9) / (rows*16)
uniform float uZoom;
uniform vec2 uCenter;
vec2 asciiPos() { return uCenter + vec2(vPos.x * uAspect, vPos.y) * 0.5 / uZoom; }
`;

// ---------------------------------------------------------------------------

/**
 * Make an ASCII shader canvas.
 * @param {number} cols grid width in cells
 * @param {number} rows grid height in cells
 * @param {Function|string|{frag: string, vert?: string}} shader per-cell
 *   function `(x, y, t, ctx)`, or GLSL fragment source
 * @param {object} [opts] see DEFAULTS
 * @returns {AsciiShaderCanvas}
 */
export function createAsciiCanvas(cols, rows, shader, opts = {}) {
  return new AsciiShaderCanvas(cols, rows, shader, opts);
}

export class AsciiShaderCanvas {
  constructor(cols, rows, shader, opts = {}) {
    this.cols = Math.max(1, cols | 0);
    this.rows = Math.max(1, rows | 0);
    this.opts = { ...DEFAULTS, ...opts };
    this.buffer = this.opts.buffer || createBuffer(this.cols, this.rows, { sheet: this.opts.sheet });
    this.ownsBuffer = !this.opts.buffer;
    this.originX = this.opts.originX | 0;
    this.originY = this.opts.originY | 0;

    /** Reused per-cell context; do not hold on to it inside a shader. */
    this._ctx = { col: 0, row: 0, cols: this.cols, rows: this.rows, aspect: 1, t: 0 };
    this._cssCache = new Map(); // quantized rgb key -> css string
    this._warnedColorBudget = false;
    this._lastInk = null;

    this.setRamp(this.opts.ramp);
    this.setColors(this.opts.colors);
    this.setBorder(this.opts.border); // sets the inset, then the shader space
    this.setShader(shader);
  }

  // --- configuration -------------------------------------------------------

  /**
   * Supply the shader. A function is called per cell as (x, y, t, ctx) and
   * returns one of:
   *   number            brightness in [0,1]
   *   [r, g, b]         channels in [0,1]; brightness is their luma
   *   {v, color, char}  explicit value / css-or-[r,g,b] color / glyph override
   * A string or {frag, vert} is GLSL, run at one fragment per cell.
   */
  setShader(shader) {
    if (typeof shader === "function") {
      this.shader = shader;
      this._glsl = null;
      return this;
    }
    const src = typeof shader === "string" ? { frag: shader } : shader;
    if (!src || typeof src.frag !== "string") {
      throw new Error("createAsciiCanvas: shader must be a function, GLSL string, or {frag}");
    }
    const declaresVarying = /varying\s+vec2\s+vPos/.test(src.frag);
    this._glsl = {
      vert: src.vert || this.opts.vert || GLSL_VERT,
      frag: this.opts.prelude && !declaresVarying ? GLSL_PRELUDE + src.frag : src.frag,
    };
    this.shader = null;
    this._program = null; // rebuilt on the next render
    return this;
  }

  /** Set the ramp from a preset name, a literal string, or an array of chars. */
  setRamp(ramp) {
    const chars = resolveRamp(ramp);
    this.rampName = typeof ramp === "string" && RAMPS[ramp] ? ramp : null;
    this.ramp = this.opts.invert ? chars.slice().reverse() : chars;
    this.opts.ramp = ramp;
    return this;
  }

  /** Cycle to the next ramp preset. Returns the new preset name. */
  nextRamp(step = 1) {
    const name = cycle(RAMP_NAMES, this.rampName, step);
    this.setRamp(name);
    return name;
  }

  /** Set the colorMode "ramp" palette: preset name or array of css colors. */
  setColors(colors) {
    const list = resolvePalette(colors);
    this.paletteName = typeof colors === "string" && PALETTES[colors] ? colors : null;
    this.colors = this.opts.invert ? list.slice().reverse() : list;
    this.opts.colors = colors;
    return this;
  }

  /** Cycle to the next palette preset. Returns the new preset name. */
  nextPalette(step = 1) {
    const name = cycle(PALETTE_NAMES, this.paletteName, step);
    this.setColors(name);
    return name;
  }

  /**
   * Frame the pane with a box, drawn after the shader so nothing paints over
   * it. Falsy removes it. The box lives in the pane's outer ring, so the
   * shader gets the (cols-2) x (rows-2) inside — pxWidth()/pxHeight() and the
   * cell rect are unchanged either way.
   * @param {?(string|{color?: string, weight?: string})} border
   */
  setBorder(border) {
    this.opts.border = border;
    this.border = border
      ? {
          color: typeof border === "string" ? border : border.color || "#ffffff",
          weight: (typeof border === "object" && border.weight) || "single",
        }
      : null;
    this.inset = this.border ? 1 : 0;
    this._innerCols = Math.max(0, this.cols - 2 * this.inset);
    this._innerRows = Math.max(0, this.rows - 2 * this.inset);
    this._ctx.cols = this._innerCols;
    this._ctx.rows = this._innerRows;
    return this._updateSpace();
  }

  /** "ramp" (one color per ramp step) | "shader" | "fixed". */
  setColorMode(mode) {
    if (!COLOR_MODES.includes(mode)) {
      console.warn(`AsciiShaderCanvas: unknown colorMode "${mode}"`);
      return this;
    }
    this.opts.colorMode = mode;
    return this;
  }

  /** Cycle to the next color mode. Returns the new mode name. */
  nextColorMode(step = 1) {
    const mode = cycle(COLOR_MODES, this.opts.colorMode, step);
    this.setColorMode(mode);
    return mode;
  }

  /** Merge in any of the options from DEFAULTS and re-resolve what changed. */
  set(opts = {}) {
    Object.assign(this.opts, opts);
    if ("ramp" in opts || "invert" in opts) this.setRamp(this.opts.ramp);
    if ("colors" in opts || "invert" in opts) this.setColors(this.opts.colors);
    if ("colorMode" in opts) this.setColorMode(this.opts.colorMode);
    if ("border" in opts) this.setBorder(this.opts.border);
    if ("zoom" in opts || "center" in opts) this._updateSpace();
    if ("originX" in opts) this.originX = this.opts.originX | 0;
    if ("originY" in opts) this.originY = this.opts.originY | 0;
    return this;
  }

  // --- rendering -----------------------------------------------------------

  /** Run the shader over every cell at time t. */
  render(t = 0) {
    const bg = this.opts.bg;
    if (this.ownsBuffer) {
      if (bg === null || bg === undefined) this.buffer.clear();
      else this.buffer.clear(bg);
    }
    this.buffer.bgColor(bg === undefined ? null : bg);
    this._lastInk = null;
    if (this._glsl) this._renderGlsl(t);
    else this._renderFn(t);
    if (this.border) {
      this.buffer.color(this.border.color);
      const x = this.originX;
      const y = this.originY;
      this.buffer.box(x, y, x + this.cols - 1, y + this.rows - 1, this.border.weight);
    }
    return this;
  }

  /** render(t) then blit the buffer at pixel (x, y) with an integer scale. */
  draw(t = 0, x = 0, y = 0, scale = 1, gfx = null) {
    this.render(t);
    return this.blit(x, y, scale, gfx);
  }

  /**
   * Blit the buffer. Note this draws the *whole* buffer — with a shared
   * buffer (opts.buffer) the host sketch normally blits it once itself.
   */
  blit(x = 0, y = 0, scale = 1, gfx = null) {
    this.buffer.blit(x, y, scale, gfx);
    return this;
  }

  /** Pane width in pixels at the given blit scale. */
  pxWidth(scale = 1) {
    return this.cols * CHAR_W * scale;
  }

  /** Pane height in pixels at the given blit scale. */
  pxHeight(scale = 1) {
    return this.rows * CHAR_H * scale;
  }

  /** The pane's current glyphs as text, one line per row. */
  toText() {
    const lines = [];
    for (let row = 0; row < this.rows; row++) {
      let line = "";
      for (let col = 0; col < this.cols; col++) {
        const cell = this.buffer.get(this.originX + col, this.originY + row);
        line += cell ? codeToChar(cell.code) : " ";
      }
      lines.push(line);
    }
    return lines.join("\n");
  }

  /** Release the offscreen GL buffer used by GLSL shaders. */
  dispose() {
    if (this._gfx) this._gfx.remove();
    this._gfx = null;
    this._program = null;
    return this;
  }

  // --- internals -----------------------------------------------------------

  /**
   * Precompute the cell -> shader-space mapping over the shaded area (the
   * pane minus any border ring). Cell centers are taken in *pixels* (9x16 per
   * cell) and normalized by that area's pixel height, so a unit circle in
   * shader space renders round.
   */
  _updateSpace() {
    const paneW = Math.max(1, this._innerCols) * CHAR_W;
    const paneH = Math.max(1, this._innerRows) * CHAR_H;
    const [cx, cy] = this.opts.center;
    const k = 1 / (paneH * this.opts.zoom);
    this.aspect = paneW / paneH;
    this._ctx.aspect = this.aspect;
    this._dx = CHAR_W * k;
    this._dy = CHAR_H * k;
    this._x0 = cx + (0.5 * CHAR_W - paneW * 0.5) * k; // col 0 center
    this._y0 = cy + (paneH * 0.5 - 0.5 * CHAR_H) * k; // row 0 center, y up
    return this;
  }

  _renderFn(t) {
    const ctx = this._ctx;
    ctx.t = t;
    for (let row = 0; row < this._innerRows; row++) {
      const y = this._y0 - row * this._dy;
      ctx.row = row;
      for (let col = 0; col < this._innerCols; col++) {
        ctx.col = col;
        this._writeResult(col, row, this.shader(this._x0 + col * this._dx, y, t, ctx));
      }
    }
  }

  _renderGlsl(t) {
    const gfx = this._ensureProgram();
    const sh = this._program;
    gfx.shader(sh);
    sh.setUniform("uTime", t);
    sh.setUniform("uResolution", [this._innerCols, this._innerRows]);
    sh.setUniform("uAspect", this.aspect);
    sh.setUniform("uZoom", this.opts.zoom);
    sh.setUniform("uCenter", [this.opts.center[0], this.opts.center[1]]);
    const uniforms = this.opts.uniforms;
    if (uniforms) {
      for (const name of Object.keys(uniforms)) {
        const value = uniforms[name];
        sh.setUniform(name, typeof value === "function" ? value(t) : value);
      }
    }
    gfx.quad(-1, -1, 1, -1, 1, 1, -1, 1);

    // p5's WEBGL loadPixels() is a raw gl.readPixels(): row 0 of `pixels` is
    // the *bottom* scanline, so the grid reads it back flipped.
    gfx.loadPixels();
    const px = gfx.pixels;
    const wantColor = this.opts.colorMode === "shader";
    const channel = this.opts.channel;
    for (let row = 0; row < this._innerRows; row++) {
      for (let col = 0; col < this._innerCols; col++) {
        const i = ((this._innerRows - 1 - row) * this._innerCols + col) * 4;
        const r = px[i] / 255;
        const g = px[i + 1] / 255;
        const b = px[i + 2] / 255;
        const a = px[i + 3] / 255;
        const v =
          channel === "r" ? r : channel === "g" ? g : channel === "b" ? b : channel === "a" ? a : luma(r, g, b);
        this._writeCell(col, row, v, wantColor ? this._cssFor(r, g, b) : null, null);
      }
    }
  }

  _ensureProgram() {
    if (this._gfx && (this._gfx.width !== this._innerCols || this._gfx.height !== this._innerRows)) {
      this.dispose(); // the shaded area changed size (border toggled)
    }
    if (!this._gfx) {
      // One pixel per cell. REPLACE so the readback is exactly what the
      // shader wrote — with the default BLEND, a fragment alpha below 1 would
      // premultiply the colors and make `channel: "a"` unusable.
      this._gfx = createGraphics(this._innerCols, this._innerRows, WEBGL);
      this._gfx.pixelDensity(1);
      this._gfx.noStroke();
      this._gfx.blendMode(REPLACE);
    }
    if (!this._program) {
      this._program = this._gfx.createShader(this._glsl.vert, this._glsl.frag);
    }
    return this._gfx;
  }

  /** Normalize one JS shader return value and write the cell. */
  _writeResult(col, row, res) {
    if (typeof res === "number") {
      this._writeCell(col, row, res, null, null);
      return;
    }
    if (Array.isArray(res)) {
      this._writeCell(col, row, luma(res[0], res[1], res[2]), this._cssFor(res[0], res[1], res[2]), null);
      return;
    }
    if (!res) {
      this._writeCell(col, row, 0, null, null);
      return;
    }
    const c = res.color;
    let css = null;
    let v = res.v;
    if (Array.isArray(c)) {
      css = this._cssFor(c[0], c[1], c[2]);
      if (v === undefined) v = luma(c[0], c[1], c[2]);
    } else if (typeof c === "string") {
      css = c;
    }
    this._writeCell(col, row, v === undefined ? 0 : v, css, res.char ?? null);
  }

  /**
   * The one place cells are written: value -> glyph, color mode -> ink.
   * `css` is the shader's own color (may be null), `char` overrides the ramp.
   */
  _writeCell(col, row, value, css, char) {
    const v = clamp01(value);
    const ramp = this.ramp;
    const glyph = char !== null && char !== undefined ? char : ramp[Math.min(ramp.length - 1, (v * ramp.length) | 0)];
    if (glyph === " " && this.opts.skipBlank) return;

    const mode = this.opts.colorMode;
    let ink;
    if (mode === "fixed") ink = this.opts.color;
    else if (mode === "shader" && css) ink = css;
    else ink = this.colors[Math.min(this.colors.length - 1, (v * this.colors.length) | 0)];

    if (ink !== this._lastInk) {
      this.buffer.color(ink);
      this._lastInk = ink;
    }
    // (col, row) is inside the shaded area, which the border ring insets.
    this.buffer.set(this.originX + this.inset + col, this.originY + this.inset + row, glyph);
  }

  /**
   * Quantized css for a shader color. Quantization bounds asciiCanvas's
   * per-color tinted-atlas cache; colorLevels <= 1 turns it off.
   */
  _cssFor(r, g, b) {
    const n = this.opts.colorLevels;
    let qr = clamp01(r) * 255;
    let qg = clamp01(g) * 255;
    let qb = clamp01(b) * 255;
    if (n > 1) {
      const step = 255 / (n - 1);
      qr = Math.round(Math.round(qr / step) * step);
      qg = Math.round(Math.round(qg / step) * step);
      qb = Math.round(Math.round(qb / step) * step);
    } else {
      qr |= 0;
      qg |= 0;
      qb |= 0;
    }
    const key = (qr << 16) | (qg << 8) | qb;
    let css = this._cssCache.get(key);
    if (css === undefined) {
      css = `#${key.toString(16).padStart(6, "0")}`;
      this._cssCache.set(key, css);
      if (this._cssCache.size > COLOR_BUDGET && !this._warnedColorBudget) {
        this._warnedColorBudget = true;
        console.warn(
          `AsciiShaderCanvas: ${this._cssCache.size} distinct ink colors — each one ` +
            `costs a tinted copy of the glyph atlas. Lower colorLevels (now ` +
            `${this.opts.colorLevels}) or use colorMode "ramp".`
        );
      }
    }
    return css;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Step through `names` from `current`; an unlisted current starts at index 0. */
function cycle(names, current, step) {
  const i = names.indexOf(current);
  const n = names.length;
  return names[((((i < 0 ? -step : i) + step) % n) + n) % n];
}

/** Rec. 601 luma of [0,1] channels — the brightness a ramp index comes from. */
export function luma(r, g, b) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Ramp preset name, literal string, or array of characters -> array of
 * characters, dark -> bright. Characters outside CP437 are reported once.
 */
export function resolveRamp(ramp) {
  const src = typeof ramp === "string" ? RAMPS[ramp] || ramp : ramp;
  const chars = Array.isArray(src) ? src.slice() : String(src).split("");
  if (chars.length === 0) return RAMPS.blocks.split("");
  const bad = chars.filter((ch) => !hasChar(ch));
  if (bad.length) {
    console.warn(`resolveRamp: not in CP437, will render as '?': ${bad.join("")}`);
  }
  return chars;
}

/** Palette preset name or array of css colors -> array of css colors. */
export function resolvePalette(colors) {
  const src = typeof colors === "string" ? PALETTES[colors] || [colors] : colors;
  if (!Array.isArray(src) || src.length === 0) return PALETTES.mono.slice();
  return src.slice();
}
