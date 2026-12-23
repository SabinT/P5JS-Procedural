const SDF_FILE = "../gifts-dec2026/cello_sdf.png";
const MAX_STEPS = 400000;
const STEPS_PER_FRAME = 4000;
const MIN_RADIUS = 4;
const MAX_RADIUS = 15;
const MARGIN_BY_SDF = 0.05;
const MARGIN_POWER = 0.975;
const COLORS = ["#007BA7", "#3B82F6", "#7C83FD", "#8B3DFF", "#FF4FA3"];
const FONT_FILE = "../assets/fonts/Cormorant_Garamond/CormorantGaramond-Italic-VariableFont_wght.ttf";
const NAME = "";
const NAME_SIZE = 72;
const NAME_WEIGHT = 600;
const NAME_COLOR = "#1B2A8C";

let sdfImg;
let steps = 0;
const circles = [];
const progress = document.getElementById("progress");

function map(x, y) {
  const i = 4 * (Math.floor(y) * sdfImg.width + Math.floor(x));
  const d = (sdfImg.pixels[i] - 128) / 5;
  return d * Math.abs(d);
}

function addCircle() {
  const x = random(width);
  const y = random(height);
  let r = map(x, y);
  if (r <= MIN_RADIUS) return;
  const margin = MARGIN_BY_SDF * r ** MARGIN_POWER;

  for (const c of circles) {
    if (r <= MIN_RADIUS) return;
    const dx = x - c.x;
    const dy = y - c.y;
    r = Math.min(r, Math.sqrt(dx * dx + dy * dy) - c.r - margin);
  }

  if (r > MIN_RADIUS && r < MAX_RADIUS) {
    circles.push({ x, y, r });
    fill(random(COLORS));
    circle(x, y, 2 * r);
  }
}

async function drawName() {
  const font = new FontFace("Cormorant", `url(${FONT_FILE})`, { weight: "300 700", style: "italic" });
  document.fonts.add(await font.load());

  const ctx = drawingContext;
  ctx.save();
  ctx.translate(width / 2, height / 2 - 135);
  ctx.rotate(-HALF_PI);
  ctx.font = `italic ${NAME_WEIGHT} ${NAME_SIZE}px Cormorant`;
  ctx.fillStyle = NAME_COLOR;
  ctx.textAlign = "center";
  ctx.fillText(NAME, 0, ctx.measureText(NAME).actualBoundingBoxAscent / 2);
  ctx.restore();
}

window.preload = function () {
  sdfImg = loadImage(SDF_FILE);
};

window.setup = function () {
  pixelDensity(1);
  createCanvas(1200, 1800);
  background("#F2F0F7");
  noStroke();
  sdfImg.loadPixels();
  drawName();
};

window.draw = function () {
  for (let i = 0; i < STEPS_PER_FRAME; i++) addCircle();
  steps += STEPS_PER_FRAME;
  progress.textContent = `${steps}/${MAX_STEPS}`;
  if (steps >= MAX_STEPS) noLoop();
};

window.keyTyped = function () {
  if (key === "s") {
    save("cello.png");
  }
};
