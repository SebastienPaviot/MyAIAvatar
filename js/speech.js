// Parole : synthèse vocale du navigateur (voix installées sur l'ordinateur) ou micro,
// convertis en formes de bouche { jaw, round, wide } (0..1) pour l'avatar.

const REST = Object.freeze({ jaw: 0, round: 0, wide: 0 });
const V = {
  a: { jaw: 0.85, round: 0, wide: 0.25 },
  e: { jaw: 0.45, round: 0, wide: 0.55 },
  i: { jaw: 0.22, round: 0, wide: 0.9 },
  o: { jaw: 0.6, round: 0.75, wide: 0 },
  u: { jaw: 0.22, round: 1, wide: 0 },
  m: { jaw: 0, round: 0, wide: 0 },
  f: { jaw: 0.1, round: 0, wide: 0.35 },
  l: { jaw: 0.35, round: 0, wide: 0.3 },
  s: { jaw: 0.16, round: 0, wide: 0.55 },
  sh: { jaw: 0.22, round: 0.6, wide: 0 },
  w: { jaw: 0.2, round: 0.85, wide: 0 },
  r: { jaw: 0.3, round: 0.25, wide: 0.1 },
  k: { jaw: 0.4, round: 0, wide: 0.2 },
  h: { jaw: 0.3, round: 0, wide: 0.1 },
};
const LETTER = {
  a: 'a', e: 'e', i: 'i', y: 'i', o: 'o', u: 'u',
  m: 'm', b: 'm', p: 'm', f: 'f', v: 'f',
  l: 'l', n: 'l', t: 'l', d: 'l', s: 's', z: 's', x: 's', c: 's',
  k: 'k', q: 'k', g: 'k', j: 'sh', w: 'w', r: 'r', h: 'h',
};
const PAIR = { ou: 'u', au: 'o', oo: 'u', ch: 'sh', sh: 'sh', th: 'l', ee: 'i', ea: 'i', oi: 'w', qu: 'k' };
const isLetter = c => /[\p{L}\p{N}]/u.test(c);
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
const SYLL = [V.a, V.e, V.i, V.o, V.u, V.a, V.e];

// Langues proposées, et régions préférées pour chacune.
export const LANGS = { en: 'English', es: 'Español', fr: 'Français', zh: '中文' };
const REGION = { en: ['en-us', 'en-gb'], es: ['es-es', 'es-mx', 'es-us'], fr: ['fr-fr', 'fr-ca'], zh: ['zh-cn', 'zh-tw', 'zh-hk'] };

// Les navigateurs ne donnent pas le sexe des voix : on le déduit des prénoms connus
// (Windows, macOS, Chrome, Edge).
const FEMALE = new Set(`female zira hazel susan catherine heera linda eva aria jenny michelle ana sonia libby
  natasha clara emma ava samantha karen moira tessa fiona victoria allison kate serena veena nancy jane
  hortense julie denise eloise vivienne brigitte celeste coralie jacqueline josephine yvette amelie audrey
  marie aurelie sylvie helena laura sabina elvira dalia paloma monica paulina marisol esperanza ximena
  irene lucia elena huihui yaoyao xiaoxiao xiaoyi xiaohan xiaomo xiaoxuan xiaorui xiaoshuang xiaomeng
  xiaoqiu xiaozhen xiaochen xiaoyan hanhan tracy hiumaan hiugaai hsiaochen hsiaoyu tingting sinji meijia`.split(/\s+/));
const MALE = new Set(`male david mark george james ravi richard sean guy christopher eric roger steffan ryan
  thomas brian andrew william liam alex daniel fred tom oliver aaron arthur gordon rishi tony davis jason
  paul henri remy claude alain jerome yves antoine fabrice jean maurice gerard pablo raul alvaro jorge juan
  diego gonzalo carlos tomas alonso arnau kangkang yunxi yunjian yunyang yunze yunfeng yunhao yunxia danny
  wanlung zhiwei yunjhe limu`.split(/\s+/));
const GOOGLE_FEMALE = /^google\s(us english|français|普通话|國語|粤語)/i;

export function voiceGender(v) {
  if (GOOGLE_FEMALE.test(v.name)) return 'female';
  const words = plain(v.name).replace(/li-mu/g, 'limu').split(/[^a-z]+/);
  if (words.some(w => FEMALE.has(w))) return 'female';
  if (words.some(w => MALE.has(w))) return 'male';
  return null;
}

function plain(c) {
  return (c || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

// Forme de bouche pour le caractère i du texte.
function visemeAt(text, i) {
  const c = plain(text[i]);
  if (!c || !isLetter(c)) return REST;
  if (/[0-9]/.test(c)) return V.e;
  const p = PAIR[c + plain(text[i + 1])] || PAIR[plain(text[i - 1]) + c];
  return V[p || LETTER[c]] || V.e;
}

// Découpe en phrases courtes : certaines voix s'arrêtent sur les textes trop longs.
function chunks(text) {
  const out = [];
  for (const s of text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?…;:])\s+|(?<=[。！？；])/)) {
    let rest = s;
    while (rest.length > 220) {
      let cut = rest.lastIndexOf(' ', 220);
      if (cut < 60) cut = 220;
      out.push(rest.slice(0, cut));
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
  }
  return out;
}

export class Talker {
  constructor() {
    this.synth = 'speechSynthesis' in window ? window.speechSynthesis : null;
    this.cur = null;      // phrase en cours de lecture
    this.token = 0;
    this.speaking = false;
    this.mic = null;
  }

  get canSpeak() { return !!this.synth; }

