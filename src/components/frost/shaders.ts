// Fullscreen halftone background, drawn behind the 3D scene.
// A slow, folding field of cyan (domain-warped noise) printed as dots on a
// rotated grid: small pale dots where it is thin, deep blue where it is dense,
// with a little pink caught in the folds. Densest around the focus point.

export const bgVert = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const bgFrag = /* glsl */ `
varying vec2 vUv;
uniform vec2 uRes;      // drawing buffer, device px
uniform float uCell;    // dot pitch, device px
uniform float uTime;
uniform vec2 uFocus;    // 0..1 of the screen
uniform float uFocusR;  // in screen heights
uniform float uGlow;    // 0..1, how much of the field is showing
uniform vec2 uRippleOrigin; // 0..1 of the screen
uniform float uRippleR;     // expanding wave radius in screen heights
uniform float uRippleAmp;   // 0..1 wave amplitude
uniform float uCreamMix;    // 0..1 blend toward cream frost balance
uniform float uFooterMix;   // 0..1 the liquid colour burst taking over toward the footer
uniform vec2 uFooterOrigin; // 0..1 of the screen, where the burst blooms from (the cup)
uniform sampler2D tShadow;   // the cup's outline, white on black
uniform vec2 uShadowOffset;  // where the shadow falls, in screen fractions
uniform vec3 uBg;
uniform vec3 uLight;
uniform vec3 uCyan;
uniform vec3 uDeep;
uniform vec3 uPink;

float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p = p * 2.02 + 17.3;
    a *= 0.5;
  }
  return v;
}

// flowing cream-and-syrup marble for the footer: noise warped by noise
vec3 liquidMarble(vec2 p, float t) {
  vec2 q = vec2(fbm(p * 1.45 + vec2(t * 0.12, -t * 0.08)), fbm(p * 1.45 + vec2(5.2 - t * 0.07, 1.3 + t * 0.10)));
  vec2 r = vec2(fbm(p * 1.9 + 2.4 * q + vec2(1.7, 9.2) + t * 0.09), fbm(p * 1.9 + 2.4 * q + vec2(8.3, 2.8) - t * 0.06));
  float f = fbm(p * 1.65 + 2.1 * r);
  float ribbon = smoothstep(0.42, 0.72, sin((p.x * 1.8 + r.y * 4.5 + q.x * 2.8) * 1.6) * 0.5 + 0.5);
  vec3 col = mix(uDeep, uCyan, smoothstep(0.18, 0.74, smoothstep(0.24, 0.78, f)));
  vec3 pinkRich = mix(uPink, mix(uPink, uLight, 0.48), uCreamMix * 0.65);
  col = mix(col, pinkRich, ribbon * mix(0.82, 0.34, uCreamMix));
  col = mix(col, uLight, smoothstep(0.32, 0.82, r.x) * mix(0.45, 0.72, uCreamMix));
  col = mix(col, uBg, smoothstep(0.68, 0.94, f * 0.6 + r.y * 0.45) * 0.5);
  return col;
}

// the same flow in light colours: white, pools of ice blue and ribbons of pink
vec3 lightMarble(vec2 p, float t) {
  vec2 q = vec2(fbm(p * 1.45 + vec2(t * 0.12, -t * 0.08)), fbm(p * 1.45 + vec2(5.2 - t * 0.07, 1.3 + t * 0.10)));
  vec2 r = vec2(fbm(p * 1.9 + 2.4 * q + vec2(1.7, 9.2) + t * 0.09), fbm(p * 1.9 + 2.4 * q + vec2(8.3, 2.8) - t * 0.06));
  float f = fbm(p * 1.65 + 2.1 * r);
  float ribbon = smoothstep(0.42, 0.72, sin((p.x * 1.8 + r.y * 4.5 + q.x * 2.8) * 1.6) * 0.5 + 0.5);
  vec3 col = uBg;
  col = mix(col, mix(uBg, uCyan, 0.34), smoothstep(0.36, 0.72, f) * 0.9); // clear ice-blue pools
  col = mix(col, mix(uBg, uPink, 0.32), ribbon * 0.9);
  col = mix(col, uBg, smoothstep(0.36, 0.72, r.x) * 0.85); // white swirls between them
  return col;
}

void main() {
  float aspect = uRes.x / uRes.y;
  vec2 sp = vec2(vUv.x * aspect, vUv.y);
  vec3 marble = liquidMarble(sp * 1.2, uTime); // for the footer bloom

  // the blue halftone grid: used to print the cup's shadow in dots
  vec2 px = vUv * uRes;
  const float ang = 0.3;
  mat2 rot = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
  mat2 inv = mat2(cos(ang), sin(ang), -sin(ang), cos(ang));
  vec2 q = rot * px / uCell;
  vec2 cell = floor(q) + 0.5;
  vec2 local = q - cell;
  vec2 c = (inv * (cell * uCell)) / uRes.y; // cell centre, in screen heights

  vec2 ripOrigin = vec2(uRippleOrigin.x * aspect, uRippleOrigin.y);
  float ring = exp(-pow((length(c - ripOrigin) - uRippleR) / 0.11, 2.0)) * uRippleAmp;

  // the cup's shadow, printed in the same dots: its outline, offset and softened
  vec2 cuv = c * vec2(1.0 / aspect, 1.0) - uShadowOffset;
  float sh = 0.0;
  for (int i = -2; i <= 2; i++) {
    for (int j = -2; j <= 2; j++) {
      sh += texture2D(tShadow, cuv + vec2(float(i) * 0.006 / aspect, float(j) * 0.006)).r;
    }
  }
  sh = smoothstep(0.05, 0.8, sh / 25.0);

  // only the shadow (and the landing ring) is printed; no field gathers round the cup
  float f = clamp(max(ring * 0.42, sh * 0.78) * uGlow, 0.0, 1.0);

  float r = 0.64 * sqrt(f);
  float aa = 1.2 / uCell;
  float dotMask = (1.0 - smoothstep(r - aa, r + aa, length(local))) * step(0.025, f);

  vec3 ramp = mix(uLight, uCyan, smoothstep(0.05, 0.5, f));
  ramp = mix(ramp, uDeep, smoothstep(0.62, 1.0, f));

  // a soft ice-blue page under the dots rather than plain white
  vec3 page = mix(uBg, uLight, 0.45);
  vec3 col = mix(page, ramp, dotMask);

  // toward the footer the colour blooms out from the cup and takes the whole screen:
  // a soft, wobbly front that grows smoothly with the scroll (no spill, no table)
  if (uFooterMix > 0.001) {
    vec2 o = vec2(uFooterOrigin.x * aspect, uFooterOrigin.y);
    float edge = (fbm(sp * 2.6 + vec2(uTime * 0.06, -uTime * 0.04)) - 0.5) * 0.35;
    float reach = pow(uFooterMix, 0.85) * length(vec2(aspect, 1.0)) * 1.25;
    float inside = 1.0 - smoothstep(reach - 0.22, reach + 0.02, length(sp - o) + edge);
    float mask = max(inside * smoothstep(0.0, 0.12, uFooterMix), smoothstep(0.82, 1.0, uFooterMix));
    // calmer, deeper under the headline and the footer links so white text reads
    float calm = exp(-pow(length((vUv - vec2(0.5, 0.78)) * vec2(1.0, 2.2)), 2.0) * 3.0) * 0.4 + smoothstep(0.2, 0.0, vUv.y) * 0.45;
    marble = mix(marble, uDeep, calm);
    col = mix(col, marble, mask);
  }
  gl_FragColor = vec4(pow(col, vec3(2.2)), 1.0); // linear, like the rest of the scene
}
`;

