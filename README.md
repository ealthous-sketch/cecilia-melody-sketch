# St. Cecilia Composer

Turn a performance of up to five minutes into an editable score, or compose from scratch. Choose **Write notes** for quick note entry, or **Record or import** to transcribe. Audio stays in your browser. Projects auto-save locally and export as JSON, MusicXML, or printable sheet music.

## Features

- **Quick note entry:** Choose an octave and duration, then tap a note name or press A–G while focused in the score. The insertion point advances after each note or rest. Select an existing note and hold Shift while entering another pitch to make a chord. Click notes on the engraved score to edit them.
- **Chord transcription:** Select **Chords** under **Listen for**. The experimental detector estimates up to four simultaneous pitches from a single clear instrument and writes them as stacked notes. Use **Single notes** for monophonic playing, especially low bass. Review the result when instruments have strong overtones, when notes land an octave apart, or when multiple instruments are playing.

- **Multi-track projects:** Organize multiple tracks under one shared project heading (title, composer, tempo, time signature, and key signature). Each track has its own notation mode (treble/bass staff, 6-string guitar TAB, or 4-string bass TAB), playback instrument timbre (piano, acoustic guitar, electric bass, strings, flute, or synth), transposition, mute/solo, and volume.
- **Full note & score editing:** Switch between **Select / Drag**, **Add note**, and **Erase** modes. Click anywhere on the staff or TAB to place notes, drag vertically to adjust pitch (or string/fret in TAB), shift notes earlier or later by beat/grid, change note durations (16th through whole, including dotted values), add dynamics (`pp`–`ff`) and articulations (staccato, accent, tenuto), add blank measures, and use **Undo / Redo** (`Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`).
- **Retroactive speed & rhythm changes:** Adjust Tempo (BPM) at any time after transcription, change playback speed (`50%`–`150%`), scale an entire track's rhythm with one-click **Half-time (×2)** or **Double-time (÷2)**, snap notes to the active grid, or **Re-quantize** from the original recording at a new BPM.
- **Score playback & A/B comparison:** Hear all unmuted/soloed tracks together with optional metronome click and play-from-selected-note. When a track has a recording or imported audio file, use **Play original** or **Compare (Orig + Score)** (original panned left, synthesized score panned right) to spot pitch or timing differences immediately.
- **Engraved print & MusicXML export:** Open **Print layout** to engrave either the active track or the full multi-track project via the pinned [Verovio engraving engine](https://www.verovio.org/) on US Letter or A4, or download `.musicxml` for MuseScore, Dorico, Finale, or Sibelius.

## Edit and check

Use Node.js to run `node check.mjs` and `node build.mjs`. The build regenerates `index.html` from `page.html` and the JavaScript modules with no package installation. Edit the source files and commit the regenerated `index.html` alongside them.

## Add Composer to St. Cecilia Tuner

Copy the built `index.html` to `dist/composer.html` in the tuner source and add a normal link to `/composer.html` alongside the tuner tools. The existing Worker build embeds top-level `dist` assets, so `node scripts/build-worker.mjs` picks up Composer without a routing or database change. Normal page navigation lets the tuner release the microphone before Composer requests it. Composer has its own local project storage and releases capture and playback on exit. JSON export and import move projects between the standalone build and the hosted origin.

Serve the route over HTTPS so recordings can request microphone permission. For a release check, open the tuner and start its mic, follow the Composer link, record or import a chord, edit a note, print or save MusicXML, then return to the tuner and start its mic again. Printing downloads the pinned Verovio renderer on demand. The static page needs no server, analytics, or ad changes.
