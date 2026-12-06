// Cheveux en mèches : des rubans texturés (cartes) poussent sur le crâne, suivent la coiffure choisie,
// retombent avec la gravité et contournent la tête, les oreilles, le cou et les épaules.
// Les longueurs qui pendent restent orientées vers le bas quand la tête bouge (petit ressort).
import * as THREE from 'three';

function smoothstep(a, b, x) {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}

function rng32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// n : nombre de mèches ; len : longueur (cm) ; seg : longueur d'un segment (cm) ; lift : décollement à la racine ;
// grav : poids ; comb : force du coiffage ; w : largeur d'une carte ; vol : épaisseur de la chevelure ;
// curl/period : boucles (rayon, pas en cm) ; frizz : désordre ; back/side : coiffé vers l'arrière / sur le côté.
const STYLES = {
  short:    { n: 1700, len: [4.0, 6.5], seg: 0.7,  lift: 0.45, grav: 0.06, comb: 0.55, w: 1.0,  vol: 0.9, curl: 0,    period: 0,   frizz: 0.10, back: 1.0, side: 0.35, part: 2.2, hug: 0.75 },
  medium:   { n: 2100, len: [13, 17],   seg: 1.0,  lift: 0.45, grav: 0.30, comb: 0.35, w: 1.1,  vol: 1.2, curl: 0,    period: 0,   frizz: 0.06, back: 0.45, side: 1.0, part: 2.2, hug: 0.6 },
  long:     { n: 2400, len: [34, 42],   seg: 1.4,  lift: 0.45, grav: 0.38, comb: 0.30, w: 1.15, vol: 1.3, curl: 0,    period: 0,   frizz: 0.05, back: 0.45, side: 1.0, part: 2.2, hug: 0.6 },
  curly:    { n: 2000, len: [14, 19],   seg: 0.5,  lift: 1.0,  grav: 0.10, comb: 0.25, w: 0.95, vol: 2.4, curl: 1.0,  period: 2.6, frizz: 0.12, back: 0.5, side: 0.9, part: 0, hug: 0.2 },
  afro:     { n: 2800, len: [6.5, 8.5], seg: 0.38, lift: 2.6,  grav: 0.01, comb: 0.12, w: 0.95, vol: 2.2, curl: 0.45, period: 1.3, frizz: 0.25, back: 0.3, side: 0.3, part: 0, hug: 0.0 },
  ponytail: { n: 1600, len: [22, 28],   seg: 1.0,  lift: 0.2,  grav: 0.45, comb: 0.0,  w: 1.0,  vol: 0.5, curl: 0,    period: 0,   frizz: 0.04, back: 1.0, side: 0.0, part: 0, hug: 0.6 },
};
export const STRAND_STYLES = Object.keys(STYLES);

// ------------------------------------------------------------------ texture des mèches
let strandTex = null;
function strandTexture() {
  if (strandTex) return strandTex;
  const W = 256, H = 1024, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const r = rng32(11);
  g.lineCap = 'round';
  // La racine est en bas du canevas (v = 0 après retournement), les pointes en haut.
  for (let k = 0; k < 170; k++) {
    const x0 = 4 + r() * (W - 8), vEnd = 0.55 + 0.45 * Math.pow(r(), 0.6);
    const w0 = 1.6 + r() * 2.4, shade = Math.round(165 + r() * 90);
    const amp = 1 + r() * 3, f = 2 + r() * 4, ph = r() * 6.28;
    const steps = 24;
    g.strokeStyle = `rgb(${shade},${shade},${shade})`;
    for (let i = 0; i < steps; i++) {
      const v0 = i / steps * vEnd, v1 = (i + 1) / steps * vEnd;
      g.lineWidth = w0 * (1 - 0.75 * Math.pow(v1 / vEnd, 2));
      g.beginPath();
      g.moveTo(x0 + Math.sin(v0 * f + ph) * amp, H * (1 - v0));
      g.lineTo(x0 + Math.sin(v1 * f + ph) * amp, H * (1 - v1));
      g.stroke();
    }
  }
  strandTex = new THREE.CanvasTexture(c);
  strandTex.colorSpace = THREE.SRGBColorSpace;
  strandTex.anisotropy = 8;
  return strandTex;
}

