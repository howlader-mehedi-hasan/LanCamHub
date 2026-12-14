'use strict';
// WebRTC signaling and device registry. Media never passes through the server:
// it only relays SDP offers/answers and ICE candidates between a phone and its viewers.
const { safeEqual, normalizeIp } = require('./access');

const ID_RE = /^[\w-]{6,64}$/;
const QUALITIES = ['low', 'medium', 'high'];
const FPS = [15, 24, 30];
const clean = (s, max = 40) => String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);
const num = v => (Number.isFinite(v) ? Math.round(v) : null);
const sanitizeInfo = (i = {}) => ({
  quality: clean(i.quality, 10), fpsSetting: num(i.fpsSetting), width: num(i.width), height: num(i.height),
  fps: num(i.fps), facing: clean(i.facing, 12), audio: !!i.audio,
});

module.exports = function setupSignaling(io, { config, saveConfig, isLocal }) {
  const devices = new Map(); // deviceId -> { id, socketId, name, ip, streaming, info, connectedAt }
  const sockets = () => io.of('/').sockets;
  const cameraSocket = id => { const d = devices.get(id); return d && sockets().get(d.socketId); };
  const obsCount = id => [...sockets().values()].filter(s => s.data.kind === 'obs' && s.data.watching?.has(id)).length;
  const snapshot = () => ({
    obsSelected: config.obsSelected || null,
    list: [...devices.values()].map(d => ({
      id: d.id, name: d.name, ip: d.ip, streaming: d.streaming, info: d.info, connectedAt: d.connectedAt, obsViewers: obsCount(d.id),
    })),
  });
  const broadcast = () => io.to('viewers').emit('devices', snapshot());

  // Roles: admin = dashboard (this PC only), viewer = OBS output page (view key), camera = phone (join key).
  io.use((socket, next) => {
    const a = socket.handshake.auth || {};
    const local = isLocal(socket.handshake.address);
    if (a.role === 'admin') {
      if (!local) return next(new Error('The dashboard can only be opened on the PC running LAN Camera Hub.'));
      Object.assign(socket.data, { role: 'admin', kind: 'dashboard' });
    } else if (a.role === 'viewer') {
      if (!local && !safeEqual(a.key, config.viewKey)) return next(new Error('Invalid OBS access key. Copy the OBS URL again from the dashboard.'));
      Object.assign(socket.data, { role: 'viewer', kind: 'obs' });
    } else if (a.role === 'camera') {
      if (!safeEqual(a.key, config.joinKey)) return next(new Error('Invalid access key. Scan the QR code on the PC dashboard again.'));
      if (!ID_RE.test(a.deviceId || '')) return next(new Error('Invalid device id.'));
      Object.assign(socket.data, { role: 'camera', deviceId: a.deviceId, name: clean(a.name) || 'Camera' });
    } else {
      return next(new Error('Unknown client.'));
    }
    next();
  });

  io.on('connection', socket => (socket.data.role === 'camera' ? onCamera : onViewer)(socket));

  function onCamera(socket) {
    const id = socket.data.deviceId;
    const previous = cameraSocket(id);
    if (previous) { // same phone opened a second tab, or reconnected before the old socket timed out
      previous.emit('kicked', 'This camera was opened again in another tab or window.');
      previous.disconnect(true);
    }
    const device = { id, socketId: socket.id, name: socket.data.name, ip: normalizeIp(socket.handshake.address), streaming: false, info: {}, connectedAt: Date.now() };
    devices.set(id, device);
    broadcast();

    socket.on('update', (u = {}) => {
      if (typeof u.name === 'string') device.name = clean(u.name) || 'Camera';
      if (typeof u.streaming === 'boolean') device.streaming = u.streaming;
      if (u.info && typeof u.info === 'object') device.info = sanitizeInfo(u.info);
      broadcast();
    });
    socket.on('signal', ({ to, data } = {}) => {
      const viewer = sockets().get(to);
      if (viewer && viewer.data.watching?.has(id)) viewer.emit('signal', { from: id, data });
    });
    socket.on('disconnect', () => {
      if (devices.get(id)?.socketId !== socket.id) return; // already replaced by a newer connection
      devices.delete(id);
      broadcast();
    });
  }

  function onViewer(socket) {
    const isObs = socket.data.kind === 'obs';
    socket.data.watching = new Set();
    socket.join('viewers');
    socket.emit('devices', snapshot());

    socket.on('watch', id => {
      const cam = typeof id === 'string' && cameraSocket(id);
      if (!cam) return;
      socket.data.watching.add(id);
      cam.emit('viewer-join', { viewerId: socket.id, kind: socket.data.kind });
      if (isObs) broadcast();
    });
    socket.on('unwatch', id => {
      if (!socket.data.watching.delete(id)) return;
      cameraSocket(id)?.emit('viewer-leave', { viewerId: socket.id });
      if (isObs) broadcast();
    });
    socket.on('signal', ({ to, data } = {}) => {
      if (socket.data.watching.has(to)) cameraSocket(to)?.emit('signal', { from: socket.id, data });
    });
    socket.on('disconnect', () => {
      const watched = [...socket.data.watching];
      socket.data.watching.clear();
      for (const id of watched) cameraSocket(id)?.emit('viewer-leave', { viewerId: socket.id });
      if (isObs) broadcast();
    });

    if (socket.data.role !== 'admin') return;
    socket.on('kick', id => {
      const cam = cameraSocket(id);
      if (!cam) return;
      cam.emit('kicked', 'Disconnected from the PC dashboard.');
      setTimeout(() => cam.disconnect(true), 200);
    });
    socket.on('select-obs', id => {
      config.obsSelected = typeof id === 'string' && ID_RE.test(id) ? id : null;
      saveConfig();
      broadcast();
    });
    socket.on('set-quality', ({ id, quality, fps } = {}) => {
      if (QUALITIES.includes(quality) && FPS.includes(Number(fps))) cameraSocket(id)?.emit('set-quality', { quality, fps: Number(fps) });
    });
  }
};
