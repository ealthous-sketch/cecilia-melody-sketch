import { detectMelody, labelNote, multiPartMusicXML, musicXML, recordingLimit, scoreFromEvents, writtenPitch } from './engine.mjs';
import { detectChords } from './chords.mjs';
import { diatonicMidi, estimateKey, estimateRhythm, keyChoices, maxFret } from './arrangement.mjs';
import {
  accidentalChoices, articulationChoices, createProject, createTrack, deleteEvent,
  deserializeWorkspace, duplicateEvent, durationChoices, dynamicChoices, eventsFromDetected,
  insertEvent, insertTriplet, instrumentChoices, quantizeEvents, scaleEventsRhythm,
  serializeWorkspace, shiftEvent, studioDivisions, updateEvent
} from './composer.mjs';

const el = id => document.getElementById(id);
const storageKey = 'cecilia_melody_sketch_v2';
const appTitle = document.title;
const notesPerPage = 40;
if (location.pathname === '/composer.html' && /https?:/.test(location.protocol)) el('back-to-tuner').href = '/';

let workspace = loadWorkspace();
const recordings = new Map(); // trackId -> { samples: Float32Array, sampleRate: number, origin: number }
const undoStack = [];
const redoStack = [];
let activeScores = new Map(); // trackId -> Score
let active = null; // mic recording handle
let version = 0;
let playback = null;
let editPage = 0;
let paperPage = 1, paperRequest = 0, engraved = null;
let toolMode = 'select'; // 'select' | 'add' | 'erase'
let activeDuration = 12; // quarter note default (divisions = 12)
let activeAccidental = ''; // '' | 'sharp' | 'flat' | 'natural'
let selectedEventId = null;
let analysisTarget = null;
const entryCursor = new Map();

function stepTick(track) {
  return entryCursor.get(track.id) ?? track.events.reduce((end, note) => Math.max(end, note.start + note.length), 0);
}

function syncEntryPosition() {
  const track = currentTrack();
  const { beats } = resolveProjectSettings(currentProject());
  const tick = stepTick(track);
  const span = beats * studioDivisions;
  el('entry-position').textContent = `Measure ${Math.floor(tick / span) + 1}, beat ${Number((1 + tick % span / studioDivisions).toFixed(2))}`;
}

function enterPitch(letter, overlap = false) {
  const project = currentProject(), track = currentTrack();
  const selected = track.events.find(note => note.id === selectedEventId);
  const start = overlap && selected ? selected.start : stepTick(track);
  const span = resolveProjectSettings(project).beats * studioDivisions;
  if (letter) {
    const step = Number(el('entry-octave').value) * 7 + 'CDEFGAB'.indexOf(letter);
    const score = activeScores.get(track.id);
    const written = diatonicMidi(step, activeAccidental ? null : score?.key) + (activeAccidental === 'sharp' ? 1 : activeAccidental === 'flat' ? -1 : 0);
    const event = insertEvent(track.events, { midi: written - track.transpose, start,
      length: overlap && selected ? selected.length : activeDuration, accidental: activeAccidental }, { overlap: true });
    pushUndo();
    track.events = event.events;
    selectedEventId = event.created.id;
    previewTone(written, track.instrument);
  } else {
    pushUndo();
    track.minMeasures = Math.max(track.minMeasures, Math.ceil((start + activeDuration) / span));
    selectedEventId = null;
  }
  if (!overlap || !selected) entryCursor.set(track.id, start + activeDuration);
  saveAndRender();
}

for (const letter of 'CDEFGAB') {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = letter;
  button.setAttribute('aria-label', `Insert ${letter}`);
  button.title = 'Shift adds to the selected chord';
  button.addEventListener('click', event => enterPitch(letter, event.shiftKey));
  el('entry-notes').append(button);
}
el('entry-rest').addEventListener('click', () => enterPitch(''));

// Populate static dropdowns, accidental palette & duration palette
for (const key of keyChoices) el('key').add(new Option(key.name, key.id));

for (const acc of accidentalChoices) {
  const btn = document.createElement('button');
  btn.className = 'sm toggle-btn';
  btn.dataset.acc = acc.id;
  btn.title = acc.id ? `Place or set ${acc.id}` : 'Automatic from key signature';
  btn.textContent = acc.label;
  btn.setAttribute('aria-pressed', String(acc.id === activeAccidental));
  btn.addEventListener('click', () => {
    activeAccidental = acc.id;
    syncAccidentalButtons();
  });
  el('accidental-palette').append(btn);
}

for (const dur of durationChoices) {
  el('insp-duration').add(new Option(`${dur.label} (${dur.short})`, String(dur.size)));
  const btn = document.createElement('button');
  btn.className = 'sm toggle-btn';
  btn.dataset.dur = String(dur.size);
  btn.title = dur.label;
  btn.textContent = dur.short;
  btn.setAttribute('aria-pressed', String(dur.size === activeDuration));
  btn.addEventListener('click', () => {
    activeDuration = dur.size;
    syncDurationButtons();
    if (selectedEventId) {
      pushUndo();
      const track = currentTrack();
      track.events = updateEvent(track.events, selectedEventId, { length: dur.size });
      saveAndRender();
    }
  });
  el('duration-palette').append(btn);
}
for (const dyn of dynamicChoices) el('insp-dynamic').add(new Option(dyn.label, dyn.id));
for (const art of articulationChoices) el('insp-articulation').add(new Option(art.label, art.id));

function loadWorkspace() {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) return deserializeWorkspace(raw);
  } catch {}
  const initial = createProject({ title: 'Untitled Project' });
  return { projects: [initial], activeProjectId: initial.id };
}

function persistWorkspace() {
  try {
    currentProject().updatedAt = Date.now();
    localStorage.setItem(storageKey, serializeWorkspace(workspace));
    el('save-state').textContent = 'Saved locally';
  } catch {
    el('save-state').textContent = 'Could not save to browser storage';
  }
}

function currentProject() {
  return workspace.projects.find(p => p.id === workspace.activeProjectId) ?? workspace.projects[0];
}

function currentTrack() {
  const project = currentProject();
  return project.tracks.find(t => t.id === project.activeTrackId) ?? project.tracks[0];
}

function pushUndo() {
  undoStack.push(JSON.stringify(currentProject()));
  if (undoStack.length > 60) undoStack.shift();
  redoStack.length = 0;
  syncUndoButtons();
}

function syncUndoButtons() {
  el('btn-undo').disabled = undoStack.length === 0;
  el('btn-redo').disabled = redoStack.length === 0;
}

function applyUndo(isRedo = false) {
  const source = isRedo ? redoStack : undoStack;
  const target = isRedo ? undoStack : redoStack;
  if (!source.length) return;
  target.push(JSON.stringify(currentProject()));
  const restored = createProject(JSON.parse(source.pop()));
  const idx = workspace.projects.findIndex(p => p.id === workspace.activeProjectId);
  if (idx >= 0) workspace.projects[idx] = restored;
  workspace.activeProjectId = restored.id;
  syncUndoButtons();
  saveAndRender();
}

function status(message, error = false) {
  el('status').textContent = message;
  el('status').classList.toggle('error', error);
}

function setBusy(value) {
  for (const id of ['file', 'demo', 'retranscribe', 'clear-track', 'listen-mode']) el(id).disabled = value;
  el('record').disabled = value && !active?.recorder;
}

function setToolMode(mode) {
  toolMode = mode;
  for (const name of ['select', 'add', 'erase']) {
    el(`tool-${name}`).setAttribute('aria-pressed', String(name === mode));
  }
  const preview = el('paper-preview');
  preview.classList.toggle('mode-select', mode === 'select');
  preview.classList.toggle('mode-add', mode === 'add');
  preview.classList.toggle('mode-erase', mode === 'erase');
  updateScoreHint();
}

