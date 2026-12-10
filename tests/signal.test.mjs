import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESETS, makeChirp, makePitchTracker, makeSamples, matchScore, pairKind,
  referenceFrames, sliderMass,
} from '../signal.mjs';

test('presets cover three pair types and distinguish their vocal chirps', () => {
  assert.deepEqual(PRESETS.map(pairKind), ['neutrons', 'mixed', 'blackHoles']);
  const [light, mixed, heavy] = PRESETS.map(makeChirp);
  assert.ok(light.duration > mixed.duration && mixed.duration > heavy.duration);
  assert.ok(light.pitchAt(1) > mixed.pitchAt(1) && mixed.pitchAt(1) > heavy.pitchAt(1));
  assert.equal(pairKind([2.4, 2.5]), 'mixed');
});

test('the full slider range produces a bounded, rising waveform', () => {
  assert.equal(sliderMass(0), 1);
  assert.equal(sliderMass(100), 100);
  for (const [a, b] of [[1, 1], [1, 100], [100, 100], ...PRESETS]) {
    const chirp = makeChirp([a, b]);
    assert.ok(chirp.duration >= .6 && chirp.duration <= 2.6);
    assert.ok(chirp.pitchAt(.99) > chirp.pitchAt(.5));
    const samples = makeSamples(chirp, 44100);
    assert.equal(samples[0], 0);
    assert.equal(Math.abs(samples.at(-1)), 0);
    assert.ok(samples.every(value => Number.isFinite(value) && Math.abs(value) <= .42));
    assert.deepEqual(referenceFrames(chirp), referenceFrames(makeChirp([b, a])));
  }
});

test('the time-frequency track has the shape of a real chirp', () => {
  for (const masses of [[1, 1], [1, 100], [100, 100], [10, 10], ...PRESETS]) {
    const chirp = makeChirp(masses);
    const at = time => time / chirp.duration;
    const pitch = time => Math.log(chirp.pitchAt(at(time)));
    for (let progress = 0; progress <= 1; progress += .002) assert.ok(chirp.ampAt(progress) <= 1 + 1e-9);
    // Pitch never falls.
    let previous = pitch(0);
    for (let time = .002; time <= chirp.duration; time += .002) {
      const current = pitch(time);
      assert.ok(current >= previous - 1e-12);
      previous = current;
    }
  }
  // Long inspirals: f ~ (t_c - t)^(-3/8), so the upper half of the rise to merger is squeezed
  // into the last few percent of the time, and the ringdown after the peak is brief.
  for (const masses of [[1, 1], [10, 10], ...PRESETS]) {
    const chirp = makeChirp(masses);
    const at = time => time / chirp.duration;
    const middle = Math.sqrt(chirp.pitchAt(0) * chirp.pitchAt(at(chirp.peak)));
    let half = 0;
    while (chirp.pitchAt(at(half)) < middle) half += .001;
    assert.ok((chirp.peak - half) / chirp.peak < .12);
    assert.ok(chirp.duration - chirp.peak < .1);
    assert.ok(chirp.pitchAt(1) >= chirp.pitchAt(at(chirp.peak)));
  }
});

test('ringdown pitch follows the remnant fits and orders the presets', () => {
  // 36 + 29 M☉ rings at about 275 Hz; the game maps 25 Hz to 145 Hz with exponent 0.42.
  const heavy = makeChirp([36, 29]);
  const ring = 25 * (heavy.pitchAt(1) / 145) ** (1 / .42);
  assert.ok(Math.abs(ring - 275) / 275 < .05);
  const [light, mixed] = PRESETS.map(makeChirp);
  assert.ok(light.pitchAt(1) > mixed.pitchAt(1) && mixed.pitchAt(1) > heavy.pitchAt(1));
});

test('pitch detection works across voice registers, with harmonics and silence', () => {
  for (const rate of [44100, 48000]) {
    const pitch = makePitchTracker(rate);
    assert.equal(pitch(new Float32Array(8192)), 0);
    for (const frequency of [95, 155, 260, 440, 700, 1100]) {
      const samples = Float32Array.from({ length: 8192 }, (_, index) => {
        const phase = 2 * Math.PI * frequency * index / rate;
        return .12 * Math.sin(phase) + .17 * Math.sin(2 * phase);
      });
      assert.ok(Math.abs(pitch(samples) - frequency) / frequency < .03);
    }
  }
});

test('scoring accepts transposition and tempo variation while rewarding the rise', () => {
  for (const masses of PRESETS) {
    const chirp = makeChirp(masses);
    const duration = .76 * chirp.duration;
    const cases = callback => Array.from({ length: 36 }, (_, index) => ({
      time: duration * index / 35,
      pitch: callback(index / 35),
    }));
    const good = matchScore(cases(p => 1.45 * chirp.pitchAt(p)), chirp, duration);
    const flat = matchScore(cases(() => 180), chirp, duration);
    const descending = matchScore(cases(p => chirp.pitchAt(1 - p)), chirp, duration);
    assert.ok(good >= 93 && good <= 100);
    assert.ok(good - flat >= 30 && good - descending >= 35);
    assert.equal(matchScore(cases(() => 0), chirp, duration), null);
  }
});
