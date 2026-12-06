// Mains articulées : paume arrondie, quatre doigts et un pouce à trois phalanges chacun.
// Repère d'une main (os « Hand ») : le poignet à l'origine, la main pend vers -y,
// la paume regarde vers le corps (-x pour la main gauche, +x pour la droite), le pouce vers l'avant (+z).
import * as THREE from 'three';

// Membre effilé aux extrémités arrondies, de l'articulation (y=0) jusqu'à y=-len.
export function limb(r0, r1, len, mat, radial = 24, cap = 8) {
  const pts = [];
  for (let i = 0; i <= cap; i++) { const a = i / cap * Math.PI / 2; pts.push(new THREE.Vector2(r0 * Math.sin(a), r0 * Math.cos(a))); }
  for (let i = 1; i <= 6; i++) { const t = i / 6; pts.push(new THREE.Vector2(r0 + (r1 - r0) * t + Math.sin(t * Math.PI) * 0.06 * (r0 + r1), -len * t)); }
  for (let i = 1; i <= cap; i++) { const a = i / cap * Math.PI / 2; pts.push(new THREE.Vector2(Math.max(r1 * Math.cos(a), 1e-4), -len - r1 * Math.sin(a))); }
  pts[pts.length - 1].x = 0;
  pts.reverse(); // de bas en haut : normales vers l'extérieur
  const m = new THREE.Mesh(new THREE.LatheGeometry(pts, radial), mat);
  m.castShadow = true;
  return m;
}

// Pavé aux arêtes arrondies (rayon r).
function roundedBox(w, h, d, r, seg = 6) {
  const g = new THREE.BoxGeometry(w, h, d, seg, seg, seg);
  const p = g.attributes.position, hw = w / 2 - r, hh = h / 2 - r, hd = d / 2 - r;
  const v = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    c.set(Math.max(-hw, Math.min(hw, v.x)), Math.max(-hh, Math.min(hh, v.y)), Math.max(-hd, Math.min(hd, v.z)));
    v.sub(c).normalize().multiplyScalar(r).add(c);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

// Doigts : pouce, index, majeur, annulaire, auriculaire.
// base : position de l'articulation (main gauche) ; len : phalanges ; r : rayons ; spread : écartement (rad).
const FINGERS = [
  { name: 'Thumb', base: [-0.45, -2.6, 2.5], len: [3.6, 2.9, 2.5], r: [1.2, 1.0, 0.9], thumb: true },
  { name: 'Index', base: [0.1, -9.1, 2.75], len: [3.4, 2.2, 1.9], r: [0.86, 0.8, 0.72], spread: -0.07 },
  { name: 'Middle', base: [0.1, -9.4, 0.95], len: [3.8, 2.5, 2.0], r: [0.9, 0.83, 0.74], spread: 0 },
  { name: 'Ring', base: [0.1, -9.2, -0.85], len: [3.5, 2.3, 1.9], r: [0.84, 0.78, 0.7], spread: 0.06 },
  { name: 'Pinky', base: [0.05, -8.7, -2.55], len: [2.8, 1.8, 1.7], r: [0.74, 0.68, 0.62], spread: 0.15 },
];

// Postures : angles de flexion (rad) des trois articulations de chaque doigt, pouce en premier.
export const HAND_POSES = {
  relaxed: [[0.05, 0.12, 0.1], [0.22, 0.35, 0.2], [0.3, 0.45, 0.25], [0.36, 0.5, 0.28], [0.42, 0.55, 0.3]],
  open: [[0.0, 0.05, 0.05], [0.03, 0.05, 0.03], [0.03, 0.05, 0.03], [0.04, 0.06, 0.04], [0.05, 0.07, 0.05]],
  fist: [[0.5, 0.7, 0.6], [1.45, 1.6, 0.9], [1.5, 1.65, 0.9], [1.5, 1.65, 0.9], [1.45, 1.6, 0.9]],
};

export function buildHand(sx, mat, side) {
  const root = new THREE.Group();
  root.name = 'Hand_' + side;
  // Paume : plus étroite et plus fine vers le poignet, bombée au milieu.
  const pg = roundedBox(2.9, 9.2, 7.6, 1.3, 8);
  const pp = pg.attributes.position;
  for (let i = 0; i < pp.count; i++) {
    const y = pp.getY(i), z = pp.getZ(i), x = pp.getX(i);
    const t = Math.min(1, Math.max(0, (4.6 - y) / 9.2)); // 0 au poignet, 1 aux jointures
    const zf = 0.78 + 0.22 * Math.min(1, t / 0.55);
    const bulge = 1 + 0.18 * (1 - Math.min(1, (z / 3.8) ** 2)) * Math.sin(Math.PI * t);
    pp.setXYZ(i, x * (0.85 + 0.15 * t) * bulge, y, z * zf);
  }
  pg.computeVertexNormals();
  const palm = new THREE.Mesh(pg, mat);
  palm.name = 'Palm_' + side;
  palm.position.set(0, -5.0, 0.2);
  palm.castShadow = true;
  root.add(palm);
  // Raccord poignet / paume.
  const wrist = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), mat);
  wrist.scale.set(1.7, 1.6, 2.9);
  wrist.position.set(0, -0.9, 0);
  wrist.castShadow = true;
  root.add(wrist);

  const joints = [];
  for (const f of FINGERS) {
    let parent = root;
    const chain = [];
    for (let k = 0; k < 3; k++) {
      const g = new THREE.Group();
      g.name = f.name + (k + 1) + '_' + side;
      if (k === 0) g.position.set(sx * f.base[0], f.base[1], f.base[2]);
      else g.position.set(0, -f.len[k - 1], 0);
      parent.add(g);
      const rEnd = k < 2 ? f.r[k + 1] : f.r[k] * 0.82;
      const m = limb(f.r[k], rEnd, Math.max(0.2, f.len[k] - rEnd * (k < 2 ? 0.6 : 1)), mat, 14, 5);
      m.name = 'Phalanx_' + g.name;
      g.add(m);
      chain.push(g);
      parent = g;
    }
    // Orientation de repos de la base du doigt.
    const base = new THREE.Quaternion();
    if (f.thumb) base.setFromEuler(new THREE.Euler(-0.42, sx * 0.5, -sx * 0.06, 'XYZ'));
    else base.setFromEuler(new THREE.Euler(f.spread, 0, 0));
    joints.push({ chain, base, thumb: !!f.thumb });
  }
  const q = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1);
  // angles : tableau de 5 x 3 angles de flexion (rad).
  const setPose = angles => {
    joints.forEach((j, i) => {
      for (let k = 0; k < 3; k++) {
        q.setFromAxisAngle(Z, -sx * angles[i][k]);
        if (k === 0) j.chain[0].quaternion.copy(j.base).multiply(q);
        else j.chain[k].quaternion.copy(q);
      }
    });
  };
  setPose(HAND_POSES.relaxed);
  return { root, setPose };
}
