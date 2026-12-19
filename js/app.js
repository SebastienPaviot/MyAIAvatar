import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import {
  parseTopology, landmarksToP, alignToCanonical, toLocalShape, headAngles, mirrorShape,
} from './facegeo.js';
import { bakeFaceAtlas, sampleColor, medianColor, rgbToHex } from './texture.js';
import { Avatar, DEFAULT_SETTINGS } from './avatar.js';
import { getFaceLandmarker, getPoseLandmarker, getHairSegmenter, getHandLandmarker, startCamera, stopCamera, nextTimestamp, FACE_OVAL, NON_SKIN } from './vision.js';
import { saveAvatar, loadAvatar } from './store.js';
import { Talker, LANGS } from './speech.js';

const $ = id => document.getElementById(id);
const screens = ['home', 'capture', 'viewer'];
let topo, avatar, renderer, scene, camera, controls;
let atlasCanvas = null;
let current = null; // { neutral, settings }

// ------------------------------------------------------------------ utilitaires UI
function show(name) {
  for (const s of screens) $(s).hidden = s !== name;
  if (name === 'viewer') requestAnimationFrame(resize);
}
function busy(msg) {
  $('busy').hidden = !msg;
  if (msg) $('busy-msg').textContent = msg;
}
let toastTimer;
function toast(msg, error = false, ms = 5000) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast' + (error ? ' error' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));

// ------------------------------------------------------------------ scène 3D
function initScene() {
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  $('stage').prepend(renderer.domElement);

  scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;

  const key = new THREE.DirectionalLight(0xfff4e8, 2.0);
  key.position.set(90, 260, 180);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -120, right: 120, top: 220, bottom: -20, near: 10, far: 700 });
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.6;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xbcd0ff, 1.0);
  rim.position.set(-150, 200, -200);
  scene.add(rim);
  scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x2a2420, 0.5));

  const ground = new THREE.Mesh(new THREE.CircleGeometry(160, 64), new THREE.ShadowMaterial({ opacity: 0.28 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const disc = new THREE.Mesh(new THREE.RingGeometry(0, 60, 64), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.18 }));
  disc.rotation.x = -Math.PI / 2;
  disc.position.y = 0.05;
  scene.add(disc);

  camera = new THREE.PerspectiveCamera(30, 1, 1, 3000);
  camera.position.set(0, 120, 360);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 100, 0);
  controls.enableDamping = true;
  controls.minDistance = 25;
  controls.maxDistance = 900;
  controls.maxPolarAngle = Math.PI * 0.95;

  avatar = new Avatar(topo);
  scene.add(avatar.root);

  new ResizeObserver(resize).observe($('stage'));
}

function resize() {
  const el = $('stage');
  const w = el.clientWidth, h = el.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}

let camTween = null;
function frameView(kind) {
  document.querySelectorAll('.view-btns button').forEach(b => b.classList.toggle('on', b.dataset.view === kind));
  const target = new THREE.Vector3(), dist = kind === 'face' ? 70 * avatar.settings.headScale : 400;
  if (kind === 'face') {
    avatar.bones.head.getWorldPosition(target);
    target.y += 8 * avatar.settings.headScale;
  } else {
    target.set(0, 88, 0);
  }
  const dir = new THREE.Vector3(0.25, 0.08, 1).normalize();
  camTween = { t: 0, fromT: controls.target.clone(), toT: target, fromP: camera.position.clone(), toP: target.clone().addScaledVector(dir, dist) };
}

// ------------------------------------------------------------------ capture webcam
const STEPS = [
  { id: 'front', check: a => Math.abs(a.yaw) < 7 && Math.abs(a.pitch) < 15 },
  { id: 'side1', check: a => Math.abs(a.yaw) > 20 && Math.abs(a.yaw) < 48 && Math.abs(a.pitch) < 18 },
  { id: 'side2', check: (a, st) => Math.abs(a.yaw) > 20 && Math.abs(a.yaw) < 48 && Math.abs(a.pitch) < 18 && Math.sign(a.yaw) !== st.side1Sign },
];
let cap = null;

function setStepUI() {
  document.querySelectorAll('#steps li').forEach((li, i) => {
    li.classList.toggle('active', i === cap.step);
    li.classList.toggle('done', cap.views.some(v => v.step === li.dataset.step));
    li.classList.toggle('skipped', cap.skipped.includes(li.dataset.step));
  });
  $('btn-skip').disabled = cap.step === 0;
  $('hold-bar').style.width = '0%';
}

async function startScan() {
  busy('Loading face detection…');
  try {
    const face = await getFaceLandmarker('VIDEO');
    show('capture');
    await startCamera($('video'), { avoidWide: true });
    cap = { face, step: 0, views: [], skipped: [], hold: 0, acc: null, accN: 0, side1Sign: 0, last: performance.now(), running: true, lastRes: null };
    setStepUI();
    busy(null);
    requestAnimationFrame(captureLoop);
  } catch (e) {
    busy(null);
    stopCamera($('video'));
    show('home');
    toast(cameraError(e), true, 9000);
  }
}

const LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const SERVER_DOWN = LOCAL
  ? 'The local server is stopped: run lancer.bat again, then reload the page.'
  : 'The site cannot be reached: check your internet connection, then reload the page.';
// Les modèles de suivi sont servis par serveur.py : sans lui, la webcam ne peut pas démarrer.
function serverDown() {
  return fetch('index.html', { method: 'HEAD', cache: 'no-store' }).then(r => !r.ok, () => true);
}

function cameraError(e) {
  if (e?.name === 'NotAllowedError') return 'Camera access denied. Allow it in the address bar, then try again.';
  if (e?.name === 'NotFoundError') return 'No webcam found. You can import photos instead.';
  if (e?.name === 'NotReadableError') return 'The webcam is already used by another application.';
  return 'Error: ' + (e?.message || e);
}

function snapshot(video) {
  const c = document.createElement('canvas');
  c.width = video.videoWidth; c.height = video.videoHeight;
  c.getContext('2d').drawImage(video, 0, 0);
  return c;
}

function drawOverlay(lms, good) {
  const cv = $('overlay'), v = $('video');
  const W = v.videoWidth, H = v.videoHeight;
  if (cv.width !== W) { cv.width = W; cv.height = H; }
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  if (!lms) return;
  ctx.lineWidth = Math.max(2, W / 400);
  ctx.strokeStyle = good ? '#3ccf8e' : '#ffffffaa';
  ctx.beginPath();
  for (const { start, end } of FACE_OVAL) {
    ctx.moveTo(lms[start].x * W, lms[start].y * H);
    ctx.lineTo(lms[end].x * W, lms[end].y * H);
  }
  ctx.stroke();
  ctx.fillStyle = good ? '#3ccf8ecc' : '#ffffff66';
  for (let i = 0; i < 468; i += 3) ctx.fillRect(lms[i].x * W - 1, lms[i].y * H - 1, 2, 2);
}

function captureLoop() {
  if (!cap?.running) return;
  const v = $('video');
  const now = performance.now(), dt = (now - cap.last) / 1000;
  cap.last = now;
  if (v.readyState >= 2) {
    const res = cap.face.detectForVideo(v, nextTimestamp());
    const lms = res.faceLandmarks?.[0];
    let msg = '', good = false;
    if (!lms) {
      msg = 'No face detected';
    } else {
      const W = v.videoWidth, H = v.videoHeight;
      const P = landmarksToP(lms, W, H);
      const al = alignToCanonical(topo.canon, P);
      const ang = headAngles(al);
      const eye = Math.hypot((lms[33].x - lms[263].x) * W, (lms[33].y - lms[263].y) * H) / W;
      const st = STEPS[cap.step];
      cap.lastRes = { lms, P, al, ang };
      if (eye < 0.07) msg = 'Move closer to the camera';
      else if (eye > 0.32) msg = 'Move back a little';
      else if (st.check(ang, cap)) { good = true; msg = 'Perfect, hold still…'; }
      else if (st.id === 'front') msg = Math.abs(ang.pitch) >= 15 ? (ang.pitch > 0 ? 'Lower your chin a little' : 'Raise your chin a little') : 'Look straight ahead';
      else if (Math.abs(ang.yaw) <= 20) msg = st.id === 'side1' ? 'Turn your head to one side…' : '…then to the other side';
      else if (Math.abs(ang.yaw) >= 48) msg = 'Turn a little less';
      else if (st.id === 'side2' && Math.sign(ang.yaw) === cap.side1Sign) msg = 'The other side';
      else msg = 'Keep your head level';

      if (good) {
        cap.hold += dt;
        if (st.id === 'front') {
          const local = toLocalShape(P, al);
          if (!cap.acc) cap.acc = new Float32Array(local.length);
          for (let i = 0; i < local.length; i++) cap.acc[i] += local[i];
          cap.accN++;
        }
        if (cap.hold >= 0.6) takeView(st.id);
      } else {
        cap.hold = 0;
        if (st.id === 'front') { cap.acc = null; cap.accN = 0; }
      }
      $('hold-bar').style.width = Math.min(100, cap.hold / 0.6 * 100) + '%';
    }
    $('cam-msg').textContent = msg;
    drawOverlay(lms, good);
  }
  requestAnimationFrame(captureLoop);
}

function takeView(id) {
  const r = cap.lastRes;
  if (!r) return;
  const view = {
    step: id,
    canvas: snapshot($('video')),
    lms: r.lms.slice(0, 468).map(p => ({ x: p.x, y: p.y, z: p.z })),
    yaw: r.ang.yaw,
  };
  if (id === 'front') {
    const n = cap.accN || 1;
    view.neutral = cap.acc ? cap.acc.map(x => x / n) : toLocalShape(r.P, r.al);
  }
  if (id === 'side1') cap.side1Sign = Math.sign(r.ang.yaw);
  cap.views.push(view);
  cap.hold = 0; cap.acc = null; cap.accN = 0;
  nextStep();
}

function nextStep() {
  cap.step++;
  if (cap.step >= STEPS.length) {
    cap.running = false;
    stopCamera($('video'));
    const views = cap.views;
    cap = null;
    buildAvatar(views);
    return;
  }
  setStepUI();
}

