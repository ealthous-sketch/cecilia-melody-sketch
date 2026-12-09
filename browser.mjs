import { detectMelody, labelNote, musicXML, recordingLimit, scoreMelody, writtenPitch } from './engine.mjs';
import { diatonicMidi, estimateKey, estimateRhythm, keyChoices, maxFret } from './arrangement.mjs';

const el = id => document.getElementById(id);
const svgNS = 'http://www.w3.org/2000/svg';
let notes = [], result = null, active = null, version = 0;
let playback = null;
let rhythm = {}, scorePage = 0, editPage = 0;
let scoreView = 'paper', paperPage = 1, paperRequest = 0, engraved = null;
const appTitle = document.title;
const measuresPerPage = 24;
const notesPerPage = 40;
const corrections = new Map();
for (const key of keyChoices) el('key').add(new Option(key.name, key.id));
for (let steps = -12; steps <= 12; steps++) {
  if (!steps) continue;
  el('transpose').append(new Option(`${steps > 0 ? '+' : '−'}${Math.abs(steps)} semitone${Math.abs(steps) === 1 ? '' : 's'}`, String(steps)));
}

function status(message, error = false) {
  el('status').textContent = message;
  el('status').classList.toggle('error', error);
}

function settings(edited) {
  const automatic = el('tempo-auto').checked;
  el('bpm').disabled = automatic;
  el('clef').disabled = el('format').value !== 'staff';
  const tempo = automatic ? rhythm.bpm ?? 100 : el('bpm').valueAsNumber;
  if (automatic) el('bpm').value = tempo;
  const meter = el('meter').value;
  const key = el('key').value;
  const transpose = Number(el('transpose').value);
  let foundKey = null;
  if (key === 'auto') foundKey = estimateKey(edited.map(note => ({ ...note, midi: note.midi + transpose })));
  el('estimates').textContent = [
    automatic ? (rhythm.bpm ? `Estimated tempo: ${rhythm.bpm} BPM` : 'Tempo unclear · using 100 BPM') : '',
    meter === 'auto' ? (rhythm.beats ? `Estimated meter: ${rhythm.beats}/4` : 'Meter unclear · using 4/4') : '',
    key === 'auto' ? (foundKey ? `Estimated key: ${foundKey.name}` : 'Key unclear · no key signature') : ''
  ].filter(Boolean).join(' · ');
  return { bpm: tempo, grid: Number(el('grid').value), transpose, clef: el('clef').value,
    beats: meter === 'auto' ? rhythm.beats ?? 4 : Number(meter), keyId: key === 'auto' ? foundKey?.id ?? '' : key, format: el('format').value };
}

function setBusy(value) {
  for (const id of ['file', 'demo']) el(id).disabled = value;
  el('record').disabled = value && !active?.recorder;
}

