'use strict';
const os = require('os');

// Adapters that are usually not the Wi-Fi/Ethernet network the phone is on.
const VIRTUAL = /(vethernet|virtualbox|vmware|hyper-v|wsl|docker|vpn|\btap\b|\btun\b|zerotier|tailscale|hamachi|bluetooth|loopback)/i;
const isPrivateV4 = ip => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

// Returns LAN IPv4 addresses, best guess first: [{ address, name }]
function getAddresses() {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || a.address.startsWith('169.254.')) continue;
      const score = (isPrivateV4(a.address) ? 4 : 0) + (VIRTUAL.test(name) ? 0 : 2) + (a.address.startsWith('192.168.') ? 1 : 0);
      list.push({ address: a.address, name, score });
    }
  }
  return list.sort((a, b) => b.score - a.score).map(({ address, name }) => ({ address, name }));
}

module.exports = { getAddresses };
