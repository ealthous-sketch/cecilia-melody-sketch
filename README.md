# St. Cecilia Melody Sketch

Turn a short melody into an editable score. Record up to 30 seconds or choose an audio file. The app processes the audio in your browser and exports MusicXML for a notation editor. It follows one pitch at a time and works best with one clear instrument or voice.

## Try it

Download the repository and open `index.html`, then select **Try example** or **Choose audio**. Microphone recording needs a browser that supports `MediaRecorder` on HTTPS or localhost. The tempo is set by the player. Set the time signature, shortest note, clef, and any transposition. Use **Correct detected notes** to change a pitch or skip a stray note. Score playback and MusicXML export reflect those edits.

## Edit and check

Use Node.js to run `node check.mjs` and `node build.mjs`. The build regenerates `index.html` from `page.html`, `pitch.mjs`, `engine.mjs`, and `browser.mjs`, with no package installation. Edit the source files and commit the regenerated `index.html` alongside them. `node build.mjs path/to/output.html` writes a copy to another location.

## Integrate into St. Cecilia

Start with a linked page served over HTTPS. The standalone build can be deployed as a static page. For a shared implementation inside the tuner, point `engine.mjs` at the site's shared `pitch.mjs`. The copy here comes from the web tuner's pitch detector. Keep transcription and its exports usable without background uploads. If the tuner and transcription share one screen later, release the tuner microphone before starting a recording and release recording tracks on exit.

Before adding it to the main site, test recorded clips from iPhone Safari and desktop browsers, including bass, voice, repeated notes, microphone denial, and playback. Open the MusicXML output in a notation editor and verify the meter and ties. Chords, automatic tempo detection, and multiple voices are outside the current prototype.
