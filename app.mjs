import { PRESETS, makeChirp, makeSamples, matchScore, pairKind, referenceFrames, sliderMass } from './signal.mjs';
import { makePlot } from './plot.mjs';
import { startCapture, startLevelCheck, stopStream } from './capture.mjs';
import { strings } from './i18n.mjs';

const $ = id => document.getElementById(id);
const STORAGE = 'chirp-lab-session-v1';
const LANGUAGE = 'chirp-lab-language-v1';
const activePhases = ['calibrate', 'go', 'recording'];
const nameField = $('name');
const level = $('level');
const record = $('record');
const micCheck = $('mic-check');
const referencePlot = makePlot($('reference').querySelector('canvas'));
const voicePlot = makePlot($('voice').querySelector('canvas'));

function stored(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function emptySession() {
  return { masses: null, players: [] };
}

function restore() {
  try {
    const saved = JSON.parse(stored(STORAGE));
    if (!Array.isArray(saved?.masses) || saved.masses.length !== 2 ||
      saved.masses.some(mass => !Number.isFinite(mass) || mass < 1 || mass > 100)) return emptySession();
    const seen = new Set();
    const players = Array.isArray(saved.players) ? saved.players.filter(player => {
      if (!Number.isSafeInteger(player?.id) || player.id < 1 || seen.has(player.id) ||
        typeof player.name !== 'string' || !player.name.trim() ||
        !Array.isArray(player.scores) || ![1, 2].includes(player.scores.length) ||
        player.scores.some(score => !Number.isInteger(score) || score < 0 || score > 100)) return false;
      seen.add(player.id);
      player.name = player.name.trim().slice(0, 24);
      return true;
    }) : [];
    return { masses: saved.masses, players };
  } catch {
    return emptySession();
  }
}

let language = stored(LANGUAGE) === 'en' ? 'en' : 'it';
let session = restore();
let storageFailed = false;
let chirp;
let targetFrames = [];
let voiceFrames = [];
let phase = 'ready';
let result = null;
let retryId = null;
let audioContext;
let playbackBuffer;
let sourceNode = null;
let listenPending = false;
let playbackError = false;
let cursorFrame = 0;
let cursorTime;
let captureStop;
let levelStop;
let levelPending = false;
let requestToken = 0;

const tr = key => strings[language][key];
const rowById = id => session.players.find(player => player.id === id);
const show = (element, visible) => { element.hidden = !visible; };
const formatMass = mass => mass.toLocaleString(language, { maximumFractionDigits: 2 });
const describeMasses = masses => masses.map(formatMass).join(' + ') + ' M☉';
const capturing = () => activePhases.includes(phase);
const busy = () => capturing() || phase === 'requestMic' || listenPending || sourceNode !== null ||
  levelPending || Boolean(levelStop);

function save() {
  try {
    localStorage.setItem(STORAGE, JSON.stringify(session));
    storageFailed = false;
  } catch {
    storageFailed = true;
  }
}

const missions = PRESETS.map(masses => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'mission';
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  const label = document.createElement('strong');
  const detail = document.createElement('span');
  detail.className = 'mass';
  button.append(canvas, label, detail);
  button.addEventListener('click', () => begin(masses));
  $('missions').append(button);
  return { masses, label, detail, draw: makePlot(canvas), frames: referenceFrames(makeChirp(masses)) };
});

function sliderValues() {
  return [1, 2].map(index => sliderMass($('mass-' + index).value));
}

function renderSliders() {
  sliderValues().forEach((value, index) => {
    $('mass-out-' + (index + 1)).value = formatMass(value) + ' M☉';
  });
}

function updateStatus() {
  let message = phase;
  if (playbackError) message = 'audioError';
  if (sourceNode) message = 'listening';
  if (levelPending) message = 'requestMic';
  if (levelStop) message = 'checkingMic';
  $('status').textContent = tr(message) +
    (storageFailed ? ' ' + tr('storageError') : '');
}

function setPhase(value) {
  if (phase === value) return;
  playbackError = false;
  phase = value;
  renderControls();
}