function svg(parent, name, attributes, content) {
  const element = document.createElementNS(svgNS, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  if (content) element.textContent = content;
  parent.append(element);
  return element;
}

function scoreDetails() {
  return { title: el('work-title').value.trim() || 'Untitled melody', composer: el('composer').value.trim() };
}

function showScoreView(view) {
  scoreView = view;
  for (const name of ['paper', 'editor']) {
    el(`${name}-panel`).hidden = name !== view;
    el(`show-${name}`).setAttribute('aria-pressed', String(name === view));
  }
  if (view === 'paper') refreshPaper();
  else if (result) staff(result);
}

function showPaperPage() {
  const { toolkit, total, details, size } = engraved;
  paperPage = Math.max(1, Math.min(paperPage, total));
  el('paper-preview').replaceChildren(sheetPage(toolkit, paperPage, total, details, size));
  el('paper-range').textContent = `Page ${paperPage} of ${total}`;
  el('paper-previous').disabled = paperPage === 1;
  el('paper-next').disabled = paperPage === total;
  el('print-score').disabled = false;
}

async function refreshPaper() {
  const request = ++paperRequest;
  const score = result;
  const size = el('paper-size').value;
  const details = scoreDetails();
  const status = el('paper-status');
  el('retry-paper').hidden = true;
  if (engraved?.score === score && engraved.size === size && engraved.details.title === details.title && engraved.details.composer === details.composer) {
    showPaperPage();
    return;
  }
  engraved = null;
  for (const control of ['print-score', 'paper-previous', 'paper-next']) el(control).disabled = true;
  el('paper-preview').replaceChildren();
  el('paper-range').textContent = '';
  if (!score?.events.length || el('download').disabled) {
    status.textContent = el('score-hint').textContent || 'Make a score to see the print layout.';
    return;
  }
  status.textContent = 'Preparing print layout…';
  try {
    const toolkit = await loadEngraver();
    if (request !== paperRequest || result !== score || scoreView !== 'paper') return;
    toolkit.setOptions(engravingOptions(size));
    if (!toolkit.loadData(musicXML(score, details))) throw new Error('This score could not be engraved.');
    const total = toolkit.getPageCount();
    if (!total) throw new Error('The score contains no printable pages.');
    engraved = { score, toolkit, size, details, total };
    status.textContent = '';
    showPaperPage();
  } catch (error) {
    if (request !== paperRequest) return;
    engraved = null;
    status.textContent = `${error.message} MusicXML export is available.`;
    el('retry-paper').hidden = false;
  }
}

function preparePrint() {
  if (!engraved || engraved.score !== result) return false;
  if (document.body.classList.contains('print-ready')) return true;
  const { toolkit, total, details, size } = engraved;
  const pages = Array.from({ length: total }, (_, index) => sheetPage(toolkit, index + 1, total, details, size));
  el('paper-rule').textContent = `@page { size: ${paperSizes[size][2]} portrait; margin: 0; }`;
  el('print-sheets').replaceChildren(...pages);
  document.body.classList.add('print-ready');
  document.title = details.title;
  return true;
}

function staff(score) {
  const root = el('score');
  root.replaceChildren();
  const size = score.measures.length;
  scorePage = setPager('score', scorePage, measuresPerPage, size, 'Measures');
  const firstMeasure = scorePage * measuresPerPage;
  const maxWidth = Math.max(300, root.clientWidth);
  const rows = [];
  let row = [], rowWidth = 105;
  for (const measure of score.measures.slice(firstMeasure, firstMeasure + measuresPerPage)) {
    const width = measure.length * 38 + 30;
    if (row.length && (rowWidth + width > maxWidth || row.length === 4)) { rows.push(row); row = []; rowWidth = 105; }
    row.push(measure);
    rowWidth += width;
  }
  if (row.length) rows.push(row);
  let measureNumber = firstMeasure;
  const natural = 'CDEFGAB';
  const bottom = score.clef === 'F' ? 2 * 7 + 4 : 4 * 7 + 2;
  for (const group of rows) {
    const width = 105 + group.reduce((n, measure) => n + measure.length * 38 + 30, 0);
    const steps = score.tuning ? [] : group.flat().filter(note => note.midi !== null).map(note => {
      const pitch = writtenPitch(note.midi, score.key);
      return pitch.octave * 7 + natural.indexOf(pitch.step) - bottom;
    });
    const baseline = 82 + Math.max(0, ...steps.map(step => step * 6 - 40));
    const height = baseline + 36 + Math.max(0, ...steps.map(step => step * -6));
    const art = svg(root, 'svg', { viewBox: `0 0 ${width} ${height}`, width, height, role: 'group',
      'aria-label': `${score.tuning ? 'Tablature' : score.clef === 'F' ? 'Bass clef' : 'Treble clef'}, starting at measure ${measureNumber + 1}` });
    const y = step => baseline - step * 6;
    const lineCount = score.tuning?.length ?? 5;
    const top = (lineCount - 1) * 2;
    for (let line = 0; line < lineCount; line++) svg(art, 'line', { x1: 8, x2: width - 8, y1: y(line * 2), y2: y(line * 2), class: 'staff' });
    svg(art, 'text', { x: 12, y: y(3), class: 'clef' }, score.tuning ? 'TAB' : score.clef === 'F' ? 'Bass' : 'Treble');
    if (score.key) svg(art, 'text', { x: 12, y: y(top) - 17, class: 'clef' }, score.key.name);
    svg(art, 'text', { x: 69, y: y(5) + 2, class: 'clef' }, String(score.beats));
    svg(art, 'text', { x: 69, y: y(1) + 2, class: 'clef' }, '4');
    let x = 105;
    let tied = null;
    for (const measure of group) {
      measureNumber++;
      svg(art, 'text', { x: x - 13, y: y(top) - 15, class: 'measure' }, String(measureNumber));
      const accidentals = new Map();
      for (const note of measure) {
        if (note.midi === null) {
          if (note.size >= 8) svg(art, 'rect', { x: x - 6, y: note.type === 'whole' ? y(6) : y(4) - 4, width: 12, height: 4 });
          else svg(art, 'text', { x: x - 7, y: y(3), class: 'rest' }, note.size >= 4 ? '𝄽' : note.size === 1 ? '𝄿' : '𝄾');
          if (note.dots) svg(art, 'circle', { cx: x + 10, cy: y(4), r: 1.7 });
          tied = null;
        } else if (score.tuning) {
          const py = note.tab ? y((lineCount - note.tab.string) * 2) : y(-3);
          const mark = editableNote(art, x, py, note, score);
          svg(mark, 'text', { x, y: py + 4, class: 'fret', 'text-anchor': 'middle' }, String(note.tab?.fret ?? '×'));
          if (note.tieStop) svg(art, 'path', { d: `M ${tied ? tied.x + 7 : x - 19} ${(tied?.y ?? py) + 4} Q ${tied ? (tied.x + x) / 2 : x - 13} ${py + 17} ${x - 7} ${py + 4}`, class: 'flag' });
          tied = note.tieStart ? { x, y: py } : null;
        } else {
          const { step, alter, octave } = writtenPitch(note.midi, score.key);
          const position = octave * 7 + natural.indexOf(step) - bottom;
          const pitchKey = `${step}${octave}`;
          // The preview labels the key rather than drawing a signature on the staff.
          if (alter !== (accidentals.get(pitchKey) ?? 0)) {
            svg(art, 'text', { x: x - 16, y: y(position) + 4, class: 'accidental' }, alter < 0 ? '♭' : alter ? '♯' : '♮');
            accidentals.set(pitchKey, alter);
          }
          for (let ledger = -2; ledger >= position; ledger -= 2) svg(art, 'line', { x1: x - 10, x2: x + 10, y1: y(ledger), y2: y(ledger), class: 'staff' });
          for (let ledger = 10; ledger <= position; ledger += 2) svg(art, 'line', { x1: x - 10, x2: x + 10, y1: y(ledger), y2: y(ledger), class: 'staff' });
          const py = y(position);
          const mark = editableNote(art, x, py, note, score);
          svg(mark, 'ellipse', { cx: x, cy: py, rx: 6, ry: 4, transform: `rotate(-18 ${x} ${py})`, class: note.size >= 8 ? 'open-note' : 'filled-note' });
          if (note.size < 16) {
            const down = position >= 4;
            const stemX = x + (down ? -5 : 5), end = py + (down ? 29 : -29);
            svg(art, 'line', { x1: stemX, x2: stemX, y1: py, y2: end, class: 'stem' });
            const flags = note.type === '16th' ? 2 : note.type === 'eighth' ? 1 : 0;
            for (let flag = 0; flag < flags; flag++) {
              const fy = end + flag * (down ? -6 : 6);
              svg(art, 'path', { d: `M ${stemX} ${fy} q 11 ${down ? -5 : 5}, 8 ${down ? -15 : 15}`, class: 'flag' });
            }
          }
          if (note.dots) svg(art, 'circle', { cx: x + 10, cy: py - 4, r: 1.7 });
          if (note.tieStop) svg(art, 'path', { d: `M ${tied ? tied.x + 5 : x - 19} ${py + 6} Q ${tied ? (tied.x + x) / 2 : x - 12} ${py + 21} ${x - 5} ${py + 6}`, class: 'flag' });
          tied = note.tieStart ? { x, y: py } : null;
        }
        x += 38;
      }
      svg(art, 'line', { x1: x + 3, x2: x + 3, y1: y(0), y2: y(top), class: 'stem' });
      x += 30;
    }
    if (tied) svg(art, 'path', { d: `M ${tied.x + 7} ${tied.y + 5} q 9 10 18 0`, class: 'flag' });
  }
}

function setPager(name, page, limit, total, label) {
  const lastPage = Math.max(0, Math.ceil(total / limit) - 1);
  const current = Math.max(0, Math.min(page, lastPage));
  el(`${name}-pager`).hidden = !total || lastPage === 0;
  el(`${name}-previous`).disabled = current === 0;
  el(`${name}-next`).disabled = current === lastPage;
  el(`${name}-range`).textContent = `${label} ${current * limit + 1}–${Math.min((current + 1) * limit, total)} of ${total}`;
  return current;
}

function editableNote(art, x, y, note, score) {
  const index = note.sourceIndex;
  const group = svg(art, 'g', { class: 'editable-note', tabindex: note.tieStop ? '-1' : '0', role: 'slider',
    'aria-label': `Note ${index + 1} pitch`, 'aria-valuemin': 0, 'aria-valuemax': 127,
    'aria-valuenow': note.midi, 'aria-valuetext': labelNote(note.midi), 'data-note': index });
  svg(group, 'circle', { cx: x, cy: y, r: 12, class: 'note-hit' });
  function change(midi, string, focus = false) {
    corrections.set(index, { midi: Math.max(0, Math.min(127, midi - Number(el('transpose').value))), string });
    render();
    editDetectedNotes();
    if (focus) el('score').querySelector(`[data-note="${index}"][tabindex="0"]`)?.focus();
  }
  group.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    change(note.midi + (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 12 : 1), note.tab?.string, true);
  });
  let touch = null;
  function movement(event) {
    return { dx: event.clientX - touch.x, dy: event.clientY - touch.y };
  }
  group.addEventListener('pointerdown', event => {
    if (event.button !== 0 || touch) return;
    touch = { id: event.pointerId, x: event.clientX, y: event.clientY };
    group.setPointerCapture(event.pointerId);
  });
  group.addEventListener('pointermove', event => {
    if (touch?.id !== event.pointerId) return;
    const { dx, dy } = movement(event);
    group.setAttribute('transform', `translate(${score.tuning ? dx : 0} ${dy})`);
  });
  group.addEventListener('pointercancel', event => {
    if (touch?.id !== event.pointerId) return;
    touch = null;
    group.removeAttribute('transform');
  });
  group.addEventListener('pointerup', event => {
    if (touch?.id !== event.pointerId) return;
    const { dx, dy } = movement(event);
    touch = null;
    group.removeAttribute('transform');
    if (score.tuning) {
      if (!note.tab) return;
      const string = Math.max(1, Math.min(score.tuning.length, note.tab.string + Math.round(dy / 12)));
      const fret = Math.max(0, Math.min(maxFret, note.tab.fret + Math.round(dx / 14)));
      if (string !== note.tab.string || fret !== note.tab.fret) change(score.tuning[string - 1] + fret, string);
    } else {
      const steps = -Math.round(dy / 6);
      if (!steps) return;
      const pitch = writtenPitch(note.midi, score.key);
      change(diatonicMidi(pitch.octave * 7 + 'CDEFGAB'.indexOf(pitch.step) + steps, score.key));
    }
  });
  return group;
}

