# St. Cecilia Melody Sketch Studio

Turn a melody of up to five minutes into an editable score, or compose from scratch across multi-track projects. Record or choose an audio file up to 256 MB. Audio and score processing stay in your browser, projects auto-save locally (with JSON export/import), and scores export as single-part or multi-part MusicXML.

## Features

- **Multi-track projects:** Organize multiple tracks under one shared project heading (title, composer, tempo, time signature, and key signature). Each track has its own notation mode (treble/bass staff, 6-string guitar TAB, or 4-string bass TAB), playback instrument timbre (piano, acoustic guitar, electric bass, strings, flute, or synth), transposition, mute/solo, and volume.
- **Full note & score editing:** Switch between **Select / Drag**, **Add note**, and **Erase** modes. Click anywhere on the staff or TAB to place notes, drag vertically to adjust pitch (or string/fret in TAB), shift notes earlier or later by beat/grid, change note durations (16th through whole, including dotted values), add dynamics (`pp`–`ff`) and articulations (staccato, accent, tenuto), add blank measures, and use **Undo / Redo** (`Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`).
- **Retroactive speed & rhythm changes:** Adjust Tempo (BPM) at any time after transcription, change playback speed (`50%`–`150%`), scale an entire track's rhythm with one-click **Half-time (×2)** or **Double-time (÷2)**, snap notes to the active grid, or **Re-quantize** from the original recording at a new BPM.
- **Score playback & A/B comparison:** Hear all unmuted/soloed tracks together with optional metronome click and play-from-selected-note. When a track has a recording or imported audio file, use **Play original** or **Compare (Orig + Score)** (original panned left, synthesized score panned right) to spot pitch or timing differences immediately.
- **Engraved print & MusicXML export:** Open **Print layout** to engrave either the active track or the full multi-track project via the pinned [Verovio engraving engine](https://www.verovio.org/) on US Letter or A4, or download `.musicxml` for MuseScore, Dorico, Finale, or Sibelius.

## Edit and check

Use Node.js to run `node check.mjs` and `node build.mjs`. The build regenerates `index.html` from `page.html` and the JavaScript modules (`pitch.mjs`, `arrangement.mjs`, `engine.mjs`, `composer.mjs`, `engraving.mjs`, `browser.mjs`), with no package installation. Edit the source files and commit the regenerated `index.html` alongside them.
