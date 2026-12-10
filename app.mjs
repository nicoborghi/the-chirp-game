import { PRESETS, makeChirp, makeSamples, matchScore, pairKind, referenceFrames, sliderMass } from './signal.mjs';
import { makePlot } from './plot.mjs';
import { prepareTape, startCapture, startLevelCheck, stopStream } from './capture.mjs';
import { clearClips, loadClips, saveClip } from './voices.mjs';
import { strings } from './i18n.mjs';

const $ = id => document.getElementById(id);
const STORAGE = 'chirp-lab-session-v1';
const LANGUAGE = 'chirp-lab-language-v1';
const activePhases = ['calibrate', 'go', 'recording'];
const nameField = $('name');
const level = $('level');
const record = $('record');
const micCheck = $('mic-check');
const listenButton = $('listen');
const voiceButton = $('play-voice');
const fullscreenButton = $('fullscreen');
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
  return { masses: null, players: [], stamp: 0 };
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
    return { masses: saved.masses, players, stamp: Number.isSafeInteger(saved.stamp) ? saved.stamp : 0 };
  } catch {
    return emptySession();
  }
}

const pickLanguage = value => Object.hasOwn(strings, value) ? value : 'it';
let language = pickLanguage(stored(LANGUAGE));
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
let playingKey = null;
let voiceCursor;
// Recordings of the current session, keyed by session stamp, player and attempt.
const clips = new Map();
const decoded = new Map();
let listenPending = false;
let playbackError = false;
let cursorFrame = 0;
let cursorTime;
let captureStop;
let levelStop;
let levelPending = false;
let requestToken = 0;

const tr = key => strings[language][key];
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]);
const setIcon = (button, name) => button.querySelector('use').setAttribute('href', '#i-' + name);
const setLabel = (button, text) => { button.querySelector('span').textContent = text; };
const clipKey = (id, attempt) => session.stamp + ':' + id + ':' + attempt;
const rowById = id => session.players.find(player => player.id === id);
const show = (element, visible) => { element.hidden = !visible; };
const formatMass = mass => mass.toLocaleString(language, { maximumFractionDigits: 2 });
const describeMasses = masses => masses.map(formatMass).join(' + ') + ' M☉';
const capturing = () => activePhases.includes(phase);
const playBlocked = () => capturing() || phase === 'requestMic' || listenPending || levelPending ||
  Boolean(levelStop);
const busy = () => playBlocked() || sourceNode !== null;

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
  button.insertAdjacentHTML('beforeend', '<svg class="icon" aria-hidden="true"><use href="#i-arrow"/></svg>');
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
  if (sourceNode) message = playingKey === 'chirp' ? 'listening' : 'playingVoice';
  if (levelPending) message = 'requestMic';
  if (levelStop) message = 'checkingMic';
  const status = $('status');
  status.textContent = tr(message) + (storageFailed ? ' ' + tr('storageError') : '');
  status.dataset.tone = sourceNode ? 'play' :
    ['calibrate', 'go', 'recording', 'checkingMic'].includes(message) ? 'live' :
      ['noVoice', 'micError', 'audioError', 'nameNeeded'].includes(message) ? 'warn' :
        message === 'result' ? 'done' : '';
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
  record.dataset.mode = capturing() ? 'stop' : buttonLabel === 'REC' ? 'record' : 'action';
  record.disabled = (busy() && !capturing()) || Boolean(displayingResult && !allowResultRetry);
  nameField.disabled = playBlocked() || Boolean(displayingResult);
  show(nameField, !activeRetry);
  show($('name-label'), !activeRetry);
  $('retry-player').textContent = activeRetry?.name ?? '';
  show($('retry-player'), Boolean(activeRetry));
  $('retry-select').disabled = busy();
  $('retry-later').disabled = busy() || !$('retry-select').value;
  micCheck.disabled = busy() && !levelStop;
  setLabel(micCheck, tr(levelStop ? 'stopMic' : 'checkMic'));
  show(micCheck, !displayingResult && !capturing());
  listenButton.disabled = playBlocked() || !chirp;
  setLabel(listenButton, tr(playingKey === 'chirp' ? 'stop' :
    displayingResult || phase === 'retryReady' ? 'listenAgain' : 'listen'));
  show(voiceButton, Boolean(displayingResult && clips.has(displayingResult.key)));
  voiceButton.disabled = playBlocked();
  setLabel(voiceButton, tr(displayingResult && playingKey === displayingResult.key ? 'stop' : 'playVoice'));
  show($('reference'), !capturing());
  show($('voice'), capturing() || Boolean(displayingResult));
  show($('score'), Boolean(displayingResult));
  $('score').querySelector('strong').textContent = displayingResult ? displayingResult.score + '%' : '';
  show($('next'), Boolean(displayingResult) || Boolean(activeRetry && !busy()));
  updatePlayButtons();
  updateStatus();
}

