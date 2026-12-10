import assert from 'node:assert/strict';
import { detectMelody, multiPartMusicXML, musicXML, recordingLimit, scoreFromEvents, scoreMelody, writtenPitch } from './engine.mjs';
import { detectChords } from './chords.mjs';
import { diatonicMidi, estimateKey, estimateRhythm, keyChoices, tabPosition, tabTunings } from './arrangement.mjs';
import {
  createProject, createTrack, deleteEvent, deserializeWorkspace, duplicateEvent,
  eventsFromDetected, insertEvent, insertTriplet, quantizeEvents, scaleEventsRhythm,
  serializeWorkspace, shiftEvent, studioDivisions, transposeEvents, updateEvent
} from './composer.mjs';

function melody(rate, events, duration = 4, noise = 0) {
  let seed = 312844;
  const sample = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return 2 * seed / 0xffffffff - 1; };
  const result = Float32Array.from({ length: duration * rate }, () => sample() * noise);
  for (const [midi, start, length, accent = 1] of events) {
    const f = 440 * 2 ** ((midi - 69) / 12);
    for (let i = 0; i < Math.floor(rate * length); i++) {
      const t = i / rate;
      const env = Math.min(1, t * 160, (length - t) * 125);
      result[Math.round(start * rate) + i] += accent * env * (0.24 * Math.sin(2 * Math.PI * f * t) + 0.08 * Math.sin(4 * Math.PI * f * t));
    }
  }
  return result;
}

const phrase = [[60, .13, .48], [64, .63, .47], [67, 1.13, .47], [64, 1.88, .23], [66, 2.13, .94]];
for (const rate of [24000, 44100, 48000, 96000]) {
  const notes = await detectMelody(melody(rate, phrase, 4, .008), rate);
  assert.deepEqual(notes.map(note => note.midi), phrase.map(([midi]) => midi));
  for (let i = 0; i < notes.length; i++) assert.ok(Math.abs(notes[i].start - phrase[i][1]) < .06);
  const score = scoreMelody(notes, { bpm: 120, grid: 2, transpose: 2 });
  assert.deepEqual(score.events.map(event => event.midi), [62, 66, 69, 66, 68]);
  assert.deepEqual(score.events.map(event => event.start), [0, 4, 8, 14, 16]);
  assert.equal(score.clef, 'G');
  assert.ok(score.measures[0].some(note => note.midi === null));
  assert.match(musicXML(score), /<pitch><step>F<\/step><alter>1<\/alter><octave>4<\/octave>/);
}

const bassInput = [[28, .15, .52], [28, .74, .48], [33, 1.27, .51]];
const bass = await detectMelody(melody(48000, bassInput, 2), 48000);
assert.deepEqual(bass.map(note => note.midi), [28, 28, 33]);
assert.equal(scoreMelody(bass).clef, 'F');
assert.match(musicXML(scoreMelody(bass)), /<clef><sign>F<\/sign><line>4<\/line><\/clef>/);

assert.deepEqual(await detectMelody(new Float32Array(24000), 24000), []);
assert.deepEqual(await detectMelody(melody(24000, [], 1, .008), 24000), []);
assert.deepEqual(await detectMelody(melody(24000, phrase), 24000, { cancelled: () => true }), []);
await assert.rejects(() => detectMelody(new Float32Array((recordingLimit + 1) * 8000), 8000), /five minutes/);
assert.throws(() => scoreMelody(bass, { bpm: 0 }), /settings/);
assert.deepEqual(writtenPitch(25), { step: 'C', alter: 1, octave: 1 });

