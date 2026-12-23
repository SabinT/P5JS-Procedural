// Canvas size in px. Any aspect ratio works; the gecko is never stretched.
const W = 900;
const H = 1200;
// Output pixels per canvas px. Raises the resolution without changing the picture.
const PIXEL_DENSITY = 2;
// Size of the gecko and its bends. 1: the gecko artwork just fits the canvas.
// Line spacing, line widths and the wave stay in canvas px.
const GECKO_SCALE = 1;

const SPACING = 12;
// How far the bends spread sideways, in gecko artwork px (scales with the gecko).
const HORIZONTAL_FALLOFF = 245;
const MIN_WIDTH = 2.35;
const MAX_WIDTH = 5.8;
const STEP = 0.5;

// 0: darkness thickens the lines. 1: lines stay at MIN_WIDTH and darkness makes
// them oscillate instead, with MAX_WIDTH as the peak sideways displacement in px.
const FREQUENCY_MODULATION = 0.4;
// Cycles per px travelled along a curve through fully dark pixels.
// White adds no phase. Keep below ~0.15 so STEP can still resolve the wave.
const MAX_FREQUENCY = 0.1;
// Minimum distance (px) over which the wave fades in and out inside a dark edge.
const WAVE_FADE = 10;

// Shifts the mask under the curves, in canvas px; the curves stay put.
// Positive X moves the gecko right, positive Y moves it down.
const SAMPLE_OFFSET_X = 0;
const SAMPLE_OFFSET_Y = 0;

// Size of the gecko artwork: the space of AXIS and HORIZONTAL_FALLOFF. The mask
// image is fitted inside it, centered, at its own aspect ratio.
const ART_W = 900;
const ART_H = 1200;
// Canvas px per artwork px, the same in X and Y. The artwork is centered.
const SCALE = GECKO_SCALE * Math.min(W/ART_W, H/ART_H);
// Above and below the artwork, the bend levels off over about this distance
// (artwork px). Without this, lines would cross on tall canvases.
const BEND_EASE = 50;

const LIME = [164, 223, 32];
const GREEN = [25, 91, 10];

// Approximate medial axis of the gecko, in its original normalized space.
const AXIS = [
  [0, .69], [.07, .65], [.12, .58], [.18, .50],
  [.25, .444], [.31, .429], [.37, .455], [.43, .515],
  [.49, .574], [.55, .594], [.61, .579], [.67, .529],
  [.73, .429], [.79, .345], [.85, .313], [.90, .333],
  [.965, .398], [1, .45]
];
let _mask;

window.preload = function ()
{
  _mask = loadImage('../061-gecko-silhouette.png');
}

window.setup = function ()
{
  createCanvas(W, H);
  pixelDensity(PIXEL_DENSITY);
  noLoop();
}

window.draw = function ()
{
  renderField(drawingContext, _mask.canvas || _mask.elt);
}

// Limits how far a coordinate goes outside [0, ART_H], with a smooth start.
function easeOutside(y)
{
  const over = y < 0 ? y : Math.max(0, y - ART_H);
  const eased = Math.sign(over) * BEND_EASE * (1 - Math.exp(-Math.abs(over) / BEND_EASE));
  return y - over + eased;
}

// X of the gecko's medial axis at height y, both in artwork px.
function spine(y)
{
  const t = (y - 84) / 1032;
  const first = AXIS[0];
  const last = AXIS[AXIS.length - 1];
  const startSlope = (AXIS[2][1] - first[1]) / (AXIS[2][0] - first[0]);
  const endSlope = (last[1] - AXIS[AXIS.length - 2][1]) / (last[0] - AXIS[AXIS.length - 2][0]);

  if (t < first[0])
  {
    return 63 + 774 * (first[1] + (t - first[0]) * startSlope);
  }
  if (t > last[0])
  {
    return 63 + 774 * (last[1] + (t - last[0]) * endSlope);
  }
  let i = 0;
  while (i < AXIS.length - 2 && t > AXIS[i + 1][0])
  {
    i++;
  }
  const a = AXIS[i];
  const b = AXIS[i + 1];
  const prev = AXIS[Math.max(0, i - 1)];
  const next = AXIS[Math.min(AXIS.length - 1, i + 2)];
  const d = b[0] - a[0];
  const u = (t - a[0]) / d;
  const m0 = i === 0 ? startSlope : (b[1] - prev[1]) / (b[0] - prev[0]);
  const m1 = i === AXIS.length - 2 ? endSlope : (next[1] - a[1]) / (next[0] - a[0]);
  const x = (2*u*u*u - 3*u*u + 1)*a[1]
    + (u*u*u - 2*u*u + u)*d*m0
    + (-2*u*u*u + 3*u*u)*b[1]
    + (u*u*u - u*u)*d*m1;
  return 63 + 774*x;
}

function horizontalInfluence(baseX)
{
  // Curvature is controlled only by horizontal distance from the center.
  // No vertical falloff is applied.
  const dx = Math.abs(baseX - W/2) / SCALE;
  return Math.exp(-0.5 * (dx / HORIZONTAL_FALLOFF) ** 2);
}

function position(offset, y)
{
  const baseX = W/2 + offset;
  const artY = easeOutside(ART_H/2 + (y - H/2)/SCALE);
  const bend = SCALE * (spine(artY) - ART_W/2);
  const influence = horizontalInfluence(baseX);
  return baseX + bend * influence;
}