// Play buttons keep their place in the DOM, so keyboard focus survives playback changes.
function updatePlayButtons() {
  const blocked = playBlocked();
  for (const [button, key] of [[listenButton, 'chirp'], [voiceButton, result?.key]]) {
    setIcon(button, playingKey === key ? 'stop' : 'play');
    button.toggleAttribute('data-playing', playingKey === key);
  }
  for (const item of $('standings').children) {
    if (Number(item.dataset.player) === retryId) item.setAttribute('aria-current', 'true');
    else item.removeAttribute('aria-current');
  }
  for (const button of $('standings').querySelectorAll('[data-clip]')) {
    const key = button.dataset.clip;
    button.hidden = !clips.has(key);
    button.disabled = blocked;
    button.setAttribute('aria-pressed', String(playingKey === key));
    setIcon(button, playingKey === key ? 'stop' : 'play');
  }
  show($('recordings-note'), clips.size > 0);
}

function voiceDuration() {
  return voiceFrames.at(-1)?.time ?? 0;
}

function graphScale() {
  // The result uses one time axis for both panels, including unusually long attempts.
  return Math.max(2, Math.ceil(Math.max(chirp.duration, voiceDuration()) * 2) / 2);
}

const referenceOptions = () => ({ cursor: cursorTime, marker: { time: chirp.peak, label: tr('merger') } });
const voiceOptions = () => ({ cursor: voiceCursor, trace: 'voice' });

function drawGraphs() {
  if (!chirp) return;
  const scale = graphScale();
  referencePlot(targetFrames, scale, language, referenceOptions());
  voicePlot(voiceFrames, scale, language, voiceOptions());
}

function drawMissions() {
  for (const mission of missions) mission.draw(mission.frames, 2.4, language, { compact: true });
}

function renderBoard() {
  const list = $('standings');
  list.replaceChildren();
  const best = player => Math.max(...player.scores);
  const ordered = session.players.slice().sort((a, b) => best(b) - best(a) || a.id - b.id);
  ordered.forEach((player, index) => {
    const item = document.createElement('li');
    item.dataset.player = player.id;
    const rank = document.createElement('span');
    rank.className = 'rank';
    rank.textContent = index + 1;
    const label = document.createElement('span');
    label.className = 'who';
    label.textContent = player.name;
    const takes = document.createElement('span');
    takes.className = 'takes';
    player.scores.forEach((score, attempt) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'take';
      button.dataset.clip = clipKey(player.id, attempt);
      button.title = fill(tr('playTake'), { name: player.name, n: attempt + 1, score });
      button.setAttribute('aria-label', button.title);
      button.insertAdjacentHTML('beforeend', '<svg class="icon" aria-hidden="true"><use href="#i-play"/></svg>' +
        (player.scores.length > 1 ? '<sup aria-hidden="true">' + (attempt + 1) + '</sup>' : ''));
      button.addEventListener('click', () => playClip(button.dataset.clip));
      takes.append(button);
    });
    const value = document.createElement('strong');
    value.className = 'best';
    value.textContent = best(player) + '%';
    item.append(rank, label, takes, value);
    list.append(item);
  });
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
  renderFullscreen();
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

function renderFullscreen() {
  const active = Boolean(document.fullscreenElement);
  const label = tr(active ? 'exitFullscreen' : 'fullscreen');
  fullscreenButton.setAttribute('aria-label', label);
  fullscreenButton.title = label;
  setIcon(fullscreenButton, active ? 'collapse' : 'expand');
}