function syncAccidentalButtons() {
  for (const btn of el('accidental-palette').querySelectorAll('button[data-acc]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.acc === activeAccidental));
  }
}

function syncDurationButtons() {
  for (const btn of el('duration-palette').querySelectorAll('button[data-dur]')) {
    btn.setAttribute('aria-pressed', String(Number(btn.dataset.dur) === activeDuration));
  }
}

function formatPitchLabel(midi, key, accidental) {
  const p = writtenPitch(midi, key, accidental);
  const sym = p.alter > 0 ? '♯' : p.alter < 0 ? '♭' : '';
  return `${p.step}${sym}${p.octave}`;
}

function resolveProjectSettings(project) {
  const activeTrack = currentTrack();
  const rhythm = activeTrack.rhythm ?? {};
  const bpm = project.tempoAuto ? (rhythm.bpm ?? project.bpm ?? 100) : project.bpm;
  const beats = project.meterAuto ? (rhythm.beats ?? project.beats ?? 4) : project.beats;
  let foundKey = null;
  if (project.keyAuto) {
    const allTimed = project.tracks.flatMap(t => t.events.map(ev => ({
      midi: Math.max(0, Math.min(127, ev.midi + t.transpose)),
      start: ev.start * 0.05,
      end: (ev.start + ev.length) * 0.05
    })));
    foundKey = estimateKey(allTimed);
  }
  const keyId = project.keyAuto ? (foundKey?.id ?? '') : project.keyId;
  return { bpm, beats, keyId, foundKey, rhythm };
}

function buildAllScores(project) {
  const resolved = resolveProjectSettings(project);
  const scores = new Map();
  for (const track of project.tracks) {
    scores.set(track.id, scoreFromEvents(track.events, {
      bpm: resolved.bpm,
      beats: resolved.beats,
      clef: track.clef,
      keyId: resolved.keyId,
      format: track.format,
      transpose: track.transpose,
      minMeasures: Math.max(1, track.minMeasures),
      divisions: studioDivisions
    }));
  }
  return { resolved, scores };
}

function syncProjectHeaderUI(project, resolved) {
  const select = el('project-select');
  select.replaceChildren(...workspace.projects.map(p => new Option(`${p.title || 'Untitled Project'} (${p.tracks.length} ${p.tracks.length === 1 ? 'track' : 'tracks'})`, p.id)));
  select.value = project.id;
  el('delete-project').disabled = workspace.projects.length <= 1;

  if (document.activeElement !== el('work-title')) el('work-title').value = project.title;
  if (document.activeElement !== el('composer')) el('composer').value = project.composer;
  el('tempo-auto').checked = project.tempoAuto;
  el('bpm').disabled = project.tempoAuto;
  if (document.activeElement !== el('bpm') || project.tempoAuto) el('bpm').value = resolved.bpm;
  el('meter').value = project.meterAuto ? 'auto' : String(project.beats);
  el('key').value = project.keyAuto ? 'auto' : project.keyId;
  el('grid').value = String(project.grid);
  el('paper-size').value = project.paperSize;

  el('estimates').textContent = [
    project.tempoAuto ? (resolved.rhythm.bpm ? `Estimated tempo: ${resolved.rhythm.bpm} BPM` : `Auto tempo · using ${resolved.bpm} BPM (uncheck to set manually)`) : `Manual tempo: ${resolved.bpm} BPM`,
    project.meterAuto ? (resolved.rhythm.beats ? `Estimated meter: ${resolved.rhythm.beats}/4` : `Auto meter · using ${resolved.beats}/4`) : `${resolved.beats}/4`,
    project.keyAuto ? (resolved.foundKey ? `Estimated key: ${resolved.foundKey.name}` : 'Key unclear · no key signature') : ''
  ].filter(Boolean).join(' · ');
}

function renderTrackList(project) {
  const container = el('track-list');
  container.replaceChildren(...project.tracks.map((track, idx) => {
    const row = document.createElement('div');
    row.className = `track-row${track.id === project.activeTrackId ? ' active' : ''}`;
    row.addEventListener('click', event => {
      if (event.target.closest('input, select, button')) return;
      if (project.activeTrackId !== track.id) {
        project.activeTrackId = track.id;
        selectedEventId = null;
        editPage = 0;
        saveAndRender();
      }
    });

    const nameBox = document.createElement('div');
    nameBox.className = 'track-meta';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = track.name;
    nameInput.maxLength = 40;
    nameInput.setAttribute('aria-label', `Track ${idx + 1} name`);
    nameInput.addEventListener('change', () => {
      pushUndo();
      track.name = nameInput.value.trim() || `Track ${idx + 1}`;
      saveAndRender();
    });
    const noteBadge = document.createElement('span');
    noteBadge.className = 'badge';
    noteBadge.textContent = `${track.events.length} ${track.events.length === 1 ? 'note' : 'notes'}`;
    nameBox.append(nameInput, noteBadge);
    if (recordings.has(track.id)) {
      const recBadge = document.createElement('span');
      recBadge.className = 'badge rec';
      recBadge.textContent = 'Rec';
      recBadge.title = 'Original audio recording available for comparison';
      nameBox.append(recBadge);
    }

    const formatSelect = document.createElement('select');
    formatSelect.setAttribute('aria-label', `${track.name} notation`);
    for (const [val, label] of [['staff', 'Standard staff'], ['guitar', 'Guitar TAB'], ['bass', 'Bass TAB']]) {
      formatSelect.add(new Option(label, val));
    }
    formatSelect.value = track.format;
    formatSelect.addEventListener('change', () => {
      pushUndo();
      track.format = formatSelect.value;
      if (track.format === 'guitar' && track.instrument === 'piano') track.instrument = 'guitar';
      if (track.format === 'bass' && track.instrument === 'piano') track.instrument = 'bass';
      saveAndRender();
    });

    const clefSelect = document.createElement('select');
    clefSelect.setAttribute('aria-label', `${track.name} clef`);
    for (const [val, label] of [['auto', 'Clef: Auto'], ['G', 'Treble'], ['F', 'Bass']]) {
      clefSelect.add(new Option(label, val));
    }
    clefSelect.value = track.clef;
    clefSelect.disabled = track.format !== 'staff';
    clefSelect.addEventListener('change', () => {
      pushUndo();
      track.clef = clefSelect.value;
      saveAndRender();
    });

    const instSelect = document.createElement('select');
    instSelect.setAttribute('aria-label', `${track.name} instrument`);
    for (const inst of instrumentChoices) instSelect.add(new Option(inst.name, inst.id));
    instSelect.value = track.instrument;
    instSelect.addEventListener('change', () => {
      pushUndo();
      track.instrument = instSelect.value;
      saveAndRender();
    });

    const transSelect = document.createElement('select');
    transSelect.setAttribute('aria-label', `${track.name} transpose`);
    transSelect.add(new Option('Transpose: 0', '0'));
    for (let s = -12; s <= 12; s++) {
      if (!s) continue;
      transSelect.add(new Option(`${s > 0 ? '+' : '−'}${Math.abs(s)} st`, String(s)));
    }
    transSelect.value = String(track.transpose);
    transSelect.addEventListener('change', () => {
      pushUndo();
      track.transpose = Number(transSelect.value);
      saveAndRender();
    });

    const controls = document.createElement('div');
    controls.className = 'track-controls';
    const muteBtn = document.createElement('button');
    muteBtn.className = 'sm toggle-btn';
    muteBtn.textContent = 'M';
    muteBtn.title = 'Mute track';
    muteBtn.setAttribute('aria-pressed', String(track.muted));
    muteBtn.addEventListener('click', () => { track.muted = !track.muted; saveAndRender(); });

    const soloBtn = document.createElement('button');
    soloBtn.className = 'sm toggle-btn';
    soloBtn.textContent = 'S';
    soloBtn.title = 'Solo track';
    soloBtn.setAttribute('aria-pressed', String(track.solo));
    soloBtn.addEventListener('click', () => { track.solo = !track.solo; saveAndRender(); });

    const vol = document.createElement('input');
    vol.type = 'range';
    vol.min = '0';
    vol.max = '1';
    vol.step = '0.05';
    vol.value = String(track.volume);
    vol.title = `Volume: ${Math.round(track.volume * 100)}%`;
    vol.setAttribute('aria-label', `${track.name} volume`);
    vol.addEventListener('input', () => {
      track.volume = Number(vol.value);
      vol.title = `Volume: ${Math.round(track.volume * 100)}%`;
      persistWorkspace();
    });

    const dupBtn = document.createElement('button');
    dupBtn.className = 'sm';
    dupBtn.textContent = 'Dup';
    dupBtn.title = 'Duplicate track';
    dupBtn.addEventListener('click', () => {
      pushUndo();
      const copy = createTrack({ ...track, id: undefined, name: `${track.name} Copy` });
      project.tracks.push(copy);
      project.activeTrackId = copy.id;
      saveAndRender();
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'sm danger-btn';
    delBtn.textContent = '×';
    delBtn.title = 'Remove track';
    delBtn.disabled = project.tracks.length <= 1;
    delBtn.addEventListener('click', () => {
      if (project.tracks.length <= 1) return;
      pushUndo();
      recordings.delete(track.id);
      project.tracks = project.tracks.filter(t => t.id !== track.id);
      if (project.activeTrackId === track.id) project.activeTrackId = project.tracks[0].id;
      selectedEventId = null;
      saveAndRender();
    });

    controls.append(muteBtn, soloBtn, vol, dupBtn, delBtn);
    row.append(nameBox, formatSelect, clefSelect, instSelect, transSelect, controls);
    return row;
  }));

  const activeTrack = currentTrack();
  el('capture-heading').textContent = `Audio input for "${activeTrack.name}"`;
  el('retranscribe').hidden = !activeTrack.detectedNotes.length;
}

function updateNoteInspector(score, track) {
  const inspector = el('note-inspector');
  const raw = track.events.find(ev => ev.id === selectedEventId);
  const scored = score.events.find(ev => ev.id === selectedEventId);
  if (!raw || !scored) {
    selectedEventId = null;
    inspector.hidden = true;
    return;
  }
  inspector.hidden = false;
  const measureSize = score.beats * studioDivisions;
  const measureNum = Math.floor(raw.start / measureSize) + 1;
  const beatNum = ((raw.start % measureSize) / studioDivisions + 1).toFixed(2).replace(/\.00$/, '');
  const durLabel = durationChoices.find(d => d.size === raw.length)?.label ?? `${raw.length}/${studioDivisions}`;
  el('insp-label').textContent = `${track.name} · M${measureNum} B${beatNum} · ${formatPitchLabel(scored.midi, score.key, raw.accidental)} · ${durLabel}`;
  el('insp-duration').value = durationChoices.some(d => d.size === raw.length) ? String(raw.length) : '12';
  el('insp-dynamic').value = raw.dynamic ?? '';
  el('insp-articulation').value = raw.articulation ?? '';

  const tabWrap = el('insp-tab-wrap');
  if (score.tuning) {
    tabWrap.hidden = false;
    const strSelect = el('insp-string');
    strSelect.replaceChildren(new Option('Auto', ''));
    for (let s = 1; s <= score.tuning.length; s++) strSelect.add(new Option(`String ${s}`, String(s)));
    strSelect.value = raw.string ? String(raw.string) : '';
  } else {
    tabWrap.hidden = true;
  }
}

function updateScoreHint() {
  const track = currentTrack();
  const score = activeScores.get(track.id);
  if (!score) return;
  const outside = score.tuning ? score.events.filter(ev => !ev.tab).length : 0;
  if (outside) {
    el('score-hint').textContent = `${outside} ${outside === 1 ? 'note is' : 'notes are'} outside the TAB range. Adjust pitch in the Note list below or switch this track to Standard staff.`;
    return;
  }
  if (toolMode === 'add') {
    const accLabel = activeAccidental ? ` (${activeAccidental})` : '';
    const durLabel = durationChoices.find(d => d.size === activeDuration)?.label ?? '';
    el('score-hint').textContent = `Add note mode (${durLabel}${accLabel}): click directly on any staff line, space, or measure on the engraved page to place a note.`;
  } else if (toolMode === 'erase') {
    el('score-hint').textContent = 'Erase mode: click any note on the engraved score to delete it.';
  } else {
    el('score-hint').textContent = 'Select / Drag mode: click any engraved note to edit pitch, ♯/♭/♮, triplets, dynamics, or articulation; drag vertically to move pitch; arrow keys shift pitch/beat.';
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

function renderEventTable(score, track) {
  const events = track.events;
  editPage = setPager('edit', editPage, notesPerPage, events.length, 'Notes');
  const start = editPage * notesPerPage;
  const measureSize = score.beats * studioDivisions;

  el('events').replaceChildren(...events.slice(start, start + notesPerPage).map(ev => {
    const row = document.createElement('tr');
    const measureNum = Math.floor(ev.start / measureSize) + 1;
    const beatNum = ((ev.start % measureSize) / studioDivisions + 1).toFixed(2).replace(/\.00$/, '');
    row.insertCell().textContent = `M${measureNum} · B${beatNum}`;

    const pitchSel = document.createElement('select');
    const writtenMidi = Math.max(0, Math.min(127, ev.midi + track.transpose));
    const low = Math.max(0, writtenMidi - 12);
    const high = Math.min(127, writtenMidi + 12);
    for (let m = low; m <= high; m++) pitchSel.add(new Option(labelNote(m), String(m)));
    pitchSel.value = String(writtenMidi);
    pitchSel.addEventListener('change', () => {
      pushUndo();
      track.events = updateEvent(track.events, ev.id, { midi: Math.max(0, Math.min(127, Number(pitchSel.value) - track.transpose)) });
      saveAndRender();
    });
    row.insertCell().append(pitchSel);

    const accSel = document.createElement('select');
    for (const a of accidentalChoices) accSel.add(new Option(a.label, a.id));
    accSel.value = ev.accidental ?? '';
    accSel.addEventListener('change', () => {
      pushUndo();
      track.events = updateEvent(track.events, ev.id, { accidental: accSel.value });
      saveAndRender();
    });
    row.insertCell().append(accSel);

    const durSel = document.createElement('select');
    for (const d of durationChoices) durSel.add(new Option(d.label, String(d.size)));
    if (!durationChoices.some(d => d.size === ev.length)) durSel.add(new Option(`${ev.length}/${studioDivisions}`, String(ev.length)));
    durSel.value = String(ev.length);
    durSel.addEventListener('change', () => {
      pushUndo();
      track.events = updateEvent(track.events, ev.id, { length: Number(durSel.value) });
      saveAndRender();
    });
    row.insertCell().append(durSel);

    const dynSel = document.createElement('select');
    for (const d of dynamicChoices) dynSel.add(new Option(d.label, d.id));
    dynSel.value = ev.dynamic ?? '';
    dynSel.addEventListener('change', () => {
      pushUndo();
      track.events = updateEvent(track.events, ev.id, { dynamic: dynSel.value });
      saveAndRender();
    });
    row.insertCell().append(dynSel);

    const artSel = document.createElement('select');
    for (const a of articulationChoices) artSel.add(new Option(a.label, a.id));
    artSel.value = ev.articulation ?? '';
    artSel.addEventListener('change', () => {
      pushUndo();
      track.events = updateEvent(track.events, ev.id, { articulation: artSel.value });
      saveAndRender();
    });
    row.insertCell().append(artSel);

    const delBtn = document.createElement('button');
    delBtn.className = 'sm danger-btn';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => {
      pushUndo();
      track.events = deleteEvent(track.events, ev.id);
      if (selectedEventId === ev.id) selectedEventId = null;
      saveAndRender();
    });
    row.insertCell().append(delBtn);
    return row;
  }));
}

// --- Direct Interactive Verovio Print View ---
function xmlSafeIdLocal(raw) {
  return String(raw).replace(/[^A-Za-z0-9_-]/g, '_');
}

function getEngravedParts(scope) {
  const project = currentProject();
  if (scope === 'track' || project.tracks.length === 1) {
    const track = currentTrack();
    return [{ track, name: track.name, score: activeScores.get(track.id) }];
  }
  return project.tracks.map(track => ({ track, name: track.name, score: activeScores.get(track.id) }));
}

function buildExportXML(scope = 'project', includeIds = false) {
  const project = currentProject();
  const details = { title: project.title.trim() || 'Untitled Project', composer: project.composer.trim(), includeIds };
  const parts = getEngravedParts(scope);
  if (parts.length === 1) return musicXML(parts[0].score, details);
  return multiPartMusicXML(parts, details);
}

function resolveNoteElement(noteEl, parts) {
  const rawId = noteEl.id || '';
  const match = rawId.match(/^cn_p(\d+)_e(.+)_s(\d+)$/);
  if (match) {
    const partIndex = Number(match[1]);
    const safeEventId = match[2];
    const part = parts[partIndex];
    if (part) {
      const ev = part.track.events.find(item => xmlSafeIdLocal(item.id) === safeEventId);
      const scored = part.score.events.find(item => xmlSafeIdLocal(item.id) === safeEventId);
      if (ev && scored) return { part, track: part.track, score: part.score, ev, scored };
    }
  }
  return null;
}

function getStaffLinesBounds(staffEl) {
  const paths = Array.from(staffEl.querySelectorAll(':scope > path'));
  let top = Infinity, bottom = -Infinity;
  for (const p of paths) {
    const r = p.getBoundingClientRect();
    if (r.width > 12) {
      top = Math.min(top, r.top);
      bottom = Math.max(bottom, r.bottom);
    }
  }
  if (!Number.isFinite(top) || bottom <= top + 2) {
    const r = staffEl.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom };
  }
  return { top, bottom };
}

function syncSelectedHighlights() {
  const svgRoot = el('paper-preview').querySelector('svg');
  if (!svgRoot || !engraved) return;
  const safeSel = selectedEventId ? xmlSafeIdLocal(selectedEventId) : null;
  for (const node of svgRoot.querySelectorAll('g.note')) {
    const isSel = safeSel && node.id && node.id.includes(`_e${safeSel}_s`);
    node.classList.toggle('note-selected', Boolean(isSel));
  }
}

function wireInteractiveSheet(pageEl, parts, pageMeasureOffset) {
  const svgRoot = pageEl.querySelector('svg');
  if (!svgRoot) return;
  svgRoot.removeAttribute('aria-hidden');

  for (const noteEl of svgRoot.querySelectorAll('g.note')) {
    const info = resolveNoteElement(noteEl, parts);
    if (!info) continue;

    let drag = null;
    noteEl.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.stopPropagation();
      if (toolMode === 'erase') {
        pushUndo();
        info.track.events = deleteEvent(info.track.events, info.ev.id);
        if (selectedEventId === info.ev.id) selectedEventId = null;
        saveAndRender();
        return;
      }
      const staffEl = noteEl.closest('g.staff');
      const bounds = staffEl ? getStaffLinesBounds(staffEl) : { top: 0, bottom: 48 };
      drag = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        moved: false,
        staffHeight: Math.max(20, bounds.bottom - bounds.top)
      };
      noteEl.setPointerCapture(event.pointerId);
    });

    noteEl.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (Math.hypot(dx, dy) > 4) drag.moved = true;
    });

    noteEl.addEventListener('pointercancel', event => {
      if (drag?.id !== event.pointerId) return;
      drag = null;
    });

    noteEl.addEventListener('pointerup', event => {
      if (drag?.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      const moved = drag.moved;
      const staffHeight = drag.staffHeight;
      drag = null;

      const project = currentProject();
      const switchedTrack = project.activeTrackId !== info.track.id;
      project.activeTrackId = info.track.id;
      selectedEventId = info.ev.id;

      if (!moved) {
        entryCursor.set(info.track.id, info.ev.start);
        if (durationChoices.some(d => d.size === info.ev.length)) {
          activeDuration = info.ev.length;
          syncDurationButtons();
        }
        previewTone(info.scored.midi, info.track.instrument);
        if (switchedTrack) saveAndRender();
        else {
          updateNoteInspector(info.score, info.track);
          syncSelectedHighlights();
          syncEntryPosition();
        }
        return;
      }

      if (info.score.tuning && info.scored.tab) {
        const lineCount = info.score.tuning.length;
        const stringStep = staffHeight / Math.max(1, lineCount - 1);
        const newString = Math.max(1, Math.min(lineCount, info.scored.tab.string + Math.round(dy / stringStep)));
        const newFret = Math.max(0, Math.min(maxFret, info.scored.tab.fret + Math.round(dx / 14)));
        if (newString !== info.scored.tab.string || newFret !== info.scored.tab.fret) {
          pushUndo();
          const newWrittenMidi = info.score.tuning[newString - 1] + newFret;
          const concert = Math.max(0, Math.min(127, newWrittenMidi - info.track.transpose));
          info.track.events = updateEvent(info.track.events, info.ev.id, { midi: concert, string: newString });
          previewTone(newWrittenMidi, info.track.instrument);
          saveAndRender();
        }
      } else {
        const stepPx = Math.max(3, staffHeight / 8);
        const steps = -Math.round(dy / stepPx);
        if (steps !== 0) {
          pushUndo();
          const pitch = writtenPitch(info.scored.midi, info.score.key, info.ev.accidental);
          const newWrittenMidi = diatonicMidi(pitch.octave * 7 + 'CDEFGAB'.indexOf(pitch.step) + steps, info.score.key);
          const concert = Math.max(0, Math.min(127, newWrittenMidi - info.track.transpose));
          info.track.events = updateEvent(info.track.events, info.ev.id, { midi: concert, accidental: '' });
          previewTone(newWrittenMidi, info.track.instrument);
          saveAndRender();
        }
      }
    });
  }

  // Click anywhere on a measure/staff in Add note mode to place a note directly on the engraved score
  svgRoot.addEventListener('click', event => {
    if (toolMode !== 'add') return;
    if (event.target.closest('g.note')) return;
    const measures = Array.from(svgRoot.querySelectorAll('g.measure'));
    if (!measures.length) return;

    const cx = event.clientX, cy = event.clientY;
    let bestMeasure = null;
    let bestMeasureIdx = 0;
    let bestDist = Infinity;
    measures.forEach((m, idx) => {
      const r = m.getBoundingClientRect();
      const dx = cx < r.left ? r.left - cx : cx > r.right ? cx - r.right : 0;
      const dy = cy < r.top ? r.top - cy : cy > r.bottom ? cy - r.bottom : 0;
      const dist = Math.hypot(dx, dy);
      if (dist < bestDist) { bestDist = dist; bestMeasure = m; bestMeasureIdx = idx; }
    });
    if (!bestMeasure || bestDist > 60) return;

    const staves = Array.from(bestMeasure.querySelectorAll('g.staff'));
    if (!staves.length) return;
    let bestStaff = staves[0], staffIdx = 0, bestStaffDist = Infinity;
    staves.forEach((s, idx) => {
      const r = s.getBoundingClientRect();
      const midY = (r.top + r.bottom) / 2;
      const d = Math.abs(cy - midY);
      if (d < bestStaffDist) { bestStaffDist = d; bestStaff = s; staffIdx = idx; }
    });

    const part = parts[staffIdx] ?? parts[0];
    const project = currentProject();
    const score = part.score;
    const track = part.track;
    const measureSize = score.beats * studioDivisions;
    const globalMeasureIndex = pageMeasureOffset + bestMeasureIdx;

    const mRect = bestMeasure.getBoundingClientRect();
    const frac = Math.max(0, Math.min(0.99, (cx - mRect.left) / Math.max(1, mRect.width)));
    // Use triplet subdivision snap automatically when placing a triplet note
    const snap = [2, 4, 8].includes(activeDuration) ? activeDuration : project.grid;
    const localTick = Math.min(measureSize - snap, Math.floor((frac * measureSize) / snap) * snap);
    const startTick = globalMeasureIndex * measureSize + localTick;

    const bounds = getStaffLinesBounds(bestStaff);
    const staffHeight = Math.max(20, bounds.bottom - bounds.top);
    let midi, preferredString = null;
    let accidental = activeAccidental;
    if (score.tuning) {
      const lineCount = score.tuning.length;
      const stringStep = staffHeight / Math.max(1, lineCount - 1);
      preferredString = Math.max(1, Math.min(lineCount, Math.round((cy - bounds.top) / stringStep) + 1));
      midi = score.tuning[preferredString - 1];
      accidental = '';
    } else {
      const bottom = score.clef === 'F' ? 2 * 7 + 4 : 4 * 7 + 2;
      const stepPx = staffHeight / 8;
      const clickedStep = Math.round((bounds.bottom - cy) / stepPx);
      if (activeAccidental === 'sharp') {
        midi = diatonicMidi(bottom + clickedStep, null) + 1;
      } else if (activeAccidental === 'flat') {
        midi = diatonicMidi(bottom + clickedStep, null) - 1;
      } else if (activeAccidental === 'natural') {
        midi = diatonicMidi(bottom + clickedStep, null);
      } else {
        midi = diatonicMidi(bottom + clickedStep, score.key);
      }
    }

    const concertMidi = Math.max(0, Math.min(127, midi - track.transpose));
    pushUndo();
    project.activeTrackId = track.id;
    const { events: updated, created } = insertEvent(track.events, {
      midi: concertMidi,
      start: startTick,
      length: activeDuration,
      string: preferredString,
      accidental
    }, { overlap: event.shiftKey });
    track.events = updated;
    selectedEventId = created.id;
    entryCursor.set(track.id, startTick + activeDuration);
    previewTone(midi, track.instrument);
    saveAndRender();
  });

  syncSelectedHighlights();
}

