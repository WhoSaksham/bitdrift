// GlyphField: samples an image into a character grid, draws it on a canvas,
// and lets the pointer push the characters around. Each character is a
// particle on a spring tied to its home cell, so they scatter, then flow back.
//
// Rendering stays cheap by caching the resting picture in an offscreen canvas.
// Each frame only the displaced characters are redrawn: their home cells are
// painted over with the background, then the glyphs are drawn where they are now.

const FONT_FAMILY = '"IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace';

const RAMPS = {
  ascii: " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$",
  blocks: ' ░▒▓█',
};

export const PALETTES = {
  cyanotype: { bg: '#0E2B4D', lo: [70, 118, 163], hi: [232, 243, 249], light: false },
  photo: { bg: '#061322', light: false },
  ink: { bg: '#EDF1F3', lo: [128, 146, 170], hi: [16, 36, 68], light: true },
};

// Spring physics, tuned per 60fps frame.
const SPRING = 0.038;
const DAMPING = 0.87;
const EMPTY_BELOW = 0.07;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const hash = (i) => Math.imul(i ^ 0x9e3779b9, 0x85ebca6b) >>> 13;

export class GlyphField {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.host = canvas.parentElement;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.rest = document.createElement('canvas');
    this.restCtx = this.rest.getContext('2d', { alpha: false });

    this.opts = {
      charset: 'binary', // binary | ascii | blocks | letters
      cols: 140,
      palette: 'cyanotype', // cyanotype | photo | ink
      effect: 'scatter', // scatter | swirl | pull
      invert: false,
      words: 'bitdrift',
      levels: true, // stretch the photo's contrast before mapping
      ghost: false, // drift an invisible cursor when nobody is pointing
      ...options,
    };

    this.source = null;
    this.n = 0;
    this.active = [];
    this.pointer = { x: 0, y: 0, vx: 0, vy: 0, inside: false };
    this.lastUser = -Infinity;
    this.ghosting = false;
    this.ghostT = Math.random() * 10000;
    this.visible = true;
    this.pendingRebuild = false;
    this.dirty = false;
    this.reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.listeners = new Set();

