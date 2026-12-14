'use strict';
// Local HTTPS: a private root CA (installed once on each phone) signs a server certificate
// for this PC's LAN IPs. When the IP changes only the server certificate is re-issued,
// so phones that already trust the CA keep working.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const forge = require('node-forge');

const { pki } = forge;
const DAY = 86400000;

// Node's native RSA generation is much faster than forge's pure-JS version.
const newKey = () => pki.privateKeyFromPem(
  crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey
);

function createCert({ key, signKey, subject, issuer, days, extensions }) {
  const cert = pki.createCertificate();
  cert.publicKey = pki.setRsaPublicKey(key.n, key.e);
  cert.serialNumber = '01' + crypto.randomBytes(15).toString('hex'); // leading 01 keeps it positive
  cert.validity.notBefore = new Date(Date.now() - DAY);
  cert.validity.notAfter = new Date(Date.now() + days * DAY);
  cert.setSubject(subject);
  cert.setIssuer(issuer);
  cert.setExtensions(extensions);
  cert.sign(signKey, forge.md.sha256.create());
  return cert;
}

function loadOrCreateCerts(dir, ips) {
  const file = name => path.join(dir, name);
  const read = name => fs.readFileSync(file(name), 'utf8');
  fs.mkdirSync(dir, { recursive: true });

  let caKey, caCert;
  if (fs.existsSync(file('ca.key')) && fs.existsSync(file('ca.crt'))) {
    caKey = pki.privateKeyFromPem(read('ca.key'));
    caCert = pki.certificateFromPem(read('ca.crt'));
  } else {
    caKey = newKey();
    const subject = [{ name: 'commonName', value: 'LAN Camera Hub Local CA' }, { name: 'organizationName', value: 'LAN Camera Hub' }];
    caCert = createCert({
      key: caKey, signKey: caKey, subject, issuer: subject, days: 3650,
      extensions: [
        { name: 'basicConstraints', cA: true, critical: true },
        { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
        { name: 'subjectKeyIdentifier' },
      ],
    });
    fs.writeFileSync(file('ca.key'), pki.privateKeyToPem(caKey));
    fs.writeFileSync(file('ca.crt'), pki.certificateToPem(caCert));
    fs.rmSync(file('server.crt'), { force: true }); // old server cert was signed by a different CA
  }
  const caPem = pki.certificateToPem(caCert);
  const hosts = ['localhost', '127.0.0.1', ...ips];

  try {
    const leaf = pki.certificateFromPem(read('server.crt'));
    const san = leaf.getExtension('subjectAltName').altNames.map(a => a.ip || a.value);
    const fresh = leaf.validity.notAfter.getTime() > Date.now() + 30 * DAY;
    if (fresh && hosts.every(h => san.includes(h)) && caCert.verify(leaf)) {
      return { key: read('server.key'), cert: read('server.crt') + caPem, caPem };
    }
  } catch { /* missing or invalid: issue a new one */ }

  const key = newKey();
  const leaf = createCert({
    key, signKey: caKey, days: 800, // iOS rejects TLS certificates valid for more than 825 days
    subject: [{ name: 'commonName', value: 'LAN Camera Hub' }],
    issuer: caCert.subject.attributes,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: hosts.map(h => (h === 'localhost' ? { type: 2, value: h } : { type: 7, ip: h })) },
      { name: 'subjectKeyIdentifier' },
      { name: 'authorityKeyIdentifier', keyIdentifier: caCert.generateSubjectKeyIdentifier().getBytes() },
    ],
  });
  const leafPem = pki.certificateToPem(leaf);
  const keyPem = pki.privateKeyToPem(key);
  fs.writeFileSync(file('server.key'), keyPem);
  fs.writeFileSync(file('server.crt'), leafPem);
  return { key: keyPem, cert: leafPem + caPem, caPem };
}

module.exports = { loadOrCreateCerts };