function showPaperPage() {
  const { toolkit, total, details, size, parts, pageMeasureOffsets } = engraved;
  paperPage = Math.max(1, Math.min(paperPage, total));
  const pageEl = sheetPage(toolkit, paperPage, total, details, size);
  wireInteractiveSheet(pageEl, parts, pageMeasureOffsets[paperPage - 1] ?? 0);
  el('paper-preview').replaceChildren(pageEl);
  el('paper-range').textContent = `Page ${paperPage} of ${total}`;
  el('paper-previous').disabled = paperPage === 1;
  el('paper-next').disabled = paperPage === total;
  el('print-score').disabled = false;
}

async function refreshPaper() {
  const request = ++paperRequest;
  const project = currentProject();
  const size = el('paper-size').value;
  const scope = el('print-scope').value;
  const details = { title: project.title.trim() || 'Untitled Project', composer: project.composer.trim() };
  const statusEl = el('paper-status');
  el('retry-paper').hidden = true;
  const parts = getEngravedParts(scope);
  let xml;
  try {
    xml = buildExportXML(scope, true);
  } catch (error) {
    engraved = null;
    for (const control of ['print-score', 'paper-previous', 'paper-next']) el(control).disabled = true;
    el('paper-preview').replaceChildren();
    el('paper-range').textContent = '';
    statusEl.textContent = error.message;
    return;
  }
  if (engraved?.xml === xml && engraved.size === size && engraved.details.title === details.title && engraved.details.composer === details.composer) {
    engraved.parts = parts;
    showPaperPage();
    return;
  }
  if (!engraved) statusEl.textContent = 'Preparing engraved score…';
  try {
    const toolkit = await loadEngraver();
    if (request !== paperRequest) return;
    toolkit.setOptions(engravingOptions(size));
    if (!toolkit.loadData(xml)) throw new Error('This score could not be engraved.');
    const total = toolkit.getPageCount();
    if (!total) throw new Error('The score contains no printable pages.');

    const pageMeasureOffsets = [];
    let runningMeasures = 0;
    for (let p = 1; p <= total; p++) {
      pageMeasureOffsets.push(runningMeasures);
      const svgStr = toolkit.renderToSVG(p);
      const matches = svgStr.match(/class="measure"/g);
      runningMeasures += matches ? matches.length : 0;
    }

    engraved = { xml, toolkit, size, details, total, parts, pageMeasureOffsets };
    statusEl.textContent = '';
    showPaperPage();
  } catch (error) {
    if (request !== paperRequest) return;
    engraved = null;
    for (const control of ['print-score', 'paper-previous', 'paper-next']) el(control).disabled = true;
    statusEl.textContent = `${error.message} You can still edit notes in the Note list below or export MusicXML.`;
    el('retry-paper').hidden = false;
  }
}

