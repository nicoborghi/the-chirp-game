export const PRESETS = [[1.45, 1.30], [20, 1.5], [36, 29]];
export const MIN_HZ = 75;
export const MAX_HZ = 1500;
export const BANDS = 72;
export const BAND_HZ = Float32Array.from({ length: BANDS }, (_, index) =>
  MIN_HZ * (MAX_HZ / MIN_HZ) ** (index / (BANDS - 1)));

const SOLAR_SECONDS = 4.92549095e-6;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const interpolate = (a, b, weight) => a + (b - a) * weight;

export function sliderMass(value) {
  return Math.round(100 ** (Number(value) / 100) * 10) / 10;
}

export function pairKind([a, b]) {
  const blackHoles = Number(a >= 2.5) + Number(b >= 2.5);
  return ['neutrons', 'mixed', 'blackHoles'][blackHoles];
}

// Remnant spin and the l=m=2 fundamental ringdown frequency of a non-spinning merger,
// from standard numerical-relativity fits. Accurate to a few percent, enough for a game.
function ringdownHz(total, eta) {
  const spin = 2 * Math.sqrt(3) * eta - 3.5171 * eta ** 2 + 2.5763 * eta ** 3;
  const finalMass = total * (1 - .0572 * eta - .53 * eta ** 2);
  const omega = 1.5251 - 1.1568 * (1 - spin) ** .1292;
  return omega / (2 * Math.PI * finalMass * SOLAR_SECONDS);
}

// Game seconds after the inspiral: the frequency sweep through merger, then the ringdown tail.
export const MERGER_S = .11;
const PEAK_S = .06;
const RINGDOWN_TAU_S = .065;
const TAIL_S = .27;
const FADE_S = .02;

export function makeChirp([a, b]) {
  const total = a + b;
  const eta = a * b / total ** 2;
  const chirpMass = (a * b) ** (3 / 5) / total ** (1 / 5);
  const low = 25;
  // Circular, non-spinning inspiral. The Schwarzschild ISCO gives an approximate cutoff.
  const high = clamp(1 / (6 ** 1.5 * Math.PI * total * SOLAR_SECONDS), low * 1.4, 600);
  // Neutron stars touch at about 1.5 kHz, so their ending stays schematic below that.
  const ring = clamp(ringdownHz(total, eta), high * 1.25, 1500);
  const coefficient = 5 / 256 * (chirpMass * SOLAR_SECONDS) ** (-5 / 3);
  const timeToCoalescence = frequency => coefficient * (Math.PI * frequency) ** (-8 / 3);
  const start = timeToCoalescence(low);
  const end = timeToCoalescence(high);
  const inspiral = clamp(1.05 + .27 * Math.log10(1 + 10 * (start - end)), 1.05, 2.1);
  const duration = inspiral + MERGER_S + TAIL_S;
  const vocal = frequency => 145 * (frequency / low) ** .42;
  const iscoPitch = vocal(high);
  const ringPitch = vocal(ring);
  const logStart = Math.log(start);
  const logEnd = Math.log(end);
  const acceleration = 1.10 + .62 * Math.log(high / low) / Math.log(600 / low);
  // Stretch the final rise for imitation, then compress frequencies to a vocal range.
  const inspiralPitch = p => {
    const modelTime = Math.log(interpolate(start, end, p));
    const stretchedTime = interpolate(logStart, logEnd, p ** acceleration);
    const gameTime = interpolate(modelTime, stretchedTime, .87);
    return 145 * Math.exp((logStart - gameTime) * (3 / 8) * .42);
  };
  const pitchAt = progress => {
    const time = clamp(progress, 0, 1) * duration;
    if (time <= inspiral) return inspiralPitch(time / inspiral);
    // The frequency keeps rising through merger and settles on the ringdown tone.
    const sweep = Math.min(1, (time - inspiral) / MERGER_S);
    return iscoPitch * (ringPitch / iscoPitch) ** (1 - (1 - sweep) ** 2);
  };
  const ampAt = (progress, pitch = pitchAt(progress)) => {
    const time = clamp(progress, 0, 1) * duration;
    const edges = Math.min(1, time / .035, (duration - time) / FADE_S);
    if (time <= inspiral) {
      const rise = Math.log(pitch / 145) / Math.log(iscoPitch / 145);
      return edges * (.42 + .48 * clamp(rise, 0, 1) ** 1.3);
    }
    const sincePeak = time - inspiral - PEAK_S;
    if (sincePeak < 0) return edges * (.95 - .05 * Math.cos(Math.PI * (1 + sincePeak / PEAK_S)));
    return edges * Math.exp(-sincePeak / RINGDOWN_TAU_S);
  };
  return { duration, inspiral, peak: inspiral + PEAK_S, pitchAt, ampAt };
}