function stopAudio() {
  cancelAnimationFrame(cursorFrame);
  cursorTime = undefined;
  voiceCursor = undefined;
  playingKey = null;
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

// A new session deletes the previous recordings, in memory and in the browser.
function forgetClips() {
  clips.clear();
  decoded.clear();
  clearClips().catch(() => {});
}

function begin(masses) {
  resetAttempt();
  forgetClips();
  session = { masses: [...masses], players: [], stamp: Date.now() };
  chirp = makeChirp(masses);
  playbackBuffer = undefined;
  targetFrames = referenceFrames(chirp);
  save();
  render();
  listenButton.focus();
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
    audio: { channelCount: { ideal: 1 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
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

function syncPlayback() {
  renderControls();
  drawGraphs();
}

// One sound at a time. Pressing the button of the sound that is playing stops it.
async function play(key, load, onFrame) {
  if (playingKey === key) {
    stopAudio();
    syncPlayback();
    return;
  }
  if (playBlocked()) return;
  stopAudio();
  const token = requestToken;
  listenPending = true;
  playbackError = false;
  renderControls();
  try {
    const context = await getAudioContext();
    const { buffer, offset = 0, length = buffer.duration - offset } = await load(context);
    if (token !== requestToken) return;
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(context.destination);
    const started = context.currentTime;
    node.start(started, offset, length);
    sourceNode = node;
    playingKey = key;
    node.onended = () => {
      if (sourceNode !== node) return;
      stopAudio();
      syncPlayback();
    };
    if (onFrame) {
      let drawn = -1;
      const animate = () => {
        if (sourceNode !== node) return;
        const elapsed = context.currentTime - started;
        if (elapsed - drawn > .033) {
          onFrame(elapsed);
          drawn = elapsed;
        }
        cursorFrame = requestAnimationFrame(animate);
      };
      cursorFrame = requestAnimationFrame(animate);
    }
  } catch {
    if (token === requestToken) playbackError = true;
  } finally {
    if (token === requestToken) listenPending = false;
    syncPlayback();
  }
}

function listen() {
  if (!chirp) return;
  play('chirp', context => {
    if (!playbackBuffer) {
      const samples = makeSamples(chirp, context.sampleRate);
      playbackBuffer = context.createBuffer(1, samples.length, context.sampleRate);
      playbackBuffer.getChannelData(0).set(samples);
    }
    return { buffer: playbackBuffer };
  }, elapsed => {
    cursorTime = elapsed;
    referencePlot(targetFrames, graphScale(), language, referenceOptions());
  });
}

function playClip(key) {
  const clip = clips.get(key);
  if (!clip) return;
  // The voice panel follows along when it shows the attempt being played.
  const follow = phase === 'result' && result?.key === key;
  play(key, context => {
    let buffer = decoded.get(key);
    if (!buffer) {
      buffer = context.createBuffer(1, clip.samples.length, clip.sampleRate);
      const data = buffer.getChannelData(0);
      for (let index = 0; index < data.length; index += 1) data[index] = clip.samples[index] / 32768;
      decoded.set(key, buffer);
    }
    return { buffer };
  }, follow ? elapsed => {
    voiceCursor = elapsed - clip.zero;
    voicePlot(voiceFrames, graphScale(), language, voiceOptions());
  } : undefined);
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
    const record = await prepareTape(context);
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
      finish: (frames, clip) => finish(frames, name, clip),
    }, record);
  } catch {
    stopStream(stream);
    if (token === requestToken) setPhase('micError');
  }
}

function finish(frames, name, clipReady) {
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
  const key = clipKey(player.id, player.scores.length - 1);
  result = { player, score, key };
  retryId = player.id;
  save();
  renderBoard();
  setPhase('result');
  drawGraphs();
  const owner = session;
  clipReady.then(clip => {
    if (!clip || session !== owner) return;
    clips.set(key, clip);
    saveClip(key, clip).catch(() => {});
    renderControls();
  });
}

$('language').addEventListener('change', event => {
  language = pickLanguage(event.currentTarget.value);
  try {
    localStorage.setItem(LANGUAGE, language);
  } catch {
    // Translation still works when storage is disabled.
  }
  render();
});
fullscreenButton.hidden = !document.fullscreenEnabled;
fullscreenButton.addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    fullscreenButton.hidden = true;
  }
});
document.addEventListener('fullscreenchange', renderFullscreen);
const resize = new ResizeObserver(() => {
  drawGraphs();
  drawMissions();
});
for (const canvas of document.querySelectorAll('canvas')) resize.observe(canvas);

for (const index of [1, 2]) $('mass-' + index).addEventListener('input', renderSliders);
$('custom-start').addEventListener('click', () => begin(sliderValues()));
listenButton.addEventListener('click', listen);
voiceButton.addEventListener('click', () => result && playClip(result.key));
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
  forgetClips();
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

const loadingSession = session;
loadClips().then(saved => {
  if (session !== loadingSession) return;
  for (const [key, clip] of saved) {
    if (String(key).startsWith(session.stamp + ':') && clip?.samples instanceof Int16Array && clip.sampleRate > 0) clips.set(key, clip);
  }
  renderControls();
}).catch(() => {
  // Without IndexedDB, recordings last until the page is reloaded.
});
document.fonts?.load('11px "JetBrains Mono"').then(() => {
  drawGraphs();
  drawMissions();
}).catch(() => {});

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
  body(.65, -.10, .35, 200);
  body(-.39, .13, .72, 265);
}
new ResizeObserver(paintBinary).observe($('binary-art'));
