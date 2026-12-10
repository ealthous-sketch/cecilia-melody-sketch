import { makeDetector, noteName } from './pitch.mjs';
import { keyAccidental, keyChoices, spellPitch, tabPosition, tabTunings } from './arrangement.mjs';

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

export const durations = [
  [16, 'whole', 0, false], [12, 'half', 1, false], [8, 'half', 0, false], [6, 'quarter', 1, false],
  [4, 'quarter', 0, false], [3, 'eighth', 1, false], [2, 'eighth', 0, false], [1, '16th', 0, false]
];

export const durations12 = [
  [48, 'whole', 0, false],
  [36, 'half', 1, false],
  [24, 'half', 0, false],
  [18, 'quarter', 1, false],
  [12, 'quarter', 0, false],
  [9, 'eighth', 1, false],
  [8, 'quarter', 0, true],
  [6, 'eighth', 0, false],
  [4, 'eighth', 0, true],
  [3, '16th', 0, false],
  [2, '16th', 0, true],
  [1, '32nd', 0, true]
];

export function buildMeasures(events, beats, minMeasures = 0, divisions = 4) {
  const table = divisions === 12 ? durations12 : durations;
  const measureSize = beats * divisions;
  const halfBar = 2 * divisions;
  const measures = [];
  let cursor = 0;

  function append(sounding, length) {
    while (length > 0) {
      const measure = Math.floor(cursor / measureSize);
      const offset = cursor % measureSize;
      const room = measureSize - offset;
      const measureRest = !sounding.length && offset === 0 && length >= measureSize;
      const beatOffset = offset % divisions;
      const middleBar = beats === 4 && offset > 0 && offset < halfBar && offset + length > halfBar;

      // Preserve quarter-note triplets (size 8 in divisions=12) across beat boundaries when aligned to half-bar thirds
      const isQuarterTriplet = divisions === 12 && length === 8 && offset % 8 === 0 && room >= 8;
      // Preserve eighth-note triplet subdivisions (size 4 in divisions=12) when aligned inside a beat
      const isEighthTriplet = divisions === 12 && (length === 4 || (beatOffset === 4 || beatOffset === 8)) && offset % 4 === 0 && room >= 4 && length >= 4;

      let chosen;
      if (measureRest) {
        chosen = [measureSize, 'whole', 0, false];
      } else if (isQuarterTriplet) {
        chosen = [8, 'quarter', 0, true];
      } else if (isEighthTriplet && (length === 4 || (beatOffset % 4 === 0 && beatOffset % 3 !== 0))) {
        chosen = [4, 'eighth', 0, true];
      } else {
        const limit = Math.min(room, length, beatOffset ? divisions - beatOffset : middleBar ? halfBar - offset : room);
        chosen = table.find(([size]) => size <= limit) ?? table.at(-1);
      }

      const [size, type, dots, tuplet] = chosen;
      if (!measures[measure]) measures[measure] = [];
      for (const [index, event] of (sounding.length ? sounding : [null]).entries()) {
        const attack = event?.start === cursor;
        measures[measure].push({
        id: event?.id ?? null,
        midi: event?.midi ?? null,
        sourceIndex: event?.sourceIndex,
        tab: event?.tab ?? null,
        accidental: event?.accidental ?? '',
        dynamic: attack ? (event.dynamic ?? '') : '',
        articulation: attack ? (event.articulation ?? '') : '',
        tick: cursor,
        chord: index > 0,
        size, type, dots,
        tuplet: tuplet ? 3 : 0,
        measureRest,
        tieStop: event !== null && cursor > event.start,
        tieStart: event !== null && cursor + size < event.start + event.length
        });
      }
      length -= size;
      cursor += size;
    }
  }

  let next = 0;
  let sounding = [];
  while (next < events.length || sounding.length) {
    sounding = sounding.filter(note => note.start + note.length > cursor);
    while (events[next]?.start === cursor) sounding.push(events[next++]);
    const end = Math.min(events[next]?.start ?? Infinity, ...sounding.map(note => note.start + note.length));
    if (!Number.isFinite(end)) break;
    append(sounding, end - cursor);
  }
  if (cursor % measureSize) append([], measureSize - cursor % measureSize);
  while (measures.length < minMeasures) append([], measureSize);
  return measures;
}

