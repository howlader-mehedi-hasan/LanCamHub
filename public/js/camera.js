'use strict';
const $ = id => document.getElementById(id);
const PRESETS = {
  low: { width: 854, height: 480, bitrate: 1200000 },
  medium: { width: 1280, height: 720, bitrate: 2500000 },
  high: { width: 1920, height: 1080, bitrate: 5000000 },
};
const key = new URLSearchParams(location.search).get('k') || '';
const deviceId = localStorage.getItem('lch-id') || (() => {
  const id = 'cam-' + Math.random().toString(36).slice(2, 10);
  localStorage.setItem('lch-id', id); // stable id = OBS URLs keep working after reloads
  return id;
})();
const canUseCamera = window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
const setupLink = `http://${location.hostname}:${location.port}/setup#k=${encodeURIComponent(key)}`;

let stream = null;       // local camera MediaStream (null = camera off)
let streaming = false;
let wakeLock = null;
const peers = new Map(); // viewerId -> { pc, sid, kind, state }

// ---------- settings ----------
const saved = JSON.parse(localStorage.getItem('lch-settings') || '{}');
$('name').value = saved.name || defaultName();
for (const id of ['facing', 'quality', 'fps']) if (saved[id]) $(id).value = saved[id];
const saveSettings = () => localStorage.setItem('lch-settings', JSON.stringify({
  name: $('name').value, facing: $('facing').value, quality: $('quality').value, fps: $('fps').value,
}));

function defaultName() {
  const ua = navigator.userAgent;
  const model = (ua.match(/Android [\d.]+; ([^;)]+)/) || [])[1];
  const base = /iPhone/.test(ua) ? 'iPhone' : /iPad|Macintosh/.test(ua) ? 'iPad' : model && model !== 'K' ? model : /Android/.test(ua) ? 'Android phone' : 'Camera';
  return `${base} ${deviceId.slice(-4)}`;
}

// ---------- signaling ----------
const socket = io({ autoConnect: false, auth: cb => cb({ role: 'camera', key, deviceId, name: $('name').value.trim() }) });

if (!key) showAlert('Missing access key. Scan the QR code shown on the PC dashboard again.');
else socket.connect();
if (!canUseCamera) {
  showAlert(`This browser cannot use the camera on this page. Open the link from the QR code in <b>Chrome</b> (Android) or <b>Safari</b> (iPhone), not inside a QR-scanner app.
    If you saw a security warning, follow the <a href="${setupLink}">certificate setup</a> first.`, true);
  $('camBtn').disabled = true;
}

socket.on('connect', () => { setConn('Connected', 'ok'); hideAlert(); report(); });
socket.on('disconnect', reason => {
  closeAllPeers();
  setConn(reason === 'io server disconnect' ? 'Disconnected' : 'Reconnecting…', 'warn');
});
socket.on('connect_error', e => {
  setConn('Not connected', 'err');
  showAlert(/key/i.test(e.message) ? e.message
    : `Cannot reach the PC (${e.message}). Check that the phone is on the same Wi-Fi as the PC, LAN Camera Hub is running, and Windows Firewall allows it. Retrying automatically…`);
});
socket.on('kicked', msg => {
  stopCamera();
  showAlert(`${msg}<br><button class="btn" onclick="socket.connect()">Reconnect</button>`, true);
});
socket.on('viewer-join', ({ viewerId, kind }) => createPeer(viewerId, kind));
socket.on('viewer-leave', ({ viewerId }) => closePeer(viewerId));
socket.on('signal', async ({ from, data = {} }) => {
  const p = peers.get(from);
  if (!p || data.sid !== p.sid) return; // stale message from an older connection
  try {
    if (data.sdp?.type === 'answer') await p.pc.setRemoteDescription(data.sdp);
    else if (data.candidate) await p.pc.addIceCandidate(data.candidate);
  } catch (e) { console.warn('Signaling error:', e); }
});
socket.on('set-quality', ({ quality, fps }) => { // changed from the PC dashboard
  if (PRESETS[quality]) $('quality').value = quality;
  if ([15, 24, 30].includes(fps)) $('fps').value = String(fps);
  saveSettings();
  if (stream) restartCamera(); else report();
});

