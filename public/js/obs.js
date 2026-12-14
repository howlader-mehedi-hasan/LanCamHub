'use strict';
// Clean video output for an OBS Browser Source. No UI: only the video, or a short error if the URL is wrong.
// ?device=<id> shows one phone; ?device=selected follows the camera picked in the dashboard's OBS section.
const params = new URLSearchParams(location.search);
const wanted = params.get('device') || 'selected';
const video = document.getElementById('v');
const err = document.getElementById('err');
const socket = io({ auth: { role: 'viewer', key: params.get('k') } });
let current = null; // deviceId being shown

const receiver = new CameraReceiver(socket, {
  onTrack(id, stream) {
    if (id !== current || video.srcObject === stream) return;
    video.srcObject = stream;
    // OBS allows autoplay with sound; normal browsers may not, so fall back to muted.
    video.muted = false;
    video.play().catch(() => { video.muted = true; video.play().catch(() => {}); });
  },
});

socket.on('devices', ({ list, obsSelected }) => {
  const id = wanted === 'selected' ? obsSelected : wanted;
  const device = list.find(d => d.id === id);
  const live = device && device.streaming ? id : null;
  if (current && current !== live) { receiver.unwatch(current); video.srcObject = null; }
  current = live;
  if (live && !receiver.watching(live)) receiver.watch(live);
});
socket.on('connect', () => { err.hidden = true; });
socket.on('disconnect', () => { receiver.closeAll(); current = null; video.srcObject = null; }); // reconnects automatically
socket.on('connect_error', e => {
  if (!/key|refused|https/i.test(e.message)) return; // server restarting: keep retrying silently
  err.textContent = 'LAN Camera Hub: ' + e.message;
  err.hidden = false;
});
document.addEventListener('dblclick', () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}));
