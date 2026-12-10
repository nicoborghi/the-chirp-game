import { BANDS, MIN_HZ, MAX_HZ } from './signal.mjs';

const WIDTH = 420;
const SCREEN = [7, 11, 26];
const MONO = '"JetBrains Mono", ui-monospace, monospace';

// Polynomial fit of matplotlib's magma colour map (perceptually uniform).
const MAGMA = [
  [-.002136485053939582, -.000749655052795221, -.005386127855323933],
  [.2516605407371642, .6775232436837668, 2.494026599312351],
  [8.353717279216625, -3.577719514958484, .3144679030132573],
  [-27.66873308576866, 14.26473078096533, -13.64921318813922],
  [52.17613981234068, -27.94360607168351, 12.94416944238394],
  [-50.76852536473588, 29.04658282127291, 4.23415299384598],
  [18.65570506591883, -11.48977351997711, -5.601961508734096],
];

// Low energies fade into the screen colour so the empty plot matches the panel.
const palette = Array.from({ length: 256 }, (_, value) => {
  const x = (value / 255) ** .8;
  const colour = [0, 1, 2].map(channel =>
    MAGMA.reduceRight((sum, row) => sum * x + row[channel], 0) * 255);
  const alpha = Math.min(1, value / 70) ** 1.4;
  return colour.map((channel, index) =>
    Math.round(Math.max(0, Math.min(255, SCREEN[index] + (channel - SCREEN[index]) * alpha))));
});