function report() {
  if (socket.connected) socket.emit('update', { name: $('name').value.trim(), streaming, info: streamInfo() });
}

function streamInfo() {
  const s = stream?.getVideoTracks()[0]?.getSettings() || {};
  return {
    quality: $('quality').value, fpsSetting: Number($('fps').value), width: s.width, height: s.height,
    fps: s.frameRate ? Math.round(s.frameRate) : undefined, facing: $('facing').value, audio: !!stream?.getAudioTracks().length,
  };
}

// ---------- WebRTC (one peer connection per viewer: dashboard preview, each OBS source) ----------
function createPeer(viewerId, kind) {
  closePeer(viewerId);
  if (!streaming || !stream) return;
  const sid = Math.random().toString(36).slice(2);
  const pc = new RTCPeerConnection({ iceServers: [] }); // LAN only: no STUN/TURN, nothing leaves the network
  const peer = { pc, sid, kind, state: 'new' };
  peers.set(viewerId, peer);
  for (const t of stream.getTracks()) pc.addTrack(t, stream);
  preferH264(pc);
  pc.onicecandidate = e => { if (e.candidate) socket.emit('signal', { to: viewerId, data: { sid, candidate: e.candidate } }); };
  pc.onconnectionstatechange = () => {
    peer.state = pc.connectionState;
    if (peer.state === 'failed') closePeer(viewerId); // the viewer reconnects by itself
    renderStatus();
  };
  (async () => {
    try {
      await pc.setLocalDescription(await pc.createOffer());
      applyBitrate(pc);
      socket.emit('signal', { to: viewerId, data: { sid, sdp: pc.localDescription } });
    } catch (e) {
      showAlert('WebRTC connection failed: ' + e.message);
    }
  })();
}

function closePeer(viewerId) {
  const p = peers.get(viewerId);
  if (!p) return;
  p.pc.close();
  peers.delete(viewerId);
  renderStatus();
}

function closeAllPeers() { for (const id of [...peers.keys()]) closePeer(id); }

// Phones have hardware H.264 encoders: lower CPU, heat and battery use than VP8.
function preferH264(pc) {
  try {
    if (!RTCRtpSender.getCapabilities?.('video')?.codecs.some(c => c.mimeType === 'video/H264')) return;
    const codecs = RTCRtpReceiver.getCapabilities('video').codecs;
    const sorted = [...codecs.filter(c => c.mimeType === 'video/H264'), ...codecs.filter(c => c.mimeType !== 'video/H264')];
    for (const t of pc.getTransceivers()) if (t.sender.track?.kind === 'video' && t.setCodecPreferences) t.setCodecPreferences(sorted);
  } catch { /* browser default codec is fine */ }
}

function applyBitrate(pc) {
  const { bitrate } = PRESETS[$('quality').value];
  for (const s of pc.getSenders()) {
    if (s.track?.kind !== 'video') continue;
    const params = s.getParameters();
    if (!params.encodings?.length) continue;
    params.encodings[0].maxBitrate = bitrate;
    params.encodings[0].maxFramerate = Number($('fps').value);
    s.setParameters(params).catch(() => {});
  }
}

// ---------- camera ----------
function constraints() {
  const p = PRESETS[$('quality').value];
  const fps = Number($('fps').value);
  return {
    video: { facingMode: { ideal: $('facing').value }, width: { ideal: p.width }, height: { ideal: p.height }, frameRate: { ideal: fps, max: fps } },
    audio: $('mic').checked ? { echoCancellation: true, noiseSuppression: true } : false,
  };
}

async function openCamera() {
  try {
    return await navigator.mediaDevices.getUserMedia(constraints());
  } catch (e) {
    if (e.name !== 'OverconstrainedError') throw e;
    const c = constraints(); // camera can't do the requested mode: let the browser pick
    c.video = { facingMode: c.video.facingMode };
    return navigator.mediaDevices.getUserMedia(c);
  }
}

