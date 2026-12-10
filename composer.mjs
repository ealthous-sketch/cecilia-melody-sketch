export const studioDivisions = 12;

export const instrumentChoices = [
  { id: 'piano', name: 'Piano' },
  { id: 'guitar', name: 'Acoustic Guitar' },
  { id: 'bass', name: 'Electric Bass' },
  { id: 'strings', name: 'Strings' },
  { id: 'flute', name: 'Flute' },
  { id: 'synth', name: 'Warm Synth' }
];

export const accidentalChoices = [
  { id: '', label: 'Auto' },
  { id: 'sharp', label: '♯' },
  { id: 'flat', label: '♭' },
  { id: 'natural', label: '♮' }
];

export const dynamicChoices = [
  { id: '', label: 'None', gain: 0.22 },
  { id: 'pp', label: 'pp', gain: 0.08 },
  { id: 'p', label: 'p', gain: 0.13 },
  { id: 'mp', label: 'mp', gain: 0.17 },
  { id: 'mf', label: 'mf', gain: 0.22 },
  { id: 'f', label: 'f', gain: 0.28 },
  { id: 'ff', label: 'ff', gain: 0.34 }
];

export const articulationChoices = [
  { id: '', label: 'None', mark: '' },
  { id: 'staccato', label: 'Staccato', mark: '•' },
  { id: 'accent', label: 'Accent', mark: '>' },
  { id: 'tenuto', label: 'Tenuto', mark: '–' }
];

export const durationChoices = [
  { size: 48, label: 'Whole', short: '1' },
  { size: 36, label: 'Dotted half', short: '2.' },
  { size: 24, label: 'Half', short: '2' },
  { size: 18, label: 'Dotted quarter', short: '4.' },
  { size: 12, label: 'Quarter', short: '4' },
  { size: 9, label: 'Dotted eighth', short: '8.' },
  { size: 8, label: 'Quarter triplet', short: '4t' },
  { size: 6, label: 'Eighth', short: '8' },
  { size: 4, label: 'Eighth triplet', short: '8t' },
  { size: 3, label: '16th', short: '16' },
  { size: 2, label: '16th triplet', short: '16t' }
];