export function makePlot(canvas) {
  const context = canvas.getContext('2d');
  const heat = document.createElement('canvas');
  heat.width = WIDTH;
  heat.height = BANDS;
  const heatContext = heat.getContext('2d');
  const image = heatContext.createImageData(WIDTH, BANDS);
  const column = new Float32Array(BANDS);

  let lastFrames;
  let lastCount;
  let lastDuration;

  // Each pixel column interpolates linearly between the two frames around its time.
  function updateHeat(frames, duration) {
    const step = frames.length > 1 ? frames[1].time - frames[0].time : .035;
    const lastTime = frames.length ? frames.at(-1).time + step : 0;
    let index = 0;
    for (let x = 0; x < WIDTH; x += 1) {
      const time = (x + .5) / WIDTH * duration;
      column.fill(0);
      // Several frames inside one column: keep the strongest value of each band.
      const from = x / WIDTH * duration;
      const to = (x + 1) / WIDTH * duration;
      let inside = 0;
      while (index < frames.length && frames[index].time < from) index += 1;
      for (let probe = index; probe < frames.length && frames[probe].time < to; probe += 1) {
        const bands = frames[probe].bands;
        for (let band = 0; band < BANDS; band += 1) column[band] = Math.max(column[band], bands[band]);
        inside += 1;
      }
      index = Math.max(0, index - 1);
      if (inside < 2 && frames.length && time >= frames[0].time && time <= lastTime) {
        while (index < frames.length - 1 && frames[index + 1].time <= time) index += 1;
        const current = frames[index].bands;
        const next = frames[index + 1];
        const weight = next ? (time - frames[index].time) / (next.time - frames[index].time) : 0;
        for (let band = 0; band < BANDS; band += 1) {
          column[band] = Math.max(column[band],
            next ? current[band] + (next.bands[band] - current[band]) * weight : current[band]);
        }
      }
      for (let band = 0; band < BANDS; band += 1) {
        const colour = palette[Math.round(column[band])];
        const pixel = ((BANDS - 1 - band) * WIDTH + x) * 4;
        image.data[pixel] = colour[0];
        image.data[pixel + 1] = colour[1];
        image.data[pixel + 2] = colour[2];
        image.data[pixel + 3] = 255;
      }
    }
    heatContext.putImageData(image, 0, 0);
  }

  return function draw(frames, duration, language, options = {}) {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    const compact = Boolean(options.compact);
    const left = compact ? 0 : 40;
    const top = compact ? 0 : 6;
    const w = width - left - (compact ? 0 : 6);
    const h = height - top - (compact ? 0 : 22);
    if (w < 1 || h < 1) return;
    const xAt = time => left + time / duration * w;
    const yAt = hz => top + (1 - Math.log(hz / MIN_HZ) / Math.log(MAX_HZ / MIN_HZ)) * h;

    context.clearRect(0, 0, width, height);
    context.fillStyle = `rgb(${SCREEN})`;
    context.fillRect(left, top, w, h);
    if (frames !== lastFrames || frames.length !== lastCount || duration !== lastDuration) {
      updateHeat(frames, duration);
      lastFrames = frames;
      lastCount = frames.length;
      lastDuration = duration;
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(heat, left, top, w, h);

    if (!compact) {
      context.lineWidth = 1;
      for (const hz of [150, 300, 600, 1200]) {
        const y = Math.round(yAt(hz)) + .5;
        context.strokeStyle = 'rgb(148 163 209 / .07)';
        context.beginPath();
        context.moveTo(left, y);
        context.lineTo(left + w, y);
        context.stroke();
      }
      context.font = `11px ${MONO}`;
      context.fillStyle = '#a3aecb';
      context.textAlign = 'right';
      context.textBaseline = 'middle';
      for (const hz of [100, 200, 400, 800]) {
        const y = Math.round(yAt(hz)) + .5;
        context.strokeStyle = 'rgb(148 163 209 / .16)';
        context.beginPath();
        context.moveTo(left, y);
        context.lineTo(left + w, y);
        context.stroke();
        context.fillText(hz, left - 8, y);
      }
      context.fillStyle = '#7d89aa';
      context.fillText('Hz', left - 8, top + 7);
      context.textBaseline = 'bottom';
      const step = duration > 4 || w < 320 ? 1 : .5;
      context.setLineDash([2, 4]);
      for (let second = 0; second <= duration + 1e-9; second += step) {
        const x = Math.round(xAt(second)) + .5;
        if (second > 0) {
          context.strokeStyle = 'rgb(148 163 209 / .1)';
          context.beginPath();
          context.moveTo(x, top);
          context.lineTo(x, top + h);
          context.stroke();
        }
        context.fillStyle = '#a3aecb';
        context.textAlign = second === 0 ? 'left' : second + step > duration + 1e-9 ? 'right' : 'center';
        context.fillText(second.toLocaleString(language) + ' s', second === 0 ? left : x, height - 2);
      }
      context.setLineDash([]);
    }

    if (options.marker && options.marker.time <= duration) {
      const x = Math.round(xAt(options.marker.time)) + .5;
      context.setLineDash([3, 3]);
      context.strokeStyle = 'rgb(253 230 138 / .45)';
      context.beginPath();
      context.moveTo(x, top + 14);
      context.lineTo(x, top + h);
      context.stroke();
      context.setLineDash([]);
      context.font = `600 10px ${MONO}`;
      context.fillStyle = 'rgb(253 230 138 / .85)';
      context.textAlign = x > left + w - 60 ? 'right' : 'center';
      context.textBaseline = 'top';
      context.fillText(options.marker.label.toUpperCase(), x, top + 2);
    }

    context.save();
    context.beginPath();
    context.rect(left, top, w, h);
    context.clip();
    context.beginPath();
    let previous = false;
    for (const frame of frames) {
      if (!(frame.pitch >= MIN_HZ && frame.pitch <= MAX_HZ)) {
        previous = false;
        continue;
      }
      if (previous) context.lineTo(xAt(frame.time), yAt(frame.pitch));
      else context.moveTo(xAt(frame.time), yAt(frame.pitch));
      previous = true;
    }
    context.lineJoin = 'round';
    context.lineCap = 'round';
    if (options.trace === 'voice') {
      context.strokeStyle = '#67e8f9';
      context.lineWidth = 2;
      context.shadowColor = '#22d3ee';
      context.shadowBlur = 8;
    } else {
      context.strokeStyle = compact ? 'rgb(255 255 255 / .75)' : 'rgb(255 255 255 / .55)';
      context.lineWidth = compact ? 1.25 : 1;
    }
    context.stroke();
    context.shadowBlur = 0;

    if (Number.isFinite(options.cursor) && options.cursor >= 0 && options.cursor <= duration) {
      const x = xAt(options.cursor);
      const glow = context.createLinearGradient(x - 18, 0, x, 0);
      glow.addColorStop(0, 'rgb(253 230 138 / 0)');
      glow.addColorStop(1, 'rgb(253 230 138 / .16)');
      context.fillStyle = glow;
      context.fillRect(x - 18, top, 18, h);
      context.strokeStyle = '#fde68a';
      context.lineWidth = 2;
      context.beginPath();
      context.moveTo(x, top);
      context.lineTo(x, top + h);
      context.stroke();
    }
    context.restore();
  };
}
