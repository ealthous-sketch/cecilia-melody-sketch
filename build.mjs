import { readFile, writeFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const [page, pitch, arrangement, engine, chords, composer, engraving, browser] = await Promise.all([
  read('./page.html'), read('./pitch.mjs'), read('./arrangement.mjs'), read('./engine.mjs'), read('./chords.mjs'), read('./composer.mjs'), read('./engraving.mjs'), read('./browser.mjs')
]);
const script = [pitch, arrangement, engine, chords, composer, engraving, browser]
  .map(part => part.replace(/^import[\s\S]*?from ['"][^'"]+['"];\r?\n/gm, '').replace(/^export /gm, ''))
  .join('\n');
const marker = '/* CECILIA_BUNDLE */';
if (!page.includes(marker)) throw new Error('Missing script marker in page.html.');
await writeFile(process.argv[2] ?? new URL('./index.html', import.meta.url), page.replace(marker, () => script));