function editDetectedNotes() {
  editPage = setPager('edit', editPage, notesPerPage, notes.length, 'Notes');
  const start = editPage * notesPerPage;
  el('events').replaceChildren(...notes.slice(start, start + notesPerPage).map((note, offset) => {
    const index = start + offset;
    const correction = corrections.get(index);
    const row = document.createElement('tr');
    row.insertCell().textContent = `${(note.start - notes[0].start).toFixed(2)} s`;
    row.insertCell().textContent = labelNote(note.midi);
    const input = document.createElement('select');
    input.setAttribute('aria-label', `Correct detected note ${index + 1} (${labelNote(note.midi)})`);
    input.add(new Option('Use detected pitch', 'original'));
    input.add(new Option('Skip this note', 'skip'));
    const lowest = Math.max(0, Math.min(note.midi - 12, correction?.midi ?? note.midi));
    const highest = Math.min(127, Math.max(note.midi + 12, correction?.midi ?? note.midi));
    for (let midi = lowest; midi <= highest; midi++) {
      if (midi !== note.midi) input.add(new Option(labelNote(midi), String(midi)));
    }
    input.value = correction === null ? 'skip' : correction?.midi !== undefined && correction.midi !== note.midi ? String(correction.midi) : 'original';
    input.addEventListener('change', () => {
      if (input.value === 'original') corrections.delete(index);
      else corrections.set(index, input.value === 'skip' ? null : { midi: Number(input.value) });
      render();
    });
    row.insertCell().append(input);
    return row;
  }));
}