// ------------------------------------------------------------------ photos
async function fromPhotos(files) {
  if (!files.length) return;
  busy('Analyzing photos…');
  try {
    const face = await getFaceLandmarker('IMAGE');
    const found = [];
    for (const f of [...files].slice(0, 6)) {
      const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' });
      const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      const res = face.detect(c);
      const lms = res.faceLandmarks?.[0];
      if (!lms) continue;
      const P = landmarksToP(lms, c.width, c.height);
      const al = alignToCanonical(topo.canon, P);
      found.push({ canvas: c, lms: lms.slice(0, 468).map(p => ({ x: p.x, y: p.y, z: p.z })), yaw: headAngles(al).yaw, P, al });
    }
    if (!found.length) throw new Error('No face was found in these photos.');
    found.sort((a, b) => Math.abs(a.yaw) - Math.abs(b.yaw));
    const front = found[0];
    front.step = 'front';
    front.neutral = toLocalShape(front.P, front.al);
    const views = [front];
    // Au plus une vue de chaque côté, la plus tournée raisonnablement.
    for (const sign of [1, -1]) {
      const side = found.slice(1).filter(v => Math.sign(v.yaw) === sign && Math.abs(v.yaw) > 10 && Math.abs(v.yaw) < 60);
      if (side.length) views.push(side[0]);
    }
    if (Math.abs(front.yaw) > 15) toast('No front-facing photo: the result will be less accurate.');
    await buildAvatar(views);
  } catch (e) {
    busy(null);
    toast(e.message || String(e), true, 8000);
  }
}

// ------------------------------------------------------------------ fabrication de l'avatar
function px(view, i) { return [view.lms[i].x * view.canvas.width, view.lms[i].y * view.canvas.height]; }

function sampleColors(front) {
  const c = front.canvas;
  // Teinte moyenne du visage : tous les points de peau, en gardant le milieu (ni reflets ni ombres).
  const luma = q => 0.299 * q[0] + 0.587 * q[1] + 0.114 * q[2];
  const all = [];
  for (let i = 0; i < 468; i++) if (!NON_SKIN.has(i)) all.push(sampleColor(c, ...px(front, i), 3));
  all.sort((a, b) => luma(a) - luma(b));
  const mid = all.slice(Math.floor(all.length * 0.3), Math.ceil(all.length * 0.7));
  const skin = [0, 1, 2].map(k => mid.reduce((s, q) => s + q[k], 0) / mid.length);
  const [fx, fy] = px(front, 10), [cx, cy] = px(front, 152);
  const ux = fx - cx, uy = fy - cy, len = Math.hypot(ux, uy);
  const pick = (k, side) => {
    const x = fx + ux * k + (-uy / len) * side * len, y = fy + uy * k + (ux / len) * side * len;
    return (x > 0 && y > 0 && x < c.width && y < c.height) ? sampleColor(c, x, y, 6) : null;
  };
  // Cheveux : premier point qui n'est plus de la peau (ni reflet ni ombre) en remontant au-dessus du front.
  const chroma = q => { const t = q[0] + q[1] + q[2] + 1e-3; return [q[0] / t, q[1] / t]; };
  const sk = chroma(skin), skL = luma(skin);
  const skinLike = q => {
    const ch = chroma(q), r = luma(q) / skL;
    return Math.hypot(ch[0] - sk[0], ch[1] - sk[1]) < 0.03 && r > 0.6 && r < 1.5;
  };
  let hair = null;
  for (let k = 0.04; k <= 0.32 && !hair; k += 0.03) {
    const row = [pick(k, 0), pick(k, 0.12), pick(k, -0.12)].filter(Boolean);
    const other = row.filter(q => !skinLike(q));
    if (other.length >= 2) hair = medianColor(other);
  }
  const tx = cx - ux * 0.8, ty = cy - uy * 0.8;
  const top = (ty < c.height - 4 && tx > 0 && tx < c.width) ? sampleColor(c, tx, ty, 10) : null;
  return {
    skin: rgbToHex(skin),
    hair: hair ? rgbToHex(hair) : DEFAULT_SETTINGS.hair,
    top: top ? rgbToHex(top) : DEFAULT_SETTINGS.top,
    _skinRGB: skin,
  };
}

