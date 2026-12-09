const engraverSource = 'https://www.verovio.org/javascript/6.4.1/verovio-toolkit-wasm.js';
const engraverIntegrity = 'sha384-hzhma/xoJaEwUDLEd6OT7wWvVK1Tuj9yic8bwZJZIfY8U0G/RSkmFCGBZYm9AOWI';
const paperSizes = { letter: [2159, 2794, 'Letter'], a4: [2100, 2970, 'A4'] };
let engraverPromise;

function loadEngraver() {
  if (engraverPromise) return engraverPromise;
  engraverPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const timeout = setTimeout(() => fail('The engraving engine did not finish loading. Try again on a connection.'), 25000);
    function fail(message) {
      clearTimeout(timeout);
      script.remove();
      reject(new Error(message));
    }
    script.crossOrigin = 'anonymous';
    script.integrity = engraverIntegrity;
    script.addEventListener('error', () => fail('Could not load the engraving engine. Try again on a connection.'), { once: true });
    script.addEventListener('load', () => {
      const library = window.verovio;
      if (!library?.module) { fail('The engraving engine could not start.'); return; }
      function ready() {
        try {
          const toolkit = new library.toolkit();
          clearTimeout(timeout);
          resolve(toolkit);
        } catch { fail('The engraving engine could not start.'); }
      }
      if (library.module.calledRun) ready();
      else library.module.onRuntimeInitialized = ready;
    }, { once: true });
    script.src = engraverSource;
    document.head.append(script);
  }).catch(error => { engraverPromise = null; throw error; });
  return engraverPromise;
}

function engravingOptions(size) {
  const [width, height] = paperSizes[size];
  return { inputFrom: 'xml', pageWidth: width, pageHeight: height, pageMarginTop: 295,
    pageMarginBottom: 164, pageMarginLeft: 155, pageMarginRight: 155, breaks: 'auto',
    header: 'none', footer: 'none', svgViewBox: true, svgFormatRaw: true };
}

function sheetPage(toolkit, page, total, details, size) {
  const pageElement = document.createElement('div');
  pageElement.className = `sheet-page${page === 1 ? ' sheet-first' : ''}`;
  pageElement.dataset.paper = size;
  pageElement.setAttribute('aria-label', `Score page ${page} of ${total}`);
  const heading = document.createElement('div');
  heading.className = 'sheet-heading';
  const title = document.createElement('div');
  title.className = 'sheet-title';
  title.textContent = details.title;
  if (details.title.length > 45) title.classList.add('sheet-title-long');
  heading.append(title);
  if (page === 1 && details.composer) {
    const composer = document.createElement('div');
    composer.className = 'sheet-composer';
    composer.textContent = details.composer;
    heading.append(composer);
  }
  const art = new DOMParser().parseFromString(toolkit.renderToSVG(page), 'image/svg+xml').documentElement;
  if (art.localName !== 'svg') throw new Error(`The notation for page ${page} could not be drawn.`);
  art.setAttribute('aria-hidden', 'true');
  pageElement.append(heading, document.importNode(art, true));
  if (total > 1) {
    const number = document.createElement('div');
    number.className = 'sheet-number';
    number.textContent = String(page);
    pageElement.append(number);
  }
  return pageElement;
}