    this._loop = this._loop.bind(this);
    this.ro = new ResizeObserver(() => this.requestRebuild());
    this.ro.observe(this.host);
    this.io = new IntersectionObserver(([entry]) => {
      this.visible = entry.isIntersecting;
    });
    this.io.observe(this.canvas);
    this._bindPointer();
    this.last = performance.now();
    requestAnimationFrame(this._loop);
  }

  setSource(source) {
    this.source = source;
    this.requestRebuild();
  }

  setOptions(options) {
    Object.assign(this.opts, options);
    this.requestRebuild();
  }

  requestRebuild() {
    this.pendingRebuild = true;
  }

  onPointer(fn) {
    this.listeners.add(fn);
  }

  get background() {
    return PALETTES[this.opts.palette].bg;
  }

  // ---------------------------------------------------------------- layout

  rebuild() {
    this.pendingRebuild = false;
    const W = this.host.clientWidth;
    const H = this.host.clientHeight;
    if (!W || !H || !this.source) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.dpr = dpr;
    for (const c of [this.canvas, this.rest]) {
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
    }
    this.canvas.style.width = `${W}px`;
    this.canvas.style.height = `${H}px`;
    this.W = W;
    this.H = H;

    this.ctx.font = `400 100px ${FONT_FAMILY}`;
    const aspect = this.ctx.measureText('0').width / 100 || 0.6;

    const cols = Math.max(8, Math.round(this.opts.cols));
    const src = typeof this.source === 'function' ? this.source(W, H, W / cols) : this.source;
    const ia = src.width / src.height;
    const fitW = Math.min(W, H * ia);
    const fitH = fitW / ia;
    const cw = fitW / cols;
    const ch = cw / aspect;
    const rows = Math.max(4, Math.floor(fitH / ch));

    this.cols = cols;
    this.rows = rows;
    this.cw = cw;
    this.ch = ch;
    this.gridW = cols * cw;
    this.gridH = rows * ch;
    this.ox = (W - this.gridW) / 2;
    this.oy = (H - this.gridH) / 2;
    this.font = `400 ${ch.toFixed(2)}px ${FONT_FAMILY}`;
    this.R = clamp(Math.min(this.gridW, this.gridH) * 0.13, 48, 150);

    const { lum, rgb } = sampleImage(src, cols, rows, this.opts.levels);
    this._buildCells(lum, rgb);
    this._paint(this.restCtx, dpr, 0, 0);
    this.dirty = true;
  }

  _buildCells(lum, rgb) {
    const { cols, rows, cw, ch, ox, oy, opts } = this;
    const n = cols * rows;
    this.n = n;
    this.hx = new Float32Array(n);
    this.hy = new Float32Array(n);
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.on = new Uint8Array(n);
    this.act = new Uint8Array(n);
    this.base = new Array(n);
    this.cur = new Array(n);
    this.style = new Array(n);
    this.active = [];

    const pal = PALETTES[opts.palette];
    const words = (opts.words || '').replace(/\s+/g, '') || 'bitdrift';
    const ramp = RAMPS[opts.charset];
    this.pool =
      opts.charset === 'binary' ? '01' : opts.charset === 'letters' ? words : ramp.slice(1);

    for (let r = 0, i = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++, i++) {
        const px = ox + (c + 0.5) * cw;
        const py = oy + (r + 0.5) * ch;
        this.hx[i] = this.x[i] = px;
        this.hy[i] = this.y[i] = py;

        let d = pal.light ? 1 - lum[i] : lum[i];
        if (opts.invert) d = 1 - d;

        let glyph = '';
        let alpha = 1;
        if (opts.charset === 'binary' || opts.charset === 'letters') {
          if (d >= EMPTY_BELOW) {
            glyph = opts.charset === 'binary' ? (hash(i) & 1 ? '1' : '0') : words[i % words.length];
            alpha = 0.18 + 0.82 * Math.pow(d, 1.2);
          }
        } else {
          const idx = Math.round(d * (ramp.length - 1));
          if (idx > 0) {
            glyph = ramp[idx];
            alpha = opts.charset === 'ascii' ? 0.4 + 0.6 * d : 0.55 + 0.45 * d;
          }
        }
        if (!glyph) continue;

        let cr, cg, cb;
        if (opts.palette === 'photo') {
          const k = i * 3;
          const m = Math.max(rgb[k], rgb[k + 1], rgb[k + 2], 1);
          const s = Math.min(3, (120 + 135 * d) / m);
          cr = Math.min(255, rgb[k] * s);
          cg = Math.min(255, rgb[k + 1] * s);
          cb = Math.min(255, rgb[k + 2] * s);
        } else {
          cr = pal.lo[0] + (pal.hi[0] - pal.lo[0]) * d;
          cg = pal.lo[1] + (pal.hi[1] - pal.lo[1]) * d;
          cb = pal.lo[2] + (pal.hi[2] - pal.lo[2]) * d;
        }
        this.on[i] = 1;
        this.base[i] = this.cur[i] = glyph;
        this.style[i] = `rgba(${cr | 0},${cg | 0},${cb | 0},${alpha.toFixed(3)})`;
      }
    }
  }

  // Paints the resting picture. Used for the cached layer and for PNG export.
  _paint(ctx, scale, tx, ty) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.background;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(scale, 0, 0, scale, tx, ty);
    ctx.font = this.font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const { n, on, style, base, hx, hy } = this;
    for (let i = 0; i < n; i++) {
      if (!on[i]) continue;
      ctx.fillStyle = style[i];
      ctx.fillText(base[i], hx[i], hy[i]);
    }
  }

  // ---------------------------------------------------------------- input

  _bindPointer() {
    const c = this.canvas;
    const local = (e) => {
      const r = c.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const emit = () => {
      for (const fn of this.listeners) fn(this.pointer, this.R);
    };
    c.addEventListener('pointermove', (e) => {
      const [x, y] = local(e);
      const p = this.pointer;
      if (p.inside && !this.ghosting) {
        p.vx = p.vx * 0.5 + (x - p.x) * 0.5;
        p.vy = p.vy * 0.5 + (y - p.y) * 0.5;
      } else {
        p.vx = p.vy = 0;
      }
      p.x = x;
      p.y = y;
      p.inside = true;
      this.lastUser = performance.now();
      emit();
    });
    c.addEventListener('pointerdown', (e) => {
      const [x, y] = local(e);
      Object.assign(this.pointer, { x, y, vx: 0, vy: 0, inside: true });
      this.lastUser = performance.now();
      this.burst(x, y);
      emit();
    });
    const leave = () => {
      this.pointer.inside = false;
      this.lastUser = performance.now();
      emit();
    };
    c.addEventListener('pointerleave', leave);
    c.addEventListener('pointercancel', leave);
    c.addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'mouse') leave();
    });
  }

  // A click sends a ring of characters outward.
  burst(px, py) {
    if (!this.n) return;
    const reach = this.R * 2.6;
    this._forEachNear(px, py, reach, (i, dx, dy, d) => {
      const f = Math.pow(1 - d / reach, 1.5) * this.R * 0.35;
      this.vx[i] += (dx / d) * f;
      this.vy[i] += (dy / d) * f;
      this._wake(i);
    });
  }

  _forEachNear(px, py, reach, fn) {
    const { cols, rows, ox, oy, cw, ch, on, x, y } = this;
    const slack = reach * 1.4;
    const c0 = Math.max(0, Math.floor((px - slack - ox) / cw));
    const c1 = Math.min(cols - 1, Math.floor((px + slack - ox) / cw));
    const r0 = Math.max(0, Math.floor((py - slack - oy) / ch));
    const r1 = Math.min(rows - 1, Math.floor((py + slack - oy) / ch));
    const reach2 = reach * reach;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0, i = r * cols + c0; c <= c1; c++, i++) {
        if (!on[i]) continue;
        const dx = x[i] - px;
        const dy = y[i] - py;
        const d2 = dx * dx + dy * dy;
        if (d2 > reach2) continue;
        fn(i, dx, dy, Math.sqrt(d2) + 1e-4);
      }
    }
  }

  _wake(i) {
    if (!this.act[i]) {
      this.act[i] = 1;
      this.active.push(i);
    }
  }

  // ---------------------------------------------------------------- simulation

  _ghost(dt) {
    const p = this.pointer;
    const wanted =
      this.opts.ghost &&
      !this.reduceMotion &&
      !p.inside &&
      performance.now() - this.lastUser > 2500;
    if (!wanted) {
      this.ghosting = false;
      return;
    }
    this.ghostT += dt;
    const t = this.ghostT;
    const nx = this.ox + this.gridW * (0.5 + 0.42 * Math.sin(t * 0.00042));
    const ny = this.oy + this.gridH * (0.5 + 0.32 * Math.sin(t * 0.00071 + 1.3));
    if (this.ghosting) {
      p.vx = nx - p.x;
      p.vy = ny - p.y;
    } else {
      p.vx = p.vy = 0;
    }
    p.x = nx;
    p.y = ny;
    this.ghosting = true;
  }

  _applyPointer(f) {
    const p = this.pointer;
    const R = this.R;
    const S = R * 0.125 * f;
    const pvx = clamp(p.vx, -40, 40) * f;
    const pvy = clamp(p.vy, -40, 40) * f;
    const effect = this.opts.effect;
    const { vx, vy } = this;

    this._forEachNear(p.x, p.y, R, (i, dx, dy, d) => {
      let fall = 1 - d / R;
      fall *= fall;
      const nx = dx / d;
      const ny = dy / d;
      if (effect === 'swirl') {
        vx[i] += (-ny * S * 1.1 + nx * S * 0.2 + pvx * 0.08) * fall;
        vy[i] += (nx * S * 1.1 + ny * S * 0.2 + pvy * 0.08) * fall;
      } else if (effect === 'pull') {
        vx[i] += (-nx * S * 0.55 + (Math.random() - 0.5) * S * 0.7 + pvx * 0.1) * fall;
        vy[i] += (-ny * S * 0.55 + (Math.random() - 0.5) * S * 0.7 + pvy * 0.1) * fall;
      } else {
        vx[i] += (nx * S + pvx * 0.12) * fall;
        vy[i] += (ny * S + pvy * 0.12) * fall;
      }
      this._wake(i);
    });
  }

  _integrate(f) {
    const { hx, hy, x, y, vx, vy, act, cur, base, pool } = this;
    const k = SPRING * f;
    const damp = Math.pow(DAMPING, f);
    const next = [];
    for (const i of this.active) {
      vx[i] = (vx[i] + (hx[i] - x[i]) * k) * damp;
      vy[i] = (vy[i] + (hy[i] - y[i]) * k) * damp;
      x[i] += vx[i] * f;
      y[i] += vy[i] * f;
      const speed = Math.abs(vx[i]) + Math.abs(vy[i]);
      const off = Math.abs(hx[i] - x[i]) + Math.abs(hy[i] - y[i]);
      if (speed < 0.05 && off < 0.2) {
        x[i] = hx[i];
        y[i] = hy[i];
        vx[i] = vy[i] = 0;
        cur[i] = base[i];
        act[i] = 0;
        continue;
      }
      if (speed > 0.6 && Math.random() < Math.min(0.35, speed * 0.03)) {
        cur[i] = pool[(Math.random() * pool.length) | 0];
      } else if (off < 1.5) {
        cur[i] = base[i];
      }
      next.push(i);
    }
    this.active = next;
  }

  _draw() {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.rest, 0, 0);
    const A = this.active;
    if (!A.length) return;

    const { hx, hy, x, y, cw, ch, style, cur } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = this.background;
    const hw = cw / 2;
    const hh = ch / 2;
    for (const i of A) ctx.fillRect(hx[i] - hw, hy[i] - hh, cw, ch);

    ctx.font = this.font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const i of A) {
      ctx.fillStyle = style[i];
      ctx.fillText(cur[i], x[i], y[i]);
    }
  }

  _loop(now) {
    requestAnimationFrame(this._loop);
    const dt = Math.min(now - this.last, 50);
    this.last = now;
    if (this.pendingRebuild) this.rebuild();
    if (!this.visible || !this.n) return;

    const f = dt / 16.667;
    this._ghost(dt);
    if (this.pointer.inside || this.ghosting) this._applyPointer(f);
    const hadActive = this.active.length > 0;
    if (hadActive) this._integrate(f);
    if (hadActive || this.dirty) {
      this._draw();
      this.dirty = false;
    }
    this.pointer.vx *= 0.85;
    this.pointer.vy *= 0.85;
  }

  // ---------------------------------------------------------------- export

  toText() {
    const { rows, cols, on, base } = this;
    const lines = [];
    for (let r = 0; r < rows; r++) {
      let line = '';
      for (let c = 0, i = r * cols; c < cols; c++, i++) line += on[i] ? base[i] : ' ';
      lines.push(line.replace(/\s+$/, ''));
    }
    return lines.join('\n');
  }

  toBlob() {
    const pad = Math.round(this.cw * 3);
    const scale = clamp(2400 / this.gridW, 2, 4);
    const out = document.createElement('canvas');
    out.width = Math.round((this.gridW + pad * 2) * scale);
    out.height = Math.round((this.gridH + pad * 2) * scale);
    const ctx = out.getContext('2d', { alpha: false });
    this._paint(ctx, scale, (pad - this.ox) * scale, (pad - this.oy) * scale);
    return new Promise((resolve, reject) =>
      out.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png'),
    );
  }
}