// Cheveux : masque de segmentation -> couleur, longueur, volume et frange.
async function analyzeHair(front) {
  let seg;
  try { seg = await getHairSegmenter(); } catch (e) { console.warn('Segmentation des cheveux indisponible :', e); return null; }
  const c = front.canvas;
  const res = seg.segment(c);
  try {
    const masks = res.confidenceMasks || [];
    const mk = masks[masks.length - 1];
    if (!mk) return null;
    const W = mk.width, H = mk.height, conf = mk.getAsFloat32Array().slice();
    const sx = W / c.width, sy = H / c.height;
    const lm = i => [front.lms[i].x * W, front.lms[i].y * H];
    const at = ([x, y]) => {
      const xi = Math.round(x), yi = Math.round(y);
      return xi >= 0 && yi >= 0 && xi < W && yi < H ? conf[yi * W + xi] : 0;
    };
    const top = lm(10), chin = lm(152);
    const ux = top[0] - chin[0], uy = top[1] - chin[1], hf = Math.hypot(ux, uy);
    const dn = [-ux / hf, -uy / hf], rt = [-dn[1], dn[0]];
    const img = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const side = [], all = [], cols = [];
    let area = 0, touchesBottom = false;
    const step = Math.max(1, Math.round(hf / 120));
    for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) {
      const v = conf[y * W + x];
      if (v < 0.5) continue;
      const rx = x - chin[0], ry = y - chin[1];
      const dd = (rx * dn[0] + ry * dn[1]) / hf, ds = (rx * rt[0] + ry * rt[1]) / hf;
      if (Math.abs(ds) > 1.6 || dd < -2.2) continue;
      area++;
      all.push(dd);
      if (Math.abs(ds) > 0.5) side.push(dd);
      if (y >= H - step * 3 && Math.abs(ds) > 0.4) touchesBottom = true;
      if (v > 0.9 && dd < 0.5 && (step === 1 || ((x / step + y / step) & 1) === 0)) {
        const o = (Math.min(c.height - 1, Math.round(y / sy)) * c.width + Math.min(c.width - 1, Math.round(x / sx))) * 4;
        cols.push([img[o], img[o + 1], img[o + 2]]);
      }
    }
    const ratio = area * step * step / (hf * hf);
    const pct = (arr, q) => { if (!arr.length) return null; const s2 = arr.slice().sort((a, b) => a - b); return s2[Math.min(s2.length - 1, Math.floor(q * s2.length))]; };
    const lowest = pct(side, 0.95), highest = pct(all, 0.02);
    // Largeur de la chevelure au niveau des tempes.
    let width = 0;
    for (let k = 0.3; k <= 1.6; k += 0.02) {
      const yy = -0.75, p1 = [chin[0] + dn[0] * yy * hf + rt[0] * k * hf, chin[1] + dn[1] * yy * hf + rt[1] * k * hf];
      const p2 = [chin[0] + dn[0] * yy * hf - rt[0] * k * hf, chin[1] + dn[1] * yy * hf - rt[1] * k * hf];
      if (at(p1) > 0.5 || at(p2) > 0.5) width = k;
    }
    let style;
    if (ratio < 0.05) style = 'none';
    else if (ratio < 0.2) style = 'buzz';
    else if (touchesBottom || (lowest !== null && lowest > 0.35)) style = 'long';
    else if (lowest !== null && lowest > -0.15) style = 'medium';
    else style = 'short';
    if (style !== 'none' && style !== 'buzz' && highest !== null && highest < -1.55 && width > 0.95 && (lowest === null || lowest < 0.1)) style = 'afro';
    // Frange : cheveux sur le haut du front.
    const mid = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const f151 = lm(151), f9 = lm(9);
    const fr = [at(f151), at(mid(f151, f9, 0.5)), at(mid(lm(10), f151, 0.5))];
    const fringe = fr[0] > 0.5 && fr[1] > 0.4;
    let color = null;
    if (cols.length > 30) {
      const luma = q => 0.299 * q[0] + 0.587 * q[1] + 0.114 * q[2];
      cols.sort((a, b) => luma(a) - luma(b));
      // Partie plutôt sombre : les reflets et la peau visible entre les cheveux éclaircissent la moyenne.
      const midc = cols.slice(Math.floor(cols.length * 0.15), Math.ceil(cols.length * 0.6));
      color = [0, 1, 2].map(k => midc.reduce((s2, q) => s2 + q[k], 0) / midc.length);
    }
    console.info('[cheveux] ' + JSON.stringify({ W, H, cw: c.width, ch: c.height, n: cols.length, ratio: +ratio.toFixed(2), lowest, highest, width: +width.toFixed(2), touchesBottom, fringe: fr.map(v => +v.toFixed(2)), style, color }));
    return { style, fringe, color: color ? rgbToHex(color) : null };
  } finally {
    res.close?.();
    for (const m of res.confidenceMasks || []) m.close?.();
  }
}

async function buildAvatar(views) {
  busy('Building your 3D avatar…');
  await nextFrame();
  try {
    show('viewer');
    await nextFrame();
    const front = views[0];
    const cols = sampleColors(front);
    atlasCanvas = bakeFaceAtlas(renderer, topo,
      views.map((v, i) => ({ canvas: v.canvas, lms: v.lms, boost: i === 0 ? 2.0 : 1 })),
      cols._skinRGB.map(x => x / 255), 1024);
    const hairInfo = await analyzeHair(front).catch(e => { console.warn(e); return null; });
    const settings = { ...DEFAULT_SETTINGS, skin: cols.skin, hair: hairInfo?.color || cols.hair, top: cols.top };
    // Coiffure par défaut : celle repérée sur la photo, sinon une coupe courte (modifiable dans la galerie).
    if (hairInfo) { settings.hairSuggest = hairInfo.style; settings.fringe = hairInfo.fringe; }
    settings.hairStyle = hairInfo?.style && hairInfo.style !== 'none' ? hairInfo.style : 'short';
    current = { neutral: Float32Array.from(front.neutral), settings };
    applyIdentity();
    await persist();
    setMode('idle');
    frameView('face');
    busy(null);
    toast(views.length < 3
      ? 'Avatar created. Change the haircut in the Design tab if you like. Tip: with all three angles, the cheek texture is more accurate.'
      : 'Avatar created! You can change the haircut in the Design tab.', false, 7000);
  } catch (e) {
    console.error(e);
    busy(null);
    show('home');
    toast('Creation failed: ' + (e.message || e), true, 9000);
  }
}

