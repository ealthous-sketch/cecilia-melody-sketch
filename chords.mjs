// A deliberately conservative, real-time-friendly spectrum model for one clear instrument.
// Windowed peaks represent fundamentals and their overtones. Take the strongest lower
// fundamentals first, discount their overtone peaks, then look for additional pitches.
const chordFrameSize = 2048;
const chordFftSize = 4096;
const chordNoteCount = 4;

function chordSpectrum() {
  const real = new Float64Array(chordFftSize);
  const imag = new Float64Array(chordFftSize);
  const power = new Float64Array(chordFftSize / 2);
  const reverse = new Uint16Array(chordFftSize);
  const cos = new Float64Array(chordFftSize / 2);
  const sin = new Float64Array(chordFftSize / 2);
  const window = Float64Array.from({ length: chordFrameSize }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (chordFrameSize - 1)));
  for (let i = 1; i < reverse.length; i++) reverse[i] = (reverse[i >> 1] >> 1) | ((i & 1) * (chordFftSize / 2));
  for (let i = 0; i < cos.length; i++) {
    cos[i] = Math.cos(2 * Math.PI * i / chordFftSize);
    sin[i] = -Math.sin(2 * Math.PI * i / chordFftSize);
  }
  return (samples, center, stride) => {
    real.fill(0);
    imag.fill(0);
    for (let i = 0; i < window.length; i++) {
      const first = center + (i - chordFrameSize / 2) * stride;
      let sum = 0;
      for (let j = 0; j < stride; j++) sum += samples[first + j] ?? 0;
      real[reverse[i]] = sum * window[i] / stride;
    }
    for (let batch = 2; batch <= chordFftSize; batch *= 2) {
      const half = batch / 2, step = chordFftSize / batch;
      for (let start = 0; start < chordFftSize; start += batch) {
        for (let i = 0; i < half; i++) {
          const left = start + i, right = left + half, angle = i * step;
          const r = real[right] * cos[angle] - imag[right] * sin[angle];
          const q = real[right] * sin[angle] + imag[right] * cos[angle];
          real[right] = real[left] - r;
          imag[right] = imag[left] - q;
          real[left] += r;
          imag[left] += q;
        }
      }
    }
    for (let i = 0; i < power.length; i++) power[i] = Math.sqrt(real[i] ** 2 + imag[i] ** 2);
    return power;
  };
}

function pitchesInSpectrum(power, binHz) {
  const peaks = [];
  let mean = 0, largest = 0;
  const first = Math.ceil(65 / binHz), last = Math.min(power.length - 1, Math.floor(3000 / binHz));
  for (let i = first; i < last; i++) {
    const value = power[i];
    mean += value;
    largest = Math.max(largest, value);
    if (value <= power[i - 1] || value < power[i + 1]) continue;
    const curve = power[i - 1] - 2 * value + power[i + 1];
    const offset = curve ? .5 * (power[i - 1] - power[i + 1]) / curve : 0;
    const hz = (i + offset) * binHz;
    const exactMidi = 69 + 12 * Math.log2(hz / 440);
    peaks.push({ hz, value, exactMidi, midi: Math.round(exactMidi) });
  }
  const floor = Math.max(.65, largest * .082, 5.5 * mean / Math.max(1, last - first));
  const candidates = peaks.filter(peak => peak.value >= floor && peak.midi >= 40 && peak.midi <= 88 && Math.abs(peak.exactMidi - peak.midi) <= .31);
  const selected = [];
  for (const peak of candidates) {
    if (selected.some(note => note.midi === peak.midi)) continue;
    const parent = selected.find(note => {
      const ratio = peak.hz / note.hz;
      const harmonic = Math.round(ratio);
      return harmonic >= 2 && harmonic <= 10 && Math.abs(ratio / harmonic - 1) < .022;
    });
    if (parent && peak.value < parent.value * (Math.round(peak.hz / parent.hz) === 2 ? .82 : .67)) continue;
    selected.push(peak);
  }
  return selected.sort((a, b) => b.value - a.value).slice(0, chordNoteCount);
}

export async function detectChords(samples, rate, { onProgress = () => {}, cancelled = () => false } = {}) {
  if (!Number.isFinite(rate) || rate < 8000 || rate > 192000 || !samples.length) throw new Error('No usable audio was decoded.');
  if (samples.length > rate * 300) throw new Error('Choose an audio clip of five minutes or less.');
  const spectrum = chordSpectrum();
  const stride = Math.max(1, Math.floor(rate / 8200));
  const hop = Math.round(rate * .035);
  const binHz = rate / stride / chordFftSize;
  const active = new Map(), notes = [];
  const clipDuration = samples.length / rate;
  let peakVolume = 0;
  function closeNote(note) {
    if (note.frames >= 3 && note.end - note.start >= .075) notes.push(note);
  }
  for (let center = 0, frame = 0; center < samples.length; center += hop, frame++) {
    if (frame % 24 === 0) {
      if (cancelled()) return [];
      onProgress(center / samples.length);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    const time = center / rate;
    let energy = 0, points = 0;
    for (let i = Math.max(0, center - Math.floor(hop / 2)); i < Math.min(samples.length, center + hop / 2); i += stride) {
      energy += samples[i] ** 2;
      points++;
    }
    const volume = Math.sqrt(energy / Math.max(1, points));
    peakVolume = Math.max(peakVolume, volume);
    const peaks = volume >= Math.max(.002, peakVolume * .075) ? pitchesInSpectrum(spectrum(samples, center, stride), binHz) : [];
    const present = new Set(peaks.map(peak => peak.midi));
    for (const [midi, note] of active) {
      if (!present.has(midi) && frame - note.last >= 2) {
        closeNote(note);
        active.delete(midi);
      }
    }
    for (const { midi } of peaks) {
      const note = active.get(midi) ?? { midi, start: Math.max(0, time - hop / rate / 2), accent: 0, frames: 0 };
      if (note.frames < 3) note.accent = Math.max(note.accent, volume);
      note.end = Math.min(clipDuration, time + hop / rate / 2);
      note.frames++;
      note.last = frame;
      active.set(midi, note);
    }
  }
  for (const note of active.values()) closeNote(note);
  notes.sort((a, b) => a.start - b.start || a.midi - b.midi);
  // Quantization treats notes arriving within one analysis hop as a shared attack.
  let onset = -1;
  for (const note of notes) {
    if (note.start - onset <= .049) note.start = onset;
    else onset = note.start;
  }
  onProgress(1);
  return notes.map(({ midi, start, end, accent }) => ({ midi, start, end, accent: accent / peakVolume }));
}
