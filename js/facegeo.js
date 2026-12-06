// Géométrie du visage : topologie du maillage canonique MediaPipe (468 points),
// alignement (méthode de Horn) et conversion des points détectés en forme 3D locale.
// Aucune dépendance : utilisable dans le navigateur comme dans Node (tests).

// Points peu affectés par les expressions : servent à estimer la pose de la tête.
export const STABLE = [
  10, 151, 9, 8, 168, 6, 197, 195, 5, 4, 1, 33, 133, 263, 362, 234, 454, 127, 356,
  93, 323, 116, 345, 50, 280, 103, 332, 67, 297, 109, 338, 21, 251, 54, 284, 162, 389,
];

// Paupières : [haut, bas] pour le clignement.
export const EYELID_PAIRS = [
  [161, 163], [160, 144], [159, 145], [158, 153], [157, 154], [246, 7], [173, 155],
  [388, 390], [387, 373], [386, 374], [385, 380], [384, 381], [466, 249], [398, 382],
];

export function parseTopology(objText) {
  const v = [], vt = [], faces = [];
  for (const raw of objText.split(/\r?\n/)) {
    const p = raw.trim().split(/\s+/);
    if (p[0] === 'v') v.push(+p[1], +p[2], +p[3]);
    else if (p[0] === 'vt') vt.push(+p[1], +p[2]);
    else if (p[0] === 'f') faces.push(p.slice(1, 4).map(s => s.split('/').map(n => parseInt(n, 10) - 1)));
  }
  const N = v.length / 3;
  const canon = new Float32Array(v);
  const uv = new Float32Array(N * 2);
  const tris = new Uint16Array(faces.length * 3);
  faces.forEach((f, i) => f.forEach(([vi, ti], k) => {
    tris[i * 3 + k] = vi;
    uv[vi * 2] = vt[ti * 2];
    uv[vi * 2 + 1] = vt[ti * 2 + 1];
  }));

  // Arêtes, voisinage, bord.
  const key = (a, b) => (a < b ? a * 4096 + b : b * 4096 + a);
  const edgeCount = new Map();
  const nbrs = Array.from({ length: N }, () => new Set());
  for (let i = 0; i < tris.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = tris[i + k], b = tris[i + (k + 1) % 3];
      edgeCount.set(key(a, b), (edgeCount.get(key(a, b)) || 0) + 1);
      nbrs[a].add(b); nbrs[b].add(a);
    }
  }
  // Bord orienté selon l'enroulement des triangles : boucle cohérente.
  const next = new Map();
  for (let i = 0; i < tris.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = tris[i + k], b = tris[i + (k + 1) % 3];
      if (edgeCount.get(key(a, b)) === 1) next.set(a, b);
    }
  }
  const start = next.keys().next().value;
  const loop = [start];
  for (let c = next.get(start); c !== start; c = next.get(c)) loop.push(c);

  // Distance (en anneaux) au bord : sert au fondu peau / texture.
  const dist = new Int32Array(N).fill(-1);
  let q = loop.slice();
  loop.forEach(i => { dist[i] = 0; });
  while (q.length) {
    const nq = [];
    for (const a of q) for (const b of nbrs[a]) if (dist[b] < 0) { dist[b] = dist[a] + 1; nq.push(b); }
    q = nq;
  }
  const edge = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const t = Math.min(Math.max(dist[i], 0) / 4, 1);
    edge[i] = t * t * (3 - 2 * t);
  }

  // Symétrique gauche/droite de chaque point (pour l'effet miroir).
  const mirror = new Uint16Array(N);
  for (let i = 0; i < N; i++) {
    const x = -canon[i * 3], y = canon[i * 3 + 1], z = canon[i * 3 + 2];
    let best = i, bd = Infinity;
    for (let j = 0; j < N; j++) {
      const dx = canon[j * 3] - x, dy = canon[j * 3 + 1] - y, dz = canon[j * 3 + 2] - z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bd) { bd = d; best = j; }
    }
    mirror[i] = best;
  }

  return { N, canon, uv, tris, loop, edge, mirror };
}

// Points MediaPipe normalisés -> repère caméra (x droite, y haut, z vers la caméra), en pixels.
export function landmarksToP(lms, W, H, out = new Float32Array(468 * 3)) {
  for (let i = 0; i < 468; i++) {
    const l = lms[i];
    out[i * 3] = (l.x - 0.5) * W;
    out[i * 3 + 1] = (0.5 - l.y) * H;
    out[i * 3 + 2] = -l.z * W;
  }
  return out;
}

