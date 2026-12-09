import { detectMelody, labelNote, musicXML, recordingLimit, scoreMelody, writtenPitch } from './engine.mjs';

const el = id => document.getElementById(id);
const svgNS = 'http://www.w3.org/2000/svg';
let notes = [], result = null, active = null, version = 0;
let playback = null;
const corrections = new Map();
for (let steps = -12; steps <= 12; steps++) {
  if (!steps) continue;
  el('transpose').append(new Option(`${steps > 0 ? '+' : '−'}${Math.abs(steps)} semitone${Math.abs(steps) === 1 ? '' : 's'}`, String(steps)));
}

function status(message, error = false) {
  el('status').textContent = message;
  el('status').classList.toggle('error', error);
}

function settings() {
  const bpm = el('bpm').valueAsNumber;
  return { bpm, grid: Number(el('grid').value), transpose: Number(el('transpose').value), clef: el('clef').value, beats: Number(el('meter').value) };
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

function staff(score) {
  const root = el('score');
  root.replaceChildren();
  const rows = [];
  let row = [], slots = 0;
  for (const measure of score.measures) {
    if (row.length && (slots + measure.length > 20 || row.length === 4)) { rows.push(row); row = []; slots = 0; }
    row.push(measure);
    slots += measure.length;
  }
  if (row.length) rows.push(row);
  let measureNumber = 0;
  const natural = 'CDEFGAB';
  const bottom = score.clef === 'F' ? 2 * 7 + 4 : 4 * 7 + 2;
  for (const group of rows) {
    const width = 80 + group.reduce((n, measure) => n + measure.length * 38 + 30, 0);
    const steps = group.flat().filter(note => note.midi !== null).map(note => {
      const pitch = writtenPitch(note.midi);
      return pitch.octave * 7 + natural.indexOf(pitch.step) - bottom;
    });
    const baseline = 82 + Math.max(0, ...steps.map(step => step * 6 - 40));
    const height = baseline + 36 + Math.max(0, ...steps.map(step => step * -6));
    const art = svg(root, 'svg', { viewBox: `0 0 ${width} ${height}`, width, height, role: 'img',
      'aria-label': `${score.clef === 'F' ? 'Bass' : 'Treble'} clef, starting at measure ${measureNumber + 1}` });
    const y = step => baseline - step * 6;
    for (let line = 0; line < 5; line++) svg(art, 'line', { x1: 8, x2: width - 8, y1: y(line * 2), y2: y(line * 2), class: 'staff' });
    svg(art, 'text', { x: 18, y: y(3), class: 'clef' }, score.clef === 'F' ? 'Bass' : 'Treble');
    svg(art, 'text', { x: 58, y: y(5) + 2, class: 'clef' }, String(score.beats));
    svg(art, 'text', { x: 58, y: y(1) + 2, class: 'clef' }, '4');
    let x = 80;
    let tied = null;
    for (const measure of group) {
      measureNumber++;
      svg(art, 'text', { x: x - 13, y: y(8) - 15, class: 'measure' }, String(measureNumber));
      const accidentals = new Map();
      for (const note of measure) {
        if (note.midi === null) {
          if (note.size >= 8) svg(art, 'rect', { x: x - 6, y: note.type === 'whole' ? y(6) : y(4) - 4, width: 12, height: 4 });
          else svg(art, 'text', { x: x - 7, y: y(3), class: 'rest' }, note.size >= 4 ? '𝄽' : note.size === 1 ? '𝄿' : '𝄾');
          if (note.dots) svg(art, 'circle', { cx: x + 10, cy: y(4), r: 1.7 });
          tied = null;
        } else {
          const { step, alter, octave } = writtenPitch(note.midi);
          const position = octave * 7 + natural.indexOf(step) - bottom;
          const pitchKey = `${step}${octave}`;
          if (alter !== (accidentals.get(pitchKey) ?? 0)) {
            svg(art, 'text', { x: x - 16, y: y(position) + 4, class: 'accidental' }, alter ? '♯' : '♮');
            accidentals.set(pitchKey, alter);
          }
          for (let ledger = -2; ledger >= position; ledger -= 2) svg(art, 'line', { x1: x - 10, x2: x + 10, y1: y(ledger), y2: y(ledger), class: 'staff' });
          for (let ledger = 10; ledger <= position; ledger += 2) svg(art, 'line', { x1: x - 10, x2: x + 10, y1: y(ledger), y2: y(ledger), class: 'staff' });
          const py = y(position);
          svg(art, 'ellipse', { cx: x, cy: py, rx: 6, ry: 4, transform: `rotate(-18 ${x} ${py})`, class: note.size >= 8 ? 'open-note' : 'filled-note' });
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
          if (note.tieStop && tied) svg(art, 'path', { d: `M ${tied.x + 5} ${py + 6} Q ${(tied.x + x) / 2} ${py + 21} ${x - 5} ${py + 6}`, class: 'flag' });
          tied = note.tieStart ? { x } : null;
        }
        x += 38;
      }
      svg(art, 'line', { x1: x + 3, x2: x + 3, y1: y(0), y2: y(8), class: 'stem' });
      x += 30;
    }
  }
}

function editDetectedNotes() {
  el('events').replaceChildren(...notes.map((note, index) => {
    const row = document.createElement('tr');
    row.insertCell().textContent = `${(note.start - notes[0].start).toFixed(2)} s`;
    row.insertCell().textContent = labelNote(note.midi);
    const input = document.createElement('select');
    input.setAttribute('aria-label', `Correct detected note ${index + 1} (${labelNote(note.midi)})`);
    input.add(new Option('Use detected pitch', 'original'));
    input.add(new Option('Skip this note', 'skip'));
    for (let midi = Math.max(0, note.midi - 12); midi <= Math.min(127, note.midi + 12); midi++) {
      if (midi !== note.midi) input.add(new Option(labelNote(midi), String(midi)));
    }
    input.addEventListener('change', () => {
      if (input.value === 'original') corrections.delete(index);
      else corrections.set(index, input.value === 'skip' ? null : Number(input.value));
      render();
    });
    row.insertCell().append(input);
    return row;
  }));
}

function render() {
  el('result').hidden = !notes.length;
  stopPlayback();
  if (!notes.length) return;
  if (!el('bpm').checkValidity()) {
    result = null;
    el('play').disabled = true;
    el('download').disabled = true;
    el('note-count').textContent = 'Enter a whole-number tempo from 30 to 300 BPM.';
    el('score').replaceChildren();
    return;
  }
  const edited = notes.flatMap((note, index) => {
    const pitch = corrections.get(index);
    return pitch === null ? [] : [{ ...note, midi: pitch ?? note.midi }];
  });
  result = scoreMelody(edited, { ...settings(), origin: notes[0].start });
  const count = result.events.length;
  el('play').disabled = count === 0;
  el('download').disabled = count === 0;
  el('note-count').textContent = count ? `${count} ${count === 1 ? 'note' : 'notes'} · ${result.bpm} BPM · ${result.beats}/4` : 'Restore a detected note to make a score.';
  staff(result);
}

async function analyze(samples, rate, request) {
  el('progress').hidden = false;
  el('progress').value = 0;
  status('Finding notes…');
  const found = await detectMelody(samples, rate, { onProgress: value => { if (request === version) el('progress').value = value; }, cancelled: () => request !== version });
  if (request !== version) return;
  notes = found;
  editDetectedNotes();
  render();
  status(found.length ? 'Melody transcribed. Set the tempo to match what you played.' : 'No stable notes found. Try a clearer, slower melody.');
}

function turnStart() {
  stopPlayback();
  el('progress').hidden = true;
  notes = [];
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

async function loadAudio(file, request = turnStart()) {
  let context;
  try {
    if (file.size > 24 * 1024 * 1024) throw new Error('Choose an audio file under 24 MB and 30 seconds.');
    status('Decoding audio…');
    context = new AudioContext();
    let decoded;
    try { decoded = await context.decodeAudioData(await file.arrayBuffer()); }
    catch { throw new Error('Could not decode this audio. Try a WAV, MP3, or M4A file.'); }
    if (decoded.duration > recordingLimit) throw new Error('Choose an audio clip of 30 seconds or less.');
    let samples = decoded.getChannelData(0), energy = -1;
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const track = decoded.getChannelData(channel);
      let power = 0;
      for (let i = 0; i < track.length; i += 8) power += track[i] ** 2;
      if (power > energy) { energy = power; samples = track; }
    }
    await analyze(samples, decoded.sampleRate, request);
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
    status('Microphone recording is unavailable here. Use an audio file or open this page from localhost.', true);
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
      if (request === version) loadAudio(new Blob(chunks, { type: recorder.mimeType }), request);
    }, { once: true });
    recorder.start();
    el('record').classList.add('recording');
    el('record').textContent = 'Stop recording';
    el('record').disabled = false;
    const start = performance.now();
    status(`Recording · 0 / ${recordingLimit} seconds`);
    active.timer = setInterval(() => {
      const elapsed = (performance.now() - start) / 1000;
      // Leave a small margin so the recorder container cannot push the clip over the analysis limit.
      if (elapsed >= recordingLimit - 0.5 && recorder.state === 'recording') { el('record').disabled = true; recorder.stop(); }
      else status(`Recording · ${Math.floor(elapsed)} / ${recordingLimit} seconds`);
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
  clearTimeout(playback.timer);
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
    const start = context.currentTime + 0.04;
    for (const event of result.events) {
      const when = start + event.start * seconds;
      const end = when + event.length * seconds;
      const tone = context.createOscillator();
      const gain = context.createGain();
      tone.frequency.value = 440 * 2 ** ((event.midi - 69) / 12);
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(0.2, when + 0.012);
      gain.gain.linearRampToValueAtTime(0, end);
      tone.connect(gain).connect(context.destination);
      tone.start(when);
      tone.stop(end);
    }
    const last = result.events.at(-1);
    playing.timer = setTimeout(stopPlayback, ((last.start + last.length) * seconds + 0.15) * 1000);
  } catch { stopPlayback(); status('Could not play the score in this browser.', true); }
}

function download() {
  if (!result?.events.length) return;
  const url = URL.createObjectURL(new Blob([musicXML(result)], { type: 'application/vnd.recordare.musicxml+xml' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'st-cecilia-melody.musicxml';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

el('file').addEventListener('change', () => { const file = el('file').files[0]; if (file) loadAudio(file); el('file').value = ''; });
el('record').addEventListener('click', record);
el('play').addEventListener('click', play);
el('download').addEventListener('click', download);
for (const id of ['bpm', 'grid', 'transpose', 'clef', 'meter']) el(id).addEventListener('change', render);
window.addEventListener('pagehide', () => { version++; releaseRecording(); stopPlayback(); finish(version); });

el('demo').addEventListener('click', async () => {
  const request = turnStart();
  const rate = 24000;
  const samples = new Float32Array(rate * 4);
  el('bpm').value = '120';
  el('grid').value = '2';
  el('transpose').value = '0';
  el('clef').value = 'auto';
  el('meter').value = '4';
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
