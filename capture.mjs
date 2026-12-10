import { BAND_HZ, makePitchTracker } from './signal.mjs';

const FFT_SIZE = 8192;
const FRAME_MS = 42;
const WARMUP_MS = 235;
const WAIT_MS = 5200;
const SILENCE_MS = 920;
const MAX_VOICE_MS = 6200;

export function stopStream(stream) {
  stream?.getTracks().forEach(track => track.stop());
}

function makeInput(context, stream, fftSize) {
  const source = context.createMediaStreamSource(stream);
  const filter = context.createBiquadFilter();
  filter.type = 'highpass';
  filter.frequency.value = 65;
  const analyser = context.createAnalyser();
  analyser.fftSize = fftSize;
  analyser.smoothingTimeConstant = .18;
  source.connect(filter).connect(analyser);

  const samples = new Float32Array(fftSize);
  const count = Math.min(samples.length, Math.round(context.sampleRate * .025));
  return {
    analyser,
    samples,
    rms() {
      analyser.getFloatTimeDomainData(samples);
      let power = 0;
      for (let index = samples.length - count; index < samples.length; index += 1) {
        power += samples[index] ** 2;
      }
      return Math.sqrt(power / count);
    },
    disconnect() {
      source.disconnect();
      filter.disconnect();
      analyser.disconnect();
      stopStream(stream);
    },
  };
}

// Keeps the raw attempt so players can hear themselves. Returns null where unsupported.
function startRecorder(stream) {
  if (typeof MediaRecorder === 'undefined') return null;
  try {
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    const done = new Promise(resolve => {
      recorder.addEventListener('dataavailable', event => {
        if (event.data.size) chunks.push(event.data);
      });
      recorder.addEventListener('stop', () => resolve(chunks.length ?
        new Blob(chunks, { type: recorder.mimeType || chunks[0].type }) : null), { once: true });
      recorder.addEventListener('error', () => resolve(null), { once: true });
    });
    recorder.start();
    return {
      began: performance.now(),
      done,
      stop() {
        if (recorder.state !== 'inactive') recorder.stop();
      },
    };
  } catch {
    return null;
  }
}

export function startLevelCheck(context, stream, onLevel, onEnd) {
  const input = makeInput(context, stream, 2048);
  const interval = window.setInterval(() => onLevel(Math.min(1, input.rms() * 10)), FRAME_MS);
  const timeout = window.setTimeout(stop, 8000);
  let stopped = false;
  function stop(report = true) {
    if (stopped) return;
    stopped = true;
    window.clearInterval(interval);
    window.clearTimeout(timeout);
    input.disconnect();
    if (report) onEnd();
  }
  for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => stop(), { once: true });
  return stop;
}

export function startCapture(context, stream, handlers) {
  const input = makeInput(context, stream, FFT_SIZE);
  const { analyser, samples } = input;
  const spectrum = new Float32Array(analyser.frequencyBinCount);
  const bins = Array.from(BAND_HZ, value => Math.round(value * FFT_SIZE / context.sampleRate));
  const trackPitch = makePitchTracker(context.sampleRate);
  const frames = [];
  const recorder = startRecorder(stream);
  const started = performance.now();
  let interval;
  let stopped = false;
  let floor = .005;
  let seen = 0;
  let first = null;
  let last = null;
  let pending = null;

  function stop(report = true) {
    if (stopped) return;
    stopped = true;
    window.clearInterval(interval);
    recorder?.stop();
    input.disconnect();
    if (!report) return;
    // Offsets in the recording, in seconds: a little lead-in, the voice, and a short tail.
    const clip = recorder && last !== null ? recorder.done.then(blob => blob && {
      blob,
      zero: (first - recorder.began) / 1000,
      start: Math.max(0, (first - recorder.began) / 1000 - .15),
      end: (last - recorder.began) / 1000 + .35,
    }).catch(() => null) : Promise.resolve(null);
    handlers.finish(last === null ? [] : frames.filter(frame => frame.time <= (last - first) / 1000), clip);
  }

  function bands() {
    analyser.getFloatFrequencyData(spectrum);
    return Uint8Array.from(bins, index => {
      const db = Math.max(spectrum[index - 1] ?? -100, spectrum[index], spectrum[index + 1] ?? -100);
      return Math.max(0, Math.min(255, Math.round((db + 79) * 4)));
    });
  }

  function tick() {
    const now = performance.now();
    const rms = input.rms();
    handlers.level(Math.min(1, rms * 10));

    if (now - started < WARMUP_MS) {
      if (now - started > 65) {
        floor = seen ? floor * .72 + rms * .28 : rms;
        seen += 1;
      }
      return;
    }

    handlers.phase(first === null ? 'go' : 'recording');
    const threshold = Math.min(.09, Math.max(.005, floor * (first === null ? 1.7 : 1.27)));
    const pitch = rms > threshold ? trackPitch(samples) : 0;
    if (first === null) {
      if (pitch && pending) {
        first = pending.time;
        frames.push({ ...pending, time: 0 });
      } else {
        pending = pitch ? { time: now, pitch, bands: bands() } : null;
        if (!pitch) floor = floor * .98 + rms * .02;
        if (now - started > WAIT_MS) stop();
        return;
      }
    }

    const frame = { time: (now - first) / 1000, pitch, bands: bands() };
    frames.push(frame);
    if (pitch) last = now;
    handlers.frame(frames);
    if (now - last > SILENCE_MS || now - first > MAX_VOICE_MS) stop();
  }

  interval = window.setInterval(tick, FRAME_MS);
  for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => stop(), { once: true });
  return stop;
}
