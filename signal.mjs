export const PRESETS = [[1.45, 1.30], [20, 1.5], [36, 29]];
export const MIN_HZ = 75;
export const MAX_HZ = 1500;
export const BANDS = 72;
export const BAND_HZ = Float32Array.from({ length: BANDS }, (_, index) =>
  MIN_HZ * (MAX_HZ / MIN_HZ) ** (index / (BANDS - 1)));

const SOLAR_SECONDS = 4.92549095e-6;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function sliderMass(value) {
  return Math.round(100 ** (Number(value) / 100) * 10) / 10;
}

export function pairKind([a, b]) {
  const blackHoles = Number(a >= 2.5) + Number(b >= 2.5);
  return ['neutrons', 'mixed', 'blackHoles'][blackHoles];
}

// Remnant of a non-spinning merger, from standard numerical-relativity fits: the l=m=2
// fundamental ringdown frequency (Hz) and damping time (s). Accurate to a few percent.
function ringdown(total, eta) {
  const spin = 2 * Math.sqrt(3) * eta - 3.5171 * eta ** 2 + 2.5763 * eta ** 3;
  const finalMass = total * (1 - .0572 * eta - .53 * eta ** 2);
  const omega = 1.5251 - 1.1568 * (1 - spin) ** .1292;
  const quality = .7 + 1.4187 * (1 - spin) ** -.499;
  const frequency = omega / (2 * Math.PI * finalMass * SOLAR_SECONDS);
  return { frequency, damping: quality / (Math.PI * frequency) };
}

// Frequency and amplitude through inspiral, merger and ringdown. A Newtonian chirp with a
// smoothed coalescence time, soft-capped at the ringdown frequency; the amplitude grows as a
// power of frequency and dies with the ringdown. Parameters were fitted to IMRPhenomXAS for
// mass ratios 1 to 13: frequency within 9% rms, amplitude within 0.08 of the peak.
const FIT = {
  coalescence: -14.42, softness: 5.19, blend: .920,
  growth: .641, decayStart: 14.46, decayWidth: .704,
};

function waveform(a, b) {
  const total = a + b;
  const eta = a * b / total ** 2;
  const unit = total * SOLAR_SECONDS;
  const chirpMass = (a * b) ** (3 / 5) / total ** (1 / 5);
  const coefficient = 5 / 256 * (chirpMass * SOLAR_SECONDS) ** (-5 / 3);
  const remnant = ringdown(total, eta);
  const ring = remnant.frequency;
  const width = FIT.softness * unit;
  const frequency = time => {
    const x = (FIT.coalescence * unit - time) / width;
    const remaining = width * (Math.max(x, 0) + Math.log1p(Math.exp(-Math.abs(x))));
    const newtonian = (remaining / coefficient) ** (-3 / 8) / Math.PI;
    return ring * (1 + (newtonian / ring) ** -FIT.blend) ** (-1 / FIT.blend);
  };
  const amplitude = time => (frequency(time) / ring) ** FIT.growth /
    (1 + Math.exp((time - FIT.decayStart * unit) / (FIT.decayWidth * remnant.damping)));
  return { unit, ring, frequency, amplitude };
}

// Game seconds given to the last 30 M before the peak, and the ringdown shown after it.
const MERGER_S = .22;
const LATE_M = 30;
const TAIL_M = 40;
const CORE_M = 10;
const WARP = .35;
const LOW_HZ = 25;

export function makeChirp([a, b]) {
  const wave = waveform(a, b);
  const { unit, ring } = wave;
  // The time origin is the amplitude peak.
  let peak = 0;
  let loudest = 0;
  for (let index = 0; index <= 600; index += 1) {
    const time = (-150 + 200 * index / 600) * unit;
    const value = wave.amplitude(time);
    if (value > loudest) [peak, loudest] = [time, value];
  }
  let early = -1e4;
  let late = peak;
  for (let index = 0; index < 80; index += 1) {
    const middle = (early + late) / 2;
    if (wave.frequency(middle) < LOW_HZ) early = middle;
    else late = middle;
  }
  const inBand = peak - early;
  // Before the peak, game time runs as a power of physical time, linear within CORE_M of the peak.
  // This keeps the accelerating shape of a real chirp while slowing the merger enough to hear it.
  // After the peak, time runs linearly at the same rate, so the ringdown keeps its exponential decay.
  const core = CORE_M * unit;
  const warp = before => ((1 + before / core) ** WARP - 1) / WARP;
  const target = clamp(1.05 + .27 * Math.log10(1 + 10 * inBand), 1.05, 2.1);
  // Light binaries spend far longer in band than any game turn, so only their last part plays.
  const window = Math.min(inBand, core * ((WARP * warp(LATE_M * unit) * target / MERGER_S + 1) ** (1 / WARP) - 1));
  // Heavy binaries enter the band only shortly before merger, so their chirp is short.
  const inspiral = Math.min(target, MERGER_S * warp(window) / warp(LATE_M * unit));
  const scale = inspiral / warp(window);
  const duration = inspiral + scale * TAIL_M / CORE_M;
  const physicalTime = game => {
    const x = (game - inspiral) / scale;
    return peak + core * (x >= 0 ? x : 1 - (1 - WARP * x) ** (1 / WARP));
  };
  // Voice pitch rises from 145 Hz to the pair's own ringdown pitch. Neutron stars touch at
  // about 1.5 kHz, so their top pitch is capped there and their ending stays schematic.
  const start = wave.frequency(peak - window);
  const top = 145 * (Math.min(ring, 1500) / LOW_HZ) ** .42;
  const exponent = Math.log(top / 145) / Math.log(ring / start);
  const pitchAt = progress => 145 * (wave.frequency(physicalTime(clamp(progress, 0, 1) * duration)) / start) ** exponent;
  const ampAt = progress => {
    const game = clamp(progress, 0, 1) * duration;
    const edges = Math.min(1, game / .035, (duration - game) / .02);
    return edges * Math.min(1, wave.amplitude(physicalTime(game)) / loudest);
  };
  return { duration, peak: inspiral, pitchAt, ampAt };
}

export function makeSamples(chirp, sampleRate) {
  const samples = new Float32Array(Math.round(chirp.duration * sampleRate));
  let phase = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const progress = index / (samples.length - 1);
    const pitch = chirp.pitchAt(progress);
    phase += 2 * Math.PI * pitch / sampleRate;
    samples[index] = .42 * chirp.ampAt(progress) * Math.sin(phase);
  }
  return samples;
}

export function referenceFrames(chirp) {
  const count = Math.ceil(chirp.duration * 96);
  return Array.from({ length: count }, (_, index) => {
    const time = chirp.duration * index / (count - 1);
    const progress = time / chirp.duration;
    const pitch = chirp.pitchAt(progress);
    const amplitude = chirp.ampAt(progress);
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