export function scoreFromEvents(rawEvents, { bpm = 100, transpose = 0, clef = 'auto', beats = 4, keyId = '', format = 'staff', minMeasures = 0, divisions = 4 } = {}) {
  const key = keyChoices.find(choice => choice.id === keyId) ?? null;
  const tuning = tabTunings[format] ?? null;
  if (!Number.isInteger(bpm) || bpm < 30 || bpm > 300 || ![4, 12].includes(divisions) ||
      !Number.isInteger(transpose) || Math.abs(transpose) > 24 || ![2, 3, 4].includes(beats) ||
      !['auto', 'G', 'F'].includes(clef) || (keyId && !key) ||
      !['staff', 'guitar', 'bass'].includes(format)) throw new Error('Invalid score settings.');
  const ordered = rawEvents
    .filter(item => Number.isInteger(item.midi) && Number.isInteger(item.start) && item.start >= 0 && Number.isInteger(item.length) && item.length >= 1)
    .slice()
    .sort((a, b) => a.start - b.start || String(a.id ?? '').localeCompare(String(b.id ?? '')));
  const events = [];
  let previousPosition = null;
  const stringEnds = new Map();
  for (let i = 0; i < ordered.length; i++) {
    const item = ordered[i];
    const start = item.start;
    const midi = Math.min(127, Math.max(0, item.midi + transpose));
    for (const [string, end] of stringEnds) if (end <= start) stringEnds.delete(string);
    const tab = tuning ? tabPosition(midi, tuning, previousPosition, item.string, stringEnds) : null;
    events.push({
      id: item.id ?? i + 1,
      midi,
      start,
      length: item.length,
      time: start * (60 / bpm / divisions),
      sourceIndex: item.sourceIndex ?? i,
      string: item.string ?? null,
      accidental: item.accidental ?? '',
      dynamic: item.dynamic ?? '',
      articulation: item.articulation ?? '',
      tab
    });
    if (tab) {
      previousPosition = tab;
      stringEnds.set(tab.string, start + item.length);
    }
  }
  const selectedClef = clef === 'auto' ? (events.length && events.reduce((total, note) => total + note.midi, 0) < events.length * 55 ? 'F' : 'G') : clef;
  const measures = buildMeasures(events, beats, minMeasures, divisions);
  return { bpm, beats, divisions, clef: selectedClef, events, measures, key, tuning, format };
}

export function scoreMelody(notes, { bpm = 100, grid = 2, transpose = 0, clef = 'auto', beats = 4, origin = notes[0]?.start ?? 0, keyId = '', format = 'staff' } = {}) {
  const key = keyChoices.find(choice => choice.id === keyId) ?? null;
  const tuning = tabTunings[format] ?? null;
  if (!Number.isInteger(bpm) || bpm < 30 || bpm > 300 || ![1, 2, 4].includes(grid) ||
      !Number.isInteger(transpose) || Math.abs(transpose) > 24 || ![2, 3, 4].includes(beats) ||
      !['auto', 'G', 'F'].includes(clef) || !Number.isFinite(origin) || (keyId && !key) ||
      !['staff', 'guitar', 'bass'].includes(format)) throw new Error('Invalid score settings.');
  const events = [];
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
    events.push({
      id: note.id ?? events.length + 1,
      midi, start, length: end - start, time: note.start - origin,
      sourceIndex: note.sourceIndex ?? events.length,
      accidental: note.accidental ?? '',
      dynamic: note.dynamic ?? '',
      articulation: note.articulation ?? '',
      tab
    });
    if (tab) previousPosition = tab;
    next = end;
  }
  const selectedClef = clef === 'auto' ? (events.reduce((total, note) => total + note.midi, 0) < events.length * 55 ? 'F' : 'G') : clef;
  const measures = buildMeasures(events, beats, 0, 4);
  return { bpm, beats, divisions: 4, clef: selectedClef, events, measures, key, tuning, format };
}

export const writtenPitch = spellPitch;

