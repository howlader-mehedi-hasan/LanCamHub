'use strict';
// Receives phone camera streams over WebRTC. Shared by the dashboard and the OBS output page.
// No STUN/TURN servers: peers connect using local network addresses only, so media never leaves the LAN.
class CameraReceiver {
  constructor(socket, { onTrack, onState = () => {} }) {
    this.socket = socket;
    this.onTrack = onTrack;
    this.onState = onState;
    this.peers = new Map(); // deviceId -> { pc, sid, timer }
    socket.on('signal', ({ from, data }) => this.handleSignal(from, data || {}));
  }

  watching(id) { return this.peers.has(id); }

  watch(id) {
    this.close(id);
    const peer = { pc: null, sid: null, timer: null };
    peer.timer = setTimeout(() => this.peers.get(id) === peer && this.watch(id), 15000); // phone never answered: ask again
    this.peers.set(id, peer);
    this.onState(id, 'connecting');
    this.socket.emit('watch', id);
  }

  unwatch(id) {
    if (!this.peers.has(id)) return;
    this.close(id);
    this.socket.emit('unwatch', id);
  }

  close(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    clearTimeout(peer.timer);
    if (peer.pc) peer.pc.close();
    this.peers.delete(id);
  }

  closeAll() { for (const id of [...this.peers.keys()]) this.close(id); }

  async handleSignal(id, data) {
    const peer = this.peers.get(id);
    if (!peer) return;
    try {
      if (data.sdp && data.sdp.type === 'offer') {
        if (peer.pc) peer.pc.close(); // a new offer replaces the old connection (e.g. phone switched camera)
        const sid = peer.sid = data.sid;
        const pc = peer.pc = this.createPeer(id, peer, sid);
        await pc.setRemoteDescription(data.sdp);
        await pc.setLocalDescription(await pc.createAnswer());
        this.socket.emit('signal', { to: id, data: { sid, sdp: pc.localDescription } });
      } else if (data.candidate && peer.pc && data.sid === peer.sid) {
        await peer.pc.addIceCandidate(data.candidate);
      }
    } catch (e) {
      console.warn('WebRTC signaling error:', e);
    }
  }

  createPeer(id, peer, sid) {
    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.onicecandidate = e => { if (e.candidate) this.socket.emit('signal', { to: id, data: { sid, candidate: e.candidate } }); };
    pc.ontrack = e => {
      // smallest playout buffer = lowest latency; fine on a stable LAN
      try { e.receiver.jitterBufferTarget = 0; } catch { /* unsupported */ }
      try { e.receiver.playoutDelayHint = 0; } catch { /* unsupported */ }
      this.onTrack(id, e.streams[0] || new MediaStream([e.track]));
    };
    pc.onconnectionstatechange = () => {
      if (peer.pc !== pc) return;
      const state = pc.connectionState;
      this.onState(id, state);
      if (state === 'connected') clearTimeout(peer.timer);
      if (state === 'failed' || state === 'disconnected') {
        // short Wi-Fi drops often recover on their own; otherwise reconnect
        clearTimeout(peer.timer);
        peer.timer = setTimeout(() => this.peers.get(id) === peer && this.watch(id), state === 'failed' ? 1000 : 4000);
      }
    };
    return pc;
  }
}
