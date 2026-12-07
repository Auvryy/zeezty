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

void main() {
  vec2 px = vUv * uRes;
  const float ang = 0.3;
  mat2 rot = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
  mat2 inv = mat2(cos(ang), sin(ang), -sin(ang), cos(ang));
  vec2 q = rot * px / uCell;
  vec2 cell = floor(q) + 0.5;
  vec2 local = q - cell;
  vec2 c = (inv * (cell * uCell)) / uRes.y; // cell centre, in screen heights

  // folding bands: noise warped by noise, drifting slowly
  float t = uTime * 0.035;
  vec2 w = vec2(fbm(c * 1.1 + vec2(t, 0.0)), fbm(c * 1.1 + vec2(4.1, -t)));
  float band = fbm(c * 1.3 + w * 1.8 + vec2(-t * 0.6, t * 0.4));
  float field = smoothstep(0.36, 0.78, band);

  vec2 focus = vec2(uFocus.x * uRes.x / uRes.y, uFocus.y);
  float d = length(c - focus) / max(uFocusR, 0.0001);
  float near = exp(-d * d * 1.4);

  vec2 ripOrigin = vec2(uRippleOrigin.x * uRes.x / uRes.y, uRippleOrigin.y);
  float rd = length(c - ripOrigin);
  float ring = exp(-pow((rd - uRippleR) / 0.11, 2.0)) * uRippleAmp;

  float f = clamp((field * (0.12 + 0.95 * near) + ring * 0.42) * uGlow, 0.0, 1.0);

  float r = 0.64 * sqrt(f);
  float aa = 1.2 / uCell;
  float dotMask = (1.0 - smoothstep(r - aa, r + aa, length(local))) * step(0.025, f);

  vec3 ramp = mix(uLight, uCyan, smoothstep(0.05, 0.5, f));
  ramp = mix(ramp, uDeep, smoothstep(0.62, 1.0, f));
  // pink caught where the folds turn, softened when cream frost is active
  float fold = smoothstep(0.62, 0.7, w.x) * smoothstep(0.3, 0.7, f);
  ramp = mix(ramp, uPink, fold * mix(0.55, 0.18, uCreamMix));
  ramp = mix(ramp, uPink, clamp(ring * 0.65, 0.0, 1.0));

  vec3 col = mix(uBg, ramp, dotMask);
  gl_FragColor = vec4(pow(col, vec3(2.2)), 1.0); // linear, like the rest of the scene
}
`;

// The last pass, on screen: tone mapping, then a matte finish. A little less
// contrast and colour, nothing quite black or white, a touch of the paper colour
// in everything, and a fine grain that moves at film speed.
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

  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, 0.92);  // subtle saturation pull
  c = mix(c, uPaper, 0.045);  // light paper wash
  c = c * 0.965 + 0.018;      // lifted darks, soft whites without flattening highlights

  vec2 q = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  c *= 1.0 - 0.06 * smoothstep(0.45, 1.1, length(q)); // soft falloff at the corners

  float grain = hash(floor(gl_FragCoord.xy) + floor(uTime * 24.0) * 37.0) - 0.5;
  c += grain * 0.026;
  gl_FragColor = vec4(c, 1.0);
}
`;