function applyIdentity() {
  avatar.setIdentity({ neutral: current.neutral, atlasCanvas });
  avatar.applySettings(current.settings);
  syncPanel();
}

async function persist() {
  const blob = await new Promise(r => atlasCanvas.toBlob(r, 'image/png'));
  await saveAvatar({ neutral: current.neutral, atlas: blob, settings: current.settings });
}

let saveTimer;
function persistSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => persist().catch(console.warn), 600);
}

async function restore() {
  const d = await loadAvatar();
  if (!d?.atlas || !d.neutral) return false;
  const bmp = await createImageBitmap(d.atlas);
  atlasCanvas = document.createElement('canvas');
  atlasCanvas.width = bmp.width; atlasCanvas.height = bmp.height;
  atlasCanvas.getContext('2d').drawImage(bmp, 0, 0);
  current = { neutral: Float32Array.from(d.neutral), settings: { ...DEFAULT_SETTINGS, ...d.settings } };
  applyIdentity();
  return true;
}

// ------------------------------------------------------------------ panneau
// ------------------------------------------------------------------ galerie des coupes
const CUTS = [
  { id: 'none', name: 'None' },
  { id: 'buzz', name: 'Buzz', front: '<path opacity=".5" d="M11.6 19C11.4 13 15 10.6 20 10.6S28.6 13 28.4 19C27 15.6 24 14.6 20 14.6S13 15.6 11.6 19Z"/>' },
  { id: 'short', name: 'Short', front: '<path d="M11 21C10 12 14 9 20 9S30 12 29 21C28 17 27 15.5 25 15C22 16 17 16 14 15C12.5 16 12 18 11 21Z"/>' },
  { id: 'medium', name: 'Medium',
    back: '<path d="M9.5 31V19C9.5 9 30.5 9 30.5 19V31C28 32.5 27 32 26.5 30H13.5C13 32 12 32.5 9.5 31Z"/>',
    front: '<path d="M11 22C10 12 14 9 20 9S30 12 29 22C28 17 26 14.5 22 14C19 15 15 15.5 13 15.5C12 17 11.5 19 11 22Z"/>' },
  { id: 'long', name: 'Long',
    back: '<path d="M8.8 39.5L9.5 19C9.5 9 30.5 9 30.5 19L31.2 39.5C29 40 27 40 26 38H14C13 40 11 40 8.8 39.5Z"/>',
    front: '<path d="M11 23C10 12 14 9 20 9S30 12 29 23C28 17 26 14.5 22 14C19 15 15 15.5 13 15.5C12 17 11.5 20 11 23Z"/>' },
  { id: 'curly', name: 'Curly',
    back: [[11, 14, 4], [15, 10, 4], [20, 9, 4], [25, 10, 4], [29, 14, 4], [30.5, 19, 3.8], [30.5, 24, 3.6], [29.8, 29, 3.4], [9.5, 19, 3.8], [9.5, 24, 3.6], [10.2, 29, 3.4]]
      .map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}"/>`).join(''),
    front: [[12.4, 16, 2.8], [15, 13, 3.3], [19.5, 12.2, 3.4], [24.5, 12.8, 3.3], [27.6, 16, 2.8]]
      .map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}"/>`).join('') },
  { id: 'afro', name: 'Afro', back: '<circle cx="20" cy="17.5" r="15.5"/>',
    front: '<path d="M11 21C10 12 14 9 20 9S30 12 29 21C28 17 27 15.5 25 15C22 16 17 16 14 15C12.5 16 12 18 11 21Z"/>' },
  { id: 'ponytail', name: 'Ponytail',
    back: '<path d="M25 12C33.5 10.5 36 18 34 29C33.2 32 30.8 31.2 31.2 28C32.6 20.5 31 16.5 26 15.5Z"/>',
    front: '<path d="M11.4 20C11 12.5 15 10 20 10S29 12.5 28.6 20C27.5 16 25 14.5 20 14.3C15 14.5 12.5 16 11.4 20Z"/><circle cx="29.6" cy="12.6" r="1.7" fill="#1d1d22"/>' },
];

function cutIcon(c) {
  return '<svg viewBox="0 0 40 40" aria-hidden="true">'
    + '<path fill="#3a4150" d="M5 40C7 34 13 32.5 20 32.5S33 34 35 40Z"/>'
    + `<g fill="color-mix(in srgb, var(--hair) 62%, #000)">${c.back || ''}</g>`
    + '<rect fill="var(--skin)" x="16.6" y="27" width="6.8" height="7" rx="2"/>'
    + '<ellipse fill="var(--skin)" cx="20" cy="21.5" rx="8.6" ry="10.6"/>'
    + `<g fill="color-mix(in srgb, var(--hair) 62%, #000)">${c.front || ''}</g></svg>`;
}