  // Meilleure voix pour une langue et un sexe : voix de l'ordinateur d'abord (rien ne sort),
  // et si le sexe voulu manque, une autre voix de la langue avec une hauteur décalée.
  pick(lang, gender) {
    const shift = g => g === gender ? 1 : g === null ? (gender === 'male' ? 0.82 : 1.18) : (gender === 'male' ? 0.7 : 1.4);
    const pref = REGION[lang] || [];
    const all = this.synth ? this.synth.getVoices() : [];
    const cands = all.filter(v => v.lang.toLowerCase().replace('_', '-').startsWith(lang));
    let best = null, bs = Infinity;
    for (const v of cands) {
      const g = voiceGender(v), r = pref.indexOf(v.lang.toLowerCase().replace('_', '-'));
      const sc = (v.localService ? 0 : 4) + (g === gender ? 0 : g === null ? 1 : 2) + (r < 0 ? 0.5 : r * 0.1);
      if (sc < bs) { bs = sc; best = v; }
    }
    const g = best ? voiceGender(best) : null;
    return { voice: best, pitch: shift(g), exact: !!best && g === gender, lang: best?.lang || pref[0] || lang };
  }

  speak(text, voice, { rate = 1, pitch = 1, lang, onEnd } = {}) {
    this.stop();
    const parts = chunks(text);
    if (!this.synth || !parts.length) { onEnd?.(); return; }
    const token = ++this.token;
    this.speaking = true;
    this.rate = rate;
    parts.forEach((part, n) => {
      const u = new SpeechSynthesisUtterance(part);
      if (voice) u.voice = voice;
      if (voice || lang) u.lang = voice?.lang || lang;
      u.rate = rate;
      u.pitch = pitch;
      u.onstart = () => { if (token === this.token) this.cur = { text: part, base: 0, t0: performance.now(), end: Infinity, cjk: CJK.test(part) }; };
      u.onboundary = e => {
        if (token !== this.token || !this.cur || (e.name && e.name !== 'word')) return;
        const c = this.cur, i = e.charIndex;
        let end = i;
        while (end < part.length && isLetter(part[end])) end++;
        c.base = i; c.t0 = performance.now(); c.end = Math.max(end, i + 1);
      };
      const done = () => {
        if (token !== this.token) return;
        this.cur = null;
        if (n === parts.length - 1) { this.speaking = false; onEnd?.(); }
      };
      u.onend = done;
      u.onerror = done;
      this.synth.speak(u);
    });
    this._onEnd = onEnd;
  }

  stop() {
    if (!this.synth) return;
    const was = this.speaking;
    this.token++;
    this.speaking = false;
    this.cur = null;
    this.synth.cancel();
    if (was) this._onEnd?.();
  }

  async startMic() {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const ac = new AudioContext();
    const an = ac.createAnalyser();
    an.fftSize = 1024;
    an.smoothingTimeConstant = 0.4;
    ac.createMediaStreamSource(stream).connect(an);
    this.mic = { stream, ac, an, td: new Float32Array(an.fftSize), fd: new Float32Array(an.frequencyBinCount) };
  }

  stopMic() {
    if (!this.mic) return;
    this.mic.stream.getTracks().forEach(t => t.stop());
    this.mic.ac.close();
    this.mic = null;
  }

  // Forme de bouche à l'instant `now` (ms, performance.now()).
  sample(now) {
    if (this.speaking) return this._ttsSample(now);
    if (this.mic) return this._micSample();
    return REST;
  }

  _ttsSample(now) {
    const c = this.cur;
    if (!c) return REST;
    const cps = (c.cjk ? 4.5 : 13) * this.rate;      // caractères (ou syllabes chinoises) par seconde
    const pos = c.base + (now - c.t0) / 1000 * cps, i = Math.floor(pos);
    if (i >= c.end || i >= c.text.length) return REST; // entre deux mots : bouche au repos
    if (CJK.test(c.text[i])) {                        // une syllabe par caractère : ouvrir puis refermer
      const v = SYLL[c.text.charCodeAt(i) % SYLL.length], o = Math.sqrt(Math.sin(Math.PI * (pos - i)));
      return { jaw: v.jaw * (0.25 + 0.75 * o), round: v.round, wide: v.wide };
    }
    const v = visemeAt(c.text, i);
    const j = 0.88 + 0.12 * Math.sin(now * 0.021);
    return { jaw: v.jaw * j, round: v.round, wide: v.wide };
  }

  // Volume -> ouverture, répartition grave/aigu -> lèvres arrondies ou étirées.
  _micSample() {
    const { an, td, fd, ac } = this.mic;
    an.getFloatTimeDomainData(td);
    let s = 0;
    for (let k = 0; k < td.length; k++) s += td[k] * td[k];
    const db = 20 * Math.log10(Math.sqrt(s / td.length) + 1e-9);
    const level = Math.min(1, Math.max(0, (db + 52) / 28));
    if (level <= 0) return REST;
    an.getFloatFrequencyData(fd);
    const hz = ac.sampleRate / an.fftSize;
    let lo = 0, mid = 0, hi = 0;
    for (let k = 1; k < fd.length; k++) {
      const f = k * hz, p = Math.pow(10, fd[k] / 10);
      if (f < 150) continue;
      if (f < 900) lo += p; else if (f < 2200) mid += p; else if (f < 5000) hi += p; else break;
    }
    const tot = lo + mid + hi + 1e-12;
    const round = Math.min(1, Math.max(0, (lo / tot - 0.6) * 2.5));
    const wide = Math.min(1, Math.max(0, (hi / tot - 0.12) * 3));
    return { jaw: 0.9 * level, round: round * level, wide: wide * level };
  }
}
