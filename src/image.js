// Turning files, video frames and the hero wordmark into canvases the field can sample.

const MAX_SIDE = 1600;
const URL_TIMEOUT_MS = 20000;

export class ImageReadError extends Error {}

export async function fileToCanvas(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    bitmap = await decodeWithImg(file);
  }
  const canvas = toCanvas(bitmap, bitmap.width, bitmap.height);
  bitmap.close?.();
  return canvas;
}

// Accepts what people actually paste: full links, links without "https://",
// and data: image URLs. Returns a fetchable URL string, or null.
export function parseImageUrl(raw) {
  const text = (raw || '').trim();
  if (!text || /\s/.test(text)) return null;
  if (/^data:image\//i.test(text)) return text;
  try {
    const url = new URL(/^[a-z][\w+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null;
    return url.href;
  } catch {
    return null;
  }
}

// Fetches an image straight from the site that hosts it. There's no server in
// between, so this only works when the site allows cross-origin reads (CORS).
export async function urlToCanvas(raw) {
  const url = parseImageUrl(raw);
  if (!url) {
    throw new ImageReadError('That doesn’t look like an image link. Links look like https://example.com/photo.jpg');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), URL_TIMEOUT_MS);
  try {
    let res;
    try {
      res = await fetch(url, {
        mode: 'cors',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new ImageReadError('The image took too long to load. Try again, or save it and choose it as a photo.');
      }
      throw new ImageReadError(
        'That site doesn’t let other pages read its images, or the link can’t be reached. Save the image to your device, then choose it as a photo.',
      );
    }
    if (!res.ok) {
      throw new ImageReadError(`The link returned an error (${res.status}). Check the address and try again.`);
    }
    if ((res.headers.get('content-type') || '').includes('text/html')) {
      throw new ImageReadError('That link opens a web page, not an image. Right-click the image and copy its image address instead.');
    }
    const blob = await res.blob();
    try {
      return await fileToCanvas(blob);
    } catch {
      throw new ImageReadError('That link didn’t contain an image this browser can read. Try a JPG, PNG, WebP or GIF.');
    }
  } catch (err) {
    if (err instanceof ImageReadError) throw err;
    throw new ImageReadError('The image couldn’t be loaded. Try again, or save it and choose it as a photo.');
  } finally {
    clearTimeout(timer);
  }
}

function decodeWithImg(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new ImageReadError('unreadable'));
    };
    img.src = url;
  });
}

export function toCanvas(source, width, height, mirror = false) {
  if (!width || !height) throw new ImageReadError('empty');
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const c = document.createElement('canvas');
  c.width = Math.round(width * scale);
  c.height = Math.round(height * scale);
  const g = c.getContext('2d');
  if (mirror) {
    g.translate(c.width, 0);
    g.scale(-1, 1);
  }
  g.drawImage(source, 0, 0, c.width, c.height);
  return c;
}

// The landing page's demo picture: the wordmark set large, over a faint haze of
// scattered cells so the field reads as data rather than just a word.
export function heroSource(w, h, cell) {
  const c = document.createElement('canvas');
  c.width = Math.round(w);
  c.height = Math.round(h);
  const g = c.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, w, h);

  const haze = g.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.6);
  haze.addColorStop(0, 'rgba(255,255,255,0.16)');
  haze.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = haze;
  g.fillRect(0, 0, w, h);

  // Sparse noise, one dot per grid cell at most, so it survives downsampling.
  const step = Math.max(2, cell);
  const rowStep = step / 0.6;
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let y = 0; y < h; y += rowStep) {
    for (let x = 0; x < w; x += step) {
      if (rand() < 0.08) {
        g.fillStyle = `rgba(255,255,255,${0.12 + rand() * 0.3})`;
        g.fillRect(x, y, step, rowStep);
      }
    }
  }

  // Wide areas get one line; narrow (phone) areas stack the word so it stays legible.
  const lines = w / h > 1.15 ? ['bitdrift'] : ['bit', 'drift'];
  const family = '"Bricolage Grotesque Variable", system-ui, sans-serif';
  g.font = `800 100px ${family}`;
  const widest = Math.max(...lines.map((l) => g.measureText(l).width));
  const size = Math.min((w * 0.84 * 100) / widest, (h * 0.78) / (lines.length * 0.92));
  g.font = `800 ${size}px ${family}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#fff';
  const lead = size * 0.92;
  lines.forEach((line, k) => g.fillText(line, w / 2, h / 2 + (k - (lines.length - 1) / 2) * lead));
  return c;
}
