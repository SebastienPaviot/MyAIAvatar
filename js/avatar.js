// L'avatar : tête (visage scanné + crâne reconstruit), cheveux, oreilles, corps stylisé,
// animations prédéfinies et reprise des mouvements de la webcam.
import * as THREE from 'three';
import { EYELID_PAIRS } from './facegeo.js';
import { buildStrands, makeHairMaterials, HangSpring, STRAND_STYLES } from './hair.js';
import { limb, buildHand, HAND_POSES } from './hands.js';

const DOWN = new THREE.Vector3(0, -1, 0);
const NR = 12;                                   // anneaux du crâne entre visage et nuque
const HEAD_C = new THREE.Vector3(0, 1.0, -3.2);  // centre approximatif du crâne (cm, repère canonique)
const BACK = new THREE.Vector3(0, 0.6, -10.2);   // pôle arrière, relatif au centre
const NECK_PIVOT = new THREE.Vector3(0, -7.5, -3.5);
// Bouche (indices MediaPipe) : lèvres intérieures et commissures.
const LIP_UPPER_IN = [191, 80, 81, 82, 13, 312, 311, 310, 415];
const LIP_LOWER_IN = [95, 88, 178, 87, 14, 317, 402, 318, 324];
const MOUTH_CORNERS = [78, 308, 61, 291];
const JAW_MAX = 0.3;                             // ouverture maximale de la mâchoire (rad)

export const DEFAULT_SETTINGS = {
  skin: '#c99a7d', hair: '#3a2a20', top: '#3b6fd8', bottom: '#2d3a52', shoes: '#222222',
  hairStyle: 'none', fringe: false, hairSuggest: null, sleeves: 'short', build: 1.0, headScale: 1.0,
};

function smoothstep(a, b, x) {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}

// Cheveux très courts : la coque devient un semis de petits points (repousse) au lieu d'un bonnet uni.
function stubbleMaterial(mat) {
  mat.userData.stubble = { value: 0 };
  mat.onBeforeCompile = sh => {
    sh.uniforms.stubble = mat.userData.stubble;
    const NL = String.fromCharCode(10);
    sh.vertexShader = 'varying vec3 vObjPos;' + NL + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>' + NL + 'vObjPos = position;');
    sh.fragmentShader = ['varying vec3 vObjPos;', 'uniform float stubble;', ''].join(NL) + sh.fragmentShader.replace('#include <clipping_planes_fragment>', [
      '#include <clipping_planes_fragment>',
      'if ( stubble > 0.5 ) {',
      '  vec3 cell = floor( vObjPos * 7.0 );',
      '  float h = fract( sin( dot( cell, vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );',
      '  if ( h < 0.42 ) discard;',
      '}',
    ].join(NL));
  };
  mat.customProgramCacheKey = () => 'stubble';
  return mat;
}

