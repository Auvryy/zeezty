import * as THREE from "three";
import { BOTTOM, CUP_SCALE, H, PIVOT, R_BOT, R_TOP, rAt, STRAW, strawAt, TOP, moundY } from "./cup";
import { bgFrag, bgVert, matteFrag } from "./shaders";
import { condensationMaps, iceGeometry, iceMaps, mistTexture, shadowTexture, studioScene } from "./studio";

/**
 * Where the cup sits for one section. x, y are fractions of the half view
 * (so they hold on any screen size), rotations in radians, s = scale.
 * focus: where the halftone field gathers (0..1 of the screen) and its radius.
 */
type Pose = { x: number; y: number; rx: number; ry: number; rz: number; s: number; focus: [number, number]; focusR: number };

const WIDE: Pose[] = [
  // hero: big and tipped well over, filling the lower right, buried in a tilted bed of ice
  { x: 0.16, y: -0.18, rx: 0.18, ry: -0.18, rz: -0.72, s: 1.74, focus: [0.60, 0.36], focusR: 0.68 },
  // beside the cards the sticker faces the camera (the cup is off to one side, so it turns toward the middle)
  { x: 0.44, y: -0.26, rx: 0.14, ry: -0.24, rz: 0.06, s: 1.18, focus: [0.72, 0.48], focusR: 0.55 },
  { x: -0.44, y: -0.24, rx: 0.12, ry: Math.PI * 2 + 0.24, rz: -0.07, s: 1.18, focus: [0.28, 0.46], focusR: 0.55 },
  { x: 0, y: -0.26, rx: 0.09, ry: Math.PI * 2, rz: 0, s: 1.04, focus: [0.5, 0.45], focusR: 0.68 },
];

// tall screens: text sits on top, the cup below it
const TALL: Pose[] = [
  { x: -0.02, y: -0.3, rx: 0.16, ry: -0.16, rz: -0.38, s: 1.16, focus: [0.54, 0.34], focusR: 0.52 },
  { x: 0.02, y: -0.60, rx: 0.14, ry: 0, rz: 0.05, s: 0.72, focus: [0.52, 0.28], focusR: 0.42 },
  { x: -0.02, y: -0.60, rx: 0.12, ry: Math.PI * 2, rz: -0.06, s: 0.72, focus: [0.48, 0.28], focusR: 0.42 },
  { x: 0, y: -0.24, rx: 0.09, ry: Math.PI * 2, rz: 0, s: 0.80, focus: [0.5, 0.38], focusR: 0.50 },
];

export const SECTION_COUNT = WIDE.length;

const CAM_Z = 10;
const FOV = 34;
const HALF_H = CAM_Z * Math.tan(THREE.MathUtils.degToRad(FOV / 2));

const ICE = 80; // a pool: the heap uses as many as the screen needs
const SHARDS = 44;
const CRUMBS = 520;
const FROST_GLINTS = 44;
const MIST_PUFFS = 18;
const CRUMB_BURST = 28;
const TOP_SPRINKLES = 120;
const BG_SPRINKLES = 110;
const G = 22; // gravity, scene units per second squared
const HOP = 3.6; // upward speed as the cup leaves the loader

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smoother = (f: number) => f * f * f * (f * (f * 6 - 15) + 10);
/** frame-rate independent ease toward a target */
const damp = (a: number, b: number, lambda: number, dt: number) => a + (b - a) * (1 - Math.exp(-lambda * dt));
/** raw screen colour for the background shader */
const rawVec = (hex: string) => {
  const c = new THREE.Color();
  c.setStyle(hex, THREE.SRGBColorSpace);
  c.convertLinearToSRGB();
  return new THREE.Vector3(c.r, c.g, c.b);
};

/** a little seeded random, so the cup looks the same every visit */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

export type StageOptions = {
  reducedMotion: boolean;
  name: string;
  fonts: { display: string; mono: string };
  colors: { white: string; frost: string; pink: string; cyan: string; deep: string };
  onImpact?: () => void;
};

export type Variant = "chiffon" | "cream";
export type HighlightPart = "drinks" | "topping" | "served" | null;

type Ice = {
  shape: number; // which melt shape (one instanced mesh per shape)
  shown: boolean;
  row: number;
  base: THREE.Vector3; // scale on a wide screen
  scale: THREE.Vector3; // scale on this screen
  core: THREE.Vector3; // the cloudy core's shape
  home: THREE.Vector3;
  homeRot: THREE.Euler;
  tilt: number; // outward crater lean
  off: THREE.Vector3;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  spinVel: THREE.Vector3;
};

type Splash = { nx: number; ny: number; z: number; delay: number; arc: number; rot: THREE.Euler; spin: THREE.Vector3; phase: number; scale: number };
type Shard = { pos: THREE.Vector3; vel: THREE.Vector3; life: number; size: number };
type Mist = { pos: THREE.Vector3; vel: THREE.Vector3; life: number; maxLife: number; size: number; rot: number };
type Glint = { pos: THREE.Vector3; speed: number; phase: number; size: number; front: boolean };
type BurstCrumb = { home: THREE.Vector3; pos: THREE.Vector3; vel: THREE.Vector3; phase: number; scale: number };

/** The drink seen through the cup: frosty cream, organic pink syrup runs and pooled bottom, with matching gloss/bump maps. */
function drawDrink(c: StageOptions["colors"]) {
  const cv = document.createElement("canvas");
  const rough = document.createElement("canvas");
  const bump = document.createElement("canvas");
  cv.width = rough.width = bump.width = 1024;
  cv.height = rough.height = bump.height = 1024;
  const g = cv.getContext("2d")!;
  const rg = rough.getContext("2d")!;
  const bg = bump.getContext("2d")!;
  const W = cv.width;
  const Hh = cv.height;
  const rand = seeded(11);

  const frostMid = "#" + new THREE.Color(c.frost).lerp(new THREE.Color(c.cyan), 0.14).getHexString();
  // canvas y runs top -> bottom; texture v runs bottom -> top (flipY)
  const grad = g.createLinearGradient(0, 0, 0, Hh);
  grad.addColorStop(0, c.white);
  grad.addColorStop(0.18, frostMid);
  grad.addColorStop(0.62, frostMid);
  grad.addColorStop(0.81, c.pink);
  grad.addColorStop(1, c.pink);
  g.fillStyle = grad;
  g.fillRect(0, 0, W, Hh);

  rg.fillStyle = "rgb(0, 168, 0)"; // velvety frosted cream base
  rg.fillRect(0, 0, W, Hh);
  bg.fillStyle = "#000";
  bg.fillRect(0, 0, W, Hh);

  // blended ice: soft cyan clouds and bright crystals
  for (let i = 0; i < 280; i++) {
    const x = rand() * W;
    const y = rand() * Hh * 0.78;
    const r = 10 + rand() * 42;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, "rgba(0,163,217,0.16)");
    gr.addColorStop(1, "rgba(0,163,217,0)");
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  g.fillStyle = c.white;
  for (let i = 0; i < 2600; i++) {
    g.globalAlpha = 0.4 + rand() * 0.6;
    g.fillRect(rand() * W, rand() * Hh * 0.85, 1 + rand() * 2.5, 1 + rand() * 2.5);
  }
  g.globalAlpha = 1;

  // glossy syrup pooled at the bottom
  rg.fillStyle = "rgb(0, 56, 0)";
  rg.fillRect(0, Hh * 0.78, W, Hh * 0.22);

  // organic tapered syrup runs down the inside of the cup
  g.lineCap = "round";
  rg.lineCap = "round";
  bg.lineCap = "round";
  for (let i = 0; i < 20; i++) {
    const x = rand() * W;
    const y0 = Hh * (0.06 + rand() * 0.10);
    const len = Hh * (0.24 + rand() * 0.46);
    const baseW = 7 + rand() * 14;
    const alpha = 0.62 + rand() * 0.30;

    // wide collar pooling near the rim
    g.globalAlpha = alpha * 0.85;
    g.fillStyle = c.pink;
    g.beginPath();
    g.ellipse(x, y0, baseW * 1.15, baseW * 0.65, 0, 0, Math.PI * 2);
    g.fill();

    let px = x;
    let py = y0;
    const steps = 18;
    for (let s = 1; s <= steps; s++) {
      const f = s / steps;
      const nx = x + Math.sin(f * 5.2 + i * 1.7) * (6 + f * 6);
      const ny = y0 + len * f;
      const w = baseW * (0.55 + 0.45 * Math.sin(f * Math.PI * 0.7));
      g.strokeStyle = c.pink;
      g.lineWidth = w;
      g.globalAlpha = alpha;
      g.beginPath();
      g.moveTo(px, py);
      g.lineTo(nx, ny);
      g.stroke();

      rg.strokeStyle = "rgb(0, 52, 0)";
      rg.lineWidth = w * 1.05;
      rg.beginPath();
      rg.moveTo(px, py);
      rg.lineTo(nx, ny);
      rg.stroke();

      bg.strokeStyle = "rgba(180,180,180,0.85)";
      bg.lineWidth = w;
      bg.beginPath();
      bg.moveTo(px, py);
      bg.lineTo(nx, ny);
      bg.stroke();

      px = nx;
      py = ny;
    }
    // teardrop bulb at the bottom of the drip
    g.globalAlpha = alpha;
    g.beginPath();
    g.arc(px, py, baseW * 0.78, 0, Math.PI * 2);
    g.fillStyle = c.pink;
    g.fill();
    rg.beginPath();
    rg.arc(px, py, baseW * 0.8, 0, Math.PI * 2);
    rg.fillStyle = "rgb(0, 52, 0)";
    rg.fill();
    bg.beginPath();
    bg.arc(px, py, baseW * 0.78, 0, Math.PI * 2);
    bg.fillStyle = "rgba(210,210,210,0.9)";
    bg.fill();
  }
  g.globalAlpha = 1;

  const map = new THREE.CanvasTexture(cv);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const roughness = new THREE.CanvasTexture(rough);
  const bumpTex = new THREE.CanvasTexture(bump);
  roughness.anisotropy = bumpTex.anisotropy = 8;
  return { map, roughness, bump: bumpTex };
}

