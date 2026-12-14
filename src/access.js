'use strict';
const net = require('net');
const crypto = require('crypto');

const normalizeIp = (ip = '') => (ip.startsWith('::ffff:') ? ip.slice(7) : ip);

function isLoopback(ip) {
  ip = normalizeIp(ip);
  return ip === '::1' || ip.startsWith('127.');
}

// Private (LAN) address ranges. Anything else is refused so the hub is never usable from the internet.
function isPrivate(ip) {
  ip = normalizeIp(ip);
  if (isLoopback(ip)) return true;
  if (net.isIPv4(ip)) return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(ip);
  return /^(fe[89ab]|f[cd])/i.test(ip); // IPv6 link-local / unique-local
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = { normalizeIp, isLoopback, isPrivate, safeEqual };