export class Avatar {
  constructor(topo) {
    this.topo = topo;
    this.settings = { ...DEFAULT_SETTINGS };
    this.mode = 'idle';
    this.root = new THREE.Group();
    this.root.name = 'MyAIAvatar';

    const std = o => new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0, ...o });
    const hm = makeHairMaterials();
    this.hairUniforms = hm.uniforms;
    this.hairDepth = hm.depth;
    this.hang = new HangSpring();
    this.mats = {
      strands: hm.strands,
      face: std({ roughness: 0.6, name: 'Face' }),
      skin: std({ name: 'Skin' }),
      scalp: std({ roughness: 0.6, vertexColors: true, name: 'Scalp' }),
      hair: stubbleMaterial(std({ roughness: 0.95, name: 'Hair_Base' })),
      top: std({ roughness: 0.8, name: 'Top' }),
      bottom: std({ roughness: 0.85, name: 'Bottom' }),
      shoes: std({ roughness: 0.5, name: 'Shoes' }),
    };

    this.neutral = new Float32Array(topo.canon);
    this.shape = new Float32Array(topo.canon);
    this.liveShape = null;
    this.blinkT = 2;
    this.mouth = { jaw: 0, round: 0, wide: 0 };
    this.mouthTarget = { jaw: 0, round: 0, wide: 0 };
    this._shapeDirty = true;

    this._buildSkeleton();
    this._buildHead();
    this._buildBody();
    this.applySettings(this.settings);
    this._updateHead();
  }

  // ---------------------------------------------------------------- squelette
  _buildSkeleton() {
    const b = this.bones = {};
    const j = (name, parent, x, y, z) => {
      const o = new THREE.Group(); o.name = name; o.position.set(x, y, z); parent.add(o); b[name] = o; return o;
    };
    j('hips', this.root, 0, 92, 0);
    j('spine', b.hips, 0, 3, 0);
    j('neck', b.spine, 0, 50, 0);
    j('head', b.neck, 0, 7, 0);
    j('lUp', b.spine, 17.5, 44, 0);
    j('lFo', b.lUp, 0, -28, 0);
    j('lHand', b.lFo, 0, -25, 0);
    j('rUp', b.spine, -17.5, 44, 0);
    j('rFo', b.rUp, 0, -28, 0);
    j('rHand', b.rFo, 0, -25, 0);
    j('lTh', b.hips, 8.5, -3, 0);
    j('lSh', b.lTh, 0, -42, 0);
    j('lFoot', b.lSh, 0, -42, 0);
    j('rTh', b.hips, -8.5, -3, 0);
    j('rSh', b.rTh, 0, -42, 0);
    j('rFoot', b.rSh, 0, -42, 0);
    this.animated = ['hips', 'spine', 'neck', 'head', 'lUp', 'lFo', 'lHand', 'rUp', 'rFo', 'rHand', 'lTh', 'lSh', 'rTh', 'rSh'];
    this.target = Object.fromEntries(this.animated.map(n => [n, new THREE.Quaternion()]));
    this.hipsY = 92;
  }

  // ------------------------------------------------------------------- tête
  _buildHead() {
    const t = this.topo, L = t.loop, nb = L.length;
    this.headInner = new THREE.Group();
    this.headInner.name = 'Head';
    this.headInner.position.copy(NECK_PIVOT).multiplyScalar(-1);
    this.bones.head.add(this.headInner);

    const nV = 468 + nb * NR + 1;
    this.nHeadV = nV;
    const ring = (r, k) => (r === 0 ? L[k % nb] : 468 + (r - 1) * nb + (k % nb));
    const pole = nV - 1;
    const loft = [];
    for (let r = 0; r < NR; r++) {
      for (let k = 0; k < nb; k++) {
        const a = ring(r, k), b = ring(r, k + 1), c = ring(r + 1, k), d = ring(r + 1, k + 1);
        loft.push(a, c, b, b, c, d);
      }
    }
    for (let k = 0; k < nb; k++) loft.push(ring(NR, k), pole, ring(NR, k + 1));

    const geo = new THREE.BufferGeometry();
    const pos = new THREE.BufferAttribute(new Float32Array(nV * 3), 3);
    pos.setUsage(THREE.DynamicDrawUsage);
    const uv = new Float32Array(nV * 2);
    uv.set(t.uv);
    for (let r = 1; r <= NR; r++) for (let k = 0; k < nb; k++) {
      const i = ring(r, k), s = L[k];
      uv[i * 2] = t.uv[s * 2]; uv[i * 2 + 1] = t.uv[s * 2 + 1];
    }
    uv[pole * 2] = 0.5; uv[pole * 2 + 1] = 0.5;
    geo.setAttribute('position', pos);
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nV * 3), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(nV * 3).fill(1), 3));
    // Sans les triangles qui ferment la bouche entre les lèvres intérieures : l'intérieur se voit quand elle s'ouvre.
    const lips = new Set([...LIP_UPPER_IN, ...LIP_LOWER_IN, 78, 308]);
    const faceIdx = [];
    for (let i = 0; i < t.tris.length; i += 3) {
      const a = t.tris[i], b = t.tris[i + 1], c = t.tris[i + 2];
      if (!(lips.has(a) && lips.has(b) && lips.has(c))) faceIdx.push(a, b, c);
    }
    geo.setIndex(faceIdx.concat(loft));
    geo.addGroup(0, faceIdx.length, 0);
    geo.addGroup(faceIdx.length, loft.length, 1);
    this.headGeo = geo;
    this.ringIndex = ring;
    this.pole = pole;

    // Vérifie l'orientation du crâne (normales vers l'extérieur).
    this._computeLoft(t.canon);
    const p = pos.array, ia = loft[0] * 3, ib = loft[1] * 3, ic = loft[2] * 3;
    const u = new THREE.Vector3(p[ib] - p[ia], p[ib + 1] - p[ia + 1], p[ib + 2] - p[ia + 2]);
    const v = new THREE.Vector3(p[ic] - p[ia], p[ic + 1] - p[ia + 1], p[ic + 2] - p[ia + 2]);
    const n = u.cross(v);
    const out = new THREE.Vector3(p[ia], p[ia + 1], p[ia + 2]).sub(HEAD_C);
    if (n.dot(out) < 0) {
      for (let i = 0; i < loft.length; i += 3) { const s = loft[i + 1]; loft[i + 1] = loft[i + 2]; loft[i + 2] = s; }
      geo.setIndex(faceIdx.concat(loft));
    }

    this.headMesh = new THREE.Mesh(geo, [this.mats.face, this.mats.scalp]);
    this.headMesh.name = 'Head_Face';
    this.headMesh.castShadow = true;
    this.headMesh.frustumCulled = false;
    this.headInner.add(this.headMesh);

    // Coque de cheveux : mêmes sommets que le crâne (bord du visage compris).
    const hv = [];
    for (let r = 0; r <= NR; r++) for (let k = 0; k < nb; k++) hv.push(ring(r, k));
    hv.push(pole);
    this.hairVerts = hv;
    const remap = new Map(hv.map((h, i) => [h, i]));
    const hairIdx = loft.map(i => remap.get(i));
    const hg = new THREE.BufferGeometry();
    const hp = new THREE.BufferAttribute(new Float32Array(hv.length * 3), 3);
    hp.setUsage(THREE.DynamicDrawUsage);
    hg.setAttribute('position', hp);
    hg.setIndex(hairIdx);
    this.hairGeo = hg;
    this.hairMask = new Float32Array(hv.length);
    this.hairMesh = new THREE.Mesh(hg, this.mats.hair);
    this.hairMesh.name = 'Hair_Base';
    this.hairMesh.castShadow = true;
    this.hairMesh.frustumCulled = false;
    this.headInner.add(this.hairMesh);

    // Mèches (reconstruites quand la coiffure ou le visage change).
    this.rootTris = Uint32Array.from(loft);
    this.radialIdx = Uint32Array.from(faceIdx.concat(loft));
    this.strandMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.mats.strands);
    this.strandMesh.name = 'Hair';
    this.strandMesh.castShadow = true;
    this.strandMesh.frustumCulled = false;
    this.strandMesh.customDepthMaterial = this.hairDepth;
    this.headInner.add(this.strandMesh);
    this.hairTie = new THREE.Mesh(new THREE.TorusGeometry(1.25, 0.42, 10, 24), new THREE.MeshStandardMaterial({ color: 0x1d1d22, roughness: 0.6, name: 'Hair_Tie' }));
    this.hairTie.name = 'Hair_Tie';
    this.hairTie.visible = false;
    this.headInner.add(this.hairTie);
    this._strandKey = '';

    // Oreilles.
    const earGeo = new THREE.SphereGeometry(1, 16, 12);
    this.ears = [1, -1].map(sx => {
      const e = new THREE.Mesh(earGeo, this.mats.skin);
      e.name = sx > 0 ? 'Ear_L' : 'Ear_R';
      e.scale.set(0.9, 3.0, 1.9);
      e.position.set(sx * 7.5, 0.4, -4.3);
      e.rotation.y = sx * 0.35;
      e.castShadow = true;
      this.headInner.add(e);
      return e;
    });

    // Intérieur de la bouche : cavité sombre, dents, langue (visibles quand la bouche s'ouvre).
    const dark = new THREE.MeshStandardMaterial({ color: 0x2a0c10, roughness: 1, side: THREE.BackSide, name: 'Mouth_Inside' });
    const teethMat = new THREE.MeshStandardMaterial({ color: 0xe8e2d6, roughness: 0.35, side: THREE.DoubleSide, name: 'Teeth' });
    const tongueMat = new THREE.MeshStandardMaterial({ color: 0x9c4a52, roughness: 0.6, name: 'Tongue' });
    this.mouthCavity = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), dark);
    this.mouthCavity.name = 'Mouth_Inside';
    this.jawGroup = new THREE.Group();
    this.jawGroup.name = 'Jaw';
    this.jawOffset = new THREE.Group();
    this.jawGroup.add(this.jawOffset);
    this.teethTop = new THREE.Mesh(new THREE.BufferGeometry(), teethMat);
    this.teethTop.name = 'Teeth_Upper';
    this.teethBottom = new THREE.Mesh(new THREE.BufferGeometry(), teethMat);
    this.teethBottom.name = 'Teeth_Lower';
    this.tongue = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12), tongueMat);
    this.tongue.name = 'Tongue';
    this.jawOffset.add(this.teethBottom, this.tongue);
    this.headInner.add(this.mouthCavity, this.teethTop, this.jawGroup);
    this._setupMouth();
  }

  // Poids de déformation de la bouche et placement de l'intérieur, d'après le visage neutre.
  _setupMouth() {
    const N = this.neutral, P = i => new THREE.Vector3(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]);
    const up = P(13), lo = P(14), cl = P(78), cr = P(308);
    const M = up.clone().add(lo).multiplyScalar(0.5);
    const W = Math.max(1.2, Math.abs(cr.x - cl.x) / 2);
    const pivot = new THREE.Vector3(M.x, M.y + 2.3, M.z - 7.5);
    const upper = new Set(LIP_UPPER_IN), lower = new Set(LIP_LOWER_IN), corner = new Set(MOUTH_CORNERS);
    const idx = [], wj = [], wm = [];
    for (let i = 0; i < 468; i++) {
      const x = N[i * 3], y = N[i * 3 + 1], z = N[i * 3 + 2], ax = Math.abs(x - M.x);
      let j;
      if (corner.has(i)) j = 0.5;
      else if (upper.has(i)) j = 0;
      else if (lower.has(i)) j = 1;
      else {
        const h = 0.3 + 1.4 * smoothstep(W, 2.6 * W, ax);
        j = smoothstep(M.y + h, M.y - h, y);
      }
      const d = ((x - M.x) / (W * 1.6)) ** 2 + ((y - M.y) / 1.5) ** 2;
      const m = z > M.z - 3.5 ? Math.exp(-1.6 * d) : 0;
      if (j > 1e-3 || m > 1e-3) { idx.push(i); wj.push(j); wm.push(m); }
    }
    this._mouthRig = { idx, wj: Float32Array.from(wj), wm: Float32Array.from(wm), M, W, pivot,
      lever: lo.distanceTo(pivot), open0: up.y - lo.y };

    const zf = M.z - 0.5;
    this.mouthCavity.position.set(M.x, M.y - 0.9, M.z - 2.0);
    this.mouthCavity.scale.set(W * 1.2, 2.6, 1.8);
    const arch = (top, h) => {
      const R = W * 1.05, L = 2 * Math.asin(0.92);
      const g = new THREE.CylinderGeometry(R, R * 0.97, h, 24, 1, true, -L / 2, L);
      g.translate(M.x, top - h / 2, zf - R);
      return g;
    };
    this.teethTop.geometry.dispose();
    this.teethTop.geometry = arch(M.y + 0.4, 0.85);
    this.jawGroup.position.copy(pivot);
    this.jawOffset.position.copy(pivot).negate();
    this.teethBottom.geometry.dispose();
    this.teethBottom.geometry = arch(M.y - 0.1, 0.7);
    this.tongue.position.set(M.x, M.y - 1.15, M.z - 2.1);
    this.tongue.scale.set(W * 0.72, 0.45, 1.6);
  }

  // Forme de bouche voulue (parole) : { jaw, round, wide } entre 0 et 1, lissée dans update().
  setMouth(v) {
    const g = this.mouthTarget;
    g.jaw = v.jaw; g.round = v.round; g.wide = v.wide;
  }

  _stepMouth(dt) {
    const m = this.mouth, g = this.mouthTarget, k = 1 - Math.exp(-dt * 22);
    for (const key of ['jaw', 'round', 'wide']) {
      m[key] += (g[key] - m[key]) * k;
      if (Math.abs(m[key]) < 2e-3 && g[key] === 0) m[key] = 0;
    }
    const active = m.jaw + m.round + m.wide > 0;
    const changed = active || this._mouthWas;
    this._mouthWas = active;
    return changed;
  }

  _applyMouth(S) {
    const R = this._mouthRig, m = this.mouth;
    if (!R || m.jaw + m.round + m.wide === 0) return;
    const a = m.jaw * JAW_MAX, P = R.pivot, M = R.M;
    const sx = m.wide * 0.12 - m.round * 0.38, pz = m.round * 0.6;
    for (let k = 0; k < R.idx.length; k++) {
      const i = R.idx[k] * 3, j = R.wj[k], w = R.wm[k];
      let x = S[i], y = S[i + 1], z = S[i + 2];
      if (w > 0) {
        x = M.x + (x - M.x) * (1 + sx * w);
        z += pz * w;
      }
      if (j > 0 && a > 0) {
        const c = Math.cos(a * j), s = Math.sin(a * j), dy = y - P.y, dz = z - P.z;
        y = P.y + dy * c - dz * s;
        z = P.z + dy * s + dz * c;
      }
      S[i] = x; S[i + 1] = y; S[i + 2] = z;
    }
  }

  _computeLoft(face) {
    const pos = this.headGeo.attributes.position.array;
    pos.set(face.subarray(0, 468 * 3));
    const L = this.topo.loop, nb = L.length;
    const backDir = BACK.clone().normalize(), rB = BACK.length();
    const d0 = new THREE.Vector3(), dir = new THREE.Vector3();
    for (let k = 0; k < nb; k++) {
      const s = L[k] * 3;
      d0.set(face[s] - HEAD_C.x, face[s + 1] - HEAD_C.y, face[s + 2] - HEAD_C.z);
      const r0 = d0.length();
      d0.divideScalar(r0);
      const th = Math.acos(Math.min(Math.max(d0.dot(backDir), -1), 1));
      const sinT = Math.sin(th) || 1e-6;
      for (let r = 1; r <= NR; r++) {
        const t = Math.pow(r / (NR + 1), 1.1);
        const a = Math.sin((1 - t) * th) / sinT, b = Math.sin(t * th) / sinT;
        dir.set(d0.x * a + backDir.x * b, d0.y * a + backDir.y * b, d0.z * a + backDir.z * b).normalize();
        let rad = r0 + (rB - r0) * t + (1.0 + 1.0 * dir.y) * Math.sin(Math.PI * t);
        rad *= 1 - 0.14 * Math.max(0, -dir.y);
        const i = this.ringIndex(r, k) * 3;
        pos[i] = HEAD_C.x + dir.x * rad;
        pos[i + 1] = HEAD_C.y + dir.y * rad;
        pos[i + 2] = HEAD_C.z + dir.z * rad;
      }
    }
    const p = this.pole * 3;
    pos[p] = HEAD_C.x + backDir.x * rB; pos[p + 1] = HEAD_C.y + backDir.y * rB; pos[p + 2] = HEAD_C.z + backDir.z * rB;
  }

  _computeHairMask() {
    const pos = this.headGeo.attributes.position.array;
    const st = this.settings.hairStyle;
    const backY = { short: -4.5, buzz: -4, none: -3, afro: -4.5 }[st] ?? -6;
    this.hairVerts.forEach((h, i) => {
      const x = pos[h * 3], y = pos[h * 3 + 1], z = pos[h * 3 + 2];
      const hl = backY + (5.6 - backY) * smoothstep(-13, 3, z) + 0.8 * Math.abs(x) / 8;
      this.hairMask[i] = smoothstep(hl - 1.6, hl + 1.6, y);
    });
    this._updateScalpColors();
  }

  // Crâne : couleur de peau sans coupe ; sinon dégradé peau -> cheveux, pour une ligne des cheveux sans marches.
  _updateScalpColors() {
    const col = this.headGeo.attributes.color;
    const skin = new THREE.Color(this.settings.skin), hair = new THREE.Color(this.settings.hair), c = new THREE.Color();
    const st = this.settings.hairStyle, bald = st === 'none';
    if (STRAND_STYLES.includes(st)) hair.multiplyScalar(0.55);
    for (let i = 0; i < col.count; i++) col.setXYZ(i, skin.r, skin.g, skin.b);
    this.hairVerts.forEach((h, i) => {
      const m = bald ? 0
        : (st === 'buzz' ? 0.75 : 1) * smoothstep(0.15, 0.5, this.hairMask[i]);
      c.copy(skin).lerp(hair, m);
      col.setXYZ(h, c.r, c.g, c.b);
    });
    col.needsUpdate = true;
  }

  _updateHead() {
    this._computeLoft(this.shape);
    const g = this.headGeo;
    g.attributes.position.needsUpdate = true;
    g.computeVertexNormals();
    g.computeBoundingSphere();
    // Coque des cheveux.
    const thick = this.settings.hairStyle === 'buzz' ? 0.3 : 0.2;
    const pos = g.attributes.position.array, nrm = g.attributes.normal.array;
    const hp = this.hairGeo.attributes.position.array;
    this.hairVerts.forEach((h, i) => {
      const m = this.hairMask[i];
      const off = thick * m - 0.8 * (1 - m);
      hp[i * 3] = pos[h * 3] + nrm[h * 3] * off;
      hp[i * 3 + 1] = pos[h * 3 + 1] + nrm[h * 3 + 1] * off;
      hp[i * 3 + 2] = pos[h * 3 + 2] + nrm[h * 3 + 2] * off;
    });
    this.hairGeo.attributes.position.needsUpdate = true;
    this.hairGeo.computeVertexNormals();
    this.hairGeo.computeBoundingSphere();
    this._shapeDirty = false;
  }

  // ------------------------------------------------------------------- corps
  _buildBody() {
    const b = this.bones, M = this.mats;
    const prof = [[0, -9], [13.4, -9], [13.3, -3], [13.2, 6], [13.6, 18], [15.2, 30], [17, 40], [17.2, 45], [14.5, 49], [9, 51.5], [5.6, 52.5]]
      .map(([r, y]) => new THREE.Vector2(r, y));
    const torso = new THREE.Mesh(new THREE.LatheGeometry(prof, 40), M.top);
    torso.name = 'Torso';
    torso.castShadow = true;
    b.spine.add(torso);
    this.torso = torso;

    const pelvis = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), M.bottom);
    pelvis.name = 'Pelvis';
    pelvis.castShadow = true;
    b.hips.add(pelvis);
    this.pelvis = pelvis;

    const neck = new THREE.Mesh(new THREE.CylinderGeometry(4.9, 5.4, 14, 24), M.skin);
    neck.name = 'Neck';
    neck.position.y = 3;
    neck.castShadow = true;
    b.neck.add(neck);

    this.limbs = [];
    this.hands = {};
    const pose = () => HAND_POSES.relaxed.map(f => f.slice());
    this.fingers = { l: pose(), r: pose() };
    this.fingerTarget = { l: HAND_POSES.relaxed, r: HAND_POSES.relaxed };
    const addLimb = (bone, r0, r1, len, mat, name) => {
      const m = limb(r0, r1, len, mat); m.name = name; bone.add(m); this.limbs.push(m); return m;
    };
    for (const s of ['l', 'r']) {
      const sx = s === 'l' ? 1 : -1, side = s === 'l' ? 'L' : 'R';
      const shoulder = new THREE.Mesh(new THREE.SphereGeometry(5.4, 24, 16), M.top);
      shoulder.name = 'Shoulder_' + side;
      shoulder.castShadow = true;
      b[s + 'Up'].add(shoulder);
      this[s + 'Sleeve'] = addLimb(b[s + 'Up'], 5.0, 4.0, 27, M.top, 'UpperArm_' + side);
      this[s + 'Fore'] = addLimb(b[s + 'Fo'], 3.9, 2.9, 24, M.skin, 'Forearm_' + side);
      const hand = buildHand(sx, M.skin, side);
      b[s + 'Hand'].add(hand.root);
      this.hands[s] = hand;
      addLimb(b[s + 'Th'], 8.2, 5.6, 42, M.bottom, 'Thigh_' + side);
      addLimb(b[s + 'Sh'], 5.6, 4.0, 41, M.bottom, 'Shin_' + side);
      const foot = new THREE.Mesh(new THREE.CapsuleGeometry(4.4, 13, 6, 16), M.shoes);
      foot.name = 'Shoe_' + side;
      foot.rotation.x = Math.PI / 2;
      foot.position.set(sx * 0.3, -1.2, 4.5);
      foot.scale.set(1.05, 1, 0.8);
      foot.castShadow = true;
      b[s + 'Foot'].add(foot);
    }
  }

  // --------------------------------------------------------------- réglages
  applySettings(s) {
    Object.assign(this.settings, s);
    const S = this.settings, M = this.mats;
    M.skin.color.set(S.skin);
    M.hair.color.set(S.hair);
    M.hair.color.multiplyScalar(S.hairStyle === 'buzz' ? 0.8 : 0.45);
    M.hair.userData.stubble.value = S.hairStyle === 'buzz' ? 1 : 0;
    M.strands.color.set(S.hair);
    M.strands.specularColor.set(S.hair).lerp(new THREE.Color(1, 1, 1), 0.35);
    M.top.color.set(S.top);
    M.bottom.color.set(S.bottom);
    M.shoes.color.set(S.shoes);
    this.hairMesh.visible = S.hairStyle !== 'none';
    for (const s2 of ['l', 'r']) this[s2 + 'Fore'].material = S.sleeves === 'long' ? M.top : M.skin;
    const c = S.build;
    this.torso.scale.set(c, 1, 0.64 * c);
    this.pelvis.scale.set(13.9 * c, 10.5, 9.2 * c);
    this.bones.lUp.position.x = 17.5 * Math.pow(c, 0.85);
    this.bones.rUp.position.x = -17.5 * Math.pow(c, 0.85);
    this.bones.lTh.position.x = 8.5 * c;
    this.bones.rTh.position.x = -8.5 * c;
    const lc = Math.sqrt(c);
    for (const m of this.limbs) m.scale.set(lc, 1, lc);
    this.bones.head.scale.setScalar(S.headScale);
    this._computeHairMask();
    this._rebuildStrands();
    this._shapeDirty = true;
  }

  setIdentity({ neutral, atlasCanvas }) {
    this.neutral = new Float32Array(neutral);
    this.shape.set(this.neutral);
    if (this.mats.face.map) this.mats.face.map.dispose();
    const tex = new THREE.CanvasTexture(atlasCanvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this.mats.face.map = tex;
    this.mats.face.needsUpdate = true;
    this._computeLoft(this.shape);
    this._computeHairMask();
    this._setupMouth();
    this._identity = (this._identity || 0) + 1;
    this._rebuildStrands();
    this._shapeDirty = true;
  }

  // Mèches : poussent sur le crâne au repos (visage neutre).
  _rebuildStrands() {
    const S = this.settings, st = S.hairStyle;
    const on = STRAND_STYLES.includes(st);
    const key = on ? [st, S.fringe ? 1 : 0, Math.round(S.build * 20), this._identity || 0].join('/') : 'off';
    if (key === this._strandKey) return;
    this._strandKey = key;
    this.strandMesh.geometry.dispose();
    this.strandMesh.geometry = new THREE.BufferGeometry();
    this.strandMesh.visible = on;
    this.hairTie.visible = false;
    if (!on) return;
    const g = this.headGeo;
    this._computeLoft(this.neutral);
    g.computeVertexNormals();
    const nV = this.nHeadV;
    const mask = new Float32Array(nV);
    this.hairVerts.forEach((h, i) => { mask[h] = this.hairMask[i]; });
    const res = buildStrands(st, {
      C: HEAD_C, pos: g.attributes.position.array.slice(), nrm: g.attributes.normal.array.slice(),
      index: this.radialIdx, rootTris: this.rootTris, mask,
    }, { fringe: S.fringe, build: S.build });
    this._shapeDirty = true;
    if (!res) return;
    this.strandMesh.geometry = res.geometry;
    this.hairUniforms.hangPivot.value.copy(res.pivot);
    if (res.tie) {
      this.hairTie.visible = true;
      this.hairTie.position.copy(res.tie.T);
      this.hairTie.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), res.tie.dir);
    }
  }

  setMode(mode) {
    this.mode = mode;
    this.resetShape();
  }

  // À appeler à chaque image en mode webcam, avant applyLivePose / applyLiveFace.
  prepareLive(t) {
    this._restPose(t);
    const h = this._liveHands;
    if (h && t - h.t < 0.6) {
      if (h.l) this.fingerTarget.l = h.l;
      if (h.r) this.fingerTarget.r = h.r;
    }
  }

  // Doigts suivis par la webcam : angles de flexion (5 x 3) par main de l'avatar, ou null.
  applyLiveHands(l, r, t) {
    const h = this._liveHands || (this._liveHands = { l: null, r: null, t: 0 });
    h.l = l; h.r = r; h.t = t;
    if (l) this.fingerTarget.l = l;
    if (r) this.fingerTarget.r = r;
  }

  // ------------------------------------------------------------- animation
  _armTargets(side, upDir, foDir) {
    const up = this.target[side + 'Up'], fo = this.target[side + 'Fo'];
    up.setFromUnitVectors(DOWN, upDir.normalize());
    const local = foDir.normalize().applyQuaternion(up.clone().invert());
    fo.setFromUnitVectors(DOWN, local);
  }

  // Oriente la paume (rotation autour de l'avant-bras) vers palm, direction dans le repère du buste.
  _handTarget(side, palm) {
    const T = this.target, sx = side === 'l' ? 1 : -1;
    const d = palm.clone().applyQuaternion(T[side + 'Up'].clone().multiply(T[side + 'Fo']).invert());
    if (d.x * d.x + d.z * d.z < 1e-6) return;
    T[side + 'Hand'].setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(sx * d.z, -sx * d.x));
  }

  _legTargets(side, thDir, shDir) {
    const th = this.target[side + 'Th'], sh = this.target[side + 'Sh'];
    th.setFromUnitVectors(DOWN, thDir.normalize());
    sh.setFromUnitVectors(DOWN, shDir.normalize().applyQuaternion(th.clone().invert()));
  }

  _restPose(t) {
    const T = this.target, V = (x, y, z) => new THREE.Vector3(x, y, z);
    const br = Math.sin(t * 1.6);
    T.hips.identity();
    T.spine.setFromEuler(new THREE.Euler(0.015 * br, 0, 0.01 * Math.sin(t * 0.5)));
    T.neck.identity();
    T.head.setFromEuler(new THREE.Euler(0.04 * Math.sin(t * 0.7), 0.14 * Math.sin(t * 0.45), 0.02 * Math.sin(t * 0.3)));
    const sway = 0.03 * Math.sin(t * 1.6);
    this._armTargets('l', V(0.2, -1, 0.03 + sway), V(0.12, -1, 0.15));
    this._armTargets('r', V(-0.2, -1, 0.03 + sway), V(-0.12, -1, 0.15));
    this._legTargets('l', V(0.03, -1, 0), V(0.02, -1, 0));
    this._legTargets('r', V(-0.03, -1, 0), V(-0.02, -1, 0));
    this._handTarget('l', V(-1, 0, -0.2));
    this._handTarget('r', V(1, 0, -0.2));
    this.fingerTarget.l = this.fingerTarget.r = HAND_POSES.relaxed;
    this.hipsY = 92;
  }

  _animate(t) {
    const T = this.target, V = (x, y, z) => new THREE.Vector3(x, y, z);
    this._restPose(t);
    if (this.mode === 'wave') {
      const w = Math.sin(t * 7);
      this._armTargets('r', V(-0.95, 0.38, 0.12), V(-0.1 + 0.45 * w, 1, 0.3));
      this._handTarget('r', V(0.15, 0, 1));
      this.fingerTarget.r = HAND_POSES.open;
      T.head.setFromEuler(new THREE.Euler(-0.03, -0.12, -0.1 + 0.03 * w));
      T.spine.setFromEuler(new THREE.Euler(0, 0, 0.04));
    } else if (this.mode === 'dance') {
      const ph = t * 3.4, bounce = Math.abs(Math.sin(ph));
      this.hipsY = 92 - 3.2 * bounce;
      T.hips.setFromEuler(new THREE.Euler(0, 0.18 * Math.sin(ph / 2), 0.06 * Math.sin(ph)));
      T.spine.setFromEuler(new THREE.Euler(0.05, -0.12 * Math.sin(ph / 2), 0.1 * Math.sin(ph)));
      T.head.setFromEuler(new THREE.Euler(0.12 * Math.sin(ph * 2), 0.1 * Math.sin(ph / 2), -0.08 * Math.sin(ph)));
      const s = Math.sin(ph);
      this._armTargets('l', V(1, 0.85 * s, 0.35), V(0.2, 1, 0.45));
      this._armTargets('r', V(-1, -0.85 * s, 0.35), V(-0.2, 1, 0.45));
      this._handTarget('l', V(0, 0, 1));
      this._handTarget('r', V(0, 0, 1));
      this.fingerTarget.l = this.fingerTarget.r = HAND_POSES.open;
      this._legTargets('l', V(0.08, -1, 0.42 * bounce), V(0.03, -1, -0.12 * bounce));
      this._legTargets('r', V(-0.08, -1, 0.42 * bounce), V(-0.03, -1, -0.12 * bounce));
    }
  }

  // Reprise des mouvements de la webcam (points « monde » de MediaPipe Pose, en mètres).
  applyLivePose(world, mirror) {
    const V = (i) => {
      let j = i;
      if (mirror) j = (i >= 11 && i % 2 === 1) ? i + 1 : (i >= 11 && i % 2 === 0) ? i - 1 : i;
      const p = world[j];
      return { v: new THREE.Vector3(mirror ? -p.x : p.x, -p.y, -p.z), vis: p.visibility ?? 1 };
    };
    const lS = V(11), rS = V(12), lE = V(13), rE = V(14), lW = V(15), rW = V(16);
    const lH = V(23), rH = V(24), lK = V(25), rK = V(26), lA = V(27), rA = V(28);
    if (Math.min(lS.vis, rS.vis) < 0.5) return false;
    const T = this.target;
    // Buste : orientation d'après les épaules (et les hanches si visibles).
    const xAxis = lS.v.clone().sub(rS.v).normalize();
    let yAxis = new THREE.Vector3(0, 1, 0);
    if (Math.min(lH.vis, rH.vis) > 0.6) {
      yAxis = lS.v.clone().add(rS.v).sub(lH.v).sub(rH.v).normalize();
    }
    const zAxis = xAxis.clone().cross(yAxis).normalize();
    yAxis = zAxis.clone().cross(xAxis).normalize();
    const torsoQ = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis));
    T.hips.identity();
    T.spine.identity().slerp(torsoQ, 0.7);
    const inv = T.spine.clone().invert();
    const seg = (a, b) => b.v.clone().sub(a.v).applyQuaternion(inv);
    if (Math.min(lE.vis, lW.vis) > 0.4) this._armTargets('l', seg(lS, lE), seg(lE, lW));
    if (Math.min(rE.vis, rW.vis) > 0.4) this._armTargets('r', seg(rS, rE), seg(rE, rW));
    // Paume : poignet, auriculaire et index de MediaPipe Pose.
    for (const [side, w, pk, ix, sx] of [['l', 15, 17, 19, 1], ['r', 16, 18, 20, -1]]) {
      const W = V(w), P = V(pk), I = V(ix);
      if (Math.min(W.vis, P.vis, I.vis) < 0.5) continue;
      const a = I.v.clone().sub(W.v), b2 = P.v.clone().sub(W.v);
      const palm = a.cross(b2).multiplyScalar(-sx).applyQuaternion(inv);
      if (palm.lengthSq() > 1e-10) this._handTarget(side, palm.normalize());
    }
    if (Math.min(lK.vis, lA.vis, rK.vis, rA.vis) > 0.6) {
      const seg2 = (a, b) => b.v.clone().sub(a.v);
      this._legTargets('l', seg2(lH, lK), seg2(lK, lA));
      this._legTargets('r', seg2(rH, rK), seg2(rK, rA));
    }
    this._liveSpineInv = inv;
    return true;
  }

  // Tête et expressions venant de la webcam. headQ : rotation dans le repère de la scène.
  applyLiveFace(shape, headQ) {
    if (shape) {
      if (!this.liveShape) this.liveShape = new Float32Array(shape);
      const L = this.liveShape;
      for (let i = 0; i < L.length; i++) L[i] += (shape[i] - L[i]) * 0.6;
      this.shape.set(L);
      this._shapeDirty = true;
    }
    if (headQ) {
      const spineInv = this.target.spine.clone().invert();
      this.target.neck.identity();
      this.target.head.copy(spineInv.multiply(headQ));
    }
  }

  update(dt, t, live) {
    const talk = this._stepMouth(dt);
    if (!live) {
      this._animate(t);
      // Clignement des yeux.
      this.blinkT -= dt;
      let blink = 0;
      if (this.blinkT < 0.16) blink = Math.sin(Math.max(this.blinkT, 0) / 0.16 * Math.PI);
      if (this.blinkT <= 0) this.blinkT = 2.5 + Math.random() * 3.5;
      if (blink > 0 || this._wasBlinking || talk) {
        this.shape.set(this.neutral);
        if (blink > 0) {
          for (const [u, l] of EYELID_PAIRS) for (let k = 0; k < 3; k++) {
            this.shape[u * 3 + k] += (this.neutral[l * 3 + k] - this.neutral[u * 3 + k]) * 0.92 * blink;
          }
        }
        this._applyMouth(this.shape);
        this._wasBlinking = blink > 0;
        this._shapeDirty = true;
      }
    } else if (talk && this.liveShape) {
      this.shape.set(this.liveShape);
      this._applyMouth(this.shape);
      this._shapeDirty = true;
    }
    // Dents du bas et langue suivent la mâchoire (parole, ou bouche ouverte devant la webcam).
    const R = this._mouthRig;
    let jaw = this.mouth.jaw * JAW_MAX;
    if (live && this.liveShape && R) {
      const L = this.liveShape, open = (L[13 * 3 + 1] - L[14 * 3 + 1]) - R.open0;
      jaw = Math.max(jaw, Math.min(0.45, Math.max(0, open) / R.lever));
    }
    this.jawGroup.rotation.x = jaw;
    const k = 1 - Math.exp(-dt * (live ? 18 : 9));
    for (const n of this.animated) this.bones[n].quaternion.slerp(this.target[n], k);
    for (const s of ['l', 'r']) {
      const cur = this.fingers[s], tg = this.fingerTarget[s];
      for (let i = 0; i < 5; i++) for (let j = 0; j < 3; j++) cur[i][j] += (tg[i][j] - cur[i][j]) * k;
      this.hands[s].setPose(cur);
    }
    this.bones.hips.position.y += (this.hipsY - this.bones.hips.position.y) * k;
    if (this._shapeDirty) this._updateHead();
    if (this.strandMesh.visible) this.hang.update(this.headInner, dt, this.hairUniforms.hangQ.value);
  }

  resetShape() {
    this.shape.set(this.neutral);
    this.liveShape = null;
    this._shapeDirty = true;
  }
}
