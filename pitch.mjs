const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const flatNames = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
const solfege = ['Do', 'Do♯', 'Re', 'Re♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
const natural = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// Fixed-C chromatic ratios from Fourier and Music, Table 25.1.
// https://visintin.maths.unitn.it/Fourier-Mus.pdf
const ratios = {
  just: [1, 16/15, 9/8, 6/5, 5/4, 4/3, 45/32, 3/2, 8/5, 5/3, 9/5, 15/8],
  pythagorean: [1, 256/243, 9/8, 32/27, 81/64, 4/3, 729/512, 3/2, 128/81, 27/16, 16/9, 243/128]
};

export function parseNote(note) {
  const match = /^([a-g])([#♯b♭]?)([0-8])$/i.exec(note);
  if (!match) return null;
  const accidental = ['#', '♯'].includes(match[2]) ? 1 : match[2] ? -1 : 0;
  const midi = (Number(match[3]) + 1) * 12 + natural[match[1].toUpperCase()] + accidental;
  return midi >= 21 && midi <= 96 ? midi : null;
}

export function normalizeTuningNotes(input) {
  const groups = input.normalize('NFKC')
    .replace(/([A-Ga-g])[ \t]+(?=[#♯♭])/g, '$1')
    .replace(/([A-Ga-g][#♯♭b]?)[ \t]+(?=[+\-−]?\d)/g, '$1')
    .replace(/[-–—](?=[A-Ga-g])/g, ' ')
    .split(/[\s,;/|]+/)
    .filter(Boolean);
  const notes = [];
  const names = [];
  for (const group of groups) {
    // Bare compact letters are separate notes. A flat can be written Bb, b♭,
    // or with its octave attached (bb2).
    const standaloneFlat = /^[A-G]b$/.test(group);
    const pattern = /([A-Ga-g])([#♯♭]|b(?=[+\-−]?\d))?([+\-−]?\d+)?/y;
    let cursor = 0;
    while (cursor < group.length) {
      pattern.lastIndex = cursor;
      const match = standaloneFlat ? [group, group[0], 'b', undefined] : pattern.exec(group);
      if (!match) return { error: '“' + group + '” is not a supported note. Use A–G with an optional accidental and octave.' };
      const [, letter, accidental, digits] = match;
      const suffix = accidental === '#' || accidental === '♯' ? '#' : accidental ? 'b' : '';
      const octave = digits === undefined ? 2 : Number(digits.replace('−', '-'));
      const name = letter.toUpperCase() + suffix + octave;
      const midi = parseNote(name);
      if (midi === null) return { error: '“' + match[0] + '” is outside the supported range of A0 through C7.' };
      notes.push(midi);
      names.push(name);
      cursor += match[0].length;
    }
  }
  if (!notes.length) return { error: 'Enter at least one note, such as E2.' };
  if (notes.length > 12) return { error: 'Enter no more than 12 notes.' };
  return { notes, formatted: names.join(' ') };
}

export function noteName(midi, notation = 'sharps') {
  const labels = notation === 'flats' ? flatNames : notation === 'solfege' ? solfege : names;
  return labels[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
}

export function frequency(midi, concertA = 440, temperament = 'equal', offsets = []) {
  const pitchClass = ((midi % 12) + 12) % 12;
  const adjustment = 2 ** ((offsets[pitchClass] ?? 0) / 1200);
  const scale = Object.hasOwn(ratios, temperament) ? ratios[temperament] : null;
  if (scale) {
    return concertA * (scale[pitchClass] / scale[9]) * 2 ** (Math.floor(midi / 12) - 5) * adjustment;
  }
  return concertA * 2 ** ((midi - 69) / 12) * adjustment;
}

export function pitchReading(hz, concertA = 440, target = null, temperament = 'equal', candidates = [], offsets = []) {
  const fractional = 69 + 12 * Math.log2(hz / concertA);
  const nearest = Math.round(fractional);
  const choices = target === null ? (candidates.length ? candidates : [nearest, nearest - 1, nearest + 1, nearest - 2, nearest + 2]) : [target];
  let best = null;
  for (const midi of choices) {
    const targetHz = frequency(midi, concertA, temperament, offsets);
    const cents = 1200 * Math.log2(hz / targetHz);
    if (!best || Math.abs(cents) < Math.abs(best.cents)) best = { midi, targetHz, cents };
  }
  return { ...best, name: noteName(best.midi) };
}

// YIN uses a normalized difference curve to find the first convincing period.
// Decimation keeps the detector small enough to run alongside the UI.
export function makeDetector(sampleRate, minimum = 26, maximum = 2100, noiseFloor = 0.003) {
  const stride = Math.max(1, Math.floor(sampleRate / 12000));
  const rate = sampleRate / stride;
  const minLag = Math.max(2, Math.floor(rate / maximum));
  const maxLag = Math.ceil(rate / minimum);
  const width = Math.max(maxLag * 2, 512);
  const samples = new Float32Array(width + maxLag + 2);
  const difference = new Float32Array(maxLag + 2);

  function refinedPeriod(period) {
    const left = difference[period - 1], middle = difference[period], right = difference[period + 1];
    const curvature = left - 2 * middle + right;
    const correction = curvature > 0 ? (left - right) / (2 * curvature) : 0;
    return period + correction;
  }

  function frequencyAt(period) {
    return rate / refinedPeriod(period);
  }

  function nearbyValley(expected) {
    const radius = Math.max(1.5, 0.025 * expected);
    let best = 0;
    for (let lag = Math.max(2, Math.ceil(expected - radius)); lag <= Math.min(maxLag, Math.floor(expected + radius)); lag++) {
      if (difference[lag] < difference[lag - 1] && difference[lag] <= difference[lag + 1] &&
          (!best || difference[lag] < difference[best])) best = lag;
    }
    return best;
  }

  function recoverNoisyNote() {
    // Keep the stricter bass behavior. For higher pitches, insist on consistent
    // repetition across several periods before accepting a shallower dip.
    const longest = Math.min(maxLag, Math.ceil(rate / 180));
    for (let lag = minLag; lag <= longest; lag++) {
      if (difference[lag] >= 0.39 || difference[lag] >= difference[lag - 1] ||
          difference[lag] > difference[lag + 1]) continue;
      const period = refinedPeriod(lag);
      const repetitions = [2, 3, 4].map(multiple => nearbyValley(period * multiple));
      if (repetitions.some(position => !position || difference[position] >= 0.39)) continue;
      const estimates = repetitions.map((position, i) => refinedPeriod(position) / (i + 2));
      const average = estimates.reduce((sum, value) => sum + value, 0) / estimates.length;
      if (estimates.some(value => Math.abs(value / average - 1) > 0.018)) continue;
      const hz = rate / average;
      if (hz >= Math.max(minimum, 180) && hz <= maximum * 1.01) {
        return { hz, error: (difference[lag] + repetitions.reduce((sum, index) => sum + difference[index], 0)) / 4 };
      }
    }
    return null;
  }

  return function detect(frame) {
    const start = frame.length - samples.length * stride;
    if (start < 0) return null;
    let mean = 0;
    for (let i = 0; i < samples.length; i++) {
      let sum = 0;
      for (let j = 0; j < stride; j++) sum += frame[start + i * stride + j];
      samples[i] = sum / stride;
      mean += samples[i];
    }
    mean /= samples.length;
    let energy = 0;
    for (const sample of samples) energy += (sample - mean) ** 2;
    if (Math.sqrt(energy / samples.length) < noiseFloor) return null;

    let running = 0;
    let firstPeriod = 0;
    let doubledFrom = 0, doubledTo = 0, doubledPeriod = 0;
    let shallowHighPeriod = false, lowCandidate = null;
    difference[0] = 1;
    for (let lag = 1; lag <= maxLag + 1; lag++) {
      let sum = 0;
      for (let i = 0; i < width; i++) {
        const delta = samples[i] - samples[i + lag];
        sum += delta * delta;
      }
      running += sum;
      difference[lag] = running > 0 ? sum * lag / running : 1;
      const period = lag - 1;
      const valley = lag > minLag && difference[period] <= difference[lag] &&
        difference[period] < difference[period - 1];
      if (lowCandidate) continue;
      if (!firstPeriod && valley && rate / period >= 180 &&
          difference[period] >= 0.16 && difference[period] < 0.39) shallowHighPeriod = true;
      if (!firstPeriod && valley && difference[period] < 0.16) {
        const hz = frequencyAt(period);
        if (hz < minimum * 0.99 || hz > maximum * 1.01) return null;
        // A strong second harmonic can create the first dip near half the true period.
        // Only look lower for bass-range candidates whose first dip is imperfect.
        doubledFrom = Math.ceil(period * 1.95);
        doubledTo = Math.min(maxLag, Math.floor(period * 2.05));
        if (hz > 200 || difference[period] < 0.008 || doubledFrom > doubledTo) {
          if (!shallowHighPeriod || hz >= 180) return hz;
          lowCandidate = { hz, error: difference[period] };
          continue;
        }
        firstPeriod = period;
      }
      if (firstPeriod && period >= doubledFrom && valley &&
          (!doubledPeriod || difference[period] < difference[doubledPeriod])) doubledPeriod = period;
      if (firstPeriod && period >= doubledTo) {
        const firstError = difference[firstPeriod];
        const doubledError = difference[doubledPeriod];
        if (doubledPeriod && firstError - doubledError >= 0.007 && doubledError < firstError * 0.55) {
          const lower = frequencyAt(doubledPeriod);
          if (lower >= minimum * 0.99) {
            if (!shallowHighPeriod || lower >= 180) return lower;
            lowCandidate = { hz: lower, error: doubledError };
            continue;
          }
        }
        const hz = frequencyAt(firstPeriod);
        if (!shallowHighPeriod || hz >= 180) return hz;
        lowCandidate = { hz, error: firstError };
      }
    }
    const recovered = recoverNoisyNote();
    if (!lowCandidate) return recovered?.hz ?? null;
    if (recovered) {
      const ratio = recovered.hz / lowCandidate.hz;
      if (ratio >= 1.95 && Math.abs(ratio - Math.round(ratio)) < 0.055 &&
          recovered.error <= lowCandidate.error + 0.09) return recovered.hz;
    }
    return lowCandidate.hz;
  };
}