// Unit tangent of a polyline of {x, y} at index j.
function tangent(path, j)
{
  const a = path[Math.max(0, j-1)];
  const b = path[Math.min(path.length-1, j+1)];
  const d = Math.hypot(b.x-a.x, b.y-a.y);
  return [(b.x-a.x)/d, (b.y-a.y)/d];
}

// Turns curve samples {x, y, m: darkness, r: half width} into ribbon edges
// [leftX, leftY, rightX, rightY], displaced by the frequency-modulated wave.
function ribbon(samples)
{
  const n = samples.length;
  const ds = samples.map((s, j) =>
    j === 0 ? 0 : Math.hypot(s.x-samples[j-1].x, s.y-samples[j-1].y));

  // Wave strength follows darkness but with a limited slope. It never exceeds
  // the darkness, so nothing leaks into white areas.
  const envelope = samples.map(s => s.m);
  for (let j = 1; j < n; j++)
  {
    envelope[j] = Math.min(envelope[j], envelope[j-1]+ds[j]/WAVE_FADE);
  }
  for (let j = n-2; j >= 0; j--)
  {
    envelope[j] = Math.min(envelope[j], envelope[j+1]+ds[j+1]/WAVE_FADE);
  }

  const base = samples.map((s, j) => tangent(samples, j));
  let phase = 0;
  const path = samples.map((s, j) =>
  {
    phase += 2*Math.PI*MAX_FREQUENCY*s.m*ds[j];
    const shift = FREQUENCY_MODULATION*MAX_WIDTH*envelope[j]*Math.sin(phase);
    return {x: s.x+base[j][1]*shift, y: s.y-base[j][0]*shift};
  });

  return path.map((p, j) =>
  {
    // Unwaved lines are widened horizontally. Waved parts are widened along
    // their normal, so steep flanks keep the same stroke thickness.
    const [tx, ty] = tangent(path, j);
    const r = samples[j].r;
    const w = FREQUENCY_MODULATION*envelope[j];
    const ex = r*(1-w + w*base[j][1]*ty);
    const ey = -r*w*base[j][1]*tx;
    return [p.x-ex, p.y-ey, p.x+ex, p.y+ey];
  });
}

function renderField(ctx, image)
{
  const buffer = document.createElement('canvas');
  buffer.width = W;
  buffer.height = H;
  const maskCtx = buffer.getContext('2d', {willReadFrequently: true});
  maskCtx.fillStyle = 'white';
  maskCtx.fillRect(0, 0, W, H);
  maskCtx.filter = `blur(${1.4*SCALE}px)`;
  const fit = SCALE * Math.min(ART_W/image.width, ART_H/image.height);
  const maskW = fit*image.width;
  const maskH = fit*image.height;
  maskCtx.drawImage(
    image,
    (W-maskW)/2 + SAMPLE_OFFSET_X,
    (H-maskH)/2 + SAMPLE_OFFSET_Y,
    maskW,
    maskH
  );
  const pixels = maskCtx.getImageData(0, 0, W, H).data;

  function sample(x, y)
  {
    if (x < 0 || x >= W-1 || y < 0 || y >= H-1)
    {
      return 0;
    }
    const ix = Math.floor(x), iy = Math.floor(y);
    const tx = x-ix, ty = y-iy;
    const k = 4*(iy*W+ix);
    const a = pixels[k]*(1-tx) + pixels[k+4]*tx;
    const b = pixels[k+4*W]*(1-tx) + pixels[k+4*W+4]*tx;
    return 1-(a*(1-ty)+b*ty)/255;
  }

  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, W, H);
  const rows = Math.ceil(H/STEP);
  // Include lines outside the canvas that can bend into view.
  const count = Math.ceil((W/2 + 320*SCALE)/SPACING);
  for (let i = -count; i <= count; i++)
  {
    const offset = i*SPACING;
    const samples = [];
    const gradient = ctx.createLinearGradient(0, 0, 0, H);
    for (let j = 0; j <= rows; j++)
    {
      const y = j*H/rows;
      const x = position(offset, y);
      const left = x-position(offset-SPACING,y);
      const right = position(offset+SPACING,y)-x;
      const spacing = Math.min(left,right);
      const m = Math.max(sample(x,y), .78*sample(x-spacing*.28,y), .78*sample(x+spacing*.28,y));
      const thickening = (MAX_WIDTH-MIN_WIDTH)*m*(1-FREQUENCY_MODULATION);
      const r = Math.min(spacing*.44, (MIN_WIDTH+thickening)*.5);
      samples.push({x, y, m, r});
      const rgb = LIME.map((c,k) => Math.round(c+(GREEN[k]-c)*m));
      gradient.addColorStop(j/rows, `rgb(${rgb.join(',')})`);
    }
    const points = ribbon(samples);
    ctx.beginPath();
    ctx.moveTo(points[0][0],points[0][1]);
    for (const p of points)
    {
      ctx.lineTo(p[0],p[1]);
    }
    for (let j = points.length-1; j >= 0; j--)
    {
      ctx.lineTo(points[j][2],points[j][3]);
    }
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();
  }
}

window.keyPressed = function ()
{
  if (key === 's' || key === 'S')
  {
    saveCanvas('gecko-field', 'png');
  }
}
