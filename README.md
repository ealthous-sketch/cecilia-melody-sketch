# St. Cecilia Melody Sketch

Turn a melody of up to five minutes into an editable score. Record or choose an audio file up to 256 MB. The app processes the audio in your browser and exports MusicXML for a notation editor. It follows one pitch at a time and works best with one clear instrument or voice.

## Try it

Download the repository and open `index.html`, then select **Try example** or **Choose audio**. Microphone recording needs a browser that supports `MediaRecorder` on HTTPS or localhost. Use automatic estimates or set your tempo, time signature (2/4, 3/4, or 4/4), and major or minor key before recording. A manual key describes the written pitches after any transposition. A sparse melody may leave the estimates uncertain. In that case the app uses 100 BPM, 4/4, or no key signature, as applicable.

Choose a treble or bass staff, standard six-string guitar TAB, or standard four-string bass TAB. Drag a staff note vertically to move it by staff steps. In TAB, drag across to change the fret and vertically to choose a string. Focus a note and use the arrow keys to change pitch by semitones or hold Shift for octaves. **Correct detected notes** offers an alternate pitch picker and lets you omit a note. A × in TAB marks a note outside the instrument’s 24-fret range. Correct those notes or choose standard staff before exporting. The viewer wraps measures into rows and pages through long scores. Playback and MusicXML use the entire edited score.

The result opens in **Print layout**. Enter the piece title and composer, choose US Letter or A4, then select **Print / Save PDF** to print the complete score. The printout contains only the music, title, composer, and page numbers. Choose **Edit notes** to make corrections, then return to the engraved layout. The print view loads the pinned [Verovio engraving engine](https://www.verovio.org/) on demand and requires an internet connection on its first load. Audio and score processing stay in the browser. The editor, playback, and MusicXML export work without the engraving engine.

## Edit and check

Use Node.js to run `node check.mjs` and `node build.mjs`. The build regenerates `index.html` from `page.html` and the JavaScript modules, with no package installation. Edit the source files and commit the regenerated `index.html` alongside them. `node build.mjs path/to/output.html` writes a copy to another location.

## Integrate into St. Cecilia

Start with a linked page served over HTTPS. The standalone build can be deployed as a static page. For a shared implementation inside the tuner, point `engine.mjs` at the site's shared `pitch.mjs`. The copy here comes from the web tuner's pitch detector. Keep transcription and its exports usable without background uploads. If the tuner and transcription share one screen later, release the tuner microphone before starting a recording and release recording tracks on exit.

Before adding it to the main site, test recorded clips from iPhone Safari and desktop browsers, including bass, voice, repeated notes, microphone denial, and playback. Open the MusicXML output in a notation editor and verify the key, meter, ties, and fret/string numbers. The estimates work best with a steady beat and clear accents. Chords, multiple voices, and mixed meter are outside the current prototype.
