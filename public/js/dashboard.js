'use strict';
const $ = id => document.getElementById(id);
const socket = io({ auth: { role: 'admin' } });

let info = null;          // { port, addresses, joinKey, viewKey }
let devices = [];
let obsSelected = null;
let qrMode = 'camera';
const cards = new Map();  // deviceId -> { el, video, rtcState }
const paused = new Set(); // deviceIds whose preview is paused (saves CPU/bandwidth)

const receiver = new CameraReceiver(socket, {
  onTrack(id, stream) {
    const c = cards.get(id);
    if (c && c.video.srcObject !== stream) { c.video.srcObject = stream; c.video.play().catch(() => {}); }
  },
  onState(id, state) {
    const c = cards.get(id);
    if (c) { c.rtcState = state; updateCard(id); }
  },
});

// ---------- server connection ----------
socket.on('connect', () => { setServer(true); hideAlert(); });
socket.on('disconnect', () => { setServer(false); receiver.closeAll(); });
socket.on('connect_error', e => {
  setServer(false);
  showAlert(/xhr poll|websocket/.test(e.message)
    ? 'Cannot reach the LAN Camera Hub server. Is start.bat still running? It will reconnect automatically.'
    : e.message);
});
socket.on('info', i => { info = i; renderInfo(); });
socket.on('devices', d => {
  devices = d.list;
  obsSelected = d.obsSelected;
  renderDevices();
  renderObs();
  syncPreviews();
});

function setServer(online) {
  for (const el of [$('serverStatus'), $('kvStatus')]) {
    el.textContent = online ? 'Online' : 'Offline';
    el.className = 'pill ' + (online ? 'ok' : 'err');
  }
}

// ---------- URLs ----------
const currentIp = () => {
  const list = info?.addresses || [];
  return (list.find(a => a.address === localStorage.getItem('lch-ip')) || list[0])?.address;
};
const cameraUrl = () => currentIp() && `https://${currentIp()}:${info.port}/camera?k=${info.joinKey}`;
// key is in the #fragment, so it is never sent over plain HTTP
const setupUrl = () => currentIp() && `http://${currentIp()}:${info.port}/setup#k=${info.joinKey}`;
const obsUrl = device => `http://127.0.0.1:${info.port}/obs?device=${encodeURIComponent(device)}&k=${info.viewKey}`;

function renderInfo() {
  const sel = $('ipSelect');
  sel.innerHTML = '';
  for (const a of info.addresses) sel.add(new Option(`${a.address}  (${a.name})`, a.address));
  if (!info.addresses.length) {
    sel.add(new Option('No network', ''));
    showAlert('No network connection detected. Connect this PC to the same Wi-Fi or Ethernet network as your phone. The address will update automatically.');
  }
  sel.value = currentIp() || '';
  if (document.activeElement !== $('portInput')) $('portInput').value = info.port;
  renderQr();
  renderObs();
}

function renderQr() {
  const url = info && (qrMode === 'camera' ? cameraUrl() : setupUrl());
  $('mobileUrl').value = url || '';
  $('qr').classList.toggle('hidden', !url);
  if (url) $('qr').src = '/api/qr?text=' + encodeURIComponent(url);
  $('qrHint').textContent = qrMode === 'camera'
    ? 'Scan with your phone camera, then open the link in Chrome (Android) or Safari (iPhone).'
    : 'One-time setup: install the certificate so the phone trusts this PC without security warnings.';
  $('tabCamera').classList.toggle('active', qrMode === 'camera');
  $('tabSetup').classList.toggle('active', qrMode === 'setup');
}

$('tabCamera').onclick = () => { qrMode = 'camera'; renderQr(); };
$('tabSetup').onclick = () => { qrMode = 'setup'; renderQr(); };
$('ipSelect').onchange = e => { localStorage.setItem('lch-ip', e.target.value); renderQr(); renderObs(); };
$('copyMobile').onclick = e => copy($('mobileUrl').value, e.target);