let uidCounter = 1;
export function makeId(prefix = 'id') {
  uidCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${uidCounter.toString(36)}`;
}

export function createTrack(overrides = {}) {
  return {
    id: overrides.id ?? makeId('trk'),
    name: overrides.name ?? 'Melody',
    format: overrides.format ?? 'staff',
    clef: overrides.clef ?? 'auto',
    instrument: overrides.instrument ?? 'piano',
    transpose: overrides.transpose ?? 0,
    muted: Boolean(overrides.muted),
    solo: Boolean(overrides.solo),
    volume: typeof overrides.volume === 'number' ? Math.max(0, Math.min(1, overrides.volume)) : 0.85,
    minMeasures: Number.isInteger(overrides.minMeasures) && overrides.minMeasures >= 0 ? overrides.minMeasures : 4,
    events: Array.isArray(overrides.events) ? overrides.events.map(cloneEvent) : [],
    detectedNotes: Array.isArray(overrides.detectedNotes) ? overrides.detectedNotes.map(n => ({ ...n })) : [],
    origin: Number.isFinite(overrides.origin) ? overrides.origin : 0,
    rhythm: overrides.rhythm ? { ...overrides.rhythm } : {},
    analysisMode: overrides.analysisMode === 'chords' ? 'chords' : 'melody'
  };
}

export function createProject(overrides = {}) {
  const tracks = Array.isArray(overrides.tracks) && overrides.tracks.length
    ? overrides.tracks.map(createTrack)
    : [createTrack({ name: 'Melody' })];
  const activeTrackId = tracks.some(t => t.id === overrides.activeTrackId) ? overrides.activeTrackId : tracks[0].id;
  const validGrids = [3, 4, 6, 8, 12];
  return {
    id: overrides.id ?? makeId('prj'),
    title: typeof overrides.title === 'string' ? overrides.title : 'Untitled Project',
    composer: typeof overrides.composer === 'string' ? overrides.composer : '',
    bpm: Number.isInteger(overrides.bpm) && overrides.bpm >= 30 && overrides.bpm <= 300 ? overrides.bpm : 100,
    tempoAuto: overrides.tempoAuto !== undefined ? Boolean(overrides.tempoAuto) : true,
    beats: [2, 3, 4].includes(overrides.beats) ? overrides.beats : 4,
    meterAuto: overrides.meterAuto !== undefined ? Boolean(overrides.meterAuto) : true,
    keyId: typeof overrides.keyId === 'string' ? overrides.keyId : '',
    keyAuto: overrides.keyAuto !== undefined ? Boolean(overrides.keyAuto) : true,
    grid: validGrids.includes(overrides.grid) ? overrides.grid : 6,
    paperSize: overrides.paperSize === 'a4' ? 'a4' : 'letter',
    updatedAt: overrides.updatedAt ?? Date.now(),
    tracks,
    activeTrackId
  };
}

export function cloneEvent(event) {
  return {
    id: event.id ?? makeId('ev'),
    midi: Math.max(0, Math.min(127, Math.round(event.midi))),
    start: Math.max(0, Math.round(event.start)),
    length: Math.max(1, Math.round(event.length)),
    string: event.string ?? null,
    accidental: ['sharp', 'flat', 'natural'].includes(event.accidental) ? event.accidental : '',
    dynamic: dynamicChoices.some(choice => choice.id === event.dynamic) ? event.dynamic : '',
    articulation: articulationChoices.some(choice => choice.id === event.articulation) ? event.articulation : ''
  };
}

export function normalizeEvents(events) {
  const sorted = events
    .filter(ev => Number.isInteger(ev.midi) && Number.isInteger(ev.start) && ev.start >= 0 && Number.isInteger(ev.length) && ev.length >= 1)
    .map(cloneEvent)
    .sort((a, b) => a.start - b.start || String(a.id).localeCompare(String(b.id)));
  const clean = [];
  const byPitch = new Map();
  for (const ev of sorted) {
    const key = `${ev.midi}:${ev.string ?? ''}`;
    const previousIndex = byPitch.get(key);
    const prev = clean[previousIndex];
    if (prev && prev.start + prev.length > ev.start) {
      if (prev.start === ev.start) {
        clean[previousIndex] = ev;
        continue;
      }
      prev.length = Math.max(1, ev.start - prev.start);
    }
    byPitch.set(key, clean.length);
    clean.push(ev);
  }
  return clean;
}

export function eventsFromDetected(notes, { bpm = 100, grid = 6, origin = notes[0]?.start ?? 0, divisions = studioDivisions, polyphonic = false } = {}) {
  const quantum = 60 / bpm / (divisions / grid);
  const tick = time => Math.max(0, Math.round((time - origin) / quantum) * grid);
  const events = [];
  let next = 0;
  for (const note of notes) {
    if (!Number.isInteger(note.midi) || !Number.isFinite(note.start) || !Number.isFinite(note.end) || note.end <= note.start) continue;
    const start = polyphonic ? tick(note.start) : Math.max(next, tick(note.start));
    const end = Math.max(start + grid, tick(note.end));
    events.push({
      id: makeId('ev'),
      midi: Math.max(0, Math.min(127, note.midi)),
      start,
      length: end - start,
      string: note.string ?? null,
      accidental: note.accidental ?? '',
      dynamic: '',
      articulation: ''
    });
    next = end;
  }
  return normalizeEvents(events);
}

export function insertEvent(events, { midi, start, length = 12, string = null, accidental = '', dynamic = '', articulation = '' }, { overlap = false } = {}) {
  const created = cloneEvent({ id: makeId('ev'), midi, start, length, string, accidental, dynamic, articulation });
  if (overlap) return { events: normalizeEvents([...events, created]), created };
  const end = created.start + created.length;
  const adjusted = [];
  for (const raw of events) {
    const ev = cloneEvent(raw);
    const evEnd = ev.start + ev.length;
    if (evEnd <= created.start || ev.start >= end) {
      adjusted.push(ev);
    } else if (ev.start < created.start) {
      ev.length = created.start - ev.start;
      if (ev.length >= 1) adjusted.push(ev);
    } else if (evEnd > end) {
      ev.start = end;
      ev.length = evEnd - end;
      if (ev.length >= 1) adjusted.push(ev);
    }
  }
  adjusted.push(created);
  return { events: normalizeEvents(adjusted), created };
}

export function insertTriplet(events, { midi, start, unitLength = 4, string = null, accidental = '', dynamic = '', articulation = '' }) {
  let current = events;
  let firstCreated = null;
  for (let i = 0; i < 3; i++) {
    const res = insertEvent(current, {
      midi,
      start: start + i * unitLength,
      length: unitLength,
      string,
      accidental: i === 0 ? accidental : accidental,
      dynamic: i === 0 ? dynamic : '',
      articulation
    });
    current = res.events;
    if (i === 0) firstCreated = res.created;
  }
  return { events: current, created: firstCreated };
}

export function updateEvent(events, id, patch) {
  const next = events.map(ev => {
    if (ev.id !== id) return cloneEvent(ev);
    return cloneEvent({ ...ev, ...patch, id: ev.id });
  });
  return normalizeEvents(next);
}

export function deleteEvent(events, id) {
  return events.filter(ev => ev.id !== id).map(cloneEvent);
}

export function shiftEvent(events, id, deltaTicks) {
  const target = events.find(ev => ev.id === id);
  if (!target) return events.map(cloneEvent);
  return updateEvent(events, id, { start: Math.max(0, target.start + deltaTicks) });
}

export function duplicateEvent(events, id) {
  const target = events.find(ev => ev.id === id);
  if (!target) return { events: events.map(cloneEvent), created: null };
  return insertEvent(events, {
    midi: target.midi,
    start: target.start + target.length,
    length: target.length,
    string: target.string,
    accidental: target.accidental,
    dynamic: target.dynamic,
    articulation: target.articulation
  }, { overlap: true });
}

export function scaleEventsRhythm(events, factor) {
  if (!Number.isFinite(factor) || factor <= 0) return events.map(cloneEvent);
  const scaled = [];
  const ordered = events.map(cloneEvent).sort((a, b) => a.start - b.start);
  for (const ev of ordered) {
    const start = Math.round(ev.start * factor);
    const length = Math.max(2, Math.round(ev.length * factor));
    scaled.push({ ...ev, start, length });
  }
  return normalizeEvents(scaled);
}

export function quantizeEvents(events, grid) {
  if (![2, 3, 4, 6, 8, 12].includes(grid)) return events.map(cloneEvent);
  const quantized = [];
  const ordered = events.map(cloneEvent).sort((a, b) => a.start - b.start);
  for (const ev of ordered) {
    const start = Math.round(ev.start / grid) * grid;
    const length = Math.max(grid, Math.round(ev.length / grid) * grid);
    quantized.push({ ...ev, start, length });
  }
  return normalizeEvents(quantized);
}

export function transposeEvents(events, semitones) {
  if (!Number.isInteger(semitones) || !semitones) return events.map(cloneEvent);
  return events.map(ev => cloneEvent({ ...ev, midi: Math.max(0, Math.min(127, ev.midi + semitones)) }));
}

export function serializeWorkspace(state) {
  return JSON.stringify({
    version: 3,
    divisions: studioDivisions,
    activeProjectId: state.activeProjectId,
    projects: state.projects.map(project => ({
      ...project,
      tracks: project.tracks.map(track => ({
        id: track.id,
        name: track.name,
        format: track.format,
        clef: track.clef,
        instrument: track.instrument,
        transpose: track.transpose,
        muted: track.muted,
        solo: track.solo,
        volume: track.volume,
        minMeasures: track.minMeasures,
        events: track.events,
        detectedNotes: track.detectedNotes,
        origin: track.origin,
        rhythm: track.rhythm,
        analysisMode: track.analysisMode
      }))
    }))
  }, null, 2);
}

export function deserializeWorkspace(raw) {
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!parsed || !Array.isArray(parsed.projects) || !parsed.projects.length) {
    throw new Error('Invalid project file.');
  }
  const needsScale = (parsed.version ?? 2) < 3;
  const projects = parsed.projects.map(p => {
    if (!needsScale) return createProject(p);
    const scaledGrid = [1, 2, 4].includes(p.grid) ? p.grid * 3 : 6;
    const scaledTracks = (p.tracks ?? []).map(t => ({
      ...t,
      events: (t.events ?? []).map(ev => ({ ...ev, start: Math.round(ev.start * 3), length: Math.round(ev.length * 3) }))
    }));
    return createProject({ ...p, grid: scaledGrid, tracks: scaledTracks });
  });
  const activeProjectId = projects.some(p => p.id === parsed.activeProjectId) ? parsed.activeProjectId : projects[0].id;
  return { projects, activeProjectId };
}