const tied = scoreMelody([{ midi: 60, start: 0, end: 2.25 }, { midi: 65, start: 2.5, end: 3 }], { bpm: 120, grid: 2 });
assert.equal(tied.measures.length, 2);
assert.equal(tied.measures[0].at(-1).tieStart, true);
assert.equal(tied.measures[1][0].tieStop, true);
assert.ok(tied.measures.every(measure => measure.reduce((total, note) => total + note.size, 0) === 16));
assert.match(musicXML(tied), /<tie type="start"\/>.*<notations><tied type="start"\/>/);
const edited = scoreMelody([{ midi: 61, start: .65, end: 1.9 }], { bpm: 120, beats: 3, origin: .15 });
assert.equal(edited.events[0].start, 4);
assert.equal(edited.measures[0][0].midi, null);
assert.equal(edited.measures[0].at(-1).tieStart, true);
assert.equal(edited.measures[1][0].tieStop, true);
assert.ok(edited.measures.every(measure => measure.reduce((total, note) => total + note.size, 0) === 12));
assert.match(musicXML(edited), /<beats>3<\/beats><beat-type>4<\/beat-type>/);
assert.equal(scoreMelody([], { beats: 2 }).measures.length, 0);
assert.throws(() => scoreMelody(bass, { beats: 0 }), /settings/);
const engravedXML = musicXML(scoreMelody([
  { midi: 60, start: 0, end: .25 }, { midi: 62, start: .25, end: .5 }, { midi: 64, start: 3, end: 3.5 }
], { bpm: 120, beats: 3 }), { title: 'Study < I & II', composer: 'A & B' });
assert.match(engravedXML, /<work-title>Study &lt; I &amp; II<\/work-title>/);
assert.match(engravedXML, /<creator type="composer">A &amp; B<\/creator>/);
assert.match(engravedXML, /<beam number="1">begin<\/beam>/);
assert.match(engravedXML, /<beam number="1">end<\/beam>/);
assert.match(engravedXML, /<rest measure="yes"\/><duration>12<\/duration>/);
assert.match(engravedXML, /<bar-style>light-heavy<\/bar-style>/);

for (const [bpm, beats] of [[85, 3], [96, 4], [132, 2]]) {
  const pulse = 60 / bpm;
  const accented = Array.from({ length: 24 }, (_, i) => ({ midi: 60, start: i * pulse, end: (i + .72) * pulse, accent: i % beats === 0 ? 1 : .35 }));
  assert.deepEqual(estimateRhythm(accented), { bpm, beats });
  assert.equal(estimateRhythm(accented.map(note => ({ ...note, accent: 1 }))).beats, null);
}
assert.deepEqual(estimateRhythm([]), { bpm: null, beats: null });
const fScale = [65, 67, 69, 70, 72, 74, 76, 77].map((midi, i) => ({ midi, start: i, end: i + (i % 4 === 0 || i === 7 ? 1.2 : .4) }));
const fMajor = keyChoices.find(key => key.name === 'F major');
assert.equal(estimateKey(fScale), fMajor);
assert.equal(estimateKey(fScale.slice(0, 2)), null);
assert.deepEqual(writtenPitch(70, fMajor), { step: 'B', alter: -1, octave: 4 });
assert.equal(diatonicMidi(4 * 7 + 6, fMajor), 70);
const flatXML = musicXML(scoreMelody(fScale, { keyId: fMajor.id }));
assert.match(flatXML, /<key><fifths>-1<\/fifths><mode>major<\/mode><\/key>/);
assert.match(flatXML, /<step>B<\/step><alter>-1<\/alter><octave>4<\/octave>/);

assert.deepEqual(tabPosition(64, tabTunings.guitar), { string: 1, fret: 0 });
assert.deepEqual(tabPosition(64, tabTunings.guitar, null, 2), { string: 2, fret: 5 });
const tabScore = scoreMelody([{ midi: 64, start: 0, end: 3, sourceIndex: 7, string: 2 }], { format: 'guitar', bpm: 120 });
assert.equal(tabScore.measures[1][0].sourceIndex, 7);
assert.match(musicXML(tabScore), /<staff-tuning line="1"><tuning-step>E<\/tuning-step><tuning-octave>2<\/tuning-octave>/);
assert.match(musicXML(tabScore), /<technical><string>2<\/string><fret>5<\/fret><\/technical>/);
assert.match(musicXML(scoreMelody(bass, { format: 'bass' })), /<staff-lines>4<\/staff-lines>/);
assert.throws(() => musicXML(scoreMelody(bass, { format: 'guitar' })), /outside the TAB range/);

// --- Composing Studio, Sharps/Flats, Triplets & Multi-Track Project Tests ---
let evs = eventsFromDetected([{ midi: 60, start: 0, end: 0.5 }, { midi: 64, start: 0.5, end: 1.0 }], { bpm: 120, grid: 6, origin: 0, divisions: studioDivisions });
assert.equal(evs.length, 2);
assert.deepEqual(evs.map(e => [e.midi, e.start, e.length]), [[60, 0, 12], [64, 12, 12]]);