export function makeSamples(chirp, sampleRate) {
  const samples = new Float32Array(Math.round(chirp.duration * sampleRate));
  let phase = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const progress = index / (samples.length - 1);
    const pitch = chirp.pitchAt(progress);
    phase += 2 * Math.PI * pitch / sampleRate;
    samples[index] = .42 * chirp.ampAt(progress, pitch) * Math.sin(phase);
  }
  return samples;
}

export function referenceFrames(chirp) {
  const count = Math.ceil(chirp.duration * 96);
  return Array.from({ length: count }, (_, index) => {
    const time = chirp.duration * index / (count - 1);
    const progress = time / chirp.duration;
    const pitch = chirp.pitchAt(progress);
    const amplitude = chirp.ampAt(progress, pitch);
    // The ridge renders the spectrum of the synthesized single tone with finite bandwidth.
    const bandwidth = 8 + pitch * .035;
    const bands = Uint8Array.from(BAND_HZ, frequency =>
      Math.round(245 * amplitude * Math.exp(-.5 * ((frequency - pitch) / bandwidth) ** 2)));
    return { time, pitch: amplitude > .06 ? pitch : 0, bands };
  });
}

export function makePitchTracker(sampleRate) {
  const stride = Math.max(1, Math.floor(sampleRate / 8000));
  const rate = sampleRate / stride;
  const minLag = Math.max(2, Math.floor(rate / 1000));
  const maxLag = Math.ceil(rate / 75);
  const windowSize = Math.round(rate * .022);
  const data = new Float32Array(windowSize + maxLag + 1);
  const difference = new Float32Array(maxLag + 1);
  return function trackPitch(samples) {
    const start = samples.length - data.length * stride;
    if (start < 0) return 0;
    for (let index = 0; index < data.length; index += 1) {
      let sum = 0;
      const offset = start + stride * index;
      for (let sub = 0; sub < stride; sub += 1) sum += samples[offset + sub];
      data[index] = sum / stride;
    }
    let cumulative = 0;
    for (let lag = 1; lag <= maxLag; lag += 1) {
      let sum = 0;
      for (let index = 0; index < windowSize; index += 1) {
        const delta = data[index] - data[index + lag];
        sum += delta * delta;
      }
      cumulative += sum;
      difference[lag] = cumulative > 0 ? sum * lag / cumulative : 1;
    }
    for (let lag = minLag; lag < maxLag; lag += 1) {
      if (difference[lag] >= .24) continue;
      while (lag < maxLag && difference[lag + 1] < difference[lag]) lag += 1;
      const before = difference[lag - 1];
      const center = difference[lag];
      const after = difference[Math.min(lag + 1, maxLag)];
      const curvature = before - 2 * center + after;
      const refine = lag < maxLag && curvature > 0 ? .5 * (before - after) / curvature : 0;
      return rate / (lag + refine);
    }
    return 0;
  };
}

function quantile(values, fraction) {
  const ordered = values.slice().sort((a, b) => a - b);
  return ordered[Math.round((ordered.length - 1) * fraction)];
}

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function matchScore(frames, chirp, duration) {
  const pitched = frames.filter(frame => frame.pitch > 0);
  if (pitched.length < 5 || duration < .2) return null;
  const voice = pitched.map(frame => Math.log2(frame.pitch));
  const target = pitched.map(frame => Math.log2(chirp.pitchAt(frame.time / duration)));
  const voiceCenter = mean(voice);
  const targetCenter = mean(target);
  const rmsError = Math.sqrt(mean(voice.map((value, index) =>
    ((value - voiceCenter) - (target[index] - targetCenter)) ** 2)));
  const edgeCount = Math.max(2, Math.round(voice.length / 5));
  const rise = quantile(voice.slice(-edgeCount), .65) - quantile(voice.slice(0, edgeCount), .35);
  const desiredRise = Math.max(.19, mean(target.slice(-edgeCount)) - mean(target.slice(0, edgeCount)));
  const direction = clamp((rise + .07) / (.07 + desiredRise * .76), 0, 1);
  const shape = Math.exp(-3.3 * rmsError ** 2);
  const continuity = clamp(pitched.length / (frames.length * .72), 0, 1);
  const length = clamp(duration / (chirp.duration * .48), .35, 1);
  return Math.round(100 * continuity * (.38 * shape + .52 * direction + .10 * length));
}