// The last pass, on screen: tone mapping and edge smoothing. No matte finish:
// colours and whites come through clean.
export const matteFrag = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tScene;
uniform vec2 uRes;
uniform float uTime;
uniform vec3 uPaper;

// the same curve as three.js NeutralToneMapping
vec3 neutral(vec3 color) {
  const float start = 0.80;
  const float desat = 0.15;
  float x = min(color.r, min(color.g, color.b));
  float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  color -= offset;
  float peak = max(color.r, max(color.g, color.b));
  if (peak < start) return color;
  float d = 1.0 - start;
  float newPeak = 1.0 - d * d / (peak + d - start);
  color *= newPeak / peak;
  float g = 1.0 - 1.0 / (desat * (peak - newPeak) + 1.0);
  return mix(color, vec3(newPeak), g);
}

vec3 toScreen(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// edge smoothing (FXAA): blend along an edge where the brightness jumps
float luma(vec3 c) { return dot(sqrt(c), vec3(0.299, 0.587, 0.114)); }
vec3 smoothEdges(vec2 uv) {
  vec2 px = 1.0 / uRes;
  vec3 m = texture2D(tScene, uv).rgb;
  float nw = luma(texture2D(tScene, uv + vec2(-1.0, -1.0) * px).rgb);
  float ne = luma(texture2D(tScene, uv + vec2(1.0, -1.0) * px).rgb);
  float sw = luma(texture2D(tScene, uv + vec2(-1.0, 1.0) * px).rgb);
  float se = luma(texture2D(tScene, uv + vec2(1.0, 1.0) * px).rgb);
  float lm = luma(m);
  float lo = min(lm, min(min(nw, ne), min(sw, se)));
  float hi = max(lm, max(max(nw, ne), max(sw, se)));
  if (hi - lo < max(0.04, hi * 0.12)) return m;
  vec2 dir = vec2(-((nw + ne) - (sw + se)), (nw + sw) - (ne + se));
  float reduce = max((nw + ne + sw + se) * 0.03125, 1.0 / 128.0);
  dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + reduce), -8.0, 8.0) * px;
  vec3 a = 0.5 * (texture2D(tScene, uv - dir / 6.0).rgb + texture2D(tScene, uv + dir / 6.0).rgb);
  vec3 b = a * 0.5 + 0.25 * (texture2D(tScene, uv - dir * 0.5).rgb + texture2D(tScene, uv + dir * 0.5).rgb);
  float lb = luma(b);
  return (lb < lo || lb > hi) ? a : b;
}

void main() {
  vec3 c = toScreen(clamp(neutral(smoothEdges(vUv)), 0.0, 1.0));
  c = clamp(c / 0.94, 0.0, 1.0); // the curve's white back to page white
  gl_FragColor = vec4(c, 1.0);
}
`;