// ------------------------------------------------------------------ forme de la tête (rayon par direction)
class Radial {
  constructor(C, pos, index) {
    this.C = C;
    const NT = this.NT = 36, NP = this.NP = 72;
    const grid = new Float32Array(NT * NP).fill(-1);
    const put = (x, y, z) => {
      const vx = x - C.x, vy = y - C.y, vz = z - C.z, r = Math.hypot(vx, vy, vz);
      const i = Math.min(NT - 1, Math.floor(Math.acos(vy / r) / Math.PI * NT));
      const j = Math.floor((Math.atan2(vx, vz) + Math.PI) / (2 * Math.PI) * NP) % NP;
      if (r > grid[i * NP + j]) grid[i * NP + j] = r;
    };
    for (let t = 0; t < index.length; t += 3) {
      const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
      for (let u = 0; u <= 4; u++) for (let v = 0; v <= 4 - u; v++) {
        const wa = u / 4, wb = v / 4, wc = 1 - wa - wb;
        put(pos[a] * wa + pos[b] * wb + pos[c] * wc, pos[a + 1] * wa + pos[b + 1] * wb + pos[c + 1] * wc, pos[a + 2] * wa + pos[b + 2] * wb + pos[c + 2] * wc);
      }
    }
    // Cases vides : moyenne des voisines, puis dilatation (prudente : on prend le maximum autour).
    for (let pass = 0; pass < 20; pass++) {
      let empty = 0;
      const nx = grid.slice();
      for (let i = 0; i < NT; i++) for (let j = 0; j < NP; j++) {
        if (grid[i * NP + j] >= 0) continue;
        let s = 0, n = 0;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const ii = i + di, jj = (j + dj + NP) % NP;
          if (ii < 0 || ii >= NT) continue;
          const g = grid[ii * NP + jj];
          if (g >= 0) { s += g; n++; }
        }
        if (n) nx[i * NP + j] = s / n; else empty++;
      }
      grid.set(nx);
      if (!empty) break;
    }
    const d = new Float32Array(NT * NP);
    for (let i = 0; i < NT; i++) for (let j = 0; j < NP; j++) {
      let m = 0;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        const ii = i + di;
        if (ii < 0 || ii >= NT) continue;
        m = Math.max(m, grid[ii * NP + (j + dj + NP) % NP]);
      }
      d[i * NP + j] = m;
    }
    this.grid = d;
  }
  // Rayon de la tête dans la direction unitaire (x, y, z).
  at(x, y, z) {
    const { NT, NP, grid } = this;
    const ft = Math.acos(Math.min(1, Math.max(-1, y))) / Math.PI * NT - 0.5;
    const fp = (Math.atan2(x, z) + Math.PI) / (2 * Math.PI) * NP - 0.5;
    const i0 = Math.max(0, Math.min(NT - 1, Math.floor(ft))), i1 = Math.min(NT - 1, i0 + 1), ti = Math.min(1, Math.max(0, ft - i0));
    const j0 = ((Math.floor(fp) % NP) + NP) % NP, j1 = (j0 + 1) % NP, tj = fp - Math.floor(fp);
    const a = grid[i0 * NP + j0] * (1 - tj) + grid[i0 * NP + j1] * tj;
    const b = grid[i1 * NP + j0] * (1 - tj) + grid[i1 * NP + j1] * tj;
    return a * (1 - ti) + b * ti;
  }
}

// ------------------------------------------------------------------ obstacles (repère de la tête, cm)
const TORSO = [[-12, 5.6], [-13, 9], [-15.5, 14.5], [-19.5, 17.2], [-24.5, 17], [-34.5, 15.2], [-46.5, 13.6], [-58.5, 13.2], [-70, 13.2]];
function torsoR(y) {
  if (y > TORSO[0][0]) return 0;
  for (let i = 1; i < TORSO.length; i++) {
    if (y >= TORSO[i][0]) {
      const [y0, r0] = TORSO[i - 1], [y1, r1] = TORSO[i];
      return r0 + (r1 - r0) * (y - y0) / (y1 - y0);
    }
  }
  return TORSO[TORSO.length - 1][1];
}