function renderControls() {
  const displayingResult = phase === 'result' && result;
  const activeRetry = rowById(retryId);
  const allowResultRetry = displayingResult && displayingResult.player.scores.length === 1;
  const buttonLabel = capturing() ? tr('finish') :
    phase === 'noVoice' || allowResultRetry ? tr('retry') : 'REC';
  record.textContent = buttonLabel;
  record.dataset.mode = buttonLabel === 'REC' ? 'record' : 'action';
  record.disabled = (busy() && !capturing()) || Boolean(displayingResult && !allowResultRetry);
  nameField.disabled = busy() || Boolean(displayingResult);
  show(nameField, !activeRetry);
  show($('name-label'), !activeRetry);
  $('retry-player').textContent = activeRetry?.name ?? '';
  show($('retry-player'), Boolean(activeRetry));
  $('retry-select').disabled = busy();
  $('retry-later').disabled = busy() || !$('retry-select').value;
  $('listen').disabled = busy();
  micCheck.disabled = busy() && !levelStop;
  micCheck.textContent = tr(levelStop ? 'stopMic' : 'checkMic');
  show(micCheck, !displayingResult && !capturing());
  $('listen').textContent = tr(displayingResult || phase === 'retryReady' ? 'listenAgain' : 'listen');
  show($('reference'), !capturing());
  show($('voice'), capturing() || Boolean(displayingResult));
  show($('score'), Boolean(displayingResult));
  $('score').textContent = displayingResult ? displayingResult.score + '%' : '';
  show($('next'), Boolean(displayingResult) || Boolean(activeRetry && !busy()));
  updateStatus();
}

function voiceDuration() {
  return voiceFrames.at(-1)?.time ?? 0;
}

function graphScale() {
  // The result uses one time axis for both panels, including unusually long attempts.
  return Math.max(2, Math.ceil(Math.max(chirp.duration, voiceDuration()) * 2) / 2);
}

function drawGraphs() {
  if (!chirp) return;
  const scale = graphScale();
  referencePlot(targetFrames, scale, language, { cursor: cursorTime });
  voicePlot(voiceFrames, scale, language);
}

function drawMissions() {
  for (const mission of missions) mission.draw(mission.frames, 2.15, language, { compact: true });
}

function renderBoard() {
  const list = $('standings');
  list.replaceChildren();
  const best = player => Math.max(...player.scores);
  const ordered = session.players.slice().sort((a, b) => best(b) - best(a) || a.id - b.id);
  for (const player of ordered) {
    const item = document.createElement('li');
    const line = document.createElement('div');
    const label = document.createElement('span');
    const value = document.createElement('strong');
    label.textContent = player.name;
    value.textContent = best(player) + '%';
    line.append(label, value);
    item.append(line);
    list.append(item);
  }
  show($('empty-board'), !ordered.length);
  const eligible = ordered.filter(player => player.scores.length === 1);
  const select = $('retry-select');
  const previous = select.value;
  select.replaceChildren(new Option(tr('retryPlaceholder'), ''));
  for (const player of eligible) select.add(new Option(player.name, String(player.id)));
  if (eligible.some(player => String(player.id) === previous)) select.value = previous;
  show($('later'), eligible.length > 0);
}

function render() {
  document.documentElement.lang = language;
  $('language').value = language;
  for (const element of document.querySelectorAll('[data-text]')) {
    element.textContent = tr(element.dataset.text);
  }
  $('fullscreen').textContent = tr(document.fullscreenElement ? 'exitFullscreen' : 'fullscreen');
  $('missions').setAttribute('aria-label', tr('events'));
  $('reference').querySelector('canvas').setAttribute('aria-label', tr('reference'));
  $('voice').querySelector('canvas').setAttribute('aria-label', tr('voice'));
  for (const mission of missions) {
    mission.label.textContent = tr(pairKind(mission.masses));
    mission.detail.textContent = describeMasses(mission.masses);
  }
  renderSliders();
  show($('choose'), !session.masses);
  show($('game'), Boolean(session.masses));
  if (session.masses) {
    $('event-title').textContent = tr(pairKind(session.masses));
    $('event-masses').textContent = describeMasses(session.masses);
  }
  renderBoard();
  renderControls();
  drawGraphs();
  drawMissions();
}

function stopAudio() {
  cancelAnimationFrame(cursorFrame);
  cursorTime = undefined;
  if (sourceNode) {
    const node = sourceNode;
    sourceNode = null;
    node.onended = null;
    node.stop();
    node.disconnect();
  }
}

function resetAttempt() {
  requestToken += 1;
  captureStop?.(false);
  captureStop = undefined;
  levelStop?.(false);
  levelStop = undefined;
  levelPending = false;
  listenPending = false;
  playbackError = false;
  stopAudio();
  level.value = 0;
  retryId = null;
  result = null;
  voiceFrames = [];
  nameField.value = '';
  phase = 'ready';
}

function begin(masses) {
  resetAttempt();
  session = { masses: [...masses], players: [] };
  chirp = makeChirp(masses);
  playbackBuffer = undefined;
  targetFrames = referenceFrames(chirp);
  save();
  render();
  $('listen').focus();
}