function preparePrint() {
  if (!engraved) return false;
  if (document.body.classList.contains('print-ready')) return true;
  const { toolkit, total, details, size } = engraved;
  const pages = Array.from({ length: total }, (_, index) => sheetPage(toolkit, index + 1, total, details, size));
  el('paper-rule').textContent = `@page { size: ${paperSizes[size][2]} portrait; margin: 0; }`;
  el('print-sheets').replaceChildren(...pages);
  document.body.classList.add('print-ready');
  document.title = details.title;
  return true;
}

function render() {
  stopPlayback();
  const project = currentProject();
  const track = currentTrack();
  if (!project.tempoAuto && !el('bpm').checkValidity()) {
    el('play').disabled = true;
    el('download').disabled = true;
    el('note-count').textContent = 'Enter a whole-number tempo from 30 to 300 BPM.';
    return;
  }
  const { resolved, scores } = buildAllScores(project);
  activeScores = scores;
  syncProjectHeaderUI(project, resolved);
  renderTrackList(project);

  const score = scores.get(track.id);
  const totalNotes = project.tracks.reduce((sum, t) => sum + t.events.length, 0);
  const hasRec = recordings.has(track.id);
  const tabInvalid = project.tracks.some(t => {
    const sc = scores.get(t.id);
    return sc.tuning && sc.events.some(ev => !ev.tab);
  });

  el('play').disabled = totalNotes === 0;
  el('play-original').disabled = !hasRec;
  el('play-compare').disabled = !hasRec || totalNotes === 0;
  el('download').disabled = totalNotes === 0 || tabInvalid;

  const details = [
    score.key?.name,
    track.format === 'guitar' ? 'Guitar TAB' : track.format === 'bass' ? 'Bass TAB' : `${score.clef === 'F' ? 'Bass' : 'Treble'} staff`
  ].filter(Boolean);
  el('note-count').textContent = [
    `Active: ${track.name} (${track.events.length} ${track.events.length === 1 ? 'note' : 'notes'})`,
    `${project.tracks.length} ${project.tracks.length === 1 ? 'track' : 'tracks'}`,
    `${resolved.bpm} BPM`,
    `${resolved.beats}/4`,
    ...details
  ].join(' · ');

  updateScoreHint();
  syncEntryPosition();
  updateNoteInspector(score, track);
  renderEventTable(score, track);
  refreshPaper();
}

