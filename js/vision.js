// Détection du visage et du corps avec MediaPipe, exécutée localement (WebAssembly + GPU).
import { FilesetResolver, FaceLandmarker, PoseLandmarker, ImageSegmenter, HandLandmarker } from '../vendor/mediapipe/vision_bundle.js';

let fileset = null;
const cache = {};

async function getFileset() {
  if (!fileset) fileset = await FilesetResolver.forVisionTasks(new URL('../vendor/mediapipe/wasm', import.meta.url).href);
  return fileset;
}

async function create(Kind, model, runningMode, extra) {
  const fs = await getFileset();
  const modelAssetPath = new URL('../models/' + model, import.meta.url).href;
  try {
    return await Kind.createFromOptions(fs, { baseOptions: { modelAssetPath, delegate: 'GPU' }, runningMode, ...extra });
  } catch (e) {
    console.warn('GPU indisponible, passage au processeur :', e);
    return Kind.createFromOptions(fs, { baseOptions: { modelAssetPath, delegate: 'CPU' }, runningMode, ...extra });
  }
}

export async function getFaceLandmarker(mode = 'VIDEO') {
  const k = 'face' + mode;
  if (!cache[k]) cache[k] = create(FaceLandmarker, 'face_landmarker.task', mode, { numFaces: 1 });
  return cache[k];
}

export async function getPoseLandmarker() {
  if (!cache.pose) cache.pose = create(PoseLandmarker, 'pose_landmarker_lite.task', 'VIDEO', { numPoses: 1 });
  return cache.pose;
}

// Mains (21 points par main), pour les doigts en mode Webcam.
export async function getHandLandmarker() {
  if (!cache.hands) cache.hands = create(HandLandmarker, 'hand_landmarker.task', 'VIDEO', { numHands: 2 });
  return cache.hands;
}

// Segmentation des cheveux (masque de confiance), pour la couleur, la longueur et la frange.
export async function getHairSegmenter() {
  if (!cache.hair) cache.hair = create(ImageSegmenter, 'hair_segmenter.tflite', 'IMAGE', { outputConfidenceMasks: true, outputCategoryMask: false });
  return cache.hair;
}

export const FACE_OVAL = FaceLandmarker.FACE_LANDMARKS_FACE_OVAL;

// Points qui ne sont pas de la peau (yeux, sourcils, lèvres, contour).
export const NON_SKIN = new Set([
  FaceLandmarker.FACE_LANDMARKS_LIPS, FaceLandmarker.FACE_LANDMARKS_LEFT_EYE, FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE,
  FaceLandmarker.FACE_LANDMARKS_LEFT_EYEBROW, FaceLandmarker.FACE_LANDMARKS_RIGHT_EYEBROW, FaceLandmarker.FACE_LANDMARKS_FACE_OVAL,
].flatMap(c => c.flatMap(({ start, end }) => [start, end])));

let lastTs = 0;
export function nextTimestamp() {
  const t = Math.max(performance.now(), lastTs + 1);
  lastTs = t;
  return t;
}

export async function startCamera(video) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('This browser does not allow the camera here. Open the app over https://, or via http://localhost (see LISEZMOI).');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }, audio: false,
  });
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play();
  await new Promise(r => (video.videoWidth ? r() : video.addEventListener('loadedmetadata', r, { once: true })));
  return stream;
}

export function stopCamera(video) {
  const s = video.srcObject;
  if (s) s.getTracks().forEach(t => t.stop());
  video.srcObject = null;
}