/** Tapered soft-serve spiral geometry for Cream Frost topping (origin at cup rim). */
function makeCreamSwirlGeo() {
  const steps = 160;
  const radialSegs = 25; // 5 * 5 for subtle piped ridges
  const turns = 3.2;
  const centers: THREE.Vector3[] = [];
  const rads: number[] = [];
  const angles: number[] = [];

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const angle = t * Math.PI * 2 * turns;
    const R = R_TOP * 0.77 * Math.pow(1 - t, 0.82);
    const cy = 0.09 + 0.73 * Math.pow(t, 0.90);
    const curl = t > 0.88 ? Math.pow((t - 0.88) / 0.12, 2) * 0.035 : 0;
    centers.push(new THREE.Vector3(Math.cos(angle) * R + curl, cy, Math.sin(angle) * R));
    const baseRad = 0.21 * (1 - 0.75 * t);
    const startTaper = Math.min(1, t * 14 + 0.35);
    const endTaper = t > 0.94 ? Math.max(0.06, (1 - t) / 0.06) : 1;
    rads.push(baseRad * startTaper * endTaper);
    angles.push(angle);
  }

  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  const tang = new THREE.Vector3();
  const radDir = new THREE.Vector3();
  const binorm = new THREE.Vector3();
  const norm = new THREE.Vector3();
  const p = new THREE.Vector3();

  for (let i = 0; i <= steps; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(steps, i + 1);
    tang.subVectors(centers[i1], centers[i0]).normalize();
    radDir.set(Math.cos(angles[i]), 0, Math.sin(angles[i]));
    binorm.crossVectors(tang, radDir);
    if (binorm.lengthSq() < 1e-6) binorm.set(0, 1, 0);
    binorm.normalize();
    norm.crossVectors(binorm, tang).normalize();

    const t = i / steps;
    for (let j = 0; j < radialSegs; j++) {
      const phi = (j / radialSegs) * Math.PI * 2;
      const flute = 1 + 0.085 * Math.cos(5 * phi) * (1 - t * 0.45);
      const r = rads[i] * flute;
      p.copy(centers[i]).addScaledVector(norm, r * Math.cos(phi)).addScaledVector(binorm, r * Math.sin(phi));
      pos.push(p.x, p.y, p.z);
      uvs.push(j / radialSegs, t);
    }
  }

  for (let i = 0; i < steps; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const jn = (j + 1) % radialSegs;
      const a = i * radialSegs + j;
      const b = (i + 1) * radialSegs + j;
      const cc = (i + 1) * radialSegs + jn;
      const d = i * radialSegs + jn;
      idx.push(a, d, b, b, d, cc);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Chiffon crumbs: pale gold sponge with darker baked bits and a few pink sprinkles. */
function drawCrumbs(pink: string) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 512;
  const g = cv.getContext("2d")!;
  const rand = seeded(5);
  g.fillStyle = "#f7dfae";
  g.fillRect(0, 0, 512, 512);
  const tones = ["#f2cf8e", "#fcebc6", "#e7b56d", "#fff4dc", "#d4964f"];
  for (let i = 0; i < 4200; i++) {
    g.fillStyle = tones[(rand() * tones.length) | 0];
    const s = 2 + rand() * 7;
    g.beginPath();
    g.ellipse(rand() * 512, rand() * 512, s, s * (0.6 + rand() * 0.5), rand() * 3, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = pink;
  for (let i = 0; i < 90; i++) {
    g.save();
    g.translate(rand() * 512, rand() * 512);
    g.rotate(rand() * Math.PI);
    g.fillRect(-5, -1.5, 10, 3);
    g.restore();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2);
  return tex;
}

/** A paper straw: white with a pink spiral. */
function drawStraw(pink: string) {
  const cv = document.createElement("canvas");
  cv.width = 128;
  cv.height = 256;
  const g = cv.getContext("2d")!;
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 128, 256);
  g.fillStyle = pink;
  for (let y = -256; y < 512; y += 64) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(128, y + 128);
    g.lineTo(128, y + 152);
    g.lineTo(0, y + 24);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 5);
  tex.anisotropy = 8;
  return tex;
}