function saveAndRender() {
  persistWorkspace();
  render();
}

// --- Audio Synthesis & Playback ---
let previewCtx = null;
function previewTone(midi, instrument = 'piano') {
  try {
    if (!previewCtx || previewCtx.state === 'closed') previewCtx = new AudioContext();
    if (previewCtx.state === 'suspended') previewCtx.resume().catch(() => {});
    scheduleSynthNote(previewCtx, previewCtx.destination, {
      midi, when: previewCtx.currentTime + 0.005, duration: 0.24, instrument, volume: 0.7, dynamic: 'mf', articulation: ''
    });
  } catch {}
}

function scheduleSynthNote(ctx, dest, { midi, when, duration, instrument, volume, dynamic, articulation }) {
  const freq = 440 * 2 ** ((midi - 69) / 12);
  const baseGain = (dynamicChoices.find(d => d.id === dynamic)?.gain ?? 0.22) * volume;
  const vel = articulation === 'accent' ? baseGain * 1.35 : baseGain;
  const gate = articulation === 'staccato' ? Math.max(0.05, duration * 0.52) : articulation === 'tenuto' ? duration * 0.98 : Math.max(0.06, duration * 0.9);
  const end = when + gate;

  const gain = ctx.createGain();
  gain.connect(dest);

  if (instrument === 'guitar' || instrument === 'bass') {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    osc.type = instrument === 'bass' ? 'triangle' : 'sawtooth';
    osc.frequency.setValueAtTime(freq, when);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(instrument === 'bass' ? 420 : 1900, when);
    filter.frequency.exponentialRampToValueAtTime(instrument === 'bass' ? 180 : 520, end);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(vel, when + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0008, end);
    osc.connect(filter).connect(gain);
    osc.start(when);
    osc.stop(end + 0.02);
  } else if (instrument === 'strings') {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1600, when);
    filter.connect(gain);
    for (const detune of [-5, 5]) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, when);
      osc.detune.setValueAtTime(detune, when);
      osc.connect(filter);
      osc.start(when);
      osc.stop(end + 0.04);
    }
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(vel * 0.6, when + Math.min(0.08, gate * 0.35));
    gain.gain.setValueAtTime(vel * 0.55, Math.max(when + 0.02, end - 0.05));
    gain.gain.linearRampToValueAtTime(0.0001, end + 0.03);
  } else if (instrument === 'flute') {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, when);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(vel * 0.9, when + 0.03);
    gain.gain.linearRampToValueAtTime(0.0001, end);
    osc.connect(gain);
    osc.start(when);
    osc.stop(end + 0.02);
  } else if (instrument === 'synth') {
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, when);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(vel, when + 0.015);
    gain.gain.linearRampToValueAtTime(vel * 0.75, when + Math.min(0.1, gate * 0.5));
    gain.gain.linearRampToValueAtTime(0.0001, end);
    osc.connect(gain);
    osc.start(when);
    osc.stop(end + 0.02);
  } else {
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const g2 = ctx.createGain();
    osc1.type = 'triangle';
    osc2.type = 'sine';
    osc1.frequency.setValueAtTime(freq, when);
    osc2.frequency.setValueAtTime(freq * 2, when);
    g2.gain.value = 0.25;
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(vel, when + 0.01);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.001, vel * 0.45), when + Math.min(0.28, gate * 0.7));
    gain.gain.linearRampToValueAtTime(0.0001, end);
    osc1.connect(gain);
    osc2.connect(g2).connect(gain);
    osc1.start(when);
    osc2.start(when);
    osc1.stop(end + 0.02);
    osc2.stop(end + 0.02);
  }
}