// Downscale in halving steps so small grids still average the photo properly,
// then read luminance and colour per cell.
function sampleImage(src, cols, rows, levels) {
  let cur = src;
  let w = src.width;
  let h = src.height;
  while (w / 2 >= cols * 2 && h / 2 >= rows * 2) {
    const c = document.createElement('canvas');
    c.width = Math.round(w / 2);
    c.height = Math.round(h / 2);
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(cur, 0, 0, c.width, c.height);
    cur = c;
    w = c.width;
    h = c.height;
  }
  const out = document.createElement('canvas');
  out.width = cols;
  out.height = rows;
  const g = out.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(cur, 0, 0, cols, rows);
  const { data } = g.getImageData(0, 0, cols, rows);

  const n = cols * rows;
  const lum = new Float32Array(n);
  const rgb = new Uint8ClampedArray(n * 3);
  const hist = new Uint32Array(256);
  for (let i = 0, k = 0; i < n; i++, k += 4) {
    const a = data[k + 3] / 255;
    const r = data[k] * a;
    const gg = data[k + 1] * a;
    const b = data[k + 2] * a;
    rgb[i * 3] = r;
    rgb[i * 3 + 1] = gg;
    rgb[i * 3 + 2] = b;
    const L = (0.2126 * r + 0.7152 * gg + 0.0722 * b) / 255;
    lum[i] = L;
    hist[Math.min(255, (L * 255) | 0)]++;
  }

  if (levels) {
    const pct = (p) => {
      let acc = 0;
      const target = n * p;
      for (let v = 0; v < 256; v++) {
        acc += hist[v];
        if (acc >= target) return v / 255;
      }
      return 1;
    };
    const lo = pct(0.01);
    const hi = pct(0.99);
    if (hi - lo > 0.05) {
      for (let i = 0; i < n; i++) lum[i] = clamp((lum[i] - lo) / (hi - lo), 0, 1);
    }
  }
  return { lum, rgb };
}