function render() {
  el('result').hidden = !notes.length;
  stopPlayback();
  const edited = notes.flatMap((note, index) => {
    const correction = corrections.get(index);
    return correction === null ? [] : [{ ...note, ...correction, sourceIndex: index }];
  });
  const options = settings(edited);
  if (!notes.length) { el('estimates').textContent = ''; return; }
  if (!el('tempo-auto').checked && !el('bpm').checkValidity()) {
    result = null;
    el('play').disabled = true;
    el('download').disabled = true;
    el('note-count').textContent = 'Enter a whole-number tempo from 30 to 300 BPM.';
    el('score-pager').hidden = true;
    el('score-hint').textContent = '';
    el('score').replaceChildren();
    if (scoreView === 'paper') refreshPaper();
    return;
  }
  result = scoreMelody(edited, { ...options, origin: notes[0].start });
  const count = result.events.length;
  const outside = result.tuning ? result.events.filter(event => !event.tab).length : 0;
  el('play').disabled = count === 0;
  el('download').disabled = count === 0 || outside > 0;
  const details = [result.key?.name, result.format === 'guitar' ? 'Guitar TAB' : result.format === 'bass' ? 'Bass TAB' : ''].filter(Boolean);
  el('note-count').textContent = count ? [`${count} ${count === 1 ? 'note' : 'notes'}`, `${result.bpm} BPM`, `${result.beats}/4`, ...details].join(' · ') : 'Restore a detected note to make a score.';
  el('score-hint').textContent = outside ? `${outside} ${outside === 1 ? 'note is' : 'notes are'} outside the TAB range (×). Correct them below or switch to staff notation to export.` : count ?
    result.tuning ? 'Drag across to change the fret or up and down to change the string.' : 'Drag notes up or down to change their pitch. You can also focus a note and use the arrow keys.' : '';
  if (scoreView === 'paper') refreshPaper();
  else staff(result);
}

