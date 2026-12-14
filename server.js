'use strict';
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { exec } = require('child_process');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { getAddresses } = require('./src/network');
const { loadOrCreateCerts } = require('./src/cert');
const { normalizeIp, isLoopback, isPrivate } = require('./src/access');
const setupSignaling = require('./src/signaling');

const DATA_DIR = path.join(__dirname, 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------- config (port + access keys, kept in data/config.json) ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
const config = readConfig();
const saveConfig = () => fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
saveConfig();

function readConfig() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { /* first run */ }
  if (!(c.port >= 1024 && c.port <= 65535)) c.port = 3000; // saved when changed on the dashboard
  const key = () => crypto.randomBytes(16).toString('hex');
  c.joinKey ||= key(); // in the phone QR code: allows a phone to send its camera
  c.viewKey ||= key(); // in OBS URLs: allows watching streams
  return c;
}

// ---------- network + certificates ----------
let addresses = getAddresses();
let certs = loadOrCreateCerts(DATA_DIR, addresses.map(a => a.address));
let port = null;
let listener = null;

const isLocal = ip => isLoopback(ip) || addresses.some(a => a.address === normalizeIp(ip));
// Host header check blocks DNS-rebinding attacks from websites opened on this PC.
function hostAllowed(hostHeader = '') {
  const host = hostHeader.toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const name = os.hostname().toLowerCase();
  return ['localhost', '127.0.0.1', '::1', name, `${name}.local`].includes(host) || addresses.some(a => a.address === host);
}

// ---------- HTTP routes ----------
const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
  const ip = req.socket.remoteAddress;
  if (!isPrivate(ip)) return res.status(403).send('LAN Camera Hub only accepts connections from the local network.');
  if (!hostAllowed(req.headers.host)) return res.status(403).send('Unknown host name. Open LAN Camera Hub using its IP address.');
  req.isLocal = isLocal(ip);
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
  // Phones must use HTTPS (camera access needs a secure context). Plain HTTP is only for this PC
  // and for the certificate setup page, which has to work before the certificate is trusted.
  if (!req.socket.encrypted && !req.isLocal && !['/setup', '/cert', '/style.css'].includes(req.path)) {
    return res.redirect(`https://${req.hostname}:${port}${req.originalUrl}`);
  }
  next();
});

const page = name => (req, res) => res.sendFile(path.join(PUBLIC_DIR, name));
app.get('/', (req, res, next) => (req.isLocal ? next() : res.redirect('/camera')), page('dashboard.html'));
app.get('/camera', page('camera.html'));
app.get('/obs', page('obs.html'));
app.get('/setup', page('setup.html'));
app.get('/cert', (req, res) => {
  res.set('Content-Type', 'application/x-x509-ca-cert');
  res.set('Content-Disposition', 'attachment; filename="LANCameraHub-CA.crt"');
  res.send(certs.caPem);
});
// Used by the setup page to check whether the phone trusts the certificate.
app.get('/api/ping', (req, res) => res.set('Access-Control-Allow-Origin', '*').json({ ok: true }));
app.use('/api', (req, res, next) => (req.isLocal ? next() : res.status(403).json({ error: 'Only available on the PC.' })));
app.get('/api/qr', async (req, res) => {
  const svg = await QRCode.toString(String(req.query.text || '').slice(0, 500), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  res.type('image/svg+xml').send(svg);
});
app.post('/api/port', express.json(), async (req, res) => {
  const next = Number(req.body?.port);
  if (!Number.isInteger(next) || next < 1024 || next > 65535) return res.status(400).json({ error: 'Port must be a number between 1024 and 65535.' });
  if (next === port) return res.json({ port });
  try {
    const old = listener;
    listener = await listen(next);
    port = config.port = next;
    saveConfig();
    res.json({ port });
    pushInfo();
    setTimeout(() => closeListener(old), 1000);
    console.log(`Port changed to ${port}. Dashboard: http://localhost:${port}`);
  } catch (e) {
    res.status(409).json({ error: portError(e, next) });
  }
});
app.use(express.static(PUBLIC_DIR, { index: false }));

// ---------- servers ----------
const httpServer = http.createServer(app);
const httpsServer = https.createServer({ key: certs.key, cert: certs.cert });
// Socket.IO lives on the HTTP server; decrypted HTTPS requests are handed to the same handlers.
httpsServer.on('request', (req, res) => httpServer.emit('request', req, res));
httpsServer.on('upgrade', (req, socket, head) => httpServer.emit('upgrade', req, socket, head));
httpsServer.on('tlsClientError', () => {}); // untrusted-certificate rejections from phones are expected

const io = new Server(httpServer, { pingInterval: 10000, pingTimeout: 10000, maxHttpBufferSize: 1e5 });
io.use((socket, next) => {
  const ip = socket.handshake.address;
  if (!isPrivate(ip) || !hostAllowed(socket.handshake.headers.host)) return next(new Error('Connection refused.'));
  if (!socket.request.socket.encrypted && !isLocal(ip)) return next(new Error('Use the https:// address.'));
  next();
});
setupSignaling(io, { config, saveConfig, isLocal });

const infoPayload = () => ({ port, addresses, joinKey: config.joinKey, viewKey: config.viewKey });
const pushInfo = () => io.to('admins').emit('info', infoPayload());
io.on('connection', socket => {
  if (socket.data.role !== 'admin') return;
  socket.join('admins');
  socket.emit('info', infoPayload());
});

// One port serves both HTTP (dashboard on localhost, OBS) and HTTPS (phones):
// a TLS connection always starts with byte 0x16, plain HTTP never does.
function listen(p) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer(sock => {
      srv.conns.add(sock);
      sock.on('close', () => srv.conns.delete(sock));
      sock.on('error', () => {});
      sock.once('data', buf => {
        sock.pause();
        sock.unshift(buf);
        (buf[0] === 0x16 ? httpsServer : httpServer).emit('connection', sock);
        process.nextTick(() => sock.resume());
      });
    });
    srv.conns = new Set();
    srv.once('error', reject);
    srv.listen(p, '0.0.0.0', () => {
      srv.off('error', reject);
      srv.on('error', e => console.error('Server error:', e.message));
      resolve(srv);
    });
  });
}

