import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

/**
 * A small photo studio for reflections: a dim warm room with softboxes and
 * strip lights, so metal gets long, clean highlight bands like a product shot.
 */
export function studioScene(bounce: [number, number, number] = [0.55, 0.75, 1]) {
  const s = new THREE.Scene();
  const room = new THREE.Mesh(
    new THREE.BoxGeometry(30, 20, 30),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.08, 0.1, 0.14), side: THREE.BackSide }),
  );
  s.add(room);

  const panel = (w: number, h: number, power: number, pos: [number, number, number], tint = [1, 1, 1]) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(tint[0] * power, tint[1] * power, tint[2] * power), side: THREE.DoubleSide }),
    );
    m.position.set(...pos);
    m.lookAt(0, 0, 0);
    s.add(m);
  };
  panel(7, 5, 8.5, [-8, 4, 7]); // key softbox, front left
  panel(14, 1.6, 5, [0, 9, 1]); // top strip
  panel(1.4, 10, 10.5, [9, 0.5, -3]); // rim strip, right
  panel(1.2, 9, 5.5, [-9, 0, -5]); // rim strip, left
  panel(1.1, 9, 6, [8, 3, -5], [0.75, 0.94, 1]); // cool edge strip
  panel(8, 3, 1.2, [0, -2, 11]); // soft front fill
  panel(20, 20, 0.9, [0, -9, 0], bounce); // cool bounce from below (the ice and the blue page)
  return s;
}

/** Value noise in a canvas, for frost and surface wobble. */
function noiseCanvas(size: number, cells: number, seed: number, shape = (v: number) => v) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  const img = g.createImageData(size, size);
  const rnd = (x: number, y: number) => {
    const v = Math.sin((x % cells) * 127.1 + (y % cells) * 311.7 + seed * 74.7) * 43758.5453;
    return v - Math.floor(v);
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 0;
      let amp = 0.55;
      let f = cells / size;
      for (let o = 0; o < 4; o++) {
        const fx = x * f;
        const fy = y * f;
        const ix = Math.floor(fx);
        const iy = Math.floor(fy);
        const ux = fx - ix;
        const uy = fy - iy;
        const sx = ux * ux * (3 - 2 * ux);
        const sy = uy * uy * (3 - 2 * uy);
        const a = rnd(ix, iy);
        const b = rnd(ix + 1, iy);
        const cc = rnd(ix, iy + 1);
        const d = rnd(ix + 1, iy + 1);
        v += amp * (a + (b - a) * sx + (cc - a) * sy + (a - b - cc + d) * sx * sy);
        amp *= 0.5;
        f *= 2;
      }
      const i = (y * size + x) * 4;
      const n = Math.max(0, Math.min(255, shape(v) * 255));
      img.data[i] = img.data[i + 1] = img.data[i + 2] = n;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** Ice surface: frosty patches (rougher) and a slight melt wobble (bump). */
export function iceMaps() {
  const bump = new THREE.CanvasTexture(noiseCanvas(128, 6, 3));
  // squeeze the noise into mostly-clear ice with frosty patches (shaped before it is
  // written: reading a canvas back would wait for the GPU and freeze the loader)
  const rough = noiseCanvas(128, 4, 9, (v) => 0.08 + Math.max(0, Math.min(1, v) - 0.5) * 1.1);
  const roughness = new THREE.CanvasTexture(rough);
  for (const t of [bump, roughness]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
  }
  return { bump, roughness };
}

/** A cube that has melted a little: rounded, with soft uneven faces. */
export function iceGeometry(seed: number) {
  const geo = new RoundedBoxGeometry(1, 1, 1, 4, 0.2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const w =
      Math.sin(v.x * 3.1 + seed) * Math.cos(v.y * 2.7 + seed * 1.3) * 0.035 +
      Math.sin(v.z * 3.7 + seed * 2.1) * 0.03;
    v.multiplyScalar(1 + w);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Condensation on a cold cup: a bump map of beads and a matching roughness map
 * (wet beads are glossier than the printed metal around them).
 */
export function condensationMaps(width: number, height: number) {
  const bump = document.createElement("canvas");
  const rough = document.createElement("canvas");
  bump.width = rough.width = width;
  bump.height = rough.height = height;
  const b = bump.getContext("2d")!;
  const r = rough.getContext("2d")!;
  b.fillStyle = "#000";
  b.fillRect(0, 0, width, height);
  r.fillStyle = "rgb(0, 92, 0)"; // roughness lives in the green channel
  r.fillRect(0, 0, width, height);

  let s = 7;
  const rand = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  // one soft bead drawn once, then stamped: thousands of gradients would stall the page
  const sprite = document.createElement("canvas");
  sprite.width = sprite.height = 64;
  const sg = sprite.getContext("2d")!;
  const gr = sg.createRadialGradient(32, 26, 0, 32, 32, 32);
  gr.addColorStop(0, "rgba(255,255,255,1)");
  gr.addColorStop(0.7, "rgba(255,255,255,0.55)");
  gr.addColorStop(1, "rgba(255,255,255,0)");
  sg.fillStyle = gr;
  sg.fillRect(0, 0, 64, 64);
  r.fillStyle = "rgb(0, 18, 0)";
  const bead = (x: number, y: number, rad: number, stretch = 1) => {
    b.drawImage(sprite, x - rad, y - rad * stretch, rad * 2, rad * 2 * stretch);
    r.fillRect(x - rad * 0.6, y - rad * stretch * 0.6, rad * 1.2, rad * stretch * 1.2);
  };
  // fine mist, then beads, then a few drips running down
  for (let i = 0; i < 5200; i++) bead(rand() * width, rand() * height, 0.8 + rand() * 1.6);
  for (let i = 0; i < 900; i++) bead(rand() * width, rand() * height, 2 + rand() * 4.5, 0.9 + rand() * 0.3);
  for (let i = 0; i < 26; i++) {
    const x = rand() * width;
    const y0 = rand() * height * 0.6;
    const len = 40 + rand() * 160;
    for (let k = 0; k < len; k += 3) bead(x + Math.sin(k * 0.05) * 1.5, y0 + k, 2.2 + (k / len) * 1.5);
    bead(x, y0 + len, 6, 1.25);
  }
  const bumpTex = new THREE.CanvasTexture(bump);
  const roughTex = new THREE.CanvasTexture(rough);
  bumpTex.anisotropy = roughTex.anisotropy = 8;
  return { bump: bumpTex, roughness: roughTex };
}

/** Soft chilled vapor puff for landing and chill bursts. */
export function mistTexture() {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 128;
  const g = cv.getContext("2d")!;
  const gr = g.createRadialGradient(64, 64, 2, 64, 64, 64);
  gr.addColorStop(0, "rgba(238, 246, 255, 0.68)");
  gr.addColorStop(0.45, "rgba(238, 246, 255, 0.28)");
  gr.addColorStop(1, "rgba(238, 246, 255, 0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Soft deep-blue float shadow to ground the cup once the ice drops away. */
export function shadowTexture() {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 128;
  const g = cv.getContext("2d")!;
  const gr = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  gr.addColorStop(0, "rgba(11, 61, 145, 0.34)");
  gr.addColorStop(0.5, "rgba(11, 61, 145, 0.13)");
  gr.addColorStop(1, "rgba(11, 61, 145, 0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