// Bord supérieur du visage scanné (|x| -> y), d'après le modèle canonique.
const FACE_TOP = [[0, 8.26], [1.89, 8.24], [3.52, 8.0], [5.13, 7.5], [6.28, 6.6], [7.09, 5.4], [7.56, 4.1], [7.74, 2.4], [8.0, -14]];
function faceTop(ax) {
  if (ax >= 8) return -100;
  for (let i = 1; i < FACE_TOP.length; i++) {
    if (ax <= FACE_TOP[i][0]) {
      const [x0, y0] = FACE_TOP[i - 1], [x1, y1] = FACE_TOP[i];
      return y0 + (y1 - y0) * (ax - x0) / (x1 - x0);
    }
  }
  return -100;
}

class Collider {
  constructor(radial, build) {
    this.R = radial;
    this.C = radial.C;
    this.build = build;
  }
  push(p, m, guard) {
    const C = this.C;
    // Tête.
    let vx = p.x - C.x, vy = p.y - C.y, vz = p.z - C.z, r = Math.hypot(vx, vy, vz) || 1e-6;
    const R = this.R.at(vx / r, vy / r, vz / r) + m;
    if (r < R) { const k = R / r; p.set(C.x + vx * k, C.y + vy * k, C.z + vz * k); }
    // Oreilles.
    for (const sx of [1, -1]) {
      const ex = (p.x - sx * 7.5) / (1.3 + m), ey = (p.y - 0.4) / (3.1 + m), ez = (p.z + 4.3) / (2.0 + m);
      const e = Math.hypot(ex, ey, ez);
      if (e < 1) { const k = 1 / Math.max(e, 1e-3); p.set(sx * 7.5 + ex * k * (1.3 + m), 0.4 + ey * k * (3.1 + m), -4.3 + ez * k * (2.0 + m)); }
    }
    // Cou.
    if (p.y < -4 && p.y > -20) {
      const dx = p.x, dz = p.z + 3.5, d = Math.hypot(dx, dz), rn = 5.6 + m;
      if (d < rn) { const k = rn / Math.max(d, 1e-3); p.x = dx * k; p.z = -3.5 + dz * k; }
    }
    // Torse et épaules (ellipse horizontale).
    const tr = torsoR(p.y);
    if (tr > 0) {
      const rx = tr * this.build + m, rz = tr * 0.64 * this.build + m;
      const ex = p.x / rx, ez = (p.z + 3.5) / rz, e = Math.hypot(ex, ez);
      if (e < 1) { const k = 1 / Math.max(e, 1e-3); p.x = ex * k * rx; p.z = -3.5 + ez * k * rz; }
    }
    // Garde du visage : pas de mèche devant la figure (sauf la frange). Au-dessus du front, la mèche
    // glisse le long de la ligne des cheveux ; sur les côtés, elle passe à l'extérieur des joues.
    if (guard && p.z > -2.6 && p.y > -11.5) {
      const ax = Math.abs(p.x), yt = faceTop(ax) + 0.4;
      if (p.y < yt) {
        const half = 8.2 + m * 0.6;
        if (ax < 6.3) p.y = yt;
        else if (ax < half) p.x = (p.x >= 0 ? 1 : -1) * half;
      }
    }
    return p;
  }
}