function jacobiMaxEigenvector4(a) {
  const A = a.slice();
  const V = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let r = p + 1; r < 4; r++) off += A[p * 4 + r] ** 2;
    if (off < 1e-20) break;
    for (let p = 0; p < 3; p++) {
      for (let r = p + 1; r < 4; r++) {
        const apq = A[p * 4 + r];
        if (Math.abs(apq) < 1e-30) continue;
        const theta = (A[r * 4 + r] - A[p * 4 + p]) / (2 * apq);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 4; k++) {
          const akp = A[k * 4 + p], akq = A[k * 4 + r];
          A[k * 4 + p] = c * akp - s * akq;
          A[k * 4 + r] = s * akp + c * akq;
        }
        for (let k = 0; k < 4; k++) {
          const apk = A[p * 4 + k], aqk = A[r * 4 + k];
          A[p * 4 + k] = c * apk - s * aqk;
          A[r * 4 + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 4; k++) {
          const vkp = V[k * 4 + p], vkq = V[k * 4 + r];
          V[k * 4 + p] = c * vkp - s * vkq;
          V[k * 4 + r] = s * vkp + c * vkq;
        }
      }
    }
  }
  let m = 0;
  for (let i = 1; i < 4; i++) if (A[i * 4 + i] > A[m * 4 + m]) m = i;
  return [V[m], V[4 + m], V[8 + m], V[12 + m]];
}

// Similitude (rotation R, échelle s) qui envoie le modèle canonique sur les points observés P.
export function alignToCanonical(canon, P, subset = STABLE) {
  const n = subset.length;
  let ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0;
  for (const i of subset) {
    ax += canon[i * 3]; ay += canon[i * 3 + 1]; az += canon[i * 3 + 2];
    bx += P[i * 3]; by += P[i * 3 + 1]; bz += P[i * 3 + 2];
  }
  ax /= n; ay /= n; az /= n; bx /= n; by /= n; bz /= n;
  let Sxx = 0, Sxy = 0, Sxz = 0, Syx = 0, Syy = 0, Syz = 0, Szx = 0, Szy = 0, Szz = 0, aa = 0;
  for (const i of subset) {
    const a0 = canon[i * 3] - ax, a1 = canon[i * 3 + 1] - ay, a2 = canon[i * 3 + 2] - az;
    const b0 = P[i * 3] - bx, b1 = P[i * 3 + 1] - by, b2 = P[i * 3 + 2] - bz;
    Sxx += a0 * b0; Sxy += a0 * b1; Sxz += a0 * b2;
    Syx += a1 * b0; Syy += a1 * b1; Syz += a1 * b2;
    Szx += a2 * b0; Szy += a2 * b1; Szz += a2 * b2;
    aa += a0 * a0 + a1 * a1 + a2 * a2;
  }
  const N = [
    Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx,
    Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz,
    Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy,
    Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz,
  ];
  let [w, x, y, z] = jacobiMaxEigenvector4(N);
  const qn = Math.hypot(w, x, y, z) || 1;
  w /= qn; x /= qn; y /= qn; z /= qn;
  if (w < 0) { w = -w; x = -x; y = -y; z = -z; }
  const R = [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ]; // ligne par ligne
  let num = 0;
  for (const i of subset) {
    const a0 = canon[i * 3] - ax, a1 = canon[i * 3 + 1] - ay, a2 = canon[i * 3 + 2] - az;
    const b0 = P[i * 3] - bx, b1 = P[i * 3 + 1] - by, b2 = P[i * 3 + 2] - bz;
    num += b0 * (R[0] * a0 + R[1] * a1 + R[2] * a2)
         + b1 * (R[3] * a0 + R[4] * a1 + R[5] * a2)
         + b2 * (R[6] * a0 + R[7] * a1 + R[8] * a2);
  }
  const s = num / aa;
  return { q: [x, y, z, w], R, s, cA: [ax, ay, az], cB: [bx, by, bz] };
}

// Points observés -> forme dans le repère canonique (en cm), sans la pose de la tête.
export function toLocalShape(P, al, out = new Float32Array(468 * 3)) {
  const { R, s, cA, cB } = al;
  for (let i = 0; i < 468; i++) {
    const d0 = P[i * 3] - cB[0], d1 = P[i * 3 + 1] - cB[1], d2 = P[i * 3 + 2] - cB[2];
    out[i * 3] = (R[0] * d0 + R[3] * d1 + R[6] * d2) / s + cA[0];
    out[i * 3 + 1] = (R[1] * d0 + R[4] * d1 + R[7] * d2) / s + cA[1];
    out[i * 3 + 2] = (R[2] * d0 + R[5] * d1 + R[8] * d2) / s + cA[2];
  }
  return out;
}

// Lacet / tangage (degrés) : direction du nez dans le repère caméra.
export function headAngles(al) {
  const fx = al.R[2], fy = al.R[5], fz = al.R[8];
  return {
    yaw: Math.atan2(fx, fz) * 180 / Math.PI,
    pitch: Math.atan2(fy, Math.hypot(fx, fz)) * 180 / Math.PI,
  };
}

// Version miroir d'une forme (gauche <-> droite).
export function mirrorShape(src, mirror, out = new Float32Array(src.length)) {
  for (let i = 0; i < 468; i++) {
    const j = mirror[i];
    out[i * 3] = -src[j * 3];
    out[i * 3 + 1] = src[j * 3 + 1];
    out[i * 3 + 2] = src[j * 3 + 2];
  }
  return out;
}