async function getAudioContext() {
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext) throw new Error('Web Audio unavailable');
  audioContext ??= new AudioContext();
  if (audioContext.state !== 'running') await audioContext.resume();
  return audioContext;
}

function requestMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone unavailable');
  return navigator.mediaDevices.getUserMedia({
    audio: { channelCount: { ideal: 1 }, echoCancellation: true, noiseSuppression: false, autoGainControl: false },
    video: false,
  });
}

async function checkMicrophone() {
  if (levelStop) {
    levelStop();
    return;
  }
  if (busy() || phase === 'result') return;
  const token = ++requestToken;
  levelPending = true;
  playbackError = false;
  renderControls();
  let stream;
  try {
    const context = await getAudioContext();
    if (token !== requestToken) return;
    stream = await requestMicrophone();
    if (token !== requestToken) {
      stopStream(stream);
      return;
    }
    if (phase === 'micError') phase = retryId ? 'retryReady' : 'ready';
    levelStop = startLevelCheck(context, stream, value => { level.value = value; }, () => {
      levelStop = undefined;
      level.value = 0;
      renderControls();
    });
  } catch {
    stopStream(stream);
    if (token === requestToken) phase = 'micError';
  } finally {
    if (token === requestToken) {
      levelPending = false;
      renderControls();
    }
  }
}

async function listen() {
  if (busy() || !chirp) return;
  const token = requestToken;
  listenPending = true;
  playbackError = false;
  renderControls();
  try {
    const context = await getAudioContext();
    if (token !== requestToken) return;
    if (!playbackBuffer) {
      const samples = makeSamples(chirp, context.sampleRate);
      playbackBuffer = context.createBuffer(1, samples.length, context.sampleRate);
      playbackBuffer.getChannelData(0).set(samples);
    }
    const node = context.createBufferSource();
    node.buffer = playbackBuffer;
    node.connect(context.destination);
    const started = context.currentTime;
    node.start(started);
    sourceNode = node;
    node.onended = () => {
      if (sourceNode !== node) return;
      sourceNode = null;
      node.disconnect();
      cancelAnimationFrame(cursorFrame);
      cursorTime = undefined;
      renderControls();
      drawGraphs();
    };
    let drawn = -1;
    const animate = () => {
      const elapsed = context.currentTime - started;
      if (elapsed - drawn > .033) {
        cursorTime = elapsed;
        referencePlot(targetFrames, graphScale(), language, { cursor: cursorTime });
        drawn = elapsed;
      }
      if (sourceNode === node) cursorFrame = requestAnimationFrame(animate);
    };
    cursorFrame = requestAnimationFrame(animate);
  } catch {
    if (token === requestToken) playbackError = true;
  } finally {
    if (token === requestToken) {
      listenPending = false;
      renderControls();
    }
  }
}

function prepareRetry(player) {
  if (!player || player.scores.length !== 1 || busy()) return;
  retryId = player.id;
  playbackError = false;
  nameField.value = player.name;
  result = null;
  voiceFrames = [];
  phase = 'retryReady';
  $('later').open = false;
  renderControls();
  drawGraphs();
  record.focus();
}

async function attempt() {
  if (capturing()) {
    captureStop?.();
    return;
  }
  if (busy() || !chirp) return;
  if (phase === 'result') {
    if (result.player.scores.length !== 1) return;
    prepareRetry(result.player);
  }
  const name = rowById(retryId)?.name ?? nameField.value.trim();
  if (!name) {
    setPhase('nameNeeded');
    nameField.focus();
    return;
  }

  const token = ++requestToken;
  setPhase('requestMic');
  let stream;
  try {
    const context = await getAudioContext();
    if (token !== requestToken) return;
    stream = await requestMicrophone();
    if (token !== requestToken) {
      stopStream(stream);
      return;
    }
    voiceFrames = [];
    setPhase('calibrate');
    drawGraphs();
    captureStop = startCapture(context, stream, {
      level: value => { level.value = value; },
      phase: setPhase,
      frame: frames => {
        voiceFrames = frames;
        drawGraphs();
      },
      finish: frames => finish(frames, name),
    });
  } catch {
    stopStream(stream);
    if (token === requestToken) setPhase('micError');
  }
}

function finish(frames, name) {
  captureStop = undefined;
  level.value = 0;
  voiceFrames = frames;
  const score = matchScore(frames, chirp, voiceDuration());
  if (score === null) {
    voiceFrames = [];
    setPhase('noVoice');
    drawGraphs();
    return;
  }
  let player = rowById(retryId);
  if (!player) {
    const id = session.players.reduce((largest, entry) => Math.max(largest, entry.id), 0) + 1;
    player = { id, name, scores: [] };
    session.players.push(player);
  }
  player.scores.push(score);
  result = { player, score };
  retryId = player.id;
  save();
  renderBoard();
  setPhase('result');
  drawGraphs();
}