$('applyPort').onclick = async () => {
  const port = Number($('portInput').value);
  if (port === info.port) return;
  if (!confirm(`Switch to port ${port}? Connected phones will be disconnected and must scan the new QR code. OBS URLs must be updated too.`)) return;
  try {
    const r = await fetch('/api/port', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ port }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    location.href = `${location.protocol}//${location.hostname}:${j.port}/`;
  } catch (e) {
    showAlert('Could not change port: ' + e.message);
    $('portInput').value = info.port;
  }
};

// ---------- camera cards ----------
function syncPreviews() {
  for (const d of devices) {
    const want = d.streaming && !paused.has(d.id);
    if (want && !receiver.watching(d.id)) receiver.watch(d.id);
    if (!want && receiver.watching(d.id)) { receiver.unwatch(d.id); clearVideo(d.id); }
  }
  for (const id of [...receiver.peers.keys()]) if (!devices.some(d => d.id === id)) receiver.close(id);
}

function clearVideo(id) {
  const c = cards.get(id);
  if (c) { c.video.srcObject = null; c.rtcState = null; }
}

function renderDevices() {
  $('deviceCount').textContent = devices.length;
  $('noDevices').classList.toggle('hidden', devices.length > 0);
  for (const [id, c] of cards) if (!devices.some(d => d.id === id)) { c.el.remove(); cards.delete(id); paused.delete(id); }
  for (const d of devices) {
    if (!cards.has(d.id)) createCard(d.id);
    updateCard(d.id);
  }
}

function createCard(id) {
  const el = $('deviceTpl').content.firstElementChild.cloneNode(true);
  const q = sel => el.querySelector(sel);
  const video = q('video');
  const card = { el, video, rtcState: null };
  cards.set(id, card);
  $('devices').append(el);

  video.addEventListener('resize', () => { updateCard(id); renderObs(); });
  const sendQuality = () => socket.emit('set-quality', { id, quality: q('.d-quality').value, fps: Number(q('.d-fps').value) });
  q('.d-quality').onchange = sendQuality;
  q('.d-fps').onchange = sendQuality;
  q('.d-preview').onclick = () => { paused.has(id) ? paused.delete(id) : paused.add(id); syncPreviews(); updateCard(id); };
  q('.d-audio').onclick = () => { video.muted = !video.muted; updateCard(id); };
  q('.d-full').onclick = () => video.requestFullscreen?.().catch(() => {});
  q('.d-obs').onclick = e => copy(obsUrl(id), e.target);
  q('.d-kick').onclick = () => {
    const d = devices.find(x => x.id === id);
    if (confirm(`Disconnect "${d?.name}"? The phone will stop streaming.`)) socket.emit('kick', id);
  };
}

function updateCard(id) {
  const c = cards.get(id);
  const d = devices.find(x => x.id === id);
  if (!c || !d) return;
  const q = sel => c.el.querySelector(sel);
  const live = c.rtcState === 'connected';

  let badge = ['Idle', ''], overlay = 'Connected. Waiting for the phone to start streaming…';
  if (d.streaming && paused.has(id)) { badge = ['Streaming', 'ok']; overlay = 'Preview paused'; }
  else if (d.streaming && live) { badge = ['Live', 'ok']; overlay = ''; }
  else if (d.streaming && (c.rtcState === 'failed' || c.rtcState === 'disconnected')) { badge = ['Reconnecting…', 'warn']; overlay = 'Connection interrupted. Reconnecting…'; }
  else if (d.streaming) { badge = ['Connecting…', 'warn']; overlay = 'Connecting to the phone…'; }

  q('.d-name').textContent = d.name;
  q('.d-badge').textContent = badge[0];
  q('.d-badge').className = 'badge d-badge ' + badge[1];
  q('.overlay').textContent = overlay;
  q('.overlay').classList.toggle('hidden', !overlay);
  const i = d.info || {};
  q('.d-meta').textContent = [d.ip, i.facing && (i.facing === 'user' ? 'front camera' : 'rear camera'),
    i.audio ? 'mic on' : 'mic off', d.obsViewers ? `in OBS ×${d.obsViewers}` : ''].filter(Boolean).join(' · ');
  const w = live && c.video.videoWidth ? c.video.videoWidth : i.width;
  const h = live && c.video.videoHeight ? c.video.videoHeight : i.height;
  q('.d-res').textContent = d.streaming && w ? `${w}×${h}${i.fps ? ` @ ${i.fps} fps` : ''}` : '';
  if (i.quality && document.activeElement !== q('.d-quality')) q('.d-quality').value = i.quality;
  if (i.fpsSetting && document.activeElement !== q('.d-fps')) q('.d-fps').value = String(i.fpsSetting);
  q('.d-preview').textContent = paused.has(id) ? 'Resume preview' : 'Pause preview';
  q('.d-audio').textContent = c.video.muted ? 'Unmute' : 'Mute';
  q('.d-audio').disabled = !i.audio;
}

