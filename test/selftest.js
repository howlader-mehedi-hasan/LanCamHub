'use strict';
// Quick self-check: node test/selftest.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { X509Certificate } = require('crypto');
const { isLoopback, isPrivate, safeEqual } = require('../src/access');
const { getAddresses } = require('../src/network');
const { loadOrCreateCerts } = require('../src/cert');

// access rules
assert(isLoopback('127.0.0.1') && isLoopback('::1') && isLoopback('::ffff:127.0.0.1'));
assert(!isLoopback('192.168.1.5'));
for (const ip of ['192.168.0.10', '10.1.2.3', '172.16.0.1', '172.31.255.1', '::ffff:192.168.1.2', 'fe80::1', 'fd00::5']) assert(isPrivate(ip), ip);
for (const ip of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '2001:4860::1', '::ffff:1.1.1.1']) assert(!isPrivate(ip), ip);
assert(safeEqual('abc', 'abc') && !safeEqual('abc', 'abd') && !safeEqual('', '') && !safeEqual(undefined, 'x'));

// network detection returns well-formed IPv4 entries
for (const a of getAddresses()) assert(/^\d+\.\d+\.\d+\.\d+$/.test(a.address) && a.name);

// certificates: CA-signed, covers the IPs, reused when unchanged, re-issued with the same CA when the IP changes
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lch-'));
try {
  const a = loadOrCreateCerts(dir, ['192.168.1.50']);
  const ca = new X509Certificate(a.caPem);
  const leaf = new X509Certificate(a.cert);
  assert(ca.ca && !leaf.ca);
  assert(leaf.checkIssued(ca) && leaf.verify(ca.publicKey));
  assert(leaf.checkIP('192.168.1.50') && leaf.checkIP('127.0.0.1') && leaf.checkHost('localhost'));
  assert.strictEqual(loadOrCreateCerts(dir, ['192.168.1.50']).cert, a.cert, 'unchanged IP reuses the certificate');
  const b = loadOrCreateCerts(dir, ['10.0.0.7']);
  assert.notStrictEqual(b.cert, a.cert);
  assert.strictEqual(b.caPem, a.caPem, 'CA stays the same so phones keep trusting it');
  assert(new X509Certificate(b.cert).checkIP('10.0.0.7'));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('selftest: all checks passed');