function buildCuts() {
  $('cuts').innerHTML = CUTS.map(c => `<button type="button" class="cut" data-cut="${c.id}" title="${c.name}">${cutIcon(c)}<span>${c.name}</span></button>`).join('');
  $('cuts').addEventListener('click', e => {
    const b = e.target.closest('[data-cut]');
    if (!b) return;
    avatar.applySettings({ hairStyle: b.dataset.cut });
    if (current) current.settings = { ...avatar.settings };
    syncPanel();
    persistSoon();
  });
  syncCuts();
}

function syncCuts() {
  const s = avatar.settings, box = $('cuts');
  box.style.setProperty('--skin', s.skin);
  box.style.setProperty('--hair', s.hair);
  const sugg = s.hairSuggest && s.hairSuggest !== 'none' ? s.hairSuggest : null;
  box.querySelectorAll('[data-cut]').forEach(b => {
    b.classList.toggle('on', b.dataset.cut === s.hairStyle);
    b.classList.toggle('sugg', b.dataset.cut === sugg);
  });
  $('cuts-hint').hidden = !sugg;
  $('fringe-row').classList.toggle('off', ['none', 'buzz'].includes(s.hairStyle));
}

function syncPanel() {
  const s = avatar.settings;
  document.querySelectorAll('[data-set]').forEach(el => {
    if (el.type === 'checkbox') el.checked = !!s[el.dataset.set]; else el.value = s[el.dataset.set];
  });
  $('out-build').textContent = Math.round(s.build * 100) + ' %';
  $('out-head').textContent = Math.round(s.headScale * 100) + ' %';
  syncCuts();
}

function onSetting(e) {
  const el = e.target, k = el.dataset.set;
  if (!k) return;
  const v = el.type === 'range' ? parseFloat(el.value) : el.type === 'checkbox' ? el.checked : el.value;
  avatar.applySettings({ [k]: v });
  if (current) current.settings = { ...avatar.settings };
  syncPanel();
  persistSoon();
}

// ------------------------------------------------------------------ modes et webcam en direct
let live = null;
async function setMode(mode) {
  document.querySelectorAll('#modes button').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
  $('live-opts').hidden = mode !== 'live';
  if (mode !== 'live') stopLive();
  avatar.setMode(mode === 'live' ? 'idle' : mode);
  if (mode === 'live') {
    busy('Starting the webcam and body tracking…');
    try {
      const [face, pose] = await Promise.all([getFaceLandmarker('VIDEO'), getPoseLandmarker()]);
      await startCamera($('live-video'));
      live = { face, pose, hands: null, q0: null, frames: 0, n: 0, q: new THREE.Quaternion() };
      // Les doigts sont un plus : si le modèle des mains ne se charge pas, le reste fonctionne.
      const lv = live;
      getHandLandmarker().then(h => { lv.hands = h; }).catch(e => console.warn('Suivi des mains indisponible :', e));
      $('live-box').hidden = false;
      busy(null);
      toast('Move your head and arms, pull faces! Use “Recenter head” if the head tilts.');
    } catch (e) {
      busy(null);
      toast(await serverDown() ? SERVER_DOWN : cameraError(e), true, 12000);
      setMode('idle');
    }
  }
}

function stopLive() {
  if (!live) return;
  stopCamera($('live-video'));
  $('live-box').hidden = true;
  live = null;
}