// ------------------------------------------------------------------ construction
// head : { C, pos, nrm (Float32Array, sommets de la tête), index (triangles de la tête), rootTris (triangles du cuir
// chevelu, indices dans pos), mask (Float32Array par sommet de pos, 0..1) }.
export function buildStrands(style, head, opts = {}) {
  const S = STYLES[style];
  if (!S) return null;
  const rand = rng32(1234 + style.length * 97 + (opts.fringe ? 7 : 0));
  const radial = new Radial(head.C, head.pos, head.index);
  const col = new Collider(radial, opts.build || 1);
  const C = head.C;

  // --- racines : tirage proportionnel à l'aire, probabilité selon le masque (ligne des cheveux douce)
  const tris = head.rootTris, pos = head.pos, nrm = head.nrm, mask = head.mask;
  const cum = [];
  let tot = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t], b = tris[t + 1], c = tris[t + 2];
    const mm = Math.max(mask[a], mask[b], mask[c]);
    let area = 0;
    if (mm > 0.05) {
      const ux = pos[b * 3] - pos[a * 3], uy = pos[b * 3 + 1] - pos[a * 3 + 1], uz = pos[b * 3 + 2] - pos[a * 3 + 2];
      const wx = pos[c * 3] - pos[a * 3], wy = pos[c * 3 + 1] - pos[a * 3 + 1], wz = pos[c * 3 + 2] - pos[a * 3 + 2];
      area = 0.5 * Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx);
    }
    tot += area;
    cum.push(tot);
  }
  const roots = [];
  let guard = 0;
  while (roots.length < S.n && guard++ < S.n * 20) {
    const x = rand() * tot;
    let lo = 0, hi = cum.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < x) lo = mid + 1; else hi = mid; }
    let u = rand(), v = rand();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const w = 1 - u - v, a = tris[lo * 3], b = tris[lo * 3 + 1], c = tris[lo * 3 + 2];
    const m = mask[a] * w + mask[b] * u + mask[c] * v;
    if (rand() > Math.pow(smoothstep(0.3, 0.95, m), 1.5)) continue;
    const P = new THREE.Vector3(), N = new THREE.Vector3();
    for (const [i, k] of [[a, w], [b, u], [c, v]]) {
      P.x += pos[i * 3] * k; P.y += pos[i * 3 + 1] * k; P.z += pos[i * 3 + 2] * k;
      N.x += nrm[i * 3] * k; N.y += nrm[i * 3 + 1] * k; N.z += nrm[i * 3 + 2] * k;
    }
    N.normalize();
    roots.push({ P, N });
  }

  // Plaque la mèche contre la tête (à son épaisseur de couche) tant qu'elle est sur le crâne.
  const hug = (q, m, k, guard) => {
    const vx = q.x - C.x, vy = q.y - C.y, vz = q.z - C.z, r = Math.hypot(vx, vy, vz);
    const dy = vy / r;
    if (dy < -0.35) return;
    const target = radial.at(vx / r, dy, vz / r) + m;
    if (r > target) {
      const f = (target + (r - target) * (1 - k * smoothstep(-0.35, 0.0, dy))) / r;
      q.set(C.x + vx * f, C.y + vy * f, C.z + vz * f);
      col.push(q, m, guard);
    }
  };
  const strands = [];
  const tmp = new THREE.Vector3(), d = new THREE.Vector3(), comb = new THREE.Vector3();
  const G = new THREE.Vector3(0, -1, 0);
  const noise = () => new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5);

  if (style === 'ponytail') {
    // Point d'attache à l'arrière du crâne, puis une queue commune.
    const td = new THREE.Vector3(0, 0.42, -1).normalize();
    const T = C.clone().addScaledVector(td, radial.at(td.x, td.y, td.z) + 0.9);
    const tail = [T.clone()];
    const tdir = new THREE.Vector3(0, -0.25, -1).normalize();
    const p = T.clone();
    for (let s = 0; s < 34; s++) {
      tdir.addScaledVector(G, 0.16).normalize();
      const q = p.clone().addScaledVector(tdir, 0.9);
      col.push(q, 2.2, false);
      tdir.subVectors(q, p).normalize();
      p.copy(q);
      tail.push(q);
    }
    const frames = tail.map((q, i) => {
      const t = new THREE.Vector3().subVectors(tail[Math.min(i + 1, tail.length - 1)], tail[Math.max(i - 1, 0)]).normalize();
      const e1 = new THREE.Vector3(1, 0, 0).addScaledVector(t, -t.x).normalize();
      const e2 = new THREE.Vector3().crossVectors(t, e1);
      return [e1, e2];
    });
    for (const { P, N } of roots) {
      const layer = rand();
      const pts = [P.clone().addScaledVector(N, -0.15)];
      const q = P.clone().addScaledVector(N, 0.1);
      for (let s = 0; s < 60; s++) {
        tmp.subVectors(T, q);
        const dist = tmp.length();
        if (dist < 1.4) break;
        tmp.divideScalar(dist);
        const rp = new THREE.Vector3().subVectors(q, C).normalize();
        tmp.addScaledVector(rp, -tmp.dot(rp) * 0.9).normalize();
        q.addScaledVector(tmp, Math.min(0.8, dist));
        col.push(q, 0.15 + layer * 0.35, true);
        pts.push(q.clone());
      }
      const ang = rand() * Math.PI * 2, rad = Math.sqrt(rand()), twist = (rand() - 0.5) * 0.06;
      const L = (S.len[0] + rand() * (S.len[1] - S.len[0])) / 0.9;
      const tailStart = pts.length;
      for (let i = 0; i < tail.length && i <= L; i++) {
        const s = i / tail.length;
        const rr = rad * (0.55 + 2.0 * Math.sin(Math.PI * Math.min(1, Math.pow(s, 0.55)) * 0.9)) * (1 - 0.35 * s);
        const a = ang + twist * i;
        const [e1, e2] = frames[i];
        const x = tail[i].clone().addScaledVector(e1, Math.cos(a) * rr).addScaledVector(e2, Math.sin(a) * rr);
        x.addScaledVector(noise(), S.frizz * i * 0.2);
        col.push(x, 0.3, false);
        pts.push(x);
      }
      strands.push({ pts, tailStart, layer });
    }
    return finish(strands, S, rand, head, { pivot: T, style, tie: { T, dir: frames[1] ? new THREE.Vector3().subVectors(tail[2], tail[0]).normalize() : tdir } });
  }

  const part = S.part;
  for (const { P, N } of roots) {
    const layer = rand();
    const rel = tmp.subVectors(P, C);
    const sideSign = P.x >= part ? 1 : -1;
    const fringe = opts.fringe && P.z > C.z + 4.6 && Math.abs(P.x) < 5.2 && P.y > 4.5;
    // Direction de coiffage : vers l'arrière/le côté sur le dessus, vers le bas sur les côtés et derrière.
    const top = new THREE.Vector3(sideSign * S.side * (0.35 + 0.65 * smoothstep(0, 6, Math.abs(P.x - part))), 0.05, -S.back - 0.25);
    if (style === 'short') top.set(sideSign * S.side * 0.6, 0, -1);
    comb.copy(top).normalize().lerp(G, smoothstep(0.7, 0.15, N.y));
    if (fringe) comb.set(sideSign * 0.3, -0.45, 1);
    comb.addScaledVector(N, -comb.dot(N)).normalize();
    void rel;
    d.copy(N).multiplyScalar(S.lift).addScaledVector(comb, 1).addScaledVector(noise(), S.frizz).normalize();
    let L = fringe ? 9 : S.len[0] + rand() * (S.len[1] - S.len[0]);
    // Coupe courte : plus court sur les côtés et la nuque que sur le dessus.
    if (style === 'short') L *= 0.4 + 0.6 * smoothstep(0.15, 0.85, N.y);
    const nSeg = Math.max(4, Math.round(L / S.seg));
    const segLen = L / nSeg;
    const pts = [P.clone().addScaledVector(N, -0.15)];
    const side = [];
    const p = P.clone().addScaledVector(N, 0.05);
    for (let i = 1; i <= nSeg; i++) {
      const t = i / nSeg;
      d.addScaledVector(G, S.grav * Math.pow(t, 0.6) * (fringe ? 0.6 : 1))
        .addScaledVector(comb, S.comb * (1 - t))
        .addScaledVector(noise(), S.frizz)
        .normalize();
      const q = p.clone().addScaledVector(d, segLen);
      const m = 0.2 + layer * S.vol * Math.min(1, i * segLen / 2.5);
      col.push(q, m, !fringe);
      if (S.hug > 0) hug(q, m, S.hug, !fringe);
      if (fringe && q.y < 5.9) { q.y = 5.9; pts.push(q); break; }
      d.subVectors(q, p).normalize();
      p.copy(q);
      pts.push(q);
    }
    // Boucles : hélice autour de la mèche guide.
    if (S.curl > 0) {
      const ph = rand() * Math.PI * 2, period = S.period * (0.8 + 0.4 * rand());
      let arc = 0;
      const base = pts.map(v => v.clone());
      for (let i = 1; i < pts.length; i++) {
        arc += base[i].distanceTo(base[i - 1]);
        const t = new THREE.Vector3().subVectors(base[Math.min(i + 1, base.length - 1)], base[i - 1]).normalize();
        const out = new THREE.Vector3().subVectors(base[i], C).normalize();
        const s = new THREE.Vector3().crossVectors(t, out).normalize();
        const b = new THREE.Vector3().crossVectors(s, t);
        side[i] = s;
        const a = ph + arc / period * Math.PI * 2, amp = S.curl * smoothstep(0, 2.5, arc);
        pts[i].addScaledVector(s, Math.cos(a) * amp).addScaledVector(b, Math.sin(a) * amp);
        col.push(pts[i], 0.15 + layer * S.vol * 0.5, true);
      }
    }
    strands.push({ pts, side, layer });
  }
  return finish(strands, S, rand, head, { pivot: new THREE.Vector3(0, -1, -4.5), style });
}

