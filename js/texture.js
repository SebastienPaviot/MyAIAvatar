// Fabrication de la texture du visage : chaque prise de vue est « dépliée » dans
// l'espace UV du maillage canonique, puis les vues sont fusionnées selon
// l'orientation de chaque zone par rapport à la caméra. Tout se fait sur le GPU local.
import * as THREE from 'three';
import { landmarksToP } from './facegeo.js';

const VERT_ACC = /* glsl */`
  attribute vec2 srcUv;
  attribute float w;
  varying vec2 vSrc;
  varying float vW;
  void main() {
    vSrc = srcUv;
    vW = w;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;
const FRAG_ACC = /* glsl */`
  uniform sampler2D src;
  varying vec2 vSrc;
  varying float vW;
  void main() {
    vec3 c = texture2D(src, vSrc).rgb;
    gl_FragColor = vec4(c * vW, vW);
  }`;
const VERT_RES = /* glsl */`
  attribute float edge;
  varying float vEdge;
  void main() {
    vEdge = edge;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;
const FRAG_RES = /* glsl */`
  uniform sampler2D accum;
  uniform vec3 skin;
  uniform float size;
  varying float vEdge;
  void main() {
    vec4 a = texture2D(accum, gl_FragCoord.xy / size);
    vec3 c = a.a > 1e-3 ? a.rgb / a.a : skin;
    float cover = smoothstep(0.0, 0.25, a.a);
    c = mix(skin, c, cover * vEdge);
    gl_FragColor = vec4(c, 1.0);
  }`;
const VERT_QUAD = `void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const FRAG_QUAD = `uniform vec3 skin; void main(){ gl_FragColor = vec4(skin, 1.0); }`;

function smoothstep(a, b, x) {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}

// Normales par sommet dans le repère caméra : poids de chaque vue.
function viewWeights(topo, P) {
  const n = new Float32Array(topo.N * 3);
  const t = topo.tris;
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 3, b = t[i + 1] * 3, c = t[i + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) { n[k] += nx; n[k + 1] += ny; n[k + 2] += nz; }
  }
  const w = new Float32Array(topo.N);
  for (let i = 0; i < topo.N; i++) {
    const len = Math.hypot(n[i * 3], n[i * 3 + 1], n[i * 3 + 2]) || 1;
    const nz = n[i * 3 + 2] / len;
    w[i] = smoothstep(0.2, 0.9, nz) ** 2;
  }
  return w;
}

/**
 * @param renderer THREE.WebGLRenderer
 * @param topo topologie (parseTopology)
 * @param views [{ canvas, lms, boost }] — lms : points MediaPipe normalisés
 * @param skin [r,g,b] 0..1 (sRGB) — couleur de peau pour les zones non vues et le bord
 * @returns HTMLCanvasElement (texture du visage)
 */
export function bakeFaceAtlas(renderer, topo, views, skin, size = 1024) {
  const N = topo.N;
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    pos[i * 3] = topo.uv[i * 2] * 2 - 1;
    pos[i * 3 + 1] = topo.uv[i * 2 + 1] * 2 - 1;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('edge', new THREE.BufferAttribute(topo.edge, 1));
  const srcUv = new THREE.BufferAttribute(new Float32Array(N * 2), 2);
  const wAttr = new THREE.BufferAttribute(new Float32Array(N), 1);
  geo.setAttribute('srcUv', srcUv);
  geo.setAttribute('w', wAttr);
  geo.setIndex(new THREE.BufferAttribute(topo.tris, 1));

  const cam = new THREE.Camera();
  const accum = new THREE.WebGLRenderTarget(size, size, {
    type: THREE.HalfFloatType, depthBuffer: false,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
  });
  const out = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false });

  const accMat = new THREE.ShaderMaterial({
    vertexShader: VERT_ACC, fragmentShader: FRAG_ACC,
    uniforms: { src: { value: null } },
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
    depthTest: false, depthWrite: false, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, accMat);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);

  const prevTarget = renderer.getRenderTarget();
  const prevAuto = renderer.autoClear;
  const prevClear = renderer.getClearColor(new THREE.Color());
  const prevAlpha = renderer.getClearAlpha();
  renderer.autoClear = false;

  renderer.setRenderTarget(accum);
  renderer.setClearColor(0x000000, 0);
  renderer.clear(true, false, false);

  const P = new Float32Array(N * 3);
  for (const v of views) {
    const W = v.canvas.width, H = v.canvas.height;
    landmarksToP(v.lms, W, H, P);
    const w = viewWeights(topo, P);
    for (let i = 0; i < N; i++) {
      srcUv.array[i * 2] = v.lms[i].x;
      srcUv.array[i * 2 + 1] = 1 - v.lms[i].y;
      wAttr.array[i] = w[i] * (v.boost ?? 1);
    }
    srcUv.needsUpdate = true;
    wAttr.needsUpdate = true;
    const tex = new THREE.CanvasTexture(v.canvas);
    tex.colorSpace = THREE.NoColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    accMat.uniforms.src.value = tex;
    renderer.render(scene, cam);
    tex.dispose();
  }

  // Résolution : moyenne pondérée + fondu vers la peau sur le pourtour.
  const skinV = new THREE.Vector3(...skin);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    vertexShader: VERT_QUAD, fragmentShader: FRAG_QUAD,
    uniforms: { skin: { value: skinV } }, depthTest: false, depthWrite: false,
  }));
  quad.frustumCulled = false;
  const resMat = new THREE.ShaderMaterial({
    vertexShader: VERT_RES, fragmentShader: FRAG_RES,
    uniforms: { accum: { value: accum.texture }, skin: { value: skinV }, size: { value: size } },
    depthTest: false, depthWrite: false, side: THREE.DoubleSide,
  });
  mesh.material = resMat;
  scene.remove(mesh);
  const scene2 = new THREE.Scene();
  scene2.add(quad, mesh);
  renderer.setRenderTarget(out);
  renderer.render(scene2, cam);

  const buf = new Uint8Array(size * size * 4);
  renderer.readRenderTargetPixels(out, 0, 0, size, size, buf);

  renderer.setRenderTarget(prevTarget);
  renderer.autoClear = prevAuto;
  renderer.setClearColor(prevClear, prevAlpha);
  accum.dispose(); out.dispose(); geo.dispose();
  accMat.dispose(); resMat.dispose(); quad.geometry.dispose(); quad.material.dispose();

  // Les lignes lues vont de bas en haut : on les retourne pour le canvas.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const row = size * 4;
  for (let y = 0; y < size; y++) img.data.set(buf.subarray((size - 1 - y) * row, (size - y) * row), y * row);
  ctx.putImageData(img, 0, 0);
  return canvas;
}

// Couleur médiane d'une petite zone d'une image (valeurs 0..255).
export function sampleColor(canvas, x, y, r = 6) {
  const W = canvas.width, H = canvas.height;
  const x0 = Math.round(Math.min(Math.max(x - r, 0), W - 1));
  const y0 = Math.round(Math.min(Math.max(y - r, 0), H - 1));
  const w = Math.max(1, Math.min(2 * r, W - x0)), h = Math.max(1, Math.min(2 * r, H - y0));
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(x0, y0, w, h).data;
  const ch = [[], [], []];
  for (let i = 0; i < d.length; i += 4) { ch[0].push(d[i]); ch[1].push(d[i + 1]); ch[2].push(d[i + 2]); }
  return ch.map(a => { a.sort((p, q) => p - q); return a[a.length >> 1]; });
}

export function medianColor(colors) {
  return [0, 1, 2].map(k => {
    const a = colors.map(c => c[k]).sort((p, q) => p - q);
    return a[a.length >> 1];
  });
}

export const rgbToHex = c => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