// Only ever called from a user action (button/setting) or to resume a camera the user already enabled.
async function startCamera() {
  stopTracks(); // Android can't open two cameras at once
  $('camBtn').disabled = true;
  try {
    stream = await openCamera();
  } catch (e) {
    stream = null;
    showAlert(cameraError(e));
    return false;
  } finally {
    $('camBtn').disabled = !canUseCamera;
    renderStatus();
  }
  hideAlert();
  for (const t of stream.getTracks()) t.onended = () => { if (document.visibilityState === 'visible') restartCamera(); };
  $('preview').srcObject = stream;
  $('preview').classList.toggle('mirror', $('facing').value === 'user');
  renderStatus();
  report();
  return true;
}

async function restartCamera() {
  const kinds = () => (stream ? stream.getTracks().map(t => t.kind).sort().join() : '');
  const before = kinds();
  if (!(await startCamera())) { if (streaming) stopStreaming(); return; }
  if (!streaming) return;
  if (kinds() === before) {
    // same tracks (camera flip, resolution change): swap them in without reconnecting
    for (const p of peers.values()) {
      for (const t of p.pc.getTransceivers()) {
        const track = stream.getTracks().find(x => x.kind === t.receiver.track.kind);
        if (track) t.sender.replaceTrack(track).catch(() => {});
      }
      applyBitrate(p.pc);
    }
  } else {
    for (const [viewerId, p] of [...peers]) createPeer(viewerId, p.kind); // mic toggled: renegotiate
  }
  report();
}

function stopTracks() { stream?.getTracks().forEach(t => { t.onended = null; t.stop(); }); }

function stopCamera() {
  if (streaming) stopStreaming();
  stopTracks();
  stream = null;
  $('preview').srcObject = null;
  renderStatus();
  report();
}

function cameraError(e) {
  switch (e.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera permission was denied. To allow it: <b>Android Chrome</b> – tap the icon left of the address → Permissions → Camera/Microphone → Allow. <b>iPhone</b> – Settings › Safari › Camera (and Microphone) → Allow, or tap "aA" in the address bar → Website Settings. Then tap "Enable camera" again.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return $('mic').checked ? 'No camera or microphone was found. Try again with "Send microphone audio" turned off.' : 'No camera was found on this device.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera is being used by another app or browser tab. Close it and tap "Enable camera" again.';
    default:
      return 'Could not start the camera: ' + e.message;
  }
}

// ---------- streaming ----------
function startStreaming() {
  if (!stream) return;
  streaming = true;
  keepAwake();
  renderStatus();
  report(); // the PC dashboard and OBS now request the stream (viewer-join)
}

function stopStreaming() {
  streaming = false;
  closeAllPeers();
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  renderStatus();
  report();
}

async function keepAwake() { // screen sleep would pause the camera
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (streaming) keepAwake();
  if (stream?.getTracks().some(t => t.readyState === 'ended')) restartCamera(); // system stopped the camera in background
});

// ---------- UI ----------
$('camBtn').onclick = () => (stream ? stopCamera() : startCamera());
$('startBtn').onclick = startStreaming;
$('stopBtn').onclick = stopStreaming;
for (const id of ['facing', 'quality', 'fps', 'mic']) $(id).onchange = () => { saveSettings(); if (stream) restartCamera(); };
$('name').onchange = () => { saveSettings(); report(); };

function renderStatus() {
  $('camBtn').textContent = stream ? 'Turn camera off' : 'Enable camera';
  $('startBtn').disabled = !stream || streaming;
  $('stopBtn').disabled = !streaming;
  $('stStream').textContent = streaming ? 'On' : 'Off';
  $('previewOverlay').classList.toggle('hidden', !!stream);
  const live = [...peers.values()].filter(p => p.state === 'connected');
  $('stRecv').textContent = live.length
    ? 'Yes – ' + [...new Set(live.map(p => (p.kind === 'obs' ? 'OBS' : 'Dashboard')))].join(' + ')
    : streaming ? 'Waiting for PC…' : 'No';
  $('stRecv').style.color = live.length ? 'var(--ok)' : '';
}

function setConn(text, cls) {
  $('connPill').textContent = text;
  $('connPill').className = 'pill ' + cls;
  $('stServer').textContent = text;
}
function showAlert(html, sticky) { $('alert').innerHTML = html; $('alert').dataset.sticky = sticky ? '1' : ''; $('alert').classList.remove('hidden'); }
function hideAlert() { if (!$('alert').dataset.sticky || canUseCamera) $('alert').classList.add('hidden'); }
renderStatus();
