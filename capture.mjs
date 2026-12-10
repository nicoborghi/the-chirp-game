import { BAND_HZ, makePitchTracker } from './signal.mjs';

const FFT_SIZE = 8192;
const FRAME_MS = 42;
const WARMUP_MS = 235;
const WAIT_MS = 5200;
// Auto-stop: after SILENCE_MS without sound, never within MIN_VOICE_MS of the first note.
const SILENCE_MS = 1100;
const MIN_VOICE_MS = 1200;
const MAX_VOICE_MS = 6500;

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
    filter,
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

// Raw samples from the same graph the pitch tracker reads, stamped with the context's own
// sample clock, so the saved clip lines up exactly with the detected voice.
const TAPE = `registerProcessor('chirp-tape', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(8192);
    this.fill = 0;
    this.start = 0;
    this.port.onmessage = () => {
      this.flush();
      this.port.postMessage({ done: true });
    };
  }
  flush() {
    if (!this.fill) return;
    const samples = this.buffer.slice(0, this.fill);
    this.port.postMessage({ start: this.start, samples }, [samples.buffer]);
    this.fill = 0;
  }
  process(inputs) {
    const channel = inputs[0][0];
    if (!channel) return true;
    if (this.fill + channel.length > this.buffer.length) this.flush();
    if (!this.fill) this.start = currentFrame;
    this.buffer.set(channel, this.fill);
    this.fill += channel.length;
    return true;
  }
});`;
const tapeModules = new WeakMap();
const LEAD_S = .3;
const TAIL_S = .55;

// Resolves to true once the recorder can run in this context.
export function prepareTape(context) {
  if (!tapeModules.has(context)) {
    const url = URL.createObjectURL(new Blob([TAPE], { type: 'text/javascript' }));
    tapeModules.set(context, (context.audioWorklet?.addModule(url) ?? Promise.reject())
      .then(() => true, () => false)
      .finally(() => URL.revokeObjectURL(url)));
  }
  return tapeModules.get(context);
}

function startTape(context, node) {
  try {
    const tape = new AudioWorkletNode(context, 'chirp-tape', { numberOfOutputs: 1, outputChannelCount: [1] });
    const chunks = [];
    let resolveDone;
    const done = new Promise(resolve => { resolveDone = resolve; });
    tape.port.onmessage = event => {
      if (event.data.done) resolveDone(chunks);
      else chunks.push(event.data);
    };
    node.connect(tape);
    // The tape writes silence; the connection keeps it running in every browser.
    tape.connect(context.destination);
    return {
      stop() {
        tape.port.postMessage('flush');
        return Promise.race([done, new Promise(resolve => setTimeout(() => resolve(chunks), 500))])
          .finally(() => tape.disconnect());
      },
    };
  } catch {
    return null;
  }
}

// Cuts the voice with a lead-in and tail, normalises the level and fades the edges.
function makeClip(chunks, sampleRate, first, last) {
  if (!chunks.length) return null;
  const origin = chunks[0].start;
  const total = chunks.at(-1).start + chunks.at(-1).samples.length - origin;
  const from = Math.max(0, Math.round((first - LEAD_S) * sampleRate) - origin);
  const to = Math.min(total, Math.round((last + TAIL_S) * sampleRate) - origin);
  if (to - from < sampleRate * .1) return null;
  const audio = new Float32Array(to - from);
  for (const chunk of chunks) {
    const offset = chunk.start - origin - from;
    const begin = Math.max(0, -offset);
    const end = Math.min(chunk.samples.length, audio.length - offset);
    if (end > begin) audio.set(chunk.samples.subarray(begin, end), offset + begin);
  }
  let peak = 0;
  for (const value of audio) peak = Math.max(peak, Math.abs(value));
  const gain = peak > 0 ? Math.min(12, .89 / peak) : 1;
  const fade = Math.round(sampleRate * .012);
  const samples = new Int16Array(audio.length);
  for (let index = 0; index < audio.length; index += 1) {
    const edge = Math.min(1, index / fade, (audio.length - 1 - index) / fade);
    samples[index] = Math.round(32767 * Math.max(-1, Math.min(1, audio[index] * gain * edge)));
  }
  return { samples, sampleRate, zero: first - (origin + from) / sampleRate };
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

export function startCapture(context, stream, handlers, record = false) {
  const input = makeInput(context, stream, FFT_SIZE);
  const { analyser, samples } = input;
  const spectrum = new Float32Array(analyser.frequencyBinCount);
  const bins = Array.from(BAND_HZ, value => Math.round(value * FFT_SIZE / context.sampleRate));
  const trackPitch = makePitchTracker(context.sampleRate);
  const frames = [];
  const tape = record ? startTape(context, input.filter) : null;
  const started = performance.now();
  let interval;
  let stopped = false;
  let floor = .005;
  let seen = 0;
  let first = null;
  let last = null;
  let pending = null;
  // The same moments on the audio clock, in seconds, for cutting the recording.
  let firstClock = 0;
  let lastClock = 0;
  // Any clear sound, pitched or not (breath, a squeal above the tracker), keeps recording.
  let lastSound = 0;
  let lastSoundClock = 0;

  function stop(report = true) {
    if (stopped) return;
    stopped = true;
    window.clearInterval(interval);
    const recorded = tape?.stop();
    input.disconnect();
    if (!report) return;
    const clip = recorded && last !== null ?
      recorded.then(chunks => makeClip(chunks, context.sampleRate, firstClock, Math.max(lastClock, lastSoundClock))).catch(() => null) :
      Promise.resolve(null);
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
        firstClock = pending.clock;
        lastSound = first;
        lastSoundClock = firstClock;
        frames.push({ time: 0, pitch: pending.pitch, bands: pending.bands });
      } else {
        pending = pitch ? { time: now, clock: context.currentTime, pitch, bands: bands() } : null;
        if (!pitch) floor = floor * .98 + rms * .02;
        if (now - started > WAIT_MS) stop();
        return;
      }
    }

    const frame = { time: (now - first) / 1000, pitch, bands: bands() };
    frames.push(frame);
    if (pitch) {
      last = now;
      lastClock = context.currentTime;
    }
    // Well above the room noise, so a noisy class still stops.
    if (pitch || rms > Math.min(.09, Math.max(.008, floor * 2))) {
      lastSound = now;
      lastSoundClock = context.currentTime;
    }
    handlers.frame(frames);
    if (now - Math.max(lastSound, first + MIN_VOICE_MS) > SILENCE_MS || now - first > MAX_VOICE_MS) stop();
  }

  interval = window.setInterval(tick, FRAME_MS);
  for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => stop(), { once: true });
  return stop;
}