// Angles de flexion des 3 articulations de chaque doigt (pouce en premier), d'après les 21 points d'une main.
const FINGER_CHAINS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
const FINGER_REST = [[0.5, 0.1, 0.05], [0.12, 0.02, 0.02], [0.1, 0.02, 0.02], [0.1, 0.02, 0.02], [0.12, 0.02, 0.02]];
function fingerAngles(p) {
  const v = (a, b) => [p[b].x - p[a].x, p[b].y - p[a].y, p[b].z - p[a].z];
  const ang = (u, w) => {
    const d = (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / (Math.hypot(...u) * Math.hypot(...w) || 1);
    return Math.acos(Math.max(-1, Math.min(1, d)));
  };
  return FINGER_CHAINS.map((c, i) => {
    const pts = [0, ...c];
    return [0, 1, 2].map(k => {
      const a = ang(v(pts[k], pts[k + 1]), v(pts[k + 1], pts[k + 2])) - FINGER_REST[i][k];
      return Math.max(0, Math.min(1.7, a * (i === 0 ? 1.2 : 1)));
    });
  });
}

const liveTmpP = new Float32Array(468 * 3), liveLocal = new Float32Array(468 * 3), liveMirror = new Float32Array(468 * 3);
function liveStep(t) {
  const v = $('live-video');
  if (!live || v.readyState < 2) return false;
  avatar.prepareLive(t);
  const mirror = $('opt-mirror').checked;
  const pr = live.pose.detectForVideo(v, nextTimestamp());
  const world = pr.worldLandmarks?.[0];
  live.lastWorld = world;
  if (world) avatar.applyLivePose(world, mirror);
  // Doigts : une image sur deux, chaque main rattachée au poignet le plus proche (MediaPipe Pose).
  if (live.hands && (live.n++ & 1) === 0) {
    const hr = live.hands.detectForVideo(v, nextTimestamp());
    const img = pr.landmarks?.[0];
    let L = null, R = null;
    (hr.landmarks || []).forEach((lm, i) => {
      const ang = fingerAngles(hr.worldLandmarks?.[i] || lm);
      let left;
      if (img) {
        const d = j => (lm[0].x - img[j].x) ** 2 + (lm[0].y - img[j].y) ** 2;
        left = d(15) < d(16);
      } else {
        // Les étiquettes de MediaPipe supposent une image en miroir (selfie) : elles sont inversées ici.
        left = hr.handedness?.[i]?.[0]?.categoryName === 'Right';
      }
      if (left) L = ang; else R = ang;
    });
    avatar.applyLiveHands(mirror ? R : L, mirror ? L : R, t);
  }
  const fr = live.face.detectForVideo(v, nextTimestamp());
  const lms = fr.faceLandmarks?.[0];
  $('live-status').textContent = lms ? (world ? 'Face + body tracked' : 'Face tracked') : 'No face detected';
  if (lms) {
    landmarksToP(lms, v.videoWidth, v.videoHeight, liveTmpP);
    const al = alignToCanonical(topo.canon, liveTmpP);
    toLocalShape(liveTmpP, al, liveLocal);
    let shape = liveLocal;
    const q = live.q.set(...al.q);
    if (mirror) {
      shape = mirrorShape(liveLocal, topo.mirror, liveMirror);
      q.set(q.x, -q.y, -q.z, q.w);
    }
    live.frames++;
    if (!live.q0 && live.frames > 10) live.q0 = q.clone();
    const rel = live.q0 ? q.clone().multiply(live.q0.clone().invert()) : new THREE.Quaternion();
    avatar.applyLiveFace(shape, rel);
  }
  return true;
}

// ------------------------------------------------------------------ exports
const COPYRIGHT = '© 2026 Sébastien Paviot';
async function exportGLB() {
  busy('Exporting the 3D model…');
  try {
    const wrap = new THREE.Group();
    wrap.name = 'MyAIAvatar';
    wrap.scale.setScalar(0.01); // centimètres -> mètres
    wrap.add(avatar.root.clone(true));
    const exporter = new GLTFExporter();
    exporter.register(w => ({ afterParse() { w.json.asset.copyright = COPYRIGHT; } }));
    const data = await exporter.parseAsync(wrap, { binary: true });
    download(new Blob([data], { type: 'model/gltf-binary' }), 'my-ai-avatar.glb');
  } catch (e) {
    toast('Export failed: ' + (e.message || e), true);
  }
  busy(null);
}

function exportPNG() {
  renderer.render(scene, camera);
  renderer.domElement.toBlob(b => download(b, 'my-ai-avatar.png'), 'image/png');
}

// ------------------------------------------------------------------ boucle
const clock = new THREE.Timer();
function loop() {
  requestAnimationFrame(loop);
  clock.update();
  if ($('viewer').hidden) return;
  const dt = Math.min(clock.getDelta(), 0.1), t = clock.getElapsed();
  const isLive = live ? liveStep(t) : false;
  avatar.setMouth(talker.sample(performance.now()));
  avatar.update(dt, t, isLive);
  if (camTween) {
    camTween.t = Math.min(1, camTween.t + dt * 1.8);
    const e = 1 - Math.pow(1 - camTween.t, 3);
    controls.target.lerpVectors(camTween.fromT, camTween.toT, e);
    camera.position.lerpVectors(camTween.fromP, camTween.toP, e);
    if (camTween.t >= 1) camTween = null;
  }
  controls.update();
  renderer.render(scene, camera);
}

// ------------------------------------------------------------------ parole
const talker = new Talker();

function initSpeech() {
  const lang = $('say-lang'), gender = $('say-gender'), go = $('say-go'), txt = $('say-text'), noteEl = $('say-note');
  if (!talker.canSpeak) {
    $('say-box').hidden = true;
  } else {
    lang.replaceChildren(...Object.entries(LANGS).map(([k, name]) => {
      const o = document.createElement('option');
      o.value = k; o.textContent = name;
      return o;
    }));
    const saved = k => { try { return localStorage.getItem(k); } catch { return null; } };
    const nav = (navigator.language || 'en').slice(0, 2).toLowerCase();
    lang.value = LANGS[saved('sayLang')] ? saved('sayLang') : LANGS[nav] ? nav : 'en';
    gender.value = saved('sayGender') === 'male' ? 'male' : 'female';
    let choice = null;
    const refresh = () => {
      choice = talker.pick(lang.value, gender.value);
      const v = choice.voice, name = { en: 'English', es: 'Spanish', fr: 'French', zh: 'Chinese' }[lang.value], g = gender.value;
      const where = `a ${name} voice in Windows Settings › Time & language › Speech`;
      let msg = '';
      if (!v) msg = `No ${name} voice on this computer. Add ${where}, then reload.`;
      else {
        if (!choice.exact) msg = `No ${g} ${name} voice installed: using ${v.name.replace(/\s+-\s.*$/, '')} with a ${g === 'male' ? 'lower' : 'higher'} pitch. `;
        if (!v.localService) msg += `Online voice: the text is sent to the voice provider (to stay offline, add ${where}).`;
      }
      msg = msg.trim();
      noteEl.textContent = msg;
      noteEl.hidden = !msg;
    };
    const store = () => {
      try { localStorage.setItem('sayLang', lang.value); localStorage.setItem('sayGender', gender.value); } catch {}
      refresh();
    };
    lang.onchange = gender.onchange = store;
    refresh();
    speechSynthesis.addEventListener('voiceschanged', refresh);
    const idle = () => { go.textContent = 'Speak'; };
    const say = () => {
      if (talker.speaking) { talker.stop(); return; }
      const text = txt.value.trim();
      if (!text) { txt.focus(); return; }
      refresh();
      go.textContent = 'Stop';
      talker.speak(text, choice.voice, { pitch: choice.pitch, lang: choice.lang, onEnd: idle });
    };
    go.onclick = say;
    txt.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); say(); } });
  }
  $('opt-mic').onchange = async e => {
    if (!e.target.checked) { talker.stopMic(); return; }
    try {
      await talker.startMic();
      toast('Speak: your avatar moves its lips with your voice.');
    } catch (err) {
      e.target.checked = false;
      const msg = err?.name === 'NotAllowedError' ? 'Microphone access denied. Allow it in the address bar, then try again.'
        : err?.name === 'NotFoundError' ? 'No microphone found.' : 'Microphone error: ' + (err?.message || err);
      toast(msg, true, 8000);
    }
  };
}