function scoreXmlText(text) {
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function xmlSafeId(raw) {
  return String(raw).replace(/[^A-Za-z0-9_-]/g, '_');
}

function beamMarkup(notes, divisions = 4) {
  let start = 0;
  const positions = notes.map(note => { const at = start; start += note.size; return at; });
  const eligible = (note, level) => note && note.midi !== null && (note.type === '16th' || (level === 1 && note.type === 'eighth'));
  const group = index => Math.floor(positions[index] / divisions);
  const connects = (index, other, level) => eligible(notes[other], level) && group(index) === group(other);
  return notes.map((note, index) => {
    if (!eligible(note, 1)) return '';
    const before = connects(index, index - 1, 1), after = connects(index, index + 1, 1);
    if (!before && !after) return '';
    const primary = before ? (after ? 'continue' : 'end') : 'begin';
    if (!eligible(note, 2)) return `<beam number="1">${primary}</beam>`;
    const secondBefore = connects(index, index - 1, 2), secondAfter = connects(index, index + 1, 2);
    const secondary = secondBefore ? (secondAfter ? 'continue' : 'end') : secondAfter ? 'begin' : before ? 'backward hook' : 'forward hook';
    return `<beam number="1">${primary}</beam><beam number="2">${secondary}</beam>`;
  });
}

function tupletFlags(notes) {
  const flags = notes.map(() => '');
  let i = 0;
  while (i < notes.length) {
    if (!notes[i].tuplet) { i++; continue; }
    const type = notes[i].type;
    let j = i;
    while (j < notes.length && notes[j].tuplet && notes[j].type === type && j - i < 3) j++;
    const count = j - i;
    if (count >= 2) {
      flags[i] = 'start';
      flags[j - 1] = 'stop';
    }
    i = j;
  }
  return flags;
}

function partMeasuresXML(score, includeTempo = true, partIndex = 0, includeIds = false) {
  const divisions = score.divisions ?? 4;
  const key = score.key ? `<key${score.tuning ? ' print-object="no"' : ''}><fifths>${score.key.fifths}</fifths><mode>${score.key.mode}</mode></key>` : '';
  const clef = score.tuning ? `<clef><sign>TAB</sign><line>${score.tuning.length - 1}</line></clef>` : `<clef><sign>${score.clef}</sign><line>${score.clef === 'F' ? 4 : 2}</line></clef>`;
  const staffDetails = score.tuning ? `<staff-details><staff-lines>${score.tuning.length}</staff-lines>${score.tuning.slice().reverse().map((midi, i) => {
    const { step, octave } = writtenPitch(midi);
    return `<staff-tuning line="${i + 1}"><tuning-step>${step}</tuning-step><tuning-octave>${octave}</tuning-octave></staff-tuning>`;
  }).join('')}</staff-details>` : '';
  const segCounts = new Map();
  return score.measures.map((notes, index) => {
    const tempo = includeTempo ? `<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${score.bpm}</per-minute></metronome></direction-type><sound tempo="${score.bpm}"/></direction>` : '';
    const setup = index ? '' : `<attributes><divisions>${divisions}</divisions>${key}<time><beats>${score.beats}</beats><beat-type>4</beat-type></time>${clef}${staffDetails}</attributes>${tempo}`;
    const anchors = notes.filter(note => !note.chord);
    const beams = beamMarkup(anchors, divisions);
    const tuplets = tupletFlags(anchors);
    let anchor = -1;
    const measureAccidentals = new Map();
    const contents = notes.map(note => {
      if (!note.chord) anchor++;
      const dynamicDir = note.dynamic ? `<direction placement="below"><direction-type><dynamics><${note.dynamic}/></dynamics></direction-type></direction>\n` : '';
      let accidentalTag = '';
      const pitch = note.midi === null ? (note.measureRest ? '<rest measure="yes"/>' : '<rest/>') : (() => {
        const p = writtenPitch(note.midi, score.key, note.accidental);
        if (!score.tuning && !note.tieStop) {
          const pitchKey = `${p.step}${p.octave}`;
          const activeAlter = measureAccidentals.has(pitchKey) ? measureAccidentals.get(pitchKey) : keyAccidental(score.key, p.step);
          if (p.alter !== activeAlter || (note.accidental === 'natural' && p.alter === 0 && activeAlter !== 0)) {
            accidentalTag = `<accidental>${p.alter > 0 ? 'sharp' : p.alter < 0 ? 'flat' : 'natural'}</accidental>`;
            measureAccidentals.set(pitchKey, p.alter);
          }
        }
        return `<pitch><step>${p.step}</step>${p.alter ? `<alter>${p.alter}</alter>` : ''}<octave>${p.octave}</octave></pitch>`;
      })();
      const ties = [note.tieStop ? 'stop' : '', note.tieStart ? 'start' : ''].filter(Boolean);
      const technical = note.tab ? `<technical><string>${note.tab.string}</string><fret>${note.tab.fret}</fret></technical>` : '';
      const artic = note.articulation ? `<articulations><${note.articulation}/></articulations>` : '';
      const tupletNotation = note.chord ? '' : tuplets[anchor] === 'start' ? '<tuplet type="start" bracket="yes"/>' : tuplets[anchor] === 'stop' ? '<tuplet type="stop"/>' : '';
      const notation = ties.map(type => `<tied type="${type}"/>`).join('') + tupletNotation + technical + artic;
      const type = note.measureRest ? '' : `<type>${note.type}</type>${'<dot/>'.repeat(note.dots)}`;
      const timeMod = note.tuplet ? '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>' : '';
      let idAttr = '';
      if (includeIds && note.midi !== null && note.id != null) {
        const keyId = String(note.id);
        const seg = segCounts.get(keyId) ?? 0;
        segCounts.set(keyId, seg + 1);
        idAttr = ` id="cn_p${partIndex}_e${xmlSafeId(keyId)}_s${seg}"`;
      }
      return `${dynamicDir}<note${idAttr}>${note.chord ? '<chord/>' : ''}${pitch}<duration>${note.size}</duration>${ties.map(type => `<tie type="${type}"/>`).join('')}${type}${accidentalTag}${timeMod}${note.chord ? '' : beams[anchor]}${notation ? `<notations>${notation}</notations>` : ''}</note>`;
    }).join('\n');
    const finish = index === score.measures.length - 1 ? '<barline location="right"><bar-style>light-heavy</bar-style></barline>' : '';
    return `<measure number="${index + 1}">${setup}\n${contents}\n${finish}</measure>`;
  }).join('\n');
}

export function musicXML(score, { title = 'Untitled melody', composer = '', includeIds = false } = {}) {
  if (score.tuning && score.events.some(event => !event.tab)) throw new Error('Some notes are outside the TAB range. Correct them or export standard notation.');
  const measures = partMeasuresXML(score, true, 0, includeIds);
  const heading = scoreXmlText(title.trim() || 'Untitled melody');
  const author = scoreXmlText(composer.trim());
  const identification = author ? `<identification><creator type="composer">${author}</creator></identification>` : '';
  const credits = `<credit page="1"><credit-type>title</credit-type><credit-words justify="center" halign="center" valign="top" font-size="22" font-weight="bold">${heading}</credit-words></credit>${author ? `<credit page="1"><credit-type>composer</credit-type><credit-words justify="right" halign="right" valign="top" font-size="12">${author}</credit-words></credit>` : ''}`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0"><work><work-title>${heading}</work-title></work><movement-title>${heading}</movement-title>${identification}${credits}<part-list><score-part id="P1"><part-name print-object="no">${score.tuning ? 'Tablature' : 'Melody'}</part-name></score-part></part-list><part id="P1">\n${measures}\n</part></score-partwise>\n`;
}

export function multiPartMusicXML(parts, { title = 'Untitled project', composer = '', includeIds = false } = {}) {
  if (!parts.length) throw new Error('Add at least one track to export.');
  const divisions = parts[0].score.divisions ?? 4;
  const maxMeasures = Math.max(1, ...parts.map(part => part.score.measures.length));
  const padded = parts.map(part => {
    if (part.score.tuning && part.score.events.some(event => !event.tab)) {
      throw new Error(`Some notes in "${part.name}" are outside the TAB range. Correct them or switch to staff notation.`);
    }
    const measures = buildMeasures(part.score.events, part.score.beats, maxMeasures, part.score.divisions ?? divisions);
    return { name: part.name, score: { ...part.score, measures } };
  });
  const heading = scoreXmlText(title.trim() || 'Untitled project');
  const author = scoreXmlText(composer.trim());
  const identification = author ? `<identification><creator type="composer">${author}</creator></identification>` : '';
  const credits = `<credit page="1"><credit-type>title</credit-type><credit-words justify="center" halign="center" valign="top" font-size="22" font-weight="bold">${heading}</credit-words></credit>${author ? `<credit page="1"><credit-type>composer</credit-type><credit-words justify="right" halign="right" valign="top" font-size="12">${author}</credit-words></credit>` : ''}`;
  const partList = padded.map((part, i) => `<score-part id="P${i + 1}"><part-name>${scoreXmlText(part.name || `Track ${i + 1}`)}</part-name></score-part>`).join('');
  const partBodies = padded.map((part, i) => `<part id="P${i + 1}">\n${partMeasuresXML(part.score, i === 0, i, includeIds)}\n</part>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0"><work><work-title>${heading}</work-title></work><movement-title>${heading}</movement-title>${identification}${credits}<part-list>${partList}</part-list>\n${partBodies}\n</part-list-end-removed>\n`.replace('</part-list-end-removed>', '</score-partwise>');
}

export function labelNote(midi) { return noteName(midi); }
