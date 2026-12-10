import { BANDS, MIN_HZ, MAX_HZ } from './signal.mjs';

const WIDTH = 180;
const palette = Array.from({ length: 256 }, (_, value) => {
  const x = value / 255;
  return [12 + 235 * x ** 2.1, 18 + 175 * x ** 1.15, 32 + 185 * x ** .57].map(Math.round);
});

export function makePlot(canvas) {
  const context = canvas.getContext('2d');
  const heat = document.createElement('canvas');
  heat.width = WIDTH;
  heat.height = BANDS;
  const heatContext = heat.getContext('2d');
  const image = heatContext.createImageData(WIDTH, BANDS);
  const energy = new Uint8Array(WIDTH * BANDS);

  let lastFrames;
  let lastCount;
  let lastDuration;

  function updateHeat(frames, duration) {
    energy.fill(0);
    const defaultStep = frames.length > 1 ? frames[1].time - frames[0].time : .035;
    for (let index = 0; index < frames.length; index += 1) {
      const frame = frames[index];
      const next = frames[index + 1]?.time ?? frame.time + defaultStep;
      const start = Math.max(0, Math.floor(frame.time / duration * WIDTH));
      const end = Math.min(WIDTH, Math.max(start + 1, Math.ceil(next / duration * WIDTH)));
      for (let band = 0; band < BANDS; band += 1) {
        const row = (BANDS - 1 - band) * WIDTH;
        const value = frame.bands[band];
        for (let column = start; column < end; column += 1) {
          energy[row + column] = Math.max(value, energy[row + column]);
        }
      }
    }
    for (let index = 0; index < energy.length; index += 1) {
      const color = palette[energy[index]];
      const pixel = index * 4;
      image.data[pixel] = color[0];
      image.data[pixel + 1] = color[1];
      image.data[pixel + 2] = color[2];
      image.data[pixel + 3] = 255;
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
    const left = options.compact ? 0 : 37;
    const top = options.compact ? 0 : 8;
    const w = width - left - (options.compact ? 0 : 12);
    const h = height - top - (options.compact ? 0 : 24);
    if (w < 1 || h < 1) return;
    const xAt = time => left + time / duration * w;
    const yAt = hz => top + (1 - Math.log(hz / MIN_HZ) / Math.log(MAX_HZ / MIN_HZ)) * h;
    context.fillStyle = '#0c1220';
    context.fillRect(0, 0, width, height);
    if (frames !== lastFrames || frames.length !== lastCount || duration !== lastDuration) {
      updateHeat(frames, duration);
      lastFrames = frames;
      lastCount = frames.length;
      lastDuration = duration;
    }
    context.drawImage(heat, left, top, w, h);
    context.font = '12px system-ui';
    context.fillStyle = '#bec9df';
    context.strokeStyle = '#bfcfeb32';
    if (!options.compact) {
      context.textAlign = 'right';
      context.textBaseline = 'middle';
      for (const hz of [100, 200, 400, 800]) {
        const y = yAt(hz);
        context.beginPath();
        context.moveTo(left, y);
        context.lineTo(left + w, y);
        context.stroke();
        context.fillText(hz, left - 5, y);
      }
      context.fillText('Hz', left - 5, top + 2);
      context.textAlign = 'center';
      context.textBaseline = 'bottom';
      const step = duration > 4 ? 1 : .5;
      for (let second = 0; second <= duration; second += step) {
        context.fillText(second.toLocaleString(language) + ' s', Math.min(width - 13, xAt(second)), height - 2);
      }
    }
    context.beginPath();
    context.strokeStyle = options.compact ? '#97f7e9' : '#c7ffed';
    context.lineWidth = options.compact ? 2 : 1.25;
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
    context.stroke();
    if (Number.isFinite(options.cursor) && options.cursor <= duration) {
      context.strokeStyle = '#ffb2c2';
      context.lineWidth = 2;
      context.beginPath();
      context.moveTo(xAt(options.cursor), top);
      context.lineTo(xAt(options.cursor), top + h);
      context.stroke();
    }
  };
}