async function analyze(samples, rate, request) {
  el('progress').hidden = false;
  el('progress').value = 0;
  status('Finding notes…');
  const found = await detectMelody(samples, rate, { onProgress: value => { if (request === version) el('progress').value = value; }, cancelled: () => request !== version });
  if (request !== version) return;
  notes = found;
  rhythm = estimateRhythm(found);
  editDetectedNotes();
  render();
  status(found.length ? 'Melody transcribed. Check the score and revise any guesses.' : 'No stable notes found. Try a clearer, slower melody.');
}

function turnStart() {
  stopPlayback();
  paperRequest++;
  engraved = null;
  el('progress').hidden = true;
  notes = [];
  rhythm = {};
  scorePage = 0;
  paperPage = 1;
  editPage = 0;
  corrections.clear();
  el('events').replaceChildren();
  result = null;
  el('result').hidden = true;
  setBusy(true);
  return ++version;
}

function finish(request) {
  if (request !== version) return;
  el('progress').hidden = true;
  setBusy(false);
}

async function loadAudio(file, request = turnStart(), fromMicrophone = false) {
  let context;
  try {
    if (file.size > 256 * 1024 * 1024) throw new Error('Choose an audio file under 256 MB and five minutes.');
    status('Decoding audio…');
    context = new AudioContext();
    let decoded;
    try { decoded = await context.decodeAudioData(await file.arrayBuffer()); }
    catch { throw new Error('Could not decode this audio. Try a WAV, MP3, or M4A file.'); }
    if (decoded.duration > recordingLimit && !fromMicrophone) throw new Error('Choose an audio clip of five minutes or less.');
    let samples = decoded.getChannelData(0), energy = -1;
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const track = decoded.getChannelData(channel);
      let power = 0;
      for (let i = 0; i < track.length; i += 8) power += track[i] ** 2;
      if (power > energy) { energy = power; samples = track; }
    }
    await analyze(samples.subarray(0, decoded.sampleRate * recordingLimit), decoded.sampleRate, request);
  } catch (error) { if (request === version) status(error.message, true); }
  finally { if (context) await context.close().catch(() => {}); finish(request); }
}