// ------------------------------------------------------------------ démarrage
async function main() {
  busy('Loading…');
  try {
    topo = parseTopology(await (await fetch('models/canonical_face_model.obj')).text());
    initScene();
    loop();
    syncPanel();
    if (await restore()) {
      $('btn-resume').hidden = false;
      show('viewer');
      frameView('body');
    }
  } catch (e) {
    console.error(e);
    toast('Startup error: ' + (e.message || e), true, 15000);
  }
  busy(null);

  $('btn-scan').onclick = startScan;
  $('file-photos').onchange = e => { const files = [...e.target.files]; e.target.value = ''; fromPhotos(files); };
  $('btn-resume').onclick = () => { show('viewer'); frameView('body'); };
  $('btn-snap').onclick = () => { if (cap?.lastRes) takeView(STEPS[cap.step].id); else toast('No face detected yet.'); };
  $('btn-skip').onclick = () => { if (!cap || cap.step === 0) return; cap.skipped.push(STEPS[cap.step].id); nextStep(); };
  $('btn-cancel').onclick = () => { if (cap) cap.running = false; cap = null; stopCamera($('video')); show('home'); };
  $('btn-new').onclick = () => { setMode('idle'); $('btn-resume').hidden = !current; show('home'); };
  $('modes').onclick = e => { const m = e.target.closest('button')?.dataset.mode; if (m) setMode(m); };
  $('btn-recenter').onclick = () => { if (live) { live.q0 = null; live.frames = 0; } };
  document.querySelector('.view-btns').onclick = e => { const k = e.target.closest('button')?.dataset.view; if (k) frameView(k); };
  document.querySelector('.panel').addEventListener('input', onSetting);
  buildCuts();
  initSpeech();
  // Onglets du panneau (le dernier ouvert est retenu).
  const setTab = name => {
    if (!document.querySelector(`[data-page="${name}"]`)) name = 'anim';
    document.querySelectorAll('.tabs [data-tab]').forEach(b => {
      const on = b.dataset.tab === name;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('[data-page]').forEach(p => { p.hidden = p.dataset.page !== name; });
    try { localStorage.setItem('panelTab', name); } catch {}
  };
  document.querySelectorAll('.tabs [data-tab]').forEach(b => { b.onclick = () => setTab(b.dataset.tab); });
  let tab = null;
  try { tab = localStorage.getItem('panelTab'); } catch {}
  setTab(tab || 'anim');
  // Panneau de droite repliable (état mémorisé).
  const setPanel = open => {
    $('viewer').classList.toggle('closed', !open);
    const b = $('btn-panel');
    b.setAttribute('aria-expanded', String(open));
    b.title = open ? 'Hide the panel' : 'Show the panel';
    b.querySelector('span').textContent = open ? 'Hide panel' : 'Show panel';
    try { localStorage.setItem('panelOpen', open ? '1' : '0'); } catch {}
  };
  let saved = null;
  try { saved = localStorage.getItem('panelOpen'); } catch {}
  setPanel(saved !== '0');
  $('btn-panel').onclick = () => setPanel($('viewer').classList.contains('closed'));
  $('exp-glb').onclick = exportGLB;
  $('exp-png').onclick = exportPNG;
  $('exp-tex').onclick = () => atlasCanvas && atlasCanvas.toBlob(b => download(b, 'face-texture.png'), 'image/png');
}

main();

// Accès de diagnostic depuis la console du navigateur.
window.avatarLocal = { get avatar() { return avatar; }, get live() { return live; }, get camera() { return camera; }, get controls() { return controls; }, get talker() { return talker; } };