function closeListener(srv) {
  srv.close();
  for (const s of srv.conns) s.destroy();
}

function portError(e, p) {
  if (e.code === 'EADDRINUSE') return `Port ${p} is already used by another program.`;
  if (e.code === 'EACCES') return `Windows does not allow using port ${p} (reserved or needs admin rights).`;
  return e.message;
}

// Re-issue the certificate and refresh the dashboard when the PC changes networks.
setInterval(() => {
  const next = getAddresses();
  if (JSON.stringify(next) === JSON.stringify(addresses)) return;
  addresses = next;
  certs = loadOrCreateCerts(DATA_DIR, addresses.map(a => a.address));
  httpsServer.setSecureContext({ key: certs.key, cert: certs.cert });
  console.log('Network changed. LAN IP:', addresses.map(a => a.address).join(', ') || 'none (no network)');
  pushInfo();
}, 5000).unref();

async function start() {
  const argPort = Number(process.argv.slice(2).find(a => /^\d+$/.test(a)) || process.env.PORT);
  const wanted = argPort >= 1024 && argPort <= 65535 ? argPort : config.port; // one-off override, not saved
  for (let p = wanted; p < wanted + 10 && !listener; p++) {
    try {
      listener = await listen(p);
      port = p;
    } catch (e) {
      if (e.code !== 'EADDRINUSE' && e.code !== 'EACCES') throw e;
      console.warn(`${portError(e, p)} Trying ${p + 1}...`);
    }
  }
  if (!listener) {
    console.error(`\nCould not start: ports ${wanted}-${wanted + 9} are unavailable.\nClose the program using them, or start on another port, e.g.:  start.bat 4000\n`);
    process.exit(1);
  }
  const ip = addresses[0]?.address;
  console.log('\n  LAN Camera Hub is running\n');
  console.log(`  Dashboard (this PC):   http://localhost:${port}`);
  console.log(ip ? `  Phones (same Wi-Fi):   https://${ip}:${port}  (scan the QR code on the dashboard)`
    : '  WARNING: no network connection found. Connect this PC to Wi-Fi or Ethernet.');
  console.log('\n  Press Ctrl+C to stop.\n');
  if (process.argv.includes('--open') && process.platform === 'win32') exec(`start "" "http://localhost:${port}/"`);
}

function shutdown() {
  console.log('\nStopping LAN Camera Hub...');
  io.disconnectSockets(true);
  if (listener) closeListener(listener);
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

start().catch(e => { console.error('Failed to start:', e); process.exit(1); });