// Rubans : un quad par segment, posé à plat sur la chevelure (normale vers l'extérieur).
function finish(strands, S, rand, head, info) {
  const C = head.C;
  let nv = 0, ni = 0;
  for (const s of strands) { nv += s.pts.length * 2; ni += (s.pts.length - 1) * 6; }
  const P = new Float32Array(nv * 3), N = new Float32Array(nv * 3), UV = new Float32Array(nv * 2), COL = new Float32Array(nv * 3), HANG = new Float32Array(nv);
  const I = new Uint32Array(ni);
  let v = 0, ix = 0;
  const t = new THREE.Vector3(), out = new THREE.Vector3(), sd = new THREE.Vector3(), body = new THREE.Vector3();
  for (const s of strands) {
    const pts = s.pts, n = pts.length;
    const u0 = rand() * 0.55, uw = 0.45;
    const shade = 0.82 + 0.18 * rand();
    const w = S.w * (0.8 + 0.4 * rand());
    let total = 0;
    for (let i = 1; i < n; i++) total += pts[i].distanceTo(pts[i - 1]);
    let arc = 0;
    const v0 = v;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      if (i > 0) arc += p.distanceTo(pts[i - 1]);
      const f = total > 0 ? arc / total : 0;
      t.subVectors(pts[Math.min(i + 1, n - 1)], pts[Math.max(i - 1, 0)]).normalize();
      out.subVectors(p, C).normalize();
      const bl = smoothstep(-4, -12, p.y);
      if (bl > 0) { body.set(p.x, 0, p.z + 3.5).normalize(); out.lerp(body, bl).normalize(); }
      if (s.side && s.side[i]) sd.copy(s.side[i]);
      else sd.crossVectors(t, out);
      if (sd.lengthSq() < 1e-8) sd.set(1, 0, 0);
      sd.normalize();
      const ww = w * (1 - 0.65 * Math.pow(f, 1.4)) * 0.5;
      for (let e = 0; e < 2; e++) {
        const k = e ? ww : -ww, o = v * 3;
        P[o] = p.x + sd.x * k; P[o + 1] = p.y + sd.y * k; P[o + 2] = p.z + sd.z * k;
        N[o] = out.x; N[o + 1] = out.y; N[o + 2] = out.z;
        UV[v * 2] = u0 + (e ? uw : 0); UV[v * 2 + 1] = f;
        // Racines plus sombres (profondeur), légère variation d'une mèche à l'autre.
        const c = shade * (0.5 + 0.5 * smoothstep(0, Math.min(0.35, 3 / Math.max(total, 1)), f)) * (0.85 + 0.15 * s.layer);
        COL[o] = c; COL[o + 1] = c; COL[o + 2] = c;
        HANG[v] = info.style === 'ponytail'
          ? (i >= (s.tailStart ?? n) ? smoothstep(0, 10, arc - (s.tailArc ?? 0)) : 0)
          : smoothstep(-3, -15, p.y);
        v++;
      }
      if (i === s.tailStart) s.tailArc = arc;
    }
    for (let i = 0; i < n - 1; i++) {
      const a = v0 + i * 2, b = a + 1, c = a + 2, dd = a + 3;
      I[ix++] = a; I[ix++] = b; I[ix++] = c;
      I[ix++] = b; I[ix++] = dd; I[ix++] = c;
    }
  }
  // Recalcul du poids de la queue de cheval maintenant que tailArc est connu.
  if (info.style === 'ponytail') {
    let vv = 0;
    for (const s of strands) {
      let arc = 0;
      for (let i = 0; i < s.pts.length; i++) {
        if (i > 0) arc += s.pts[i].distanceTo(s.pts[i - 1]);
        const h = i >= s.tailStart ? smoothstep(0, 8, arc - s.tailArc) : 0;
        HANG[vv++] = h; HANG[vv++] = h;
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(UV, 2));
  g.setAttribute('color', new THREE.BufferAttribute(COL, 3));
  g.setAttribute('hang', new THREE.BufferAttribute(HANG, 1));
  g.setIndex(new THREE.BufferAttribute(I, 1));
  g.computeBoundingSphere();
  return { geometry: g, pivot: info.pivot, tie: info.tie || null };
}

// ------------------------------------------------------------------ matériaux
// Les longueurs « pendantes » tournent autour du pivot pour rester dans le sens de la gravité.
const HANG_VERT = [
  'attribute float hang;',
  'uniform vec4 hangQ;',
  'uniform vec3 hangPivot;',
  'vec3 hangRot( vec3 v, float w ) {',
  '  vec4 q = normalize( mix( vec4( 0.0, 0.0, 0.0, 1.0 ), hangQ, w ) );',
  '  return v + 2.0 * cross( q.xyz, cross( q.xyz, v ) + q.w * v );',
  '}',
].join('\n');

function patch(mat, uniforms) {
  mat.onBeforeCompile = sh => {
    sh.uniforms.hangQ = uniforms.hangQ;
    sh.uniforms.hangPivot = uniforms.hangPivot;
    sh.vertexShader = HANG_VERT + '\n' + sh.vertexShader
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = hangRot( objectNormal, hang );')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = hangPivot + hangRot( transformed - hangPivot, hang );');
    // Les deux faces d'une mèche gardent la normale « extérieure » de la chevelure (pas de reflets parasites).
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>',
      '#include <normal_fragment_begin>\n#ifdef HAIR_KEEP_NORMAL\nnormal = normalize( vNormal );\n#endif');
  };
  mat.customProgramCacheKey = () => 'hair-hang';
}