// Explicit sharp/flat/natural spelling
assert.deepEqual(writtenPitch(66, null, 'sharp'), { step: 'F', alter: 1, octave: 4 });
assert.deepEqual(writtenPitch(66, null, 'flat'), { step: 'G', alter: -1, octave: 4 });
assert.deepEqual(writtenPitch(71, fMajor, 'natural'), { step: 'B', alter: 0, octave: 4 });

// Insert, update, shift, duplicate, delete
const ins = insertEvent(evs, { midi: 66, start: 24, length: 12, accidental: 'flat', dynamic: 'f', articulation: 'staccato' });
evs = ins.events;
assert.equal(evs.length, 3);
evs = updateEvent(evs, ins.created.id, { midi: 66, length: 24, accidental: 'flat' });
assert.equal(evs[2].accidental, 'flat');
evs = shiftEvent(evs, ins.created.id, 12);
assert.equal(evs[2].start, 36);
const dup = duplicateEvent(evs, ins.created.id);
assert.equal(dup.events.length, 4);
evs = deleteEvent(dup.events, dup.created.id);
assert.equal(evs.length, 3);

// Triplets (eighth triplets = 4, quarter triplets = 8 in divisions = 12)
const trip = insertTriplet([], { midi: 60, start: 0, unitLength: 4 });
assert.equal(trip.events.length, 3);
assert.deepEqual(trip.events.map(e => [e.start, e.length]), [[0, 4], [4, 4], [8, 4]]);
const tripWithQ = insertTriplet(trip.events, { midi: 65, start: 24, unitLength: 8, accidental: 'sharp' });
const tripScore = scoreFromEvents(tripWithQ.events, { bpm: 120, beats: 4, divisions: studioDivisions });
assert.equal(tripScore.measures.length, 1);
assert.equal(tripScore.measures[0].reduce((sum, n) => sum + n.size, 0), 48);
const tripXML = musicXML(tripScore, { includeIds: true });
assert.match(tripXML, /<divisions>12<\/divisions>/);
assert.match(tripXML, /<time-modification><actual-notes>3<\/actual-notes><normal-notes>2<\/normal-notes><\/time-modification>/);
assert.match(tripXML, /<tuplet type="start" bracket="yes"\/>/);
assert.match(tripXML, /<tuplet type="stop"\/>/);
assert.match(tripXML, /id="cn_p0_e/);

// Explicit sharp, flat, natural accidental tags in MusicXML
const accScore = scoreFromEvents([
  { id: 'a1', midi: 66, start: 0, length: 12, accidental: 'sharp' },
  { id: 'a2', midi: 66, start: 12, length: 12, accidental: 'flat' },
  { id: 'a3', midi: 71, start: 24, length: 12, accidental: 'natural' }
], { bpm: 100, beats: 4, keyId: fMajor.id, divisions: studioDivisions });
const accXML = musicXML(accScore);
assert.match(accXML, /<accidental>sharp<\/accidental>/);
assert.match(accXML, /<accidental>flat<\/accidental>/);
assert.match(accXML, /<accidental>natural<\/accidental>/);

// Retroactive half-time / double-time & quantize & transpose
const halfTime = scaleEventsRhythm(evs, 2);
assert.deepEqual(halfTime.map(e => [e.start, e.length]), [[0, 24], [24, 24], [72, 48]]);
const doubleTime = scaleEventsRhythm(halfTime, 0.5);
assert.deepEqual(doubleTime.map(e => [e.start, e.length]), [[0, 12], [12, 12], [36, 24]]);
const quantized = quantizeEvents([{ id: 'a', midi: 60, start: 2, length: 10 }], 12);
assert.deepEqual(quantized.map(e => [e.start, e.length]), [[0, 12]]);
assert.equal(transposeEvents(quantized, 5)[0].midi, 65);

// Multi-track project + multi-part MusicXML + v2->v3 migration
const leadTrack = createTrack({ name: 'Lead Melody', events: evs, minMeasures: 2 });
const bassTrack = createTrack({ name: 'Bass Line', format: 'bass', instrument: 'bass', events: [{ id: 'b1', midi: 36, start: 0, length: 24, dynamic: 'mf', articulation: 'accent' }], minMeasures: 1 });
const project = createProject({ title: 'St. Cecilia Suite', composer: 'Evan', bpm: 112, tempoAuto: false, beats: 4, tracks: [leadTrack, bassTrack] });

const leadScore = scoreFromEvents(leadTrack.events, { bpm: project.bpm, beats: project.beats, minMeasures: leadTrack.minMeasures, divisions: studioDivisions });
const bassScore = scoreFromEvents(bassTrack.events, { bpm: project.bpm, beats: project.beats, format: bassTrack.format, minMeasures: bassTrack.minMeasures, divisions: studioDivisions });
const multiXML = multiPartMusicXML([{ name: leadTrack.name, score: leadScore }, { name: bassTrack.name, score: bassScore }], { title: project.title, composer: project.composer });
assert.match(multiXML, /<score-part id="P1"><part-name>Lead Melody<\/part-name><\/score-part>/);
assert.match(multiXML, /<score-part id="P2"><part-name>Bass Line<\/part-name><\/score-part>/);
assert.match(multiXML, /<dynamics><f\/><\/dynamics>/);
assert.match(multiXML, /<articulations><staccato\/><\/articulations>/);
assert.match(multiXML, /<articulations><accent\/><\/articulations>/);
assert.match(multiXML, /<per-minute>112<\/per-minute>/);

const serialized = serializeWorkspace({ projects: [project], activeProjectId: project.id });
const restored = deserializeWorkspace(serialized);
assert.equal(restored.projects[0].tracks.length, 2);

const migrated = deserializeWorkspace({ version: 2, activeProjectId: 'p1', projects: [{ id: 'p1', title: 'Old', grid: 2, tracks: [{ id: 't1', events: [{ id: 'e1', midi: 60, start: 4, length: 4 }] }] }] });
assert.equal(migrated.projects[0].grid, 6);
assert.equal(migrated.projects[0].tracks[0].events[0].start, 12);
assert.equal(migrated.projects[0].tracks[0].events[0].length, 12);

const longPhrase = Array.from({ length: 600 }, (_, i) => [60 + i % 6, i * .5 + .03, .37, i % 3 === 0 ? 1 : .4]);
const longNotes = await detectMelody(melody(8000, longPhrase, recordingLimit), 8000);
assert.deepEqual(longNotes.map(note => note.midi), longPhrase.map(([midi]) => midi));
assert.deepEqual(estimateRhythm(longNotes), { bpm: 120, beats: 3 });
const longScore = scoreMelody(longNotes, { bpm: 120 });
assert.equal(longScore.measures.length, 150);
assert.ok(longScore.events.at(-1).time > 299);
const chordGroups = [[60, 64, 67], [57, 60, 64, 67], [52, 55, 59], [64]];
for (const rate of [24000, 48000]) {
  const audio = melody(rate, chordGroups.flatMap((pitches, i) => pitches.map(midi => [midi, .14 + .9 * i, .63, .65])), 4);
  const found = await detectChords(audio, rate);
  assert.deepEqual(found.map(note => note.midi), chordGroups.flat());
  assert.equal(new Set(found.map(note => note.start)).size, chordGroups.length);
  const events = eventsFromDetected(found, { bpm: 120, polyphonic: true });
  assert.equal(events[0].start, events[2].start);
  const score = scoreFromEvents(events, { bpm: 120, divisions: studioDivisions, format: 'guitar' });
  assert.equal(new Set(score.events.slice(0, 3).map(event => event.tab?.string)).size, 3);
  assert.match(musicXML(score), /<chord\/><pitch>/);
  assert.ok(score.measures.every(measure => measure.filter(note => !note.chord).reduce((total, note) => total + note.size, 0) === 48));
}
assert.deepEqual(await detectChords(new Float32Array(24000), 24000), []);
assert.deepEqual(await detectChords(melody(24000, [], 2, .016), 24000), []);
const overlapping = scoreFromEvents([{ id: 'tone-a', midi: 60, start: 0, length: 18 }, { id: 'tone-b', midi: 64, start: 6, length: 6 }], { bpm: 120, divisions: studioDivisions });
assert.ok(overlapping.measures[0].some(note => note.id === 'tone-a' && note.tieStop));
assert.ok(overlapping.measures[0].some(note => note.id === 'tone-b' && note.chord));
console.log('Single notes, five-minute audio, chord detection and engraving, TAB strings, rhythm, projects and MusicXML passed.');