function scheduleClick(ctx, dest, when, accented) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.setValueAtTime(accented ? 1200 : 820, when);
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.linearRampToValueAtTime(accented ? 0.2 : 0.11, when + 0.003);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.04);
  osc.connect(gain).connect(dest);
  osc.start(when);
  osc.stop(when + 0.045);
}

function clearPlayingHighlights() {
  for (const node of el('paper-preview').querySelectorAll('g.note.note-playing')) node.classList.remove('note-playing');
}

function stopPlayback() {
  if (!playback) return;
  clearInterval(playback.timer);
  playback.context.close().catch(() => {});
  playback = null;
  clearPlayingHighlights();
  el('play').textContent = 'Play score';
  el('play-original').textContent = 'Play original';
  el('play-compare').textContent = 'Compare (Orig + Score)';
}

async function startPlayback(mode = 'score') {
  if (playback) {
    const same = playback.mode === mode;
    stopPlayback();
    if (same) return;
  }
  const project = currentProject();
  const activeTrack = currentTrack();
  const rec = recordings.get(activeTrack.id);
  const speed = Number(el('playback-speed').value) || 1;
  const resolved = resolveProjectSettings(project);
  const effectiveBpm = resolved.bpm * speed;
  const secPerTick = 60 / effectiveBpm / studioDivisions;

  const anySolo = project.tracks.some(t => t.solo);
  const playableTracks = project.tracks.filter(t => !t.muted && (!anySolo || t.solo));

  let startTick = 0;
  if (el('play-from-selected').checked && selectedEventId) {
    const sel = activeTrack.events.find(ev => ev.id === selectedEventId);
    if (sel) startTick = Math.floor(sel.start / (resolved.beats * studioDivisions)) * (resolved.beats * studioDivisions);
  }

  const scoreQueue = [];
  if (mode === 'score' || mode === 'compare') {
    const tracksToPlay = mode === 'compare' ? [activeTrack] : playableTracks;
    for (const tr of tracksToPlay) {
      const sc = activeScores.get(tr.id);
      if (!sc) continue;
      for (const ev of sc.events) {
        if (ev.start + ev.length <= startTick) continue;
        scoreQueue.push({
          trackId: tr.id,
          id: ev.id,
          safeId: xmlSafeIdLocal(ev.id),
          midi: ev.midi,
          startTick: ev.start - startTick,
          length: ev.length,
          instrument: tr.instrument,
          volume: tr.volume,
          dynamic: ev.dynamic,
          articulation: ev.articulation
        });
      }
    }
    scoreQueue.sort((a, b) => a.startTick - b.startTick);
  }

  if (mode === 'score' && !scoreQueue.length) return;
  if ((mode === 'original' || mode === 'compare') && !rec) return;

  const context = new AudioContext();
  const playing = { context, mode };
  playback = playing;
  if (mode === 'score') el('play').textContent = 'Stop score';
  if (mode === 'original') el('play-original').textContent = 'Stop original';
  if (mode === 'compare') el('play-compare').textContent = 'Stop compare';

  try {
    await context.resume();
    if (playback !== playing) return;
    const startTime = context.currentTime + 0.05;

    let scoreDest = context.destination;
    if (mode === 'compare' && typeof context.createStereoPanner === 'function') {
      const rightPan = context.createStereoPanner();
      rightPan.pan.value = 0.45;
      rightPan.connect(context.destination);
      scoreDest = rightPan;
    }

    let recEndTime = startTime;
    if ((mode === 'original' || mode === 'compare') && rec) {
      const buffer = context.createBuffer(1, rec.samples.length, rec.sampleRate);
      buffer.copyToChannel(rec.samples, 0);
      const src = context.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = speed;
      const recGain = context.createGain();
      recGain.gain.value = mode === 'compare' ? 0.72 : 1;
      let recDest = context.destination;
      if (mode === 'compare' && typeof context.createStereoPanner === 'function') {
        const leftPan = context.createStereoPanner();
        leftPan.pan.value = -0.45;
        leftPan.connect(context.destination);
        recDest = leftPan;
      }
      src.connect(recGain).connect(recDest);
      const offsetSec = Math.max(0, rec.origin + startTick * (60 / resolved.bpm / studioDivisions));
      src.start(startTime, offsetSec);
      recEndTime = startTime + Math.max(0, (buffer.duration - offsetSec) / speed);
    }

    const lastTick = scoreQueue.length ? Math.max(...scoreQueue.map(n => n.startTick + n.length)) : 0;
    const scoreEndTime = startTime + lastTick * secPerTick;
    const finishTime = Math.max(scoreEndTime, recEndTime) + 0.1;

    let noteIdx = 0;
    let nextBeat = 0;
    const useClick = el('play-click').checked && mode !== 'original';

    function schedule() {
      const now = context.currentTime;
      while (noteIdx < scoreQueue.length && startTime + scoreQueue[noteIdx].startTick * secPerTick < now + 0.35) {
        const item = scoreQueue[noteIdx++];
        const when = Math.max(now, startTime + item.startTick * secPerTick);
        const dur = item.length * secPerTick;
        if (dur > 0.015) scheduleSynthNote(context, scoreDest, { ...item, when, duration: dur });
      }
      if (useClick) {
        while (nextBeat * studioDivisions < lastTick && startTime + nextBeat * studioDivisions * secPerTick < now + 0.35) {
          const when = startTime + nextBeat * studioDivisions * secPerTick;
          if (when >= now - 0.02) scheduleClick(context, context.destination, Math.max(now, when), nextBeat % resolved.beats === 0);
          nextBeat++;
        }
      }
      if (mode !== 'original') {
        const elapsedTicks = (now - startTime) / secPerTick;
        clearPlayingHighlights();
        if (elapsedTicks >= 0) {
          const svgRoot = el('paper-preview').querySelector('svg');
          if (svgRoot) {
            for (const item of scoreQueue) {
              if (elapsedTicks >= item.startTick && elapsedTicks < item.startTick + item.length) {
                for (const node of svgRoot.querySelectorAll(`g.note[id*="_e${item.safeId}_s"]`)) {
                  node.classList.add('note-playing');
                }
              }
            }
          }
        }
      }
      if (now >= finishTime) stopPlayback();
    }
    schedule();
    playing.timer = setInterval(schedule, 60);
  } catch {
    stopPlayback();
    status('Could not start audio playback in this browser.', true);
  }
}

// --- Audio Capture & Transcription ---
async function analyze(samples, rate, request) {
  el('progress').hidden = false;
  el('progress').value = 0;
  const target = analysisTarget;
  const polyphonic = target?.mode === 'chords';
  status(polyphonic ? 'Finding simultaneous notes…' : 'Finding notes…');
  const found = await (polyphonic ? detectChords : detectMelody)(samples, rate, {
    onProgress: value => { if (request === version) el('progress').value = value; },
    cancelled: () => request !== version
  });
  if (request !== version) return;
  const project = workspace.projects.find(item => item.id === target?.projectId);
  const track = project?.tracks.find(item => item.id === target?.trackId);
  if (!track) { status('The recording’s target track was removed.'); return; }
  if (!found.length) { status('No stable notes found. Try a clearer recording.'); return; }
  pushUndo();
  const est = estimateRhythm(found.filter((note, index) => index === 0 || note.start !== found[index - 1].start));
  track.detectedNotes = found;
  track.analysisMode = polyphonic ? 'chords' : 'melody';
  track.origin = found[0]?.start ?? 0;
  track.rhythm = est;
  recordings.set(track.id, { samples: new Float32Array(samples), sampleRate: rate, origin: track.origin });

  const bpm = project.tempoAuto ? (est.bpm ?? project.bpm ?? 100) : project.bpm;
  if (project.tempoAuto && est.bpm) project.bpm = est.bpm;
  if (project.meterAuto && est.beats) project.beats = est.beats;

  track.events = eventsFromDetected(found, { bpm, grid: project.grid, origin: track.origin, divisions: studioDivisions, polyphonic });
  entryCursor.delete(track.id);
  selectedEventId = null;
  saveAndRender();
  status(`Transcribed ${found.length} notes into “${track.name}”. Click a note in the score to edit it.`);
}

function turnStart() {
  stopPlayback();
  paperRequest++;
  el('progress').hidden = true;
  setBusy(true);
  analysisTarget = { projectId: currentProject().id, trackId: currentTrack().id, mode: el('listen-mode').value };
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
      const ch = decoded.getChannelData(channel);
      let power = 0;
      for (let i = 0; i < ch.length; i += 8) power += ch[i] ** 2;
      if (power > energy) { energy = power; samples = ch; }
    }
    await analyze(samples.subarray(0, decoded.sampleRate * recordingLimit), decoded.sampleRate, request);
  } catch (error) {
    if (request === version) status(error.message, true);
  } finally {
    if (context) await context.close().catch(() => {});
    finish(request);
  }
}