export function makeHairMaterials() {
  const uniforms = { hangQ: { value: new THREE.Vector4(0, 0, 0, 1) }, hangPivot: { value: new THREE.Vector3() } };
  const tex = strandTexture();
  const strands = new THREE.MeshPhysicalMaterial({
    name: 'Hair_Strands', map: tex, vertexColors: true, side: THREE.DoubleSide,
    alphaTest: 0.38, alphaToCoverage: true,
    roughness: 0.6, metalness: 0, specularIntensity: 0.3, envMapIntensity: 0.6,
  });
  strands.defines = { ...strands.defines, HAIR_KEEP_NORMAL: '' };
  patch(strands, uniforms);
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: tex, alphaTest: 0.38, side: THREE.DoubleSide });
  patch(depth, uniforms);
  return { strands, depth, uniforms };
}

// Petit ressort sur la direction de la gravité vue depuis la tête.
export class HangSpring {
  constructor() {
    this.g = new THREE.Vector3(0, -1, 0);
    this.v = new THREE.Vector3();
    this.q = new THREE.Quaternion();
    this._t = new THREE.Vector3();
    this._wq = new THREE.Quaternion();
  }
  update(obj, dt, out) {
    obj.getWorldQuaternion(this._wq);
    const target = this._t.set(0, -1, 0).applyQuaternion(this._wq.invert());
    dt = Math.min(dt, 0.05);
    const acc = target.clone().sub(this.g).multiplyScalar(60).addScaledVector(this.v, -9);
    this.v.addScaledVector(acc, dt);
    this.g.addScaledVector(this.v, dt).normalize();
    this.q.setFromUnitVectors(new THREE.Vector3(0, -1, 0), this.g);
    // Limite à ~70°.
    const ang = 2 * Math.acos(Math.min(1, Math.abs(this.q.w)));
    if (ang > 1.2) this.q.slerp(new THREE.Quaternion(), 1 - 1.2 / ang);
    out.set(this.q.x, this.q.y, this.q.z, this.q.w);
  }
}