function releaseRecording() {
  if (!active) return;
  clearInterval(active.timer);
  active.stream?.getTracks().forEach(track => track.stop());
  active = null;
  el('record').textContent = 'Record melody';
  el('record').classList.remove('recording');
}

async function record() {
  if (active?.recorder?.state === 'recording') { active.recorder.stop(); el('record').disabled = true; return; }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    status('Microphone recording is unavailable here. Choose an audio file or open this page over HTTPS or localhost.', true);
    return;
  }
  const request = turnStart();
  const capture = { stream: null };
  active = capture;
  status('Waiting for microphone access…');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    if (request !== version) { stream.getTracks().forEach(track => track.stop()); return; }
    active.stream = stream;
    const recorder = new MediaRecorder(stream);
    active.recorder = recorder;
    const chunks = [];
    recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
    recorder.addEventListener('error', () => {
      if (active !== capture) return;
      releaseRecording();
      finish(request);
      status('The microphone recording failed.', true);
    }, { once: true });
    recorder.addEventListener('stop', () => {
      if (active !== capture) return;
      releaseRecording();
      if (request === version) loadAudio(new Blob(chunks, { type: recorder.mimeType }), request, true);
    }, { once: true });
    recorder.start();
    el('record').classList.add('recording');
    el('record').textContent = 'Stop recording';
    el('record').disabled = false;
    const start = performance.now();
    status('Recording · 0:00 / 5:00');
    active.timer = setInterval(() => {
      const elapsed = (performance.now() - start) / 1000;
      if (elapsed >= recordingLimit && recorder.state === 'recording') { el('record').disabled = true; recorder.stop(); }
      else if (recorder.state === 'recording') status(`Recording · ${Math.floor(elapsed / 60)}:${String(Math.floor(elapsed % 60)).padStart(2, '0')} / 5:00`);
    }, 200);
  } catch {
    if (active !== capture) return;
    releaseRecording();
    finish(request);
    status('Microphone access failed. Allow access or choose an audio file.', true);
  }
}

function stopPlayback() {
  if (!playback) return;
  clearInterval(playback.timer);
  playback.context.close().catch(() => {});
  playback = null;
  el('play').textContent = 'Play score';
}

async function play() {
  if (playback) { stopPlayback(); return; }
  if (!result?.events.length) return;
  const context = new AudioContext();
  const playing = { context };
  playback = playing;
  el('play').textContent = 'Stop playback';
  try {
    await context.resume();
    if (playback !== playing) return;
    const seconds = 60 / result.bpm / 4;
    const events = result.events;
    const start = context.currentTime + 0.04;
    const last = events.at(-1);
    const finish = start + (last.start + last.length) * seconds;
    let index = 0;
    function schedule() {
      const now = context.currentTime;
      while (index < events.length && start + events[index].start * seconds < now + 0.35) {
        const event = events[index++];
        const startTime = start + event.start * seconds;
        const endTime = startTime + event.length * seconds;
        const when = Math.max(now, startTime);
        if (endTime <= when + 0.015) continue;
        const tone = context.createOscillator();
        const gain = context.createGain();
        tone.frequency.value = 440 * 2 ** ((event.midi - 69) / 12);
        gain.gain.setValueAtTime(0, when);
        gain.gain.linearRampToValueAtTime(0.2, when + 0.012);
        gain.gain.linearRampToValueAtTime(0, endTime);
        tone.connect(gain).connect(context.destination);
        tone.start(when);
        tone.stop(endTime);
      }
      if (now >= finish) stopPlayback();
    }
    schedule();
    playing.timer = setInterval(schedule, 80);
  } catch { stopPlayback(); status('Could not play the score in this browser.', true); }
}