$('language').addEventListener('change', event => {
  language = event.currentTarget.value === 'en' ? 'en' : 'it';
  try {
    localStorage.setItem(LANGUAGE, language);
  } catch {
    // Translation still works when storage is disabled.
  }
  render();
});
$('fullscreen').hidden = !document.fullscreenEnabled;
$('fullscreen').addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    $('fullscreen').hidden = true;
  }
});
document.addEventListener('fullscreenchange', () => {
  $('fullscreen').textContent = tr(document.fullscreenElement ? 'exitFullscreen' : 'fullscreen');
});
const resize = new ResizeObserver(() => {
  drawGraphs();
  drawMissions();
});
for (const canvas of document.querySelectorAll('canvas')) resize.observe(canvas);

for (const index of [1, 2]) $('mass-' + index).addEventListener('input', renderSliders);
$('custom-start').addEventListener('click', () => begin(sliderValues()));
$('listen').addEventListener('click', listen);
micCheck.addEventListener('click', checkMicrophone);
record.addEventListener('click', attempt);
$('next').addEventListener('click', () => {
  resetAttempt();
  renderControls();
  drawGraphs();
  nameField.focus();
});
$('retry-select').addEventListener('change', renderControls);
$('retry-later').addEventListener('click', () => prepareRetry(rowById(Number($('retry-select').value))));
$('reset').addEventListener('click', () => {
  if (session.players.length && !window.confirm(tr('confirmReset'))) return;
  resetAttempt();
  session = emptySession();
  chirp = undefined;
  playbackBuffer = undefined;
  targetFrames = [];
  $('session-menu').open = false;
  save();
  render();
  $('missions').querySelector('button').focus();
});
window.addEventListener('pagehide', () => {
  if (!busy()) return;
  resetAttempt();
  renderControls();
  drawGraphs();
});
if (session.masses) {
  chirp = makeChirp(session.masses);
  targetFrames = referenceFrames(chirp);
}
render();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {
    // A localhost server serves the complete app even with service workers disabled.
  });
}

// Paint once per layout change. The classroom display stays still during play.
function paintBinary() {
  const canvas = $('binary-art');
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const ratio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const narrow = matchMedia('(max-width: 650px)').matches;
  const cx = width * (narrow ? .54 : .76);
  const cy = height * .48;
  const unit = Math.min(width * (narrow ? .26 : .16), height * .47);
  for (let i = 1; i <= 105; i++) {
    const x = ((i * 197 + i * i * 19) % 997) / 997 * width;
    const y = ((i * 89 + i * i * 7) % 571) / 571 * height;
    ctx.fillStyle = 'rgba(217,227,255,' + (.13 + (i % 5) * .075) + ')';
    ctx.fillRect(x, y, i % 4 === 0 ? 2 : 1, 1.5);
  }
  ctx.translate(cx, cy);
  ctx.scale(unit, unit);
  ctx.rotate(-.27);
  for (let ring = 1; ring <= 7; ring++) {
    ctx.strokeStyle = 'rgba(175,168,250,' + (.22 - ring * .022) + ')';
    ctx.lineWidth = .006;
    ctx.beginPath();
    ctx.ellipse(0, 0, .66 + ring * .18, .16 + ring * .11, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  function body(x, y, radius, hue) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(radius, radius);
    const halo = ctx.createRadialGradient(0, 0, .35, 0, 0, 1.9);
    halo.addColorStop(0, 'hsl(' + hue + ' 90% 75% / .85)');
    halo.addColorStop(.5, 'hsl(' + hue + ' 90% 62% / .26)');
    halo.addColorStop(1, 'transparent');
    ctx.fillStyle = halo;
    ctx.fillRect(-2,-2,4,4);
    ctx.fillStyle = '#090b19';
    ctx.strokeStyle = 'hsl(' + hue + ' 100% 83%)';
    ctx.lineWidth = .035;
    ctx.beginPath();
    ctx.arc(0, 0, .63, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    for (let i = 0; i < 5; i++) {
      ctx.lineWidth = .022 + i * .004;
      ctx.beginPath();
      ctx.ellipse(0, 0, 1.05 + i * .085, .12 + i * .035, 0, -.30, Math.PI * 1.10);
      ctx.stroke();
    }
    ctx.restore();
  }
  body(.65, -.10, .35, 173);
  body(-.39, .13, .72, 32);
}
new ResizeObserver(paintBinary).observe($('binary-art'));
