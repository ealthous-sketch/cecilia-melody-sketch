const majorKeys = ['C♭', 'G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯'];
const minorKeys = ['A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯', 'G♯', 'D♯', 'A♯'];
const steps = 'CDEFGAB';
const naturalPitches = [0, 2, 4, 5, 7, 9, 11];
const modulo = (value, size) => (value % size + size) % size;
export const keyChoices = [majorKeys, minorKeys].flatMap((names, index) => names.map((name, i) => {
  const mode = index ? 'minor' : 'major';
  const tonic = modulo(naturalPitches[steps.indexOf(name[0])] + (name[1] === '♭' ? -1 : name[1] === '♯' ? 1 : 0), 12);
  return { id: `${i - 7}:${mode}`, name: `${name} ${mode}`, tonic, fifths: i - 7, mode };
}));

export function keyAccidental(key, step) {
  if (!key?.fifths) return 0;
  const order = key.fifths < 0 ? 'BEADGCF' : 'FCGDAEB';
  return order.slice(0, Math.abs(key.fifths)).includes(step) ? Math.sign(key.fifths) : 0;
}

export function diatonicMidi(stepIndex, key) {
  const index = modulo(stepIndex, 7);
  return (Math.floor(stepIndex / 7) + 1) * 12 + naturalPitches[index] + keyAccidental(key, steps[index]);
}

export function spellPitch(midi, key = null, preferredAccidental = '') {
  const octave = Math.floor(midi / 12) - 1;
  const pc = modulo(midi, 12);
  if (preferredAccidental === 'sharp') {
    const sharpNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const [step, acc] = sharpNames[pc];
    return { step, alter: acc ? 1 : 0, octave };
  }
  if (preferredAccidental === 'flat') {
    const flatNames = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
    const [step, acc] = flatNames[pc];
    return { step, alter: acc ? -1 : 0, octave };
  }
  if (preferredAccidental === 'natural') {
    const natIdx = naturalPitches.indexOf(pc);
    if (natIdx !== -1) return { step: steps[natIdx], alter: 0, octave };
  }
  if (key) {
    for (let i = octave * 7 - 1; i <= octave * 7 + 7; i++) {
      if (diatonicMidi(i, key) === midi) {
        const step = steps[modulo(i, 7)];
        return { step, alter: keyAccidental(key, step), octave: Math.floor(i / 7) };
      }
    }
  }
  const names = key?.fifths < 0 ? ['C','Db','D','Eb','E','F','Gb','G','Ab','A','Bb','B'] : ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  const [step, accidental] = names[pc];
  return { step, alter: accidental === 'b' ? -1 : accidental ? 1 : 0, octave };
}

const keyProfiles = {
  major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
  minor: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
};

export function estimateKey(notes) {
  const chroma = Array(12).fill(0);
  for (const note of notes) chroma[modulo(note.midi, 12)] += Math.min(2, note.end - note.start);
  if (chroma.filter(Boolean).length < 4) return null;
  const last = modulo(notes.at(-1).midi, 12);
  const mean = chroma.reduce((sum, value) => sum + value, 0) / 12;
  const norm = Math.hypot(...chroma.map(value => value - mean));
  const ranked = keyChoices.map(key => {
    const profile = keyProfiles[key.mode];
    const center = profile.reduce((sum, value) => sum + value, 0) / 12;
    const dot = chroma.reduce((sum, value, i) => sum + (value - mean) * (profile[modulo(i - key.tonic, 12)] - center), 0);
    return { key, score: dot / (norm * Math.hypot(...profile.map(value => value - center))) + (key.tonic === last ? 0.08 : 0) };
  });
  ranked.sort((a, b) => b.score - a.score || Math.abs(a.key.fifths) - Math.abs(b.key.fifths));
  return ranked[0].score > 0.35 ? ranked[0].key : null;
}

export function estimateRhythm(notes) {
  if (notes.length < 5 || notes.at(-1).start - notes[0].start < 1.5) return { bpm: null, beats: null };
  const gaps = notes.slice(1).map((note, i) => note.start - notes[i].start).filter(gap => gap >= 0.07 && gap <= 3);
  if (gaps.length < 4) return { bpm: null, beats: null };
  let best = { bpm: null, score: -Infinity };
  for (let bpm = 45; bpm <= 208; bpm++) {
    const seconds = 60 / bpm;
    let score = 0;
    for (const gap of gaps) {
      const subdivisions = gap / seconds * 4;
      const nearest = Math.round(subdivisions);
      if (!nearest) continue;
      const error = Math.abs(nearest * seconds / 4 - gap);
      const weight = nearest % 4 === 0 ? 1 : nearest % 2 === 0 ? 0.68 : 0.32;
      score += weight * Math.max(0, 1 - error / 0.065) / Math.max(1, nearest / 8);
    }
    score = score / gaps.length - 0.035 * Math.abs(Math.log2(bpm / 105));
    if (score > best.score) best = { bpm, score };
  }
  if (best.score < 0.36) return { bpm: null, beats: null };
  const coarse = 60 / best.bpm;
  let settledTime = 0;
  let settledBeats = 0;
  for (const gap of gaps) {
    const expected = Math.round(gap / coarse * 4) / 4;
    if (!expected || Math.abs(gap - expected * coarse) > 0.065) continue;
    settledTime += gap;
    settledBeats += expected;
  }
  const refined = settledTime / settledBeats;
  const pulse = Math.abs(refined / coarse - 1) < 0.03 ? refined : coarse;
  const start = notes[0].start;
  const accents = notes.flatMap(note => {
    const position = (note.start - start) / pulse;
    const beat = Math.round(position);
    if (Math.abs(position - beat) > 0.23) return [];
    return [{ beat, value: (note.accent ?? 1) * (0.75 + Math.min(1.25, (note.end - note.start) / pulse) / 2) }];
  });
  let meter = { beats: null, score: 0.16 };
  for (const beats of [3, 4, 2]) {
    if ((accents.at(-1)?.beat ?? 0) < beats * 2) continue;
    const counts = Array(beats).fill(0);
    const totals = Array(beats).fill(0);
    for (const { beat, value } of accents) { counts[beat % beats]++; totals[beat % beats] += value; }
    if (Math.min(...counts) < 2) continue;
    const levels = totals.map((value, i) => value / counts[i]);
    const average = levels.reduce((sum, value) => sum + value, 0) / beats;
    const score = average > 0 ? (Math.max(...levels) - average) / average - (beats === 4 ? 0.045 : 0) : 0;
    if (score > meter.score) meter = { beats, score };
  }
  return { bpm: Math.round(60 / pulse), beats: meter.beats };
}

export const tabTunings = { guitar: [64, 59, 55, 50, 45, 40], bass: [43, 38, 33, 28] };
export const maxFret = 24;

export function tabPosition(midi, tuning, previous, preferredString, occupied = null) {
  let best = null;
  let bestCost = Infinity;
  tuning.forEach((open, index) => {
    const fret = midi - open;
    const string = index + 1;
    if (fret < 0 || fret > maxFret || occupied?.has(string)) return;
    const cost = string === preferredString ? -1 : fret * 0.45 + (previous ? Math.abs(previous.fret - fret) + Math.abs(previous.string - string) * 0.7 : 0);
    if (cost < bestCost) { bestCost = cost; best = { string, fret }; }
  });
  return best;
}