function download() {
  if (!result?.events.length || el('download').disabled) return;
  const details = scoreDetails();
  const url = URL.createObjectURL(new Blob([musicXML(result, details)], { type: 'application/vnd.recordare.musicxml+xml' }));
  const link = document.createElement('a');
  link.href = url;
  const name = details.title.replace(/[^\p{L}\p{N}.-]+/gu, '-').replace(/^-+|-+$/g, '') || 'melody';
  link.download = `${name}${result.tuning ? `-${result.format}-tab` : ''}.musicxml`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

el('file').addEventListener('change', () => { const file = el('file').files[0]; if (file) loadAudio(file); el('file').value = ''; });
el('record').addEventListener('click', record);
el('play').addEventListener('click', play);
el('download').addEventListener('click', download);
el('show-paper').addEventListener('click', () => showScoreView('paper'));
el('show-editor').addEventListener('click', () => showScoreView('editor'));
el('retry-paper').addEventListener('click', refreshPaper);
for (const id of ['work-title', 'composer', 'paper-size']) el(id).addEventListener('change', () => { paperPage = 1; refreshPaper(); });
el('print-score').addEventListener('click', () => {
  try { if (preparePrint()) window.print(); }
  catch (error) { el('paper-status').textContent = error.message; }
});
window.addEventListener('beforeprint', () => { preparePrint(); });
window.addEventListener('afterprint', () => {
  document.body.classList.remove('print-ready');
  el('print-sheets').replaceChildren();
  document.title = appTitle;
});
for (const id of ['bpm', 'tempo-auto', 'grid', 'transpose', 'clef', 'meter', 'key', 'format']) el(id).addEventListener('change', render);
for (const [name, direction] of [['previous', -1], ['next', 1]]) {
  el(`score-${name}`).addEventListener('click', () => { scorePage += direction; if (result) staff(result); });
  el(`edit-${name}`).addEventListener('click', () => { editPage += direction; editDetectedNotes(); });
  el(`paper-${name}`).addEventListener('click', () => { if (engraved) { paperPage += direction; showPaperPage(); } });
}
let scoreWidth = 0;
if (typeof ResizeObserver === 'function') new ResizeObserver(([entry]) => {
  const width = Math.round(entry.contentRect.width);
  if (width && width !== scoreWidth && result && scoreView === 'editor') staff(result);
  scoreWidth = width;
}).observe(el('score'));
window.addEventListener('pagehide', () => { version++; releaseRecording(); stopPlayback(); finish(version); });
render();

el('demo').addEventListener('click', async () => {
  const request = turnStart();
  const rate = 24000;
  const samples = new Float32Array(rate * 4);
  const examples = [[60, 0.13, 0.48], [64, 0.63, 0.47], [67, 1.13, 0.47], [64, 1.88, 0.23], [66, 2.13, 0.94]];
  for (const [midi, start, length] of examples) {
    const hz = 440 * 2 ** ((midi - 69) / 12);
    for (let i = 0; i < Math.floor(length * rate); i++) {
      const time = i / rate;
      const env = Math.min(1, time * 120, (length - time) * 160);
      samples[Math.round(start * rate) + i] = env * (Math.sin(2 * Math.PI * hz * time) * 0.25 + Math.sin(4 * Math.PI * hz * time) * 0.06);
    }
  }
  try { await analyze(samples, rate, request); }
  catch (error) { status(error.message, true); }
  finally { finish(request); }
});
