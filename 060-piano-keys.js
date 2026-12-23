const SIZE = 700;
const SUPERSAMPLE = 4;

const ROWS = 5;
const WHITE_KEYS = 21;
const ROW_H = SIZE / ROWS;
const KEY_W = SIZE / WHITE_KEYS;

const AMPLITUDE = 42;
const BLACK_WIDTH = 0.56;
const BLACK_DEPTH = 0.48;

const INK = '#252729';
const PAPER = '#ffffff';

let _buffer;
let _ctx;

window.setup = function ()
{
  createCanvas(SIZE, SIZE);
  pixelDensity(1);

  _buffer = createGraphics(
    SIZE * SUPERSAMPLE,
    SIZE * SUPERSAMPLE
  );

  _buffer.pixelDensity(1);
  _ctx = _buffer.drawingContext;

  noLoop();
}

window.draw = function ()
{
  _buffer.background(PAPER);

  _ctx.save();
  _ctx.scale(SUPERSAMPLE, SUPERSAMPLE);

  _ctx.strokeStyle = INK;
  _ctx.fillStyle = INK;
  _ctx.lineJoin = 'round';
  _ctx.lineCap = 'round';

  for (let row = -1; row <= ROWS; row++)
  {
    drawRow(row);
  }

  _ctx.restore();

  drawingContext.imageSmoothingEnabled = true;
  drawingContext.imageSmoothingQuality = 'high';

  image(_buffer, 0, 0, SIZE, SIZE);
}

function wave(x, row)
{
  const u = TWO_PI * x / SIZE;
  const v = TWO_PI * row / ROWS;

  return row * ROW_H + 48
    + AMPLITUDE * (
        0.82 * cos(2 * u + 0.35 * sin(v))
      + 0.22 * sin(u - 0.6 * cos(v))
      + 0.08 * cos(3 * u - v)
    )
    + 10 * sin(v);
}

function pointAt(x, row, t)
{
  const u = TWO_PI * x / SIZE;
  const v = TWO_PI * (row + t) / ROWS;

  const px = x
    + 10 * sin(v)
    + 7 * sin(u + v)
    + 3 * cos(2 * u - v);

  return {
    x: px,
    y: lerp(wave(px, row), wave(px, row + 1), t)
  };
}

function drawRow(row)
{
  _ctx.lineWidth = 2.2;

  // White key dividers.
  _ctx.beginPath();

  for (let k = -2; k <= WHITE_KEYS + 2; k++)
  {
    const x = k * KEY_W;
    const a = pointAt(x, row, 0);
    const b = pointAt(x, row, 1 / 3);
    const c = pointAt(x, row, 2 / 3);
    const d = pointAt(x, row, 1);

    _ctx.moveTo(a.x, a.y);
    _ctx.bezierCurveTo(
      b.x, b.y,
      c.x, c.y,
      d.x, d.y
    );
  }

  _ctx.stroke();

  // Black keys: groups of two and three.
  for (let k = -2; k <= WHITE_KEYS + 2; k++)
  {
    const note = ((k % 7) + 7) % 7;

    if (note === 1 || note === 2 ||
        note === 4 || note === 5 || note === 6)
    {
      drawBlackKey(k, row);
    }
  }

  // Smooth horizontal keyboard boundary.
  _ctx.lineWidth = 3.8;
  _ctx.beginPath();

  const step = SIZE / 48;

  _ctx.moveTo(-step, wave(-step, row));

  for (let i = -1; i <= 48; i++)
  {
    const x0 = i * step;
    const x1 = x0 + step;

    const y0 = wave(x0, row);
    const y1 = wave(x1, row);

    const m0 = waveSlope(x0, row);
    const m1 = waveSlope(x1, row);

    _ctx.bezierCurveTo(
      x0 + step / 3,
      y0 + m0 * step / 3,
      x1 - step / 3,
      y1 - m1 * step / 3,
      x1,
      y1
    );
  }

  _ctx.stroke();
}

function waveSlope(x, row)
{
  const e = 0.01;

  return (
    wave(x + e, row) -
    wave(x - e, row)
  ) / (2 * e);
}

function drawBlackKey(k, row)
{
  const x = k * KEY_W;
  const half = KEY_W * BLACK_WIDTH / 2;

  const u = TWO_PI * k / WHITE_KEYS;
  const v = TWO_PI * row / ROWS;

  const depth = BLACK_DEPTH
    + 0.04 * sin(u + v);

  const r = 3;
  const rt = r / ROW_H;

  const a = pointAt(x - half, row, 0);
  const b = pointAt(x + half, row, 0);
  const c = pointAt(x + half, row, depth - rt);
  const d = pointAt(x + half - r, row, depth);
  const e = pointAt(x - half + r, row, depth);
  const f = pointAt(x - half, row, depth - rt);

  const cr = pointAt(x + half, row, depth);
  const cl = pointAt(x - half, row, depth);

  const top = pointAt(x, row, 0);

  _ctx.beginPath();
  _ctx.moveTo(a.x, a.y);

  _ctx.quadraticCurveTo(
    2 * top.x - (a.x + b.x) / 2,
    2 * top.y - (a.y + b.y) / 2,
    b.x, b.y
  );

  _ctx.lineTo(c.x, c.y);
  _ctx.quadraticCurveTo(cr.x, cr.y, d.x, d.y);
  _ctx.lineTo(e.x, e.y);
  _ctx.quadraticCurveTo(cl.x, cl.y, f.x, f.y);
  _ctx.closePath();
  _ctx.fill();
}

window.keyPressed = function ()
{
  if (key === 's' || key === 'S')
  {
    saveCanvas('piano-keys-seamless', 'png');
  }

  if (key === 'h' || key === 'H')
  {
    saveCanvas(_buffer.canvas, 'piano-keys-hires', 'png');
  }
}
