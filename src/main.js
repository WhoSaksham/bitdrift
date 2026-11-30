import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource-variable/bricolage-grotesque';
import './style.css';

import { GlyphField } from './field.js';
import { ImageReadError, fileToCanvas, heroSource, parseImageUrl, urlToCanvas } from './image.js';
import { captureFromCamera } from './camera.js';

const $ = (sel) => document.querySelector(sel);

const landing = $('#landing');
const viewer = $('#viewer');
const fileInput = $('#file-input');
const landingError = $('#landing-error');
const controls = $('#controls');
const toastEl = $('#toast');

let viewerField = null;
let photoName = 'photo';

// ------------------------------------------------------------ cursor ring

function attachRing(field) {
  const ring = field.host.querySelector('.ring');
  field.onPointer((p, R) => {
    ring.classList.toggle('is-on', p.inside);
    ring.style.width = ring.style.height = `${R * 2}px`;
    ring.style.transform = `translate(${p.x - R}px, ${p.y - R}px)`;
  });
}

// ------------------------------------------------------------ messages

let toastTimer;
function toast(text) {
  toastEl.textContent = text;
  toastEl.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 2600);
}

function showError(text) {
  if (viewer.hidden) {
    landingError.textContent = text;
    landingError.hidden = false;
  } else {
    toast(text);
  }
}

// ------------------------------------------------------------ views

function readControls() {
  const data = new FormData(controls);
  return {
    charset: data.get('charset'),
    palette: data.get('palette'),
    effect: data.get('effect'),
    cols: Number($('#detail').value),
    invert: $('#invert').checked,
    words: $('#words').value,
  };
}

function openViewer(canvas) {
  landingError.hidden = true;
  const wasHidden = viewer.hidden;
  landing.hidden = true;
  viewer.hidden = false;
  document.body.classList.add('is-viewing');
  if (wasHidden) history.pushState({ view: 'viewer' }, '', '#drift');

  if (!viewerField) {
    const stage = $('#stage');
    const detail = $('#detail');
    detail.value = String(Math.max(60, Math.min(200, Math.round(stage.clientWidth / 7 / 2) * 2)));
    viewerField = new GlyphField($('#viewer-canvas'), readControls());
    attachRing(viewerField);
  }
  viewerField.setSource(canvas);
}

function showLanding() {
  viewer.hidden = true;
  landing.hidden = false;
  document.body.classList.remove('is-viewing');
}

window.addEventListener('popstate', () => {
  if (history.state?.view !== 'viewer') showLanding();
});
if (location.hash === '#drift') history.replaceState(null, '', location.pathname);

$('#back-btn').addEventListener('click', () => {
  if (history.state?.view === 'viewer') history.back();
  else showLanding();
});

// ------------------------------------------------------------ getting a photo

// Only the most recent request wins, so a slow link can't replace a newer pick.
let loadToken = 0;

const safeName = (name) => (name || '').replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '-').slice(0, 60) || 'photo';

async function usePhoto(file) {
  if (!file) return;
  const token = ++loadToken;
  try {
    const canvas = await fileToCanvas(file);
    if (token !== loadToken) return;
    photoName = safeName(file.name);
    openViewer(canvas);
  } catch {
    if (token === loadToken) showError('That file couldn’t be read as an image. Try a JPG, PNG, WebP or GIF.');
  }
}

const urlForm = $('#url-form');
const urlInput = $('#url-input');
const urlBtn = $('#url-btn');

function nameFromUrl(url) {
  if (url.startsWith('data:')) return 'pasted';
  try {
    return safeName(decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || ''));
  } catch {
    return 'photo';
  }
}

async function useUrl(raw) {
  const token = ++loadToken;
  landingError.hidden = true;
  urlBtn.disabled = true;
  urlBtn.textContent = 'Loading…';
  if (!viewer.hidden) toast('Loading image…');
  try {
    const canvas = await urlToCanvas(raw);
    if (token !== loadToken) return;
    photoName = nameFromUrl(parseImageUrl(raw));
    urlInput.value = '';
    openViewer(canvas);
  } catch (err) {
    if (token === loadToken) {
      showError(err instanceof ImageReadError ? err.message : 'The image couldn’t be loaded.');
    }
  } finally {
    urlBtn.disabled = false;
    urlBtn.textContent = 'Draw it';
  }
}

urlForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!urlInput.value.trim()) {
    showError('Paste an image link first.');
    urlInput.focus();
    return;
  }
  useUrl(urlInput.value);
});

// An image dragged from another tab arrives as HTML and/or a link, not a file.
function imageUrlFromTransfer(dt) {
  const html = dt.getData('text/html');
  if (html) {
    const src = new DOMParser().parseFromString(html, 'text/html').querySelector('img[src]')?.getAttribute('src');
    if (src && parseImageUrl(src)) return src;
  }
  const uri = dt.getData('text/uri-list').split(/\r?\n/).find((line) => line && !line.startsWith('#'));
  if (uri && parseImageUrl(uri)) return uri;
  const text = dt.getData('text/plain');
  return parseImageUrl(text) ? text : null;
}

$('#choose-btn').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  usePhoto(fileInput.files[0]);
  fileInput.value = '';
});

$('#camera-btn').addEventListener('click', async () => {
  const canvas = await captureFromCamera($('#camera-dialog'));
  if (canvas) {
    photoName = 'camera';
    openViewer(canvas);
  }
});

let dragDepth = 0;
const hasFiles = (e) => {
  const types = [...(e.dataTransfer?.types || [])];
  return types.includes('Files') || types.includes('text/uri-list');
};
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  document.body.classList.add('is-dragging');
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove('is-dragging');
});
window.addEventListener('dragover', (e) => {
  if (hasFiles(e)) e.preventDefault();
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('is-dragging');
  const dt = e.dataTransfer;
  if (!dt) return;
  const file = [...dt.files].find((f) => f.type.startsWith('image/')) || dt.files[0];
  if (file) {
    usePhoto(file);
    return;
  }
  const url = imageUrlFromTransfer(dt);
  if (url) useUrl(url);
  else showError('Only images and image links can be dropped here.');
});

window.addEventListener('paste', (e) => {
  if (e.target.closest?.('input[type="text"]')) return;
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
  if (item) {
    usePhoto(item.getAsFile());
    return;
  }
  const text = e.clipboardData?.getData('text/plain');
  if (parseImageUrl(text)) useUrl(text);
});

// ------------------------------------------------------------ viewer controls

controls.addEventListener('submit', (e) => e.preventDefault());
controls.addEventListener('input', () => {
  const opts = readControls();
  $('#words-field').hidden = opts.charset !== 'letters';
  viewerField?.setOptions(opts);
});

$('#save-btn').addEventListener('click', async () => {
  if (!viewerField?.n) return;
  try {
    const blob = await viewerField.toBlob();
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: `bitdrift-${photoName}.png` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Saved PNG');
  } catch {
    toast('The PNG couldn’t be created. Lower the detail and try again.');
  }
});

$('#copy-btn').addEventListener('click', async () => {
  if (!viewerField?.n) return;
  const text = viewerField.toText();
  try {
    await navigator.clipboard.writeText(text);
    toast(`Copied ${viewerField.rows} lines of text`);
  } catch {
    toast('Clipboard access is blocked in this browser.');
  }
});

// ------------------------------------------------------------ start

async function start() {
  try {
    await Promise.all([
      document.fonts.load('400 20px "IBM Plex Mono"', '01'),
      document.fonts.load('800 80px "Bricolage Grotesque Variable"', 'bitdrift'),
    ]);
  } catch {
    // Fall back to system fonts; the field measures whatever it gets.
  }
  const heroCanvas = $('#hero-canvas');
  const cols = Math.round(heroCanvas.parentElement.clientWidth / (innerWidth < 640 ? 6.5 : 8.5));
  const hero = new GlyphField(heroCanvas, { cols, levels: false, ghost: true });
  hero.setSource(heroSource);
  attachRing(hero);

  // Keep the hero grid density steady as the window changes width.
  new ResizeObserver(() => {
    const w = heroCanvas.parentElement.clientWidth;
    if (w) hero.opts.cols = Math.round(w / (innerWidth < 640 ? 6.5 : 8.5));
  }).observe(heroCanvas.parentElement);
}

start();