function releaseRecording() {
  if (!active) return;
  clearInterval(active.timer);
  active.stream?.getTracks().forEach(track => track.stop());
  active = null;
  el('record').textContent = 'Record audio';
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

function downloadMusicXML() {
  if (el('download').disabled) return;
  const project = currentProject();
  const xml = buildExportXML(el('print-scope').value, false);
  const url = URL.createObjectURL(new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml' }));
  const link = document.createElement('a');
  link.href = url;
  const name = (project.title || 'melody').replace(/[^\p{L}\p{N}.-]+/gu, '-').replace(/^-+|-+$/g, '') || 'melody';
  link.download = `${name}.musicxml`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// --- Project & Track Event Wiring ---
el('project-select').addEventListener('change', () => {
  workspace.activeProjectId = el('project-select').value;
  undoStack.length = 0;
  redoStack.length = 0;
  selectedEventId = null;
  paperPage = 1;
  editPage = 0;
  syncUndoButtons();
  saveAndRender();
});
el('new-project').addEventListener('click', () => {
  const created = createProject({ title: `Project ${workspace.projects.length + 1}` });
  workspace.projects.push(created);
  workspace.activeProjectId = created.id;
  undoStack.length = 0;
  redoStack.length = 0;
  selectedEventId = null;
  paperPage = 1;
  syncUndoButtons();
  saveAndRender();
});
el('dup-project').addEventListener('click', () => {
  const src = currentProject();
  const copy = createProject({ ...JSON.parse(JSON.stringify(src)), id: undefined, title: `${src.title || 'Untitled Project'} (Copy)` });
  workspace.projects.push(copy);
  workspace.activeProjectId = copy.id;
  selectedEventId = null;
  paperPage = 1;
  saveAndRender();
});
el('delete-project').addEventListener('click', () => {
  if (workspace.projects.length <= 1) return;
  const id = workspace.activeProjectId;
  workspace.projects = workspace.projects.filter(p => p.id !== id);
  workspace.activeProjectId = workspace.projects[0].id;
  selectedEventId = null;
  paperPage = 1;
  undoStack.length = 0;
  redoStack.length = 0;
  syncUndoButtons();
  saveAndRender();
});
el('export-project').addEventListener('click', () => {
  const project = currentProject();
  const json = serializeWorkspace({ projects: [project], activeProjectId: project.id });
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  const name = (project.title || 'project').replace(/[^\p{L}\p{N}.-]+/gu, '-').replace(/^-+|-+$/g, '') || 'project';
  link.download = `${name}.cecilia.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
});
el('import-project').addEventListener('change', async () => {
  const file = el('import-project').files[0];
  el('import-project').value = '';
  if (!file) return;
  try {
    const imported = deserializeWorkspace(await file.text());
    for (const p of imported.projects) workspace.projects.push(createProject({ ...p, id: undefined }));
    workspace.activeProjectId = workspace.projects.at(-1).id;
    selectedEventId = null;
    paperPage = 1;
    status(`Imported "${currentProject().title}".`);
    saveAndRender();
  } catch (err) {
    status(err.message || 'Could not import project file.', true);
  }
});

el('add-track').addEventListener('click', () => {
  const project = currentProject();
  pushUndo();
  const track = createTrack({ name: `Track ${project.tracks.length + 1}` });
  project.tracks.push(track);
  project.activeTrackId = track.id;
  selectedEventId = null;
  saveAndRender();
});

// Project heading inputs
el('work-title').addEventListener('input', () => {
  currentProject().title = el('work-title').value;
  persistWorkspace();
  const opt = el('project-select').selectedOptions[0];
  if (opt) opt.textContent = `${currentProject().title || 'Untitled Project'} (${currentProject().tracks.length} ${currentProject().tracks.length === 1 ? 'track' : 'tracks'})`;
});
el('work-title').addEventListener('change', () => { paperPage = 1; refreshPaper(); });
el('composer').addEventListener('input', () => { currentProject().composer = el('composer').value; persistWorkspace(); });
el('composer').addEventListener('change', () => { paperPage = 1; refreshPaper(); });

el('tempo-auto').addEventListener('change', () => {
  pushUndo();
  currentProject().tempoAuto = el('tempo-auto').checked;
  saveAndRender();
});
el('bpm').addEventListener('change', () => {
  const val = Math.round(el('bpm').valueAsNumber);
  if (!Number.isInteger(val) || val < 30 || val > 300) { render(); return; }
  pushUndo();
  currentProject().tempoAuto = false;
  currentProject().bpm = val;
  saveAndRender();
});
el('meter').addEventListener('change', () => {
  pushUndo();
  const v = el('meter').value;
  currentProject().meterAuto = v === 'auto';
  if (v !== 'auto') currentProject().beats = Number(v);
  saveAndRender();
});
el('key').addEventListener('change', () => {
  pushUndo();
  const v = el('key').value;
  currentProject().keyAuto = v === 'auto';
  if (v !== 'auto') currentProject().keyId = v;
  saveAndRender();
});
el('grid').addEventListener('change', () => {
  currentProject().grid = Number(el('grid').value);
  saveAndRender();
});

// Capture controls
el('file').addEventListener('change', () => { const file = el('file').files[0]; if (file) loadAudio(file); el('file').value = ''; });
el('record').addEventListener('click', record);
el('retranscribe').addEventListener('click', () => {
  const project = currentProject();
  const track = currentTrack();
  if (!track.detectedNotes.length) return;
  pushUndo();
  const resolved = resolveProjectSettings(project);
  track.events = eventsFromDetected(track.detectedNotes, { bpm: resolved.bpm, grid: project.grid, origin: track.origin, divisions: studioDivisions, polyphonic: track.analysisMode === 'chords' });
  selectedEventId = null;
  status(`Re-quantized "${track.name}" at ${resolved.bpm} BPM.`);
  saveAndRender();
});
el('clear-track').addEventListener('click', () => {
  const track = currentTrack();
  if (!track.events.length && !track.detectedNotes.length) return;
  pushUndo();
  track.events = [];
  track.detectedNotes = [];
  recordings.delete(track.id);
  selectedEventId = null;
  saveAndRender();
});

// Transport & Comparison
el('play').addEventListener('click', () => startPlayback('score'));
el('play-original').addEventListener('click', () => startPlayback('original'));
el('play-compare').addEventListener('click', () => startPlayback('compare'));
el('download').addEventListener('click', downloadMusicXML);

// Composing Toolbar
el('tool-select').addEventListener('click', () => setToolMode('select'));
el('tool-add').addEventListener('click', () => setToolMode('add'));
el('tool-erase').addEventListener('click', () => setToolMode('erase'));
el('btn-halftime').addEventListener('click', () => {
  const track = currentTrack();
  if (!track.events.length) return;
  pushUndo();
  track.events = scaleEventsRhythm(track.events, 2);
  saveAndRender();
});
el('btn-doubletime').addEventListener('click', () => {
  const track = currentTrack();
  if (!track.events.length) return;
  pushUndo();
  track.events = scaleEventsRhythm(track.events, 0.5);
  saveAndRender();
});
el('btn-quantize').addEventListener('click', () => {
  const track = currentTrack();
  if (!track.events.length) return;
  pushUndo();
  track.events = quantizeEvents(track.events, currentProject().grid);
  saveAndRender();
});
el('btn-add-measure').addEventListener('click', () => {
  const track = currentTrack();
  const score = activeScores.get(track.id);
  pushUndo();
  track.minMeasures = Math.max(track.minMeasures, score ? score.measures.length : 0) + 1;
  saveAndRender();
});
el('btn-undo').addEventListener('click', () => applyUndo(false));
el('btn-redo').addEventListener('click', () => applyUndo(true));

// Selected Note Inspector (Pitch, Sharps/Flats/Naturals, Respell, Triplets)
function nudgeSelectedPitch(delta, accidental) {
  const track = currentTrack();
  const ev = track.events.find(item => item.id === selectedEventId);
  if (!ev) return;
  pushUndo();
  const nextMidi = Math.max(0, Math.min(127, ev.midi + delta));
  const patch = { midi: nextMidi };
  if (accidental !== undefined) patch.accidental = accidental;
  track.events = updateEvent(track.events, ev.id, patch);
  previewTone(Math.max(0, Math.min(127, nextMidi + track.transpose)), track.instrument);
  saveAndRender();
}
el('insp-oct-down').addEventListener('click', () => nudgeSelectedPitch(-12));
el('insp-semi-down').addEventListener('click', () => nudgeSelectedPitch(-1, 'flat'));
el('insp-semi-up').addEventListener('click', () => nudgeSelectedPitch(1, 'sharp'));
el('insp-oct-up').addEventListener('click', () => nudgeSelectedPitch(12));

function applyAccidentalToSelected(targetAcc) {
  const track = currentTrack();
  const score = activeScores.get(track.id);
  const ev = track.events.find(item => item.id === selectedEventId);
  if (!ev || !score) return;
  const writtenMidi = Math.max(0, Math.min(127, ev.midi + track.transpose));
  const p = writtenPitch(writtenMidi, score.key, ev.accidental);
  const targetAlter = targetAcc === 'sharp' ? 1 : targetAcc === 'flat' ? -1 : 0;
  const delta = targetAlter - p.alter;
  nudgeSelectedPitch(delta, targetAcc);
}
el('insp-sharp').addEventListener('click', () => applyAccidentalToSelected('sharp'));
el('insp-flat').addEventListener('click', () => applyAccidentalToSelected('flat'));
el('insp-natural').addEventListener('click', () => applyAccidentalToSelected('natural'));
el('insp-respell').addEventListener('click', () => {
  const track = currentTrack();
  const score = activeScores.get(track.id);
  const ev = track.events.find(item => item.id === selectedEventId);
  if (!ev || !score) return;
  const writtenMidi = Math.max(0, Math.min(127, ev.midi + track.transpose));
  const p = writtenPitch(writtenMidi, score.key, ev.accidental);
  const nextAcc = p.alter > 0 ? 'flat' : p.alter < 0 ? 'sharp' : '';
  if (!nextAcc) return;
  pushUndo();
  track.events = updateEvent(track.events, ev.id, { accidental: nextAcc });
  saveAndRender();
});

el('insp-triplet').addEventListener('click', () => {
  const track = currentTrack();
  const ev = track.events.find(item => item.id === selectedEventId);
  if (!ev) return;
  // Turn selected note into a 3-note triplet fitting its rhythmic span
  const unit = ev.length >= 24 ? 8 : ev.length >= 12 ? 4 : 2;
  pushUndo();
  const without = deleteEvent(track.events, ev.id);
  const { events: updated, created } = insertTriplet(without, {
    midi: ev.midi,
    start: ev.start,
    unitLength: unit,
    string: ev.string,
    accidental: ev.accidental,
    dynamic: ev.dynamic,
    articulation: ev.articulation
  });
  track.events = updated;
  if (created) selectedEventId = created.id;
  activeDuration = unit;
  syncDurationButtons();
  saveAndRender();
});

el('insp-left').addEventListener('click', () => {
  if (!selectedEventId) return;
  pushUndo();
  const track = currentTrack();
  track.events = shiftEvent(track.events, selectedEventId, -currentProject().grid);
  saveAndRender();
});
el('insp-right').addEventListener('click', () => {
  if (!selectedEventId) return;
  pushUndo();
  const track = currentTrack();
  track.events = shiftEvent(track.events, selectedEventId, currentProject().grid);
  saveAndRender();
});
el('insp-duration').addEventListener('change', () => {
  if (!selectedEventId) return;
  pushUndo();
  const size = Number(el('insp-duration').value);
  activeDuration = size;
  syncDurationButtons();
  currentTrack().events = updateEvent(currentTrack().events, selectedEventId, { length: size });
  saveAndRender();
});
el('insp-dynamic').addEventListener('change', () => {
  if (!selectedEventId) return;
  pushUndo();
  currentTrack().events = updateEvent(currentTrack().events, selectedEventId, { dynamic: el('insp-dynamic').value });
  saveAndRender();
});
el('insp-articulation').addEventListener('change', () => {
  if (!selectedEventId) return;
  pushUndo();
  currentTrack().events = updateEvent(currentTrack().events, selectedEventId, { articulation: el('insp-articulation').value });
  saveAndRender();
});
el('insp-string').addEventListener('change', () => {
  if (!selectedEventId) return;
  pushUndo();
  const val = el('insp-string').value;
  currentTrack().events = updateEvent(currentTrack().events, selectedEventId, { string: val ? Number(val) : null });
  saveAndRender();
});
el('insp-dup').addEventListener('click', () => {
  if (!selectedEventId) return;
  pushUndo();
  const track = currentTrack();
  const { events: updated, created } = duplicateEvent(track.events, selectedEventId);
  track.events = updated;
  if (created) selectedEventId = created.id;
  saveAndRender();
});
el('insp-del').addEventListener('click', () => {
  if (!selectedEventId) return;
  pushUndo();
  const track = currentTrack();
  track.events = deleteEvent(track.events, selectedEventId);
  selectedEventId = null;
  saveAndRender();
});

// Print & Paging
el('retry-paper').addEventListener('click', refreshPaper);
for (const id of ['print-scope', 'paper-size']) {
  el(id).addEventListener('change', () => {
    currentProject().paperSize = el('paper-size').value;
    persistWorkspace();
    paperPage = 1;
    refreshPaper();
  });
}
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

// Global keyboard shortcuts
window.addEventListener('keydown', event => {
  if (event.target.closest('input, select, textarea')) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    applyUndo(event.shiftKey);
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'y') {
    event.preventDefault();
    applyUndo(true);
    return;
  }
  if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.repeat && event.target.closest('#result') && /^[A-G]$/i.test(event.key)) {
    event.preventDefault();
    enterPitch(event.key.toUpperCase(), event.shiftKey);
    return;
  }
  if (!selectedEventId) return;
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault();
    nudgeSelectedPitch((event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 12 : 1));
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    pushUndo();
    const track = currentTrack();
    track.events = shiftEvent(track.events, selectedEventId, currentProject().grid * (event.key === 'ArrowRight' ? 1 : -1));
    saveAndRender();
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault();
    pushUndo();
    const track = currentTrack();
    track.events = deleteEvent(track.events, selectedEventId);
    selectedEventId = null;
    saveAndRender();
  }
});

for (const [name, direction] of [['previous', -1], ['next', 1]]) {
  el(`edit-${name}`).addEventListener('click', () => {
    editPage += direction;
    const track = currentTrack();
    const score = activeScores.get(track.id);
    if (score) renderEventTable(score, track);
  });
  el(`paper-${name}`).addEventListener('click', () => { if (engraved) { paperPage += direction; showPaperPage(); } });
}

window.addEventListener('pagehide', () => {
  version++;
  releaseRecording();
  stopPlayback();
  previewCtx?.close().catch(() => {});
  previewCtx = null;
  finish(version);
});

el('open-write').addEventListener('click', () => {
  el('result-title').focus({ preventScroll: true });
  el('result').scrollIntoView({ block: 'start' });
});
el('open-capture').addEventListener('click', () => {
  const panel = el('capture-panel');
  panel.hidden = !panel.hidden;
  el('open-capture').setAttribute('aria-expanded', String(!panel.hidden));
  if (!panel.hidden) el('listen-mode').focus();
});
el('listen-mode').addEventListener('change', () => { el('chords-hint').hidden = el('listen-mode').value !== 'chords'; });

el('demo').addEventListener('click', async () => {
  const request = turnStart();
  const rate = 24000;
  const samples = new Float32Array(rate * 4);
  const examples = analysisTarget.mode === 'chords'
    ? [[60,.15,.65],[64,.15,.65],[67,.15,.65],[62,1,.65],[65,1,.65],[69,1,.65],[59,1.85,.65],[62,1.85,.65],[67,1.85,.65]]
    : [[60, 0.13, 0.48], [64, 0.63, 0.47], [67, 1.13, 0.47], [64, 1.88, 0.23], [66, 2.13, 0.94]];
  for (const [midi, start, length] of examples) {
    const hz = 440 * 2 ** ((midi - 69) / 12);
    for (let i = 0; i < Math.floor(length * rate); i++) {
      const time = i / rate;
      const env = Math.min(1, time * 120, (length - time) * 160);
      samples[Math.round(start * rate) + i] += env * (Math.sin(2 * Math.PI * hz * time) * 0.2 + Math.sin(4 * Math.PI * hz * time) * 0.045);
    }
  }
  try { await analyze(samples, rate, request); }
  catch (error) { status(error.message, true); }
  finally { finish(request); }
});

syncUndoButtons();
render();