// ---------- OBS ----------
$('obsDevice').onchange = e => socket.emit('select-obs', e.target.value || null);
$('copyObs').onclick = e => copy($('obsUrl').value, e.target);
$('previewObs').onclick = () => window.open($('obsUrl').value, '_blank', 'width=960,height=560');

function renderObs() {
  if (!info) return;
  const sel = $('obsDevice');
  sel.innerHTML = '';
  sel.add(new Option('— None —', ''));
  for (const d of devices) sel.add(new Option(d.name, d.id));
  if (obsSelected && !devices.some(d => d.id === obsSelected)) sel.add(new Option('(offline camera)', obsSelected));
  sel.value = obsSelected || '';

  $('obsUrl').value = obsUrl('selected');
  const ip = currentIp();
  $('obsLanUrl').textContent = ip ? `https://${ip}:${info.port}/obs?device=selected&k=${info.viewKey}` : '–';

  const d = devices.find(x => x.id === obsSelected);
  let status = ['Select a camera', ''];
  if (obsSelected && !d) status = ['Camera offline – OBS resumes when it reconnects', 'warn'];
  else if (d && !d.streaming) status = ['Camera connected, not streaming', 'warn'];
  else if (d && d.obsViewers) status = [`Sending to OBS (${d.obsViewers} output${d.obsViewers > 1 ? 's' : ''})`, 'ok'];
  else if (d) status = ['Ready – waiting for OBS to open the URL', ''];
  $('obsStatus').textContent = status[0];
  $('obsStatus').className = 'pill ' + status[1];

  const c = d && cards.get(d.id);
  const w = c?.video.videoWidth || d?.info?.width;
  const h = c?.video.videoHeight || d?.info?.height;
  $('obsRes').textContent = d?.streaming && w ? `${w}×${h}${d.info.fps ? ` @ ${d.info.fps} fps` : ''}` : '–';
  $('obsAspect').textContent = d?.streaming && w ? aspect(w, h) : '–';
  $('obsAudio').textContent = d ? (d.info?.audio ? 'Phone microphone on' : 'Off (enable on the phone)') : '–';
}

function aspect(w, h) {
  const known = [[16, 9], [9, 16], [4, 3], [3, 4], [1, 1]].find(([a, b]) => Math.abs(w / h - a / b) < 0.02);
  return known ? `${known[0]}:${known[1]}` : `${(w / h).toFixed(2)}:1`;
}

// ---------- helpers ----------
async function copy(text, btn) {
  if (!text) return;
  try { await navigator.clipboard.writeText(text); } catch {
    const t = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(t); t.select(); document.execCommand('copy'); t.remove();
  }
  const label = btn.textContent;
  btn.textContent = 'Copied!';
  setTimeout(() => { btn.textContent = label; }, 1200);
}
function showAlert(msg) { $('alert').textContent = msg; $('alert').classList.remove('hidden'); }
function hideAlert() { $('alert').classList.add('hidden'); }
