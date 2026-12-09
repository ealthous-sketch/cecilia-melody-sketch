import { makeDetector, noteName } from './pitch.mjs';
import { keyChoices, spellPitch, tabPosition, tabTunings } from './arrangement.mjs';

export const recordingLimit = 300;

export async function detectMelody(samples, rate, { minimum = 38, onProgress = () => {}, cancelled = () => false } = {}) {
  if (!Number.isFinite(rate) || rate < 8000 || rate > 192000 || !samples.length) throw new Error('No usable audio was decoded.');
  if (samples.length > rate * recordingLimit) throw new Error('Choose an audio clip of five minutes or less.');
  const stride = Math.max(1, Math.floor(rate / 12000));
  const maxLag = Math.ceil(rate / stride / minimum);
  const window = (Math.max(maxLag * 2, 512) + maxLag + 2) * stride;
  const detector = makeDetector(rate, minimum, 2100, 0.0015);
  const hop = Math.round(rate * 0.012);
  const levels = [];
  let highest = 0;
  for (let index = 0; index < samples.length; index += hop) {
    let power = 0;
    const end = Math.min(samples.length, index + hop);
    for (let i = index; i < end; i++) power += samples[i] ** 2;
    const rms = Math.sqrt(power / (end - index));
    levels.push(rms);
    highest = Math.max(rms, highest);
  }
  const floor = Math.max(0.0016, highest * 0.028);
  const scratch = new Float32Array(window);
  const frames = [];
  for (let i = 0; i < levels.length; i++) {
    if (i % 32 === 0) {
      if (cancelled()) return [];
      onProgress(i / levels.length);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (levels[i] < floor) { frames.push(null); continue; }
    const start = i * hop + Math.floor((hop - window) / 2);
    const first = Math.max(0, start);
    const end = Math.min(samples.length, start + window);
    const pad = first !== start || end !== start + window;
    if (pad) {
      scratch.fill(0);
      scratch.set(samples.subarray(first, end), first - start);
    }
    const hz = detector(pad ? scratch : samples.subarray(first, end));
    const midi = hz ? Math.round(69 + 12 * Math.log2(hz / 440)) : null;
    frames.push(midi);
  }
  onProgress(1);
  const stable = frames.map((midi, i) => {
    if (midi === null || i === 0 || i === frames.length - 1) return midi;
    const previous = frames[i - 1], next = frames[i + 1];
    return previous !== null && previous === next ? previous : midi;
  });
  const segments = [];
  for (let i = 0; i < stable.length;) {
    const start = i;
    const midi = stable[i++];
    while (i < stable.length && stable[i] === midi) i++;
    if (midi !== null && i - start >= 5) {
      const previous = segments.at(-1);
      if (previous?.midi === midi && start - previous.last <= 3 && levels.slice(previous.last, start).every(level => level >= floor)) {
        previous.last = i;
      } else {
        segments.push({ midi, first: start, last: i });
      }
    }
  }
  return segments.map(segment => ({ midi: segment.midi, start: segment.first * hop / rate,
    end: Math.min(samples.length, segment.last * hop) / rate,
    accent: Math.max(...levels.slice(segment.first, Math.min(segment.last, segment.first + 10))) / highest }));
}

const durations = [
  [16, 'whole', 0], [12, 'half', 1], [8, 'half', 0], [6, 'quarter', 1],
  [4, 'quarter', 0], [3, 'eighth', 1], [2, 'eighth', 0], [1, '16th', 0]
];

export function scoreMelody(notes, { bpm = 100, grid = 2, transpose = 0, clef = 'auto', beats = 4, origin = notes[0]?.start ?? 0, keyId = '', format = 'staff' } = {}) {
  const key = keyChoices.find(choice => choice.id === keyId) ?? null;
  const tuning = tabTunings[format] ?? null;
  if (!Number.isInteger(bpm) || bpm < 30 || bpm > 300 || ![1, 2, 4].includes(grid) ||
      !Number.isInteger(transpose) || Math.abs(transpose) > 24 || ![2, 3, 4].includes(beats) ||
      !['auto', 'G', 'F'].includes(clef) || !Number.isFinite(origin) || (keyId && !key) ||
      !['staff', 'guitar', 'bass'].includes(format)) throw new Error('Invalid score settings.');
  const events = [];
  const measureSize = beats * 4;
  const quantum = 60 / bpm / (4 / grid);
  const tick = time => Math.max(0, Math.round((time - origin) / quantum) * grid);
  let next = 0;
  let previousPosition = null;
  for (const note of notes) {
    if (!Number.isInteger(note.midi) || !Number.isFinite(note.start) || !Number.isFinite(note.end) || note.end <= note.start) continue;
    const start = Math.max(next, tick(note.start));
    const end = Math.max(start + grid, tick(note.end));
    const midi = Math.min(127, Math.max(0, note.midi + transpose));
    const tab = tuning ? tabPosition(midi, tuning, previousPosition, note.string) : null;
    events.push({ midi, start, length: end - start, time: note.start - origin, sourceIndex: note.sourceIndex ?? events.length, tab });
    if (tab) previousPosition = tab;
    next = end;
  }
  const selectedClef = clef === 'auto' ? (events.reduce((total, note) => total + note.midi, 0) < events.length * 55 ? 'F' : 'G') : clef;
  const measures = [];
  let cursor = 0;
  function append(event, length) {
    const total = length;
    while (length > 0) {
      const measure = Math.floor(cursor / measureSize);
      const room = measureSize - cursor % measureSize;
      const [size, type, dots] = durations.find(([size]) => size <= Math.min(room, length));
      if (!measures[measure]) measures[measure] = [];
      measures[measure].push({ midi: event?.midi ?? null, sourceIndex: event?.sourceIndex, tab: event?.tab, size, type, dots,
        tieStop: event !== null && length < total, tieStart: event !== null && length > size });
      length -= size;
      cursor += size;
    }
  }
  for (const event of events) {
    append(null, event.start - cursor);
    append(event, event.length);
  }
  if (cursor % measureSize) append(null, measureSize - cursor % measureSize);
  return { bpm, beats, clef: selectedClef, events, measures, key, tuning, format };
}

export const writtenPitch = spellPitch;

export function musicXML(score) {
  if (score.tuning && score.events.some(event => !event.tab)) throw new Error('Some notes are outside the TAB range. Correct them or export standard notation.');
  const key = score.key ? `<key${score.tuning ? ' print-object="no"' : ''}><fifths>${score.key.fifths}</fifths><mode>${score.key.mode}</mode></key>` : '';
  const clef = score.tuning ? `<clef><sign>TAB</sign><line>${score.tuning.length - 1}</line></clef>` : `<clef><sign>${score.clef}</sign><line>${score.clef === 'F' ? 4 : 2}</line></clef>`;
  const staffDetails = score.tuning ? `<staff-details><staff-lines>${score.tuning.length}</staff-lines>${score.tuning.slice().reverse().map((midi, i) => {
    const { step, octave } = writtenPitch(midi);
    return `<staff-tuning line="${i + 1}"><tuning-step>${step}</tuning-step><tuning-octave>${octave}</tuning-octave></staff-tuning>`;
  }).join('')}</staff-details>` : '';
  const measures = score.measures.map((notes, index) => {
    const setup = index ? '' : `<attributes><divisions>4</divisions>${key}<time><beats>${score.beats}</beats><beat-type>4</beat-type></time>${clef}${staffDetails}</attributes><direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${score.bpm}</per-minute></metronome></direction-type><sound tempo="${score.bpm}"/></direction>`;
    const contents = notes.map(note => {
      const pitch = note.midi === null ? '<rest/>' : (() => {
        const p = writtenPitch(note.midi, score.key);
        return `<pitch><step>${p.step}</step>${p.alter ? `<alter>${p.alter}</alter>` : ''}<octave>${p.octave}</octave></pitch>`;
      })();
      const ties = [note.tieStop ? 'stop' : '', note.tieStart ? 'start' : ''].filter(Boolean);
      const technical = note.tab ? `<technical><string>${note.tab.string}</string><fret>${note.tab.fret}</fret></technical>` : '';
      const notation = ties.map(type => `<tied type="${type}"/>`).join('') + technical;
      return `<note>${pitch}<duration>${note.size}</duration>${ties.map(type => `<tie type="${type}"/>`).join('')}<type>${note.type}</type>${'<dot/>'.repeat(note.dots)}${notation ? `<notations>${notation}</notations>` : ''}</note>`;
    }).join('\n');
    return `<measure number="${index + 1}">${setup}\n${contents}\n</measure>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0"><work><work-title>St. Cecilia melody sketch</work-title></work><part-list><score-part id="P1"><part-name>Melody</part-name></score-part></part-list><part id="P1">\n${measures}\n</part></score-partwise>\n`;
}

export function labelNote(midi) { return noteName(midi); }