/** The shop sticker on the front of the cup. Everything else stays clear. */
function drawSticker(opts: StageOptions, bandH: number) {
  const cv = document.createElement("canvas");
  cv.width = 2048;
  cv.height = Math.round((2048 * bandH) / (Math.PI * 2 * rAt(1.1)));
  const g = cv.getContext("2d")!;
  const W = cv.width;
  const Hh = cv.height;
  const w = 560;
  const h = Hh * 0.7;
  const x = W / 2 - w / 2;
  const y = Hh / 2 - h / 2;
  g.fillStyle = opts.colors.deep;
  g.beginPath();
  g.roundRect(x, y, w, h, h / 2);
  g.fill();
  // halftone dots fading across the sticker
  g.save();
  g.clip();
  g.fillStyle = opts.colors.cyan;
  for (let yy = y; yy < y + h; yy += 18) {
    for (let xx = x + ((yy / 18) % 2) * 9; xx < x + w; xx += 18) {
      const f = clamp01((xx - x) / w - 0.35);
      if (f <= 0) continue;
      g.beginPath();
      g.arc(xx, yy, 7 * Math.sqrt(f), 0, Math.PI * 2);
      g.fill();
    }
  }
  g.restore();
  g.fillStyle = opts.colors.white;
  g.textAlign = "center";
  g.textBaseline = "middle";
  const display = opts.fonts.display || "sans-serif";
  g.font = `800 100px ${display}`;
  const size = (100 * w * 0.74) / g.measureText(opts.name).width;
  g.font = `800 ${size}px ${display}`;
  g.fillText(opts.name, W / 2, Hh / 2 - size * 0.12);
  g.font = `500 ${Math.round(size * 0.24)}px ${opts.fonts.mono || "monospace"}`;
  g.fillText("cream frost", W / 2, Hh / 2 + size * 0.42);

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export class Stage {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);
  private bg: THREE.ShaderMaterial;
  // everything is drawn here first, then finished on screen with a matte grade.
  // 8-bit sRGB keeps the darks smooth at a quarter of the cost of float; edges are smoothed in the matte pass
  private target = new THREE.WebGLRenderTarget(1, 1, { colorSpace: THREE.SRGBColorSpace });
  private matte: THREE.ShaderMaterial;
  private matteScene = new THREE.Scene();
  private matteCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private holder = new THREE.Group(); // posed by scroll
  private cup = new THREE.Group(); // the model
  private chiffonGroup = new THREE.Group();
  private creamGroup = new THREE.Group();
  private sprinkleColors: THREE.Color[] = [];
  private bgSprinkles: THREE.InstancedMesh | null = null;
  private splash: Splash[] = [];
  private splashFrom = new THREE.Vector3();
  private splashTmp = new THREE.Euler();
  private straw = new THREE.Group();
  private strawBase = new THREE.Vector3();
  private textures: THREE.Texture[] = [];
  private ice: Ice[] = [];
  private iceGroup = new THREE.Group();
  // every cube of one shape is drawn in one call: dozens of separate cubes made the hero slow
  private iceNear: THREE.InstancedMesh[] = [];
  private iceCores?: THREE.InstancedMesh;
  private shards: Shard[] = [];
  private shardMesh: THREE.InstancedMesh;
  private mists: Mist[] = [];
  private mistMesh?: THREE.InstancedMesh;
  private glints: Glint[] = [];
  private frostMesh?: THREE.InstancedMesh;
  private burstCrumbs: BurstCrumb[] = [];
  private crumbBurstMesh?: THREE.InstancedMesh;
  private shadowDisc?: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private dummy = new THREE.Object3D();

  private halfW = HALF_H;
  private poses = WIDE;

  private scroll = 0;
  private smooth = 0;
  private prevSmooth = 0;
  private lean = 0;
  private pointer = new THREE.Vector2();
  private pointerSmooth = new THREE.Vector2();
  private time = 0;
  private last = 0;
  private raf = 0;
  private running = true;
  private ready = false; // shaders compiled; no drawing before that
  private warming = false; // warm-up frame: draw the cup where it will land
  private ro: ResizeObserver;
  private cssH = 1;

  // interactive controls & scroll state
  private variant: Variant = "cream"; // Cream Frost is the default
  private creamMix = 1;
  private highlight: HighlightPart = null;
  private drinkHover = 0;
  private servedHover = 0;
  private footerLiftTarget = 0;
  private footerLift = 0;
  private dragging = false;
  private userSpin = 0;
  private idleSpin = 0; // the turn beside the cards; unwinds back to the sticker in the hero
  private spinClock = 0;
  private spinBase = 0;
  private footerTmp = new THREE.Vector3();
  private userSpinVel = 0;
  private dragIdle = 0;
  private burstLife = 0;
  private ripple = { r: 0, amp: 0, ox: 0.5, oy: 0.35 };

  // intro: the cup waits exactly under the loader drawing, hops out of it and falls into the ice
  private phase: "wait" | "fly" | "landed" = "wait";
  private handoff = { px: 27.5, tilt: 0 }; // css px per cup unit in the drawing, its tilt (radians, clockwise)
  private flyStart = 0;
  private flyS0 = 0.2;
  private impactAt = -1;
  private impactSpeed = 0;
  private settle = 0; // 0 until landed, then 1: pointer and float fade in
  private cur = { x: 0, y: 0, rx: 0, ry: 0, rz: 0, s: 1, fx: 0.64, fy: 0.36, fr: 0.6, glow: 0 };
  // damped springs on top of the pose: how the cup rocks and morphs
  private spring = {
    y: 0,
    vy: 0,
    rx: 0,
    vrx: 0,
    ry: 0,
    vry: 0,
    rz: 0,
    vrz: 0,
    chiffonS: 0,
    vChiffonS: 0,
    creamS: 1,
    vCreamS: 0,
  };

  constructor(
    private canvas: HTMLCanvasElement,
    private opts: StageOptions,
  ) {
    // no antialias on the canvas: the matte pass smooths edges and does the tone mapping
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // the refraction pass (ice, the clear cup) is the heaviest: render what it sees at half size
    this.renderer.transmissionResolutionScale = 0.4;


    this.camera.position.set(0, 0, CAM_Z);

    const c = opts.colors;
    this.bg = new THREE.ShaderMaterial({
      vertexShader: bgVert,
      fragmentShader: bgFrag,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        uRes: { value: new THREE.Vector2(1, 1) },
        uCell: { value: 8 },
        uTime: { value: 0 },
        uFocus: { value: new THREE.Vector2(0.64, 0.36) },
        uFocusR: { value: 0.6 },
        uGlow: { value: 0 },
        uRippleOrigin: { value: new THREE.Vector2(0.64, 0.36) },
        uRippleR: { value: 0 },
        uRippleAmp: { value: 0 },
        uCreamMix: { value: 0 },
        uFooterMix: { value: 0 },
        uProgress: { value: 0 },
        uFooterOrigin: { value: new THREE.Vector2(0.5, 0.45) },
        uBg: { value: rawVec(c.white) },
        uLight: { value: rawVec(c.frost) },
        uCyan: { value: rawVec(c.cyan) },
        uDeep: { value: rawVec(c.deep) },
        uPink: { value: rawVec(c.pink) },
      },
    });
    this.matte = new THREE.ShaderMaterial({
      vertexShader: bgVert,
      fragmentShader: matteFrag,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        tScene: { value: this.target.texture },
        uRes: { value: new THREE.Vector2(1, 1) },
        uTime: { value: 0 },
        uPaper: { value: rawVec(c.frost) },
      },
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.matte);
    quad.frustumCulled = false;
    this.matteScene.add(quad);

    const bg = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.bg);
    bg.frustumCulled = false;
    bg.renderOrder = -100;
    this.scene.add(bg);

    // key light matches the big softbox, and throws the cup's shadow onto the ice
    const key = new THREE.DirectionalLight(0xffffff, 2.7);
    key.position.set(-4.5, 7.5, 6.5);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -9;
    key.shadow.camera.right = 9;
    key.shadow.camera.top = 7;
    key.shadow.camera.bottom = -7;
    key.shadow.camera.far = 30;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.03;
    key.shadow.radius = 6;
    const rim = new THREE.DirectionalLight(0xc8ecff, 1.85);
    rim.position.set(5.5, 3, -4.5);
    const bounce = new THREE.DirectionalLight(0xffe6f2, 0.35);
    bounce.position.set(0, -4, 3);
    this.scene.add(key, rim, bounce, new THREE.HemisphereLight(0xffffff, 0xcfe6ff, 0.28));

    this.holder.add(this.cup);
    this.scene.add(this.holder);
    this.scene.add(this.iceGroup);

    const shadowTex = shadowTexture();
    this.textures.push(shadowTex);
    this.shadowDisc = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, opacity: 0, depthWrite: false }),
    );
    this.shadowDisc.rotation.x = -Math.PI / 2 + 0.35;
    this.shadowDisc.renderOrder = -1;
    this.shadowDisc.visible = false;
    this.scene.add(this.shadowDisc);

    this.shardMesh = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.06, 0),
      new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.1, transparent: true, opacity: 0.85 }),
      SHARDS,
    );
    this.dummy.position.set(0, 0, 0);
    this.dummy.rotation.set(0, 0, 0);
    this.dummy.scale.setScalar(0.01);
    this.dummy.updateMatrix();
    for (let i = 0; i < SHARDS; i++) {
      this.shards.push({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: 0, size: 1 });
      this.shardMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.shardMesh.count = 0;
    this.scene.add(this.shardMesh);

    const mistTex = mistTexture();
    this.textures.push(mistTex);
    this.mistMesh = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: mistTex, transparent: true, opacity: 0.5, depthWrite: false }),
      MIST_PUFFS,
    );
    this.mistMesh.frustumCulled = false;
    this.mistMesh.renderOrder = 5;
    this.mistMesh.count = 0;
    for (let i = 0; i < MIST_PUFFS; i++) {
      this.mists.push({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: 0, maxLife: 1, size: 1, rot: 0 });
      this.mistMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.scene.add(this.mistMesh);

    this.frostMesh = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.032, 0),
      new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.12, metalness: 0.08, transparent: true, opacity: 0.48, depthWrite: false }),
      FROST_GLINTS,
    );
    this.frostMesh.frustumCulled = false;
    this.frostMesh.renderOrder = 4;
    const glintRand = seeded(97);
    for (let i = 0; i < FROST_GLINTS; i++) {
      const front = i >= FROST_GLINTS / 2;
      this.glints.push({
        pos: new THREE.Vector3(
          (glintRand() - 0.5) * 11,
          (glintRand() - 0.5) * 6.4,
          front ? 1.8 + glintRand() * 1.4 : -2.6 + glintRand() * 1.4,
        ),
        speed: 0.12 + glintRand() * 0.2,
        phase: glintRand() * Math.PI * 2,
        size: 0.55 + glintRand() * 0.9,
        front,
      });
      this.frostMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.scene.add(this.frostMesh);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.resize();
  }

  private makeCup() {
    const c = this.opts.colors;
    const keep = <T extends THREE.Texture>(t: T) => {
      this.textures.push(t);
      return t;
    };

    // clear cup, with a few ribs near the base and a rolled lip
    const pts: [number, number][] = [
      [0, BOTTOM + 0.05],
      [R_BOT - 0.05, BOTTOM + 0.04],
      [R_BOT - 0.02, BOTTOM],
      [R_BOT, BOTTOM + 0.06],
    ];
    for (let k = 1; k <= 3; k++) {
      const y = BOTTOM + 0.12 + k * 0.08;
      pts.push([rAt(y) + 0.012, y - 0.03], [rAt(y), y]);
    }
    for (let k = 1; k <= 12; k++) {
      const y = BOTTOM + 0.4 + ((H - 0.4) * k) / 12;
      pts.push([rAt(y), y]);
    }
    pts.push([R_TOP + 0.04, TOP + 0.015], [R_TOP + 0.04, TOP + 0.045], [R_TOP - 0.01, TOP + 0.05]);
    const dew = condensationMaps(1024, 1024);
    keep(dew.bump);
    keep(dew.roughness);
    const shell = new THREE.Mesh(
      new THREE.LatheGeometry(
        pts.map(([x, y]) => new THREE.Vector2(x, y)),
        128,
      ),
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        transmission: 1,
        thickness: 0.12,
        ior: 1.5,
        roughness: 0.22,
        roughnessMap: dew.roughness,
        bumpMap: dew.bump,
        bumpScale: 1.4,
        specularIntensity: 1,
        envMapIntensity: 1.35,
        clearcoat: 0.4,
        clearcoatRoughness: 0.14,
        side: THREE.DoubleSide,
      }),
    );
    shell.renderOrder = 2;

    // the drink inside, a hair smaller than the cup
    const fill = TOP - 0.06;
    const dpts: THREE.Vector2[] = [new THREE.Vector2(0, BOTTOM + 0.07)];
    for (let k = 0; k <= 20; k++) {
      const y = BOTTOM + 0.07 + ((fill - BOTTOM - 0.07) * k) / 20;
      dpts.push(new THREE.Vector2(rAt(y) * 0.965 - (k === 0 ? 0.03 : 0), y));
    }
    dpts.push(new THREE.Vector2(0, fill));
    const drinkMaps = drawDrink(c);
    keep(drinkMaps.map);
    keep(drinkMaps.roughness);
    keep(drinkMaps.bump);
    const drink = new THREE.Mesh(
      new THREE.LatheGeometry(dpts, 96),
      new THREE.MeshPhysicalMaterial({
        map: drinkMaps.map,
        roughness: 0.85,
        roughnessMap: drinkMaps.roughness,
        bumpMap: drinkMaps.bump,
        bumpScale: 0.45,
        sheen: 0.55,
        sheenColor: new THREE.Color(c.frost),
        clearcoat: 0.24,
        clearcoatRoughness: 0.28,
      }),
    );
    drink.castShadow = true;

    // heaped chiffon crumbs, lumpy, spilling just past the rim
    const rimY = TOP - 0.02;
    this.chiffonGroup.position.y = rimY;
    const crumbTex = keep(drawCrumbs(c.pink));
    const mpts: THREE.Vector2[] = [];
    const rm = R_TOP * 1.0;
    for (let k = 0; k <= 24; k++) {
      const r = rm * (1 - k / 24);
      const y = moundY(r);
      mpts.push(new THREE.Vector2(r, y));
    }
    const moundGeo = new THREE.LatheGeometry(mpts, 96);
    const mp = moundGeo.attributes.position as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    const moundColors = new Float32Array(mp.count * 3);
    for (let i = 0; i < mp.count; i++) {
      v.fromBufferAttribute(mp, i);
      const lift = v.y - TOP;
      const n =
        Math.sin(v.x * 9.1 + v.z * 3.3) * Math.cos(v.z * 8.7 - v.x * 2.1) * 0.05 +
        Math.sin(v.x * 23 + v.z * 19) * 0.015;
      mp.setY(i, v.y + n * clamp01(lift * 3));
      const ao = 0.85 + 0.18 * clamp01(lift / 0.8);
      moundColors[i * 3] = ao;
      moundColors[i * 3 + 1] = ao * 0.99;
      moundColors[i * 3 + 2] = ao * 0.96;
    }
    moundGeo.setAttribute("color", new THREE.BufferAttribute(moundColors, 3));
    moundGeo.computeVertexNormals();
    const mound = new THREE.Mesh(
      moundGeo,
      new THREE.MeshStandardMaterial({ map: crumbTex, bumpMap: crumbTex, bumpScale: 1.5, roughness: 0.9, vertexColors: true }),
    );
    mound.position.y = -rimY;
    mound.castShadow = true;
    mound.receiveShadow = true;

    // loose crumbs on top of the mound
    const crumbGeo = new THREE.DodecahedronGeometry(0.038, 0);
    const crumbMat = new THREE.MeshStandardMaterial({ roughness: 0.88 });
    const crumbs = new THREE.InstancedMesh(crumbGeo, crumbMat, CRUMBS);
    const rand = seeded(23);
    const col = new THREE.Color();
    for (let i = 0; i < CRUMBS; i++) {
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * rm * 0.98;
      const y = moundY(r);
      this.dummy.position.set(Math.cos(a) * r, y + 0.015, Math.sin(a) * r);
      this.dummy.rotation.set(rand() * 3, rand() * 3, rand() * 3);
      this.dummy.scale.set(0.6 + rand() * 1.4, 0.5 + rand(), 0.6 + rand() * 1.2);
      this.dummy.updateMatrix();
      crumbs.setMatrixAt(i, this.dummy.matrix);
      col.setHSL(0.075 + rand() * 0.03, 0.72 + rand() * 0.2, 0.64 + rand() * 0.18, THREE.SRGBColorSpace);
      crumbs.setColorAt(i, col);
    }
    crumbs.position.y = -rimY;
    crumbs.castShadow = true;
    this.chiffonGroup.add(mound, crumbs);

    // floating / bursting crumb particles for exploded anatomy & morph pop
    this.crumbBurstMesh = new THREE.InstancedMesh(crumbGeo, crumbMat, CRUMB_BURST);
    this.crumbBurstMesh.frustumCulled = false;
    this.crumbBurstMesh.count = 0;
    for (let i = 0; i < CRUMB_BURST; i++) {
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * rm * 0.92;
      const home = new THREE.Vector3(Math.cos(a) * r, moundY(r) + 0.1 + rand() * 0.18, Math.sin(a) * r);
      this.burstCrumbs.push({
        home,
        pos: home.clone(),
        vel: new THREE.Vector3(),
        phase: rand() * Math.PI * 2,
        scale: 0.65 + rand() * 0.9,
      });
      col.setHSL(0.075 + rand() * 0.03, 0.72 + rand() * 0.2, 0.68 + rand() * 0.16, THREE.SRGBColorSpace);
      this.crumbBurstMesh.setColorAt(i, col);
      this.dummy.position.copy(home);
      this.dummy.scale.setScalar(0.01);
      this.dummy.updateMatrix();
      this.crumbBurstMesh.setMatrixAt(i, this.dummy.matrix);
    }

    // swirled whipped cream topping for Cream Frost
    this.creamGroup.position.y = rimY;
    this.creamGroup.visible = false;
    const creamMat = new THREE.MeshPhysicalMaterial({
      color: 0xfbfdff,
      roughness: 0.34,
      sheen: 0.68,
      sheenColor: new THREE.Color(c.frost),
      clearcoat: 0.18,
      clearcoatRoughness: 0.25,
    });
    const corePts: THREE.Vector2[] = [];
    for (let k = 0; k <= 16; k++) {
      const f = k / 16;
      corePts.push(new THREE.Vector2(R_TOP * 0.86 * Math.pow(1 - f, 0.72), f * 0.74));
    }
    const creamCore = new THREE.Mesh(new THREE.LatheGeometry(corePts, 64), creamMat);
    creamCore.castShadow = true;
    creamCore.receiveShadow = true;
    const creamSwirl = new THREE.Mesh(makeCreamSwirlGeo(), creamMat);
    creamSwirl.castShadow = true;
    creamSwirl.receiveShadow = true;
    this.creamGroup.add(creamCore, creamSwirl);

    // sprinkles scattered over the cream, lying flat on its surface
    const sprinkleGeo = new THREE.CapsuleGeometry(0.016, 0.07, 3, 8);
    const sprinkleMat = new THREE.MeshStandardMaterial({ roughness: 0.42 });
    this.sprinkleColors = [c.pink, c.cyan, c.deep, c.white, c.pink, c.cyan].map((h) => new THREE.Color(h));
    const topSprinkles = new THREE.InstancedMesh(sprinkleGeo, sprinkleMat, TOP_SPRINKLES);
    const caster = new THREE.Raycaster();
    const down = new THREE.Vector3(0, -1, 0);
    const up = new THREE.Vector3(0, 1, 0);
    const normal = new THREE.Vector3();
    const tangent = new THREE.Vector3();
    const side = new THREE.Vector3();
    creamCore.updateMatrixWorld(true);
    creamSwirl.updateMatrixWorld(true);
    let placed = 0;
    for (let tries = 0; placed < TOP_SPRINKLES && tries < TOP_SPRINKLES * 6; tries++) {
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * R_TOP * 0.95;
      caster.set(new THREE.Vector3(Math.cos(a) * r, 3, Math.sin(a) * r), down);
      const hit = caster.intersectObjects([creamSwirl, creamCore], false)[0];
      if (!hit || !hit.face) continue;
      normal.copy(hit.face.normal).normalize();
      if (normal.y < 0.15) continue; // keep to the parts that face up
      side.set(rand() - 0.5, rand() - 0.5, rand() - 0.5);
      tangent.crossVectors(normal, side).normalize();
      this.dummy.position.copy(hit.point).addScaledVector(normal, 0.012);
      this.dummy.quaternion.setFromUnitVectors(up, tangent);
      this.dummy.scale.setScalar(0.8 + rand() * 0.45);
      this.dummy.updateMatrix();
      topSprinkles.setMatrixAt(placed, this.dummy.matrix);
      topSprinkles.setColorAt(placed, this.sprinkleColors[placed % this.sprinkleColors.length]);
      placed++;
    }
    topSprinkles.count = placed;
    this.creamGroup.add(topSprinkles);

    // sprinkles that splash out of the cup into the background on the way to the second section
    this.bgSprinkles = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.03, 0.15, 3, 8), sprinkleMat, BG_SPRINKLES);
    this.bgSprinkles.frustumCulled = false;
    this.bgSprinkles.count = 0;
    for (let i = 0; i < BG_SPRINKLES; i++) {
      // spread over the whole screen, a little thinner right in the middle
      let nx = rand() * 2 - 1;
      const ny = rand() * 2 - 1;
      if (Math.abs(nx) < 0.3 && rand() < 0.5) nx = Math.sign(nx || 1) * (0.3 + rand() * 0.7);
      this.splash.push({
        nx: nx * 1.08,
        ny: ny * 1.08,
        z: -1.5 - rand() * 6,
        delay: rand(),
        arc: 0.8 + rand() * 1.6,
        rot: new THREE.Euler(rand() * 6, rand() * 6, rand() * 6),
        spin: new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).multiplyScalar(9),
        phase: rand() * Math.PI * 2,
        scale: 0.7 + rand() * 0.6,
      });
      this.bgSprinkles.setColorAt(i, this.sprinkleColors[i % this.sprinkleColors.length]);
    }
    this.scene.add(this.bgSprinkles);

    // the sticker, a thin band just outside the cup wall
    const y0 = 0.8; // just under the rim, so it shows above the ice
    const y1 = 1.4;
    const band = new THREE.Mesh(
      new THREE.CylinderGeometry(rAt(y1) * 1.004, rAt(y0) * 1.004, y1 - y0, 96, 1, true, -Math.PI),
      new THREE.MeshPhysicalMaterial({
        map: keep(drawSticker(this.opts, y1 - y0)),
        transparent: true,
        alphaTest: 0.4,
        roughness: 0.35,
        clearcoat: 1,
        clearcoatRoughness: 0.15,
      }),
    );
    band.position.y = (y0 + y1) / 2;
    band.renderOrder = 3;

    // a wide paper straw, pushed down through the crumbs into the drink
    const strawMat = new THREE.MeshPhysicalMaterial({
      map: keep(drawStraw(c.pink)),
      roughness: 0.38,
      clearcoat: 0.5,
      clearcoatRoughness: 0.3,
    });
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(STRAW.r, STRAW.r, STRAW.len, 40, 1, true), strawMat);
    tube.castShadow = true;
    const inside = new THREE.Mesh(
      new THREE.CylinderGeometry(STRAW.r * 0.84, STRAW.r * 0.84, STRAW.len, 40, 1, true),
      new THREE.MeshStandardMaterial({ color: new THREE.Color(c.pink).multiplyScalar(0.55), roughness: 0.6, side: THREE.BackSide }),
    );
    const rim = new THREE.Mesh(new THREE.RingGeometry(STRAW.r * 0.84, STRAW.r, 40), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 }));
    rim.rotation.x = -Math.PI / 2;
    rim.position.y = STRAW.len / 2;
    this.straw.add(tube, inside, rim);
    const mid = strawAt(STRAW.len / 2);
    this.strawBase.set(mid.x, mid.y, mid.z);
    this.straw.position.copy(this.strawBase);
    this.straw.rotation.z = -STRAW.tilt;

    this.cup.add(drink, this.chiffonGroup, this.creamGroup, this.crumbBurstMesh, shell, band, this.straw);
    this.cup.scale.setScalar(CUP_SCALE);
    this.cup.position.y = -PIVOT * CUP_SCALE; // turn round the middle of the whole thing
  }

  private makeIce() {
    const maps = iceMaps();
    this.textures.push(maps.bump, maps.roughness);
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0xf6fbff,
      transmission: 1,
      thickness: 1.05,
      roughness: 1,
      roughnessMap: maps.roughness,
      bumpMap: maps.bump,
      bumpScale: 3,
      ior: 1.31,
      specularIntensity: 1,
      attenuationColor: new THREE.Color("#d8eeff"),
      attenuationDistance: 4.5,
    });
    const shapes = Array.from({ length: 6 }, (_, i) => iceGeometry(i * 3.7)); // a few melt shapes, shared
    const perShape = Math.ceil(ICE / shapes.length);
    const instanced = (geo: THREE.BufferGeometry, m: THREE.Material, n: number) => {
      const im = new THREE.InstancedMesh(geo, m, n);
      im.frustumCulled = false; // they move about; the group is always in view
      im.receiveShadow = true;
      im.count = 0;
      this.iceGroup.add(im);
      return im;
    };
    this.iceNear = shapes.map((g) => instanced(g, mat, perShape));
    // a cloudy core, like ice from a real freezer
    this.iceCores = instanced(
      new THREE.IcosahedronGeometry(0.26, 2),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, transparent: true, opacity: 0.22, depthWrite: false }),
      ICE,
    );
    this.iceCores.receiveShadow = false;
    this.iceCores.renderOrder = 4;
    const rand = seeded(41);
    for (let i = 0; i < ICE; i++) {
      const size = 0.72 + rand() * 0.32;
      const base = new THREE.Vector3(size, size * (0.85 + rand() * 0.2), size * (0.9 + rand() * 0.15));
      this.ice.push({
        shape: i % shapes.length,
        shown: false,
        row: 0,
        base,
        scale: base.clone(),
        core: new THREE.Vector3(1 + rand() * 0.4, 0.7 + rand() * 0.4, 1),
        home: new THREE.Vector3(),
        homeRot: new THREE.Euler(rand() * 0.9 - 0.45, rand() * 1.6, rand() * 0.6 - 0.3),
        tilt: 0,
        off: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        spin: new THREE.Vector3(),
        spinVel: new THREE.Vector3(),
      });
    }
  }

  /**
   * A U-shaped cradle of ice along the bottom of the view: higher flanking banks
   * on either side and a dipped foreground collar so the cup's lower third sits
   * nestled without hiding the sticker.
   */
  /**
   * The ice bed along the bottom of the view, shaped around the tipped hero cup:
   * higher banks hug its base, the front rows cover its lower part, the sticker
   * stays clear, and on wide screens the bed rises a little toward the left.
   */
  private layIce() {
    const hero = this.poses[0];
    const cs = CUP_SCALE * hero.s;
    const cupX = hero.x * this.halfW;
    // where the tipped cup's lower half sits
    const baseOffset = (BOTTOM - PIVOT) * cs * 0.65;
    const cupBaseX = cupX - Math.sin(hero.rz) * baseOffset;
    const bottom = hero.y * HALF_H + Math.cos(hero.rz) * (BOTTOM - PIVOT) * cs;
    const shoulderCover = bottom + H * cs * 0.34;
    const cupR = R_TOP * cs;
    const fit = this.halfW < HALF_H * 0.85 ? 0.6 : 1; // smaller cubes on narrow screens
    const low = -HALF_H + 0.4 * fit;
    const reach = cupR * 2.15 + 0.85 * fit;
    const top = (x: number, z: number) => {
      const dx = x - cupBaseX;
      const slope = fit === 1 ? Math.min(1.0, Math.max(0, -dx - reach * 0.5) * 0.22) : 0;
      const bank = low + slope + (shoulderCover - low) * Math.exp(-((dx / reach) ** 2));
      const dip = z > 0.8 ? 0.22 * H * cs * Math.exp(-((dx / (cupR * 1.15)) ** 2)) : 0;
      return bank - dip;
    };
    type Row = { z: number; dy: number; gap: number; size: number; clear?: boolean; fill?: boolean };
    const rows: Row[] = [
      { z: 2.55, dy: -0.52, gap: 1.02, size: 0.78 },
      { z: 1.65, dy: -0.26, gap: 0.94, size: 0.88 },
      { z: 2.1, dy: -1.3, gap: 0.95, size: 0.88, fill: true },
      { z: 0, dy: -0.08, gap: 0.96, size: 0.96, clear: true },
    ];
    const rand = seeded(7);
    const widen = Math.max(1, this.halfW / 5.5);
    let i = 0;
    rows.forEach((row, r) => {
      const depth = (CAM_Z - row.z) / CAM_Z;
      const step = row.gap * fit * widen;
      const span = this.halfW + step;
      const n = Math.round((span * 2) / step) + 1;
      for (let k = 0; k < n && i < this.ice.length; k++) {
        const x = -span + k * step + (r % 2 ? step / 2 : 0) + (rand() - 0.5) * 0.16 * fit;
        const jitter = (rand() - 0.5) * 0.14 * fit;
        const dx = x - cupBaseX;
        if (row.clear && Math.abs(dx) < cupR + 0.42 * fit) continue;
        if (row.fill && Math.abs(dx) > reach) continue;
        const c = this.ice[i++];
        c.row = r;
        c.shown = true;
        c.tilt = row.z > 0.5 && Math.abs(dx) < reach ? -Math.sign(dx || 1) * 0.24 * Math.exp(-((dx / reach) ** 2)) : 0;
        c.home.set(x * depth, (top(x, row.z) + row.dy * fit + jitter) * depth, row.z);
        c.scale.copy(c.base).multiplyScalar(fit * row.size);
      }
    });
    for (; i < this.ice.length; i++) this.ice[i].shown = false;
  }

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.halfW = HALF_H * (w / h);
    this.cssH = h;
    this.target.setSize(Math.round(w * dpr), Math.round(h * dpr));
    this.matte.uniforms.uRes.value.set(w * dpr, h * dpr);
    this.poses = w / h < 0.85 ? TALL : WIDE;
    this.bg.uniforms.uRes.value.set(w * dpr, h * dpr);
    this.bg.uniforms.uCell.value = (w / h < 0.85 ? 6 : 7.5) * dpr;
    this.layIce();
    if (!this.raf && this.ready) this.render(0);
  }

  /** Compile and upload everything while the loader shows, so the fall never stutters. */
  async prepare() {
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    // build in pieces, one per frame, so the loader never freezes
    await frame();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(studioScene(), 0.02).texture;
    pmrem.dispose();
    this.scene.environmentIntensity = 0.9;
    await frame();
    this.makeCup();
    await frame();
    this.makeIce();
    this.layIce();
    await frame();
    // Warm up one piece per frame. Some drivers only finish a shader, or upload a
    // texture, the first time it is drawn, and doing it all at once froze the loader.
    for (const tex of this.textures) {
      this.renderer.initTexture(tex);
      await frame();
    }
    this.ready = true;
    this.warming = true; // the cup sits where it will land
    this.creamGroup.visible = true;
    if (this.mistMesh) this.mistMesh.count = MIST_PUFFS;
    if (this.crumbBurstMesh) this.crumbBurstMesh.count = CRUMB_BURST;
    if (this.shadowDisc) this.shadowDisc.visible = true;
    if (this.bgSprinkles) this.bgSprinkles.count = BG_SPRINKLES;
    const meshes: THREE.Object3D[] = [];
    this.scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) meshes.push(o);
    });
    const shown = meshes.map((m) => m.visible);
    this.shardMesh.count = SHARDS;
    const seen = new Set<THREE.Material>();
    for (const m of meshes) {
      const mat = (m as THREE.Mesh).material as THREE.Material;
      if (seen.has(mat)) continue;
      seen.add(mat);
      meshes.forEach((o, i) => (o.visible = o === m || (shown[i] && o.renderOrder === -100)));
      this.render(0);
      await frame();
    }
    meshes.forEach((o, i) => (o.visible = shown[i]));
    // then everything together, for the shadow and refraction passes
    this.render(0);
    await frame();
    this.shardMesh.count = 0;
    if (this.mistMesh) this.mistMesh.count = 0;
    if (this.crumbBurstMesh) this.crumbBurstMesh.count = 0;
    if (this.shadowDisc) this.shadowDisc.visible = false;
    if (this.bgSprinkles) this.bgSprinkles.count = 0;
    this.creamGroup.visible = this.variant === "cream";
    this.warming = false;
    this.render(0);
    await frame();
  }

  /** Scroll position in screens: 0 is the hero. */
  setScroll(s: number) {
    this.scroll = s;
  }

  /** Pointer in normalised device coords (-1..1). */
  setPointer(x: number, y: number) {
    this.pointer.set(x, y);
  }

  /** Switch topping between Chiffon Cake Frost and Cream Frost. */
  setVariant(v: Variant) {
    if (this.variant === v) return;
    this.variant = v;
    const rm = this.opts.reducedMotion;
    if (rm) {
      this.spring.chiffonS = v === "chiffon" ? 1 : 0;
      this.spring.creamS = v === "cream" ? 1 : 0;
      this.spring.vChiffonS = 0;
      this.spring.vCreamS = 0;
      this.creamMix = v === "cream" ? 1 : 0;
      this.chiffonGroup.visible = v === "chiffon";
      this.creamGroup.visible = v === "cream";
      return;
    }
    this.spring.ry -= Math.PI * 2;
    this.spring.vy += 1.65;
    this.spring.vrx -= 1.2;
    const cupTopY = this.cur.y + (TOP - PIVOT) * CUP_SCALE * this.cur.s;
    this.triggerRipple(this.cur.x, cupTopY, 0.75);
    if (v === "chiffon") {
      this.burstLife = 0.85;
      for (const b of this.burstCrumbs) {
        const a = Math.random() * Math.PI * 2;
        const sp = 1.1 + Math.random() * 1.9;
        b.pos.set(Math.cos(a) * 0.35, TOP + 0.15, Math.sin(a) * 0.35);
        b.vel.set(Math.cos(a) * sp, 2.2 + Math.random() * 2.4, Math.sin(a) * sp);
      }
    } else {
      this.spawnMist(this.cur.x, cupTopY + 0.25, 10, 0.9, 1.3);
    }
  }

  /** Hover highlight on Section 1 rows. */
  setHighlight(part: HighlightPart) {
    if (this.highlight === part) return;
    this.highlight = part;
    if (part === "served" && this.phase === "landed" && !this.opts.reducedMotion && this.ripple.amp < 0.1) {
      this.triggerRipple(this.cur.x, this.cur.y, 0.42);
    }
  }

  /** Lift the cup cleanly above the rising footer. */
  setFooterLift(px: number) {
    this.footerLiftTarget = (Math.max(0, px) / Math.max(1, this.cssH)) * 2 * HALF_H * 0.88;
  }

  /** Test whether normalised device coords (-1..1) lie over the cup body. */
  hitTestCup(ndcX: number, ndcY: number) {
    if (this.phase !== "landed") return false;
    const cs = CUP_SCALE * this.cur.s;
    const cx = this.holder.position.x / this.halfW;
    const cy = (this.holder.position.y - 0.08 * cs) / HALF_H;
    const rx = (1.15 * cs) / this.halfW;
    const ry = (1.68 * cs) / HALF_H;
    return ((ndcX - cx) / rx) ** 2 + ((ndcY - cy) / ry) ** 2 <= 1;
  }

  beginDrag() {
    this.dragging = true;
    this.dragIdle = 0;
    this.userSpinVel = 0;
  }

  dragSpin(dxScreenFrac: number) {
    if (this.opts.reducedMotion) return;
    const d = dxScreenFrac * Math.PI * 2.2;
    this.userSpin += d;
    this.userSpinVel = d * 24;
    this.dragIdle = 0;
  }

  endDrag() {
    this.dragging = false;
    this.dragIdle = 0;
  }

  /** Playful tap on the cup: spring bounce, ice knock / frost shimmer, and ripple. */
  pokeCup() {
    if (this.phase !== "landed" || this.opts.reducedMotion) return;
    const sp = this.spring;
    sp.vy += 2.2;
    sp.vrz += (Math.random() - 0.5) * 2.4;
    sp.vrx -= 1.5;
    const botY = this.cur.y + (BOTTOM - PIVOT) * CUP_SCALE * this.cur.s;
    this.triggerRipple(this.cur.x, this.cur.y, 0.65);
    if (this.smooth < 0.7) {
      const rand = Math.random;
      const at = new THREE.Vector3(this.cur.x, botY, 0);
      for (const c of this.ice) {
        if (!c.shown) continue;
        const d = new THREE.Vector3().subVectors(c.home, at);
        const near = Math.exp(-d.lengthSq() / 4.5);
        d.normalize();
        c.vel.addScaledVector(new THREE.Vector3(d.x * 2.2, 0.9 + rand() * 0.9, d.z * 1.1), near);
        c.spinVel.addScaledVector(new THREE.Vector3((rand() - 0.5) * 4, (rand() - 0.5) * 4, (rand() - 0.5) * 4), near);
      }
      for (let i = 0; i < 14; i++) {
        const f = this.shards[i];
        const a = rand() * Math.PI * 2;
        const speed = 1.2 + rand() * 2.4;
        f.pos.copy(at).add(new THREE.Vector3((rand() - 0.5) * 1.2, 0.1, (rand() - 0.5) * 0.5));
        f.vel.set(Math.cos(a) * speed * 0.75, 2.2 + rand() * 2.6, Math.sin(a) * speed * 0.3);
        f.life = 0.55 + rand() * 0.4;
        f.size = 0.45 + rand() * 0.95;
      }
      this.shardMesh.count = SHARDS;
      this.spawnMist(this.cur.x, botY + 0.3, 8, 1.0, 1.1);
    } else {
      this.spawnMist(this.cur.x, this.cur.y, 8, 0.9, 1.0);
    }
  }

  private triggerRipple(worldX: number, worldY: number, amp = 0.85) {
    if (this.opts.reducedMotion) return;
    const v = new THREE.Vector3(worldX, worldY, 0).project(this.camera);
    this.ripple.ox = clamp01(v.x * 0.5 + 0.5);
    this.ripple.oy = clamp01(v.y * 0.5 + 0.5);
    this.ripple.r = 0.04;
    this.ripple.amp = amp;
  }

  private spawnMist(worldX: number, worldY: number, count: number, spread: number, speed: number) {
    if (this.opts.reducedMotion || !this.mistMesh) return;
    let left = count;
    for (const m of this.mists) {
      if (m.life > 0) continue;
      const a = Math.random() * Math.PI * 2;
      m.pos.set(worldX + (Math.random() - 0.5) * spread, worldY + (Math.random() - 0.5) * 0.3, 0.8 + Math.random() * 0.8);
      m.vel.set(Math.cos(a) * speed * (0.4 + Math.random() * 0.7), 0.35 + Math.random() * speed * 0.6, (Math.random() - 0.5) * 0.4);
      m.maxLife = 0.75 + Math.random() * 0.45;
      m.life = m.maxLife;
      m.size = 0.55 + Math.random() * 0.65;
      m.rot = Math.random() * Math.PI * 2;
      if (--left <= 0) break;
    }
    this.mistMesh.count = MIST_PUFFS;
  }

  setRunning(on: boolean) {
    this.running = on;
    if (on && !this.raf) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.frame);
    }
  }

  start() {
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  /**
   * Where the loader drawing is: css px per cup unit, and its tilt (radians, clockwise
   * on screen). Until the drop, the model sits exactly under it, the same size and angle.
   */
  setHandoff(px: number, tilt: number) {
    this.handoff = { px, tilt };
  }

  /** Size that makes the model match the drawing. */
  private handoffScale() {
    return (this.handoff.px * 2 * HALF_H) / (CUP_SCALE * this.cssH);
  }

  /** Hop out of the drawing and fall into the ice. */
  drop() {
    if (this.opts.reducedMotion) {
      this.phase = "landed";
      this.impactAt = 0;
      this.settle = 1;
      this.cur.glow = 1;
      this.opts.onImpact?.();
      return;
    }
    this.phase = "fly";
    this.flyStart = performance.now();
    this.flyS0 = this.handoffScale();
  }

  private frame = (now: number) => {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.render(dt);
    this.raf = this.running ? requestAnimationFrame(this.frame) : 0;
  };

  private pose(s: number): Pose {
    const p = this.poses;
    const max = p.length - 1;
    const c = Math.min(max, Math.max(0, s));
    const i = Math.min(max - 1, Math.floor(c));
    // hold a beat at each section, then travel
    const t = smoother(clamp01((c - i - 0.1) / 0.8));
    const a = p[i];
    const b = p[i + 1];
    const m = (x: number, y: number) => x + (y - x) * t;
    return {
      x: m(a.x, b.x),
      y: m(a.y, b.y),
      rx: m(a.rx, b.rx),
      ry: m(a.ry, b.ry),
      rz: m(a.rz, b.rz),
      s: m(a.s, b.s),
      focus: [m(a.focus[0], b.focus[0]), m(a.focus[1], b.focus[1])],
      focusR: m(a.focusR, b.focusR),
    };
  }

  /** The cup lands: knock the ice about, throw up shards, and pulse mist + halftone ripple. */
  private impact(at: THREE.Vector3, speed: number) {
    this.impactAt = this.time;
    this.impactSpeed = speed;
    const rand = Math.random;
    const hit = speed / 10; // a harder landing throws the ice further
    for (const c of this.ice) {
      if (!c.shown) continue;
      const d = new THREE.Vector3().subVectors(c.home, at);
      const near = Math.exp(-d.lengthSq() / 5);
      d.normalize();
      // pushed out from under the cup, a little up, and set spinning
      c.vel.set(d.x * 3.4, 1.2 + rand() * 1.4, d.z * 1.6).multiplyScalar(near * hit);
      c.spinVel.set((rand() - 0.5) * 6, (rand() - 0.5) * 6, (rand() - 0.5) * 6).multiplyScalar(near * hit);
    }
    this.shards.forEach((f) => {
      const a = rand() * Math.PI * 2;
      const sp = 1.5 + rand() * 3;
      f.pos.copy(at).add(new THREE.Vector3((rand() - 0.5) * 1.4, 0, (rand() - 0.5) * 0.6));
      f.vel.set(Math.cos(a) * sp * 0.8, (3 + rand() * 4) * hit, Math.sin(a) * sp * 0.3);
      f.life = 0.7 + rand() * 0.6;
      f.size = 0.5 + rand() * 1.3;
    });
    this.shardMesh.count = SHARDS;
    this.spawnMist(at.x, at.y + 0.35, 14, 1.4, 1.8 * hit);
    this.triggerRipple(at.x, at.y + 0.5, 0.9);
    this.opts.onImpact?.();
  }

  private render(dt: number) {
    this.time += dt;
    const rm = this.opts.reducedMotion;
    const t = this.time;

    // smoothed scroll, and how fast it moves (the cup leans into it)
    this.smooth = rm ? this.scroll : damp(this.smooth, this.scroll, 6, dt);
    const vel = dt > 0 ? (this.smooth - this.prevSmooth) / dt : 0;
    this.prevSmooth = this.smooth;
    this.lean = damp(this.lean, THREE.MathUtils.clamp(vel * 0.3, -0.35, 0.35), 5, dt);
    this.pointerSmooth.x = damp(this.pointerSmooth.x, this.pointer.x, 3, dt);
    this.pointerSmooth.y = damp(this.pointerSmooth.y, this.pointer.y, 3, dt);
    // no pointer drift until the cup has landed: before that it must sit exactly under the drawing
    this.settle = damp(this.settle, this.phase === "landed" ? 1 : 0, 2.5, dt);
    const px = rm ? 0 : this.pointerSmooth.x * this.settle;
    const py = rm ? 0 : this.pointerSmooth.y * this.settle;

    // hover feedback & footer clearance
    this.drinkHover = rm ? 0 : damp(this.drinkHover, this.highlight === "drinks" ? 1 : 0, 7, dt);
    this.servedHover = rm ? 0 : damp(this.servedHover, this.highlight === "served" ? 1 : 0, 7, dt);
    this.footerLift = rm ? this.footerLiftTarget : damp(this.footerLift, this.footerLiftTarget, 10, dt);

    // drag spin inertia & auto-return toward front sticker after idle
    if (!rm && !this.dragging) {
      this.userSpin += this.userSpinVel * dt;
      this.userSpinVel *= Math.exp(-5.5 * dt);
      this.dragIdle += dt;
      if (this.dragIdle > 1.6) {
        const snap = Math.round(this.userSpin / (Math.PI * 2)) * Math.PI * 2;
        this.userSpin = damp(this.userSpin, snap, 4.5, dt);
      }
    }

    const s = this.smooth;
    const p = this.pose(s);
    const inIce = 1 - clamp01(s * 1.4); // 1 while sitting in the ice

    // beside each card the cup keeps turning slowly; back in the hero it settles on its sticker
    const spinMix = rm ? 0 : smoother(clamp01((s - 0.45) / 0.4)) * this.settle;
    if (spinMix > 0.02) {
      // magnetic: the name keeps facing us. The cup sways gently around the front, then every
      // 10 s makes one smooth full turn and lands facing us again
      this.spinClock += dt * spinMix;
      const SWAY = 7.5;
      const CYCLE = 10;
      const k = Math.floor(this.spinClock / CYCLE);
      const local = this.spinClock - k * CYCLE;
      const turn = local < SWAY ? 0.55 * Math.sin((Math.PI * 2 * local) / SWAY) : Math.PI * 2 * smoother((local - SWAY) / (CYCLE - SWAY));
      this.idleSpin = this.spinBase + k * Math.PI * 2 + turn;
    }
    else {
      // back in the hero: settle on the sticker, and restart the sway from the front next time
      this.idleSpin = damp(this.idleSpin, Math.round(this.idleSpin / (Math.PI * 2)) * Math.PI * 2, 3, dt);
      this.spinBase = Math.round(this.idleSpin / (Math.PI * 2)) * Math.PI * 2;
      this.spinClock = 0;
    }

    // target pose from scroll, with a gentle bounded float once out of the ice
    const float = rm ? 0 : (1 - inIce) * this.settle;
    const target = {
      x: p.x * this.halfW,
      y: p.y * HALF_H + Math.sin(t * 0.9) * 0.08 * float + this.footerLift,
      rx: p.rx + py * 0.1 + Math.sin(t * 0.6) * 0.03 * float + this.drinkHover * 0.06,
      ry: p.ry + this.idleSpin + px * 0.35 + (rm ? 0 : Math.sin(t * 0.55) * 0.14 * float) - this.drinkHover * 0.08,
      rz: p.rz + this.lean * (1 - inIce * 0.8) + Math.sin(t * 0.7) * 0.025 * float,
      s: p.s,
    };

    const cur = this.cur;
    const sp = this.spring;
    if (this.phase === "wait") {
      // under the loader drawing: screen centre, its size, its tilt
      if (this.warming) Object.assign(cur, target);
      else Object.assign(cur, { x: 0, y: 0, rx: 0, ry: 0, rz: -this.handoff.tilt, s: this.handoffScale() });
    } else if (this.phase === "fly") {
      // a real throw: up at HOP, pulled down by G, straight across, landing on the pose
      const tau = (performance.now() - this.flyStart) / 1000;
      const T = (HOP + Math.sqrt(HOP * HOP + 2 * G * -target.y)) / G;
      const k = Math.min(tau, T);
      const f = k / T;
      const rz0 = -this.handoff.tilt;
      cur.x = target.x * f;
      cur.y = HOP * k - 0.5 * G * k * k;
      cur.rx = target.rx * f;
      cur.ry = target.ry * f;
      cur.rz = rz0 + (target.rz - rz0) * f;
      // coming toward the camera on the way up: grows from the drawing to full size
      cur.s = this.flyS0 + (target.s - this.flyS0) * smoother(Math.sqrt(f));
      if (tau >= T) {
        this.phase = "landed";
        const vy = HOP - G * T; // downward speed on contact
        const vx = target.x / T;
        // the ice soaks up most of it: the cup sinks in, then rocks the way it was going
        sp.vy = vy * 0.3;
        sp.vrz = -vx * 0.3 + ((target.rz - rz0) / T) * 0.5;
        sp.vrx = -vy * 0.08;
        this.impact(new THREE.Vector3(cur.x, cur.y + (BOTTOM - PIVOT) * CUP_SCALE * cur.s, 0), -vy);
      }
    } else {
      // follow the scroll
      const k = 9;
      cur.x = damp(cur.x, target.x, k, dt);
      cur.y = damp(cur.y, target.y, k, dt);
      cur.rx = damp(cur.rx, target.rx, k, dt);
      cur.ry = damp(cur.ry, target.ry, k, dt);
      cur.rz = damp(cur.rz, target.rz, k, dt);
      cur.s = rm ? target.s : damp(cur.s, target.s, k, dt);
      if (rm) Object.assign(cur, target);
    }

    const targetChiffon = this.variant === "chiffon" ? 1 : 0;
    const targetCream = this.variant === "cream" ? 1 : 0;
    // the springs, stepped finely so they behave the same at any frame rate
    for (let left = dt; left > 1e-6; ) {
      const h = Math.min(left, 1 / 240);
      left -= h;
      sp.vy += (-160 * sp.y - 10.5 * sp.vy) * h;
      sp.y += sp.vy * h;
      sp.vrx += (-90 * sp.rx - 6 * sp.vrx) * h;
      sp.rx += sp.vrx * h;
      sp.vry += (-52 * sp.ry - 12.2 * sp.vry) * h;
      sp.ry += sp.vry * h;
      sp.vrz += (-90 * sp.rz - 5.5 * sp.vrz) * h;
      sp.rz += sp.vrz * h;
      sp.vChiffonS += (210 * (targetChiffon - sp.chiffonS) - 14 * sp.vChiffonS) * h;
      sp.chiffonS += sp.vChiffonS * h;
      sp.vCreamS += (210 * (targetCream - sp.creamS) - 14 * sp.vCreamS) * h;
      sp.creamS += sp.vCreamS * h;
    }

    // the topping and the straw stay seated on the cup: nothing rises or jumps on scroll
    this.straw.position.copy(this.strawBase);
    const rimY = TOP - 0.02;
    this.chiffonGroup.position.y = rimY;
    this.creamGroup.position.y = rimY;

    if (!this.warming) {
      const cs = Math.max(0.001, sp.chiffonS);
      this.chiffonGroup.visible = sp.chiffonS > 0.01;
      this.chiffonGroup.scale.set(1 + (1 - Math.min(1, cs)) * 0.08, cs, 1 + (1 - Math.min(1, cs)) * 0.08);
      const ms = Math.max(0.001, sp.creamS);
      this.creamGroup.visible = sp.creamS > 0.01;
      this.creamGroup.scale.set(1 + (1 - Math.min(1, ms)) * 0.08, ms, 1 + (1 - Math.min(1, ms)) * 0.08);
    }

    // floating / bursting crumbs
    if (this.crumbBurstMesh && !this.warming) {
      if (this.burstLife > 0) {
        this.burstLife = Math.max(0, this.burstLife - dt);
        const fade = Math.min(1, this.burstLife * 2.5);
        this.burstCrumbs.forEach((b, i) => {
          b.vel.y -= G * 0.45 * dt;
          b.pos.addScaledVector(b.vel, dt);
          this.dummy.position.copy(b.pos);
          this.dummy.rotation.set(this.burstLife * 5 + b.phase, this.burstLife * 3, b.phase);
          this.dummy.scale.setScalar(b.scale * fade);
          this.dummy.updateMatrix();
          this.crumbBurstMesh!.setMatrixAt(i, this.dummy.matrix);
        });
        this.crumbBurstMesh.instanceMatrix.needsUpdate = true;
        this.crumbBurstMesh.count = CRUMB_BURST;
      } else {
        this.crumbBurstMesh.count = 0;
      }
    }

    this.holder.position.set(cur.x, cur.y + sp.y, 0);
    this.holder.rotation.set(cur.rx + sp.rx, cur.ry + sp.ry + (rm ? 0 : this.userSpin), cur.rz + sp.rz);
    this.holder.scale.setScalar(cur.s);

    // sprinkles splash up out of the cup and fan out into the background on the way to the
    // second section, tied to the scroll so it plays smoothly both ways, then drift slowly
    if (this.bgSprinkles && !this.warming) {
      const go = clamp01((s - 0.12) / 0.8) * this.settle;
      if (go <= 0.001) {
        this.bgSprinkles.count = 0;
      } else {
        this.creamGroup.getWorldPosition(this.splashFrom);
        const tanH = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
        const shown = this.poses === TALL ? 60 : BG_SPRINKLES; // fewer on a narrow screen
        this.splash.forEach((d, i) => {
          if (i >= shown) return;
          const local = rm ? 1 : clamp01((go - d.delay * 0.4) / 0.6);
          const e = 1 - Math.pow(1 - local, 3);
          const depth = CAM_Z - d.z;
          const hy = depth * tanH;
          const hx = hy * this.camera.aspect;
          const drift = rm ? 0 : 1;
          const homeX = d.nx * hx + Math.sin(t * 0.21 + d.phase) * 0.12 * drift;
          const homeY = d.ny * hy + Math.cos(t * 0.17 + d.phase) * 0.1 * drift;
          this.dummy.position.set(
            this.splashFrom.x + (homeX - this.splashFrom.x) * e,
            this.splashFrom.y + (homeY - this.splashFrom.y) * e + Math.sin(Math.PI * e) * d.arc,
            this.splashFrom.z + (d.z - this.splashFrom.z) * e,
          );
          const tumble = rm ? 0 : (1 - e) * 2.2 + t * 0.12;
          this.splashTmp.set(d.rot.x + d.spin.x * tumble, d.rot.y + d.spin.y * tumble, d.rot.z + d.spin.z * tumble);
          this.dummy.rotation.copy(this.splashTmp);
          this.dummy.scale.setScalar(local <= 0 ? 0.0001 : d.scale * (0.35 + 0.65 * e));
          this.dummy.updateMatrix();
          this.bgSprinkles!.setMatrixAt(i, this.dummy.matrix);
        });
        this.bgSprinkles.instanceMatrix.needsUpdate = true;
        this.bgSprinkles.count = shown;
      }
    }

    // soft ground/float shadow once out of the ice
    if (this.shadowDisc && !this.warming) {
      const shFade = (1 - inIce) * this.settle;
      if (shFade > 0.02) {
        const cupScale = CUP_SCALE * cur.s;
        const breathe = 1 - Math.sin(t * 0.9) * 0.04 * float;
        this.shadowDisc.visible = true;
        this.shadowDisc.position.set(cur.x, cur.y + (BOTTOM - PIVOT) * cupScale - 0.22, 0);
        this.shadowDisc.scale.set(2.3 * cur.s * breathe, 1.5 * cur.s * breathe, 1);
        this.shadowDisc.material.opacity = 0.85 * shFade;
      } else {
        this.shadowDisc.visible = false;
      }
    }

    // halftone field: starts gently during hop, grows on impact, carries shockwaves & flavour tint
    const landed = this.phase === "landed";
    const targetGlow = landed ? 1 : this.phase === "fly" ? 0.24 : 0;
    cur.glow = rm ? (landed ? 1 : 0) : damp(cur.glow, targetGlow, landed ? 2.6 : 4, dt);
    cur.fx = damp(cur.fx, p.focus[0], 4, dt);
    cur.fy = damp(cur.fy, p.focus[1], 4, dt);
    cur.fr = damp(cur.fr, p.focusR, 4, dt);
    this.creamMix = rm ? targetCream : damp(this.creamMix, targetCream, 4, dt);
    if (this.ripple.amp > 0.002 && !rm) {
      this.ripple.r += dt * 1.35;
      this.ripple.amp *= Math.exp(-3.2 * dt);
    } else {
      this.ripple.amp = 0;
    }
    const u = this.bg.uniforms;
    u.uTime.value = rm ? 0 : t;
    u.uFocus.value.set(cur.fx + px * 0.01, cur.fy + py * 0.01);
    u.uFocusR.value = cur.fr;
    u.uGlow.value = cur.glow;
    u.uRippleOrigin.value.set(this.ripple.ox, this.ripple.oy);
    u.uRippleR.value = this.ripple.r;
    u.uRippleAmp.value = this.ripple.amp;
    u.uCreamMix.value = this.creamMix;
    // the footer colour blooms from wherever the cup is on screen
    const footerMix = smoother(clamp01((s - (SECTION_COUNT - 1.6)) / 0.6));
    u.uFooterMix.value = footerMix;
    u.uProgress.value = clamp01(s / (SECTION_COUNT - 1.4));
    this.footerTmp.setFromMatrixPosition(this.holder.matrixWorld).project(this.camera);
    u.uFooterOrigin.value.set(this.footerTmp.x * 0.5 + 0.5, this.footerTmp.y * 0.5 + 0.5);

    // ice: sinks away as the cup lifts out, returns as subtle floating flank cubes at Finale
    const halo = smoother(clamp01((s - 2.25) / 0.55));
    if (s < 1.05) {
      this.iceGroup.position.y = -smoother(clamp01(s * 1.1)) * HALF_H * 1.3;
      this.iceGroup.visible = true;
      if (this.iceCores) {
        const near = this.iceNear;
        near.forEach((m) => (m.count = 0));
        let cores = 0;
        const d = this.dummy;
        for (const c of this.ice) {
          if (!c.shown) continue;
          if (dt > 0) {
            c.vel.addScaledVector(c.off, -70 * dt).multiplyScalar(Math.exp(-7 * dt));
            c.off.addScaledVector(c.vel, dt);
            c.spinVel.addScaledVector(c.spin, -50 * dt).multiplyScalar(Math.exp(-6 * dt));
            c.spin.addScaledVector(c.spinVel, dt);
          }
          d.position.copy(c.home).add(c.off);
          d.position.x += px * 0.08 * (c.row <= 1 ? 1 : 0.5);
          d.rotation.set(c.homeRot.x + c.spin.x, c.homeRot.y + c.spin.y, c.homeRot.z + c.tilt + c.spin.z);
          d.scale.copy(c.scale);
          d.updateMatrix();
          const m = near[c.shape];
          m.setMatrixAt(m.count++, d.matrix);
          d.scale.multiply(c.core);
          d.updateMatrix();
          this.iceCores.setMatrixAt(cores++, d.matrix);
        }
        for (const m of [...near, this.iceCores]) m.instanceMatrix.needsUpdate = true;
        this.iceCores.count = cores;
      }
    } else if (halo > 0.01 && this.iceCores) {
      this.iceGroup.position.y = 0;
      this.iceGroup.visible = true;
      const near = this.iceNear;
      near.forEach((m) => (m.count = 0));
      const fit = this.halfW < HALF_H * 0.85 ? 0.62 : 1;
      const haloLayout: [number, number, number, number][] = [
        [-1.28, -0.92, 0.45, 0.54],
        [1.32, -0.84, 0.35, 0.52],
        [-1.50, -1.26, -0.35, 0.60],
        [1.46, -1.24, -0.25, 0.58],
        [-0.95, -1.36, 0.82, 0.48],
        [1.00, -1.32, 0.75, 0.50],
      ];
      const d = this.dummy;
      let cores = 0;
      for (let k = 0; k < haloLayout.length; k++) {
        const c = this.ice[k];
        const [ox, oy, oz, bs] = haloLayout[k];
        d.position.set(
          cur.x + ox * fit + px * 0.08 * (k % 2 ? 1 : -1),
          cur.y + sp.y + oy * fit + (rm ? 0 : Math.sin(t * 1.15 + k * 1.3) * 0.07),
          oz,
        );
        d.rotation.set(
          c.homeRot.x + (rm ? 0 : t * 0.18 * (k % 2 ? 1 : -1)),
          c.homeRot.y + (rm ? 0 : t * 0.24),
          c.homeRot.z,
        );
        d.scale.setScalar(bs * fit * halo);
        d.updateMatrix();
        const m = near[c.shape];
        m.setMatrixAt(m.count++, d.matrix);
        d.scale.multiply(c.core);
        d.updateMatrix();
        this.iceCores.setMatrixAt(cores++, d.matrix);
      }
      for (const m of [...near, this.iceCores]) m.instanceMatrix.needsUpdate = true;
      this.iceCores.count = cores;
    } else {
      this.iceGroup.visible = false;
    }

    // foreground & background atmospheric frost glints
    if (this.frostMesh && !this.warming) {
      const boost = 1 + this.servedHover * 0.45;
      const gFade = cur.glow;
      this.glints.forEach((g, i) => {
        if (!rm && dt > 0) {
          g.pos.y += (g.speed - vel * (g.front ? 1.1 : 0.45)) * dt;
          if (g.pos.y > 3.5) g.pos.y = -3.5;
          if (g.pos.y < -3.5) g.pos.y = 3.5;
        }
        const par = g.front ? 0.32 : 0.1;
        this.dummy.position.set(
          g.pos.x + px * par + (rm ? 0 : Math.sin(t * 0.7 + g.phase) * 0.08),
          g.pos.y + py * par * 0.6,
          g.pos.z,
        );
        this.dummy.rotation.set(t * 0.8 + g.phase, t * 0.6 + g.phase, 0);
        const tw = rm ? 1 : 0.65 + 0.35 * Math.sin(t * 2.1 + g.phase);
        this.dummy.scale.setScalar(g.size * boost * tw * gFade);
        this.dummy.updateMatrix();
        this.frostMesh!.setMatrixAt(i, this.dummy.matrix);
      });
      this.frostMesh.instanceMatrix.needsUpdate = true;
    }

    // chilled vapor puffs
    if (this.mistMesh && this.mistMesh.count > 0 && !this.warming) {
      let alive = 0;
      this.mists.forEach((m, i) => {
        if (m.life > 0) {
          m.life -= dt;
          m.pos.addScaledVector(m.vel, dt);
          m.vel.multiplyScalar(Math.exp(-2.8 * dt));
        }
        if (m.life > 0) {
          alive++;
          const frac = 1 - m.life / m.maxLife;
          const sc = m.size * Math.sin(frac * Math.PI);
          this.dummy.position.copy(m.pos);
          this.dummy.rotation.set(0, 0, m.rot + frac * 0.5);
          this.dummy.scale.setScalar(sc);
        } else {
          this.dummy.scale.setScalar(0);
        }
        this.dummy.updateMatrix();
        this.mistMesh!.setMatrixAt(i, this.dummy.matrix);
      });
      this.mistMesh.instanceMatrix.needsUpdate = true;
      if (!alive) this.mistMesh.count = 0;
    }

    // shards flying off the impact
    if (this.shardMesh.count) {
      let alive = 0;
      this.shards.forEach((f, i) => {
        f.life -= dt;
        f.vel.y -= G * 0.6 * dt;
        f.pos.addScaledVector(f.vel, dt);
        if (f.life > 0) alive++;
        this.dummy.position.copy(f.pos);
        this.dummy.rotation.set(f.life * 6, f.life * 4, 0);
        this.dummy.scale.setScalar(Math.max(0, f.life) * f.size);
        this.dummy.updateMatrix();
        this.shardMesh.setMatrixAt(i, this.dummy.matrix);
      });
      this.shardMesh.instanceMatrix.needsUpdate = true;
      if (!alive) this.shardMesh.count = 0;
    }

    // a small jolt on landing
    const jolt = this.impactAt >= 0 && !rm ? Math.exp(-12 * (t - this.impactAt)) * (this.impactSpeed / 10) : 0;
    this.camera.position.set(px * 0.25 + Math.sin(t * 60) * 0.025 * jolt, py * 0.15 - jolt * 0.05, CAM_Z);
    this.camera.lookAt(0, 0, 0);

    this.renderer.setRenderTarget(this.target);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(null);
    this.matte.uniforms.uTime.value = t;
    this.renderer.render(this.matteScene, this.matteCam);
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.ro.disconnect();
    for (const tex of this.textures) tex.dispose();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      if (m.material) {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) mat.dispose();
      }
    });
    this.bg.dispose();
    this.matte.dispose();
    this.scene.environment?.dispose();
    this.target.dispose();
    this.renderer.dispose();
  }
}
