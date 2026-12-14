# LAN Camera Hub

Use your smartphone as a wireless camera for your Windows PC and **OBS Studio**, over your own Wi-Fi.
Video goes straight from the phone to the PC with WebRTC. Nothing goes through the cloud and nothing is recorded.

- PC dashboard: QR code, connected phones, live previews, disconnect, quality control
- Phone page: pick front/rear camera, 480p / 720p / 1080p, 15/24/30 fps, optional microphone
- OBS Studio: a clean Browser Source URL per phone, which reconnects by itself
- Lightweight: Node.js + 4 npm packages, no database, no build step, no framework

## Requirements

| What | Notes |
|---|---|
| Windows 10/11 PC | Runs the server and dashboard |
| [Node.js](https://nodejs.org) 18 or newer (LTS recommended) | The only thing you need to install |
| Phone with **Chrome** (Android) or **Safari** (iPhone/iPad) | On the **same Wi-Fi network** as the PC |
| OBS Studio 28+ (optional) | For the Browser Source integration |

npm packages and why each one is needed:

| Package | Purpose |
|---|---|
| `express` | Serves the pages and the small local API |
| `socket.io` | WebRTC signaling (offer/answer/ICE relay) and the live device list. No video goes through it |
| `node-forge` | Creates the local HTTPS certificates (phones only allow the camera on HTTPS pages) |
| `qrcode` | QR code on the dashboard |

## Install and run

1. Install Node.js (LTS) from https://nodejs.org. Use the default options.
2. Double-click **`start.bat`**. On the first run it installs the dependencies (about 20 s, needs internet once), then starts the server and opens the dashboard at **http://localhost:3000**.
3. When Windows Firewall asks, tick **Private networks** and click **Allow access** (see [Firewall](#windows-firewall)).
4. **First time per phone:** on the dashboard click **Certificate setup (first time)**, scan the QR code and follow the steps on the phone. See [docs/CERTIFICATE.md](docs/CERTIFICATE.md).
5. Click **Camera link**, scan the QR code with the phone and open it in Chrome or Safari.
6. On the phone tap **Enable camera** → allow access → **Start streaming**.
7. The live video shows up on the dashboard. For OBS, see [docs/OBS.md](docs/OBS.md).

Run it manually instead of with `start.bat`:

```bat
npm install
npm start            :: or: node server.js 4000   (different port)
```

Stop it with **Ctrl+C** (or just close the window).

## How it works

```mermaid
flowchart LR
  P1["Phone 1 (camera page)"] -- "WebRTC video (direct, LAN only)" --> D["PC dashboard (localhost)"]
  P1 -- "WebRTC video" --> O["OBS Browser Source (/obs)"]
  P2["Phone 2"] -- "WebRTC video" --> D
  P1 & P2 & D & O -. "signaling only (Socket.IO)" .- S["Node server (0.0.0.0:3000)"]
```

- One port serves both **HTTP** (for the dashboard and OBS on `localhost`) and **HTTPS** (for phones). The server looks at the first byte of each connection to tell them apart.
- Each viewer (dashboard preview, each OBS source) gets its own WebRTC connection straight from the phone. No STUN/TURN servers are configured, so peers only use local network addresses.
- Phones prefer the **H.264** hardware encoder, and the bitrate is capped per preset (480p ≈ 1.2 Mbps, 720p ≈ 2.5 Mbps, 1080p ≈ 5 Mbps). Video is never decoded or re-encoded on the server, so the server uses almost no CPU.
- Pause the dashboard preview of a phone to save PC/phone resources while OBS keeps receiving.

Project layout:

```
server.js            HTTP+HTTPS on one port, routes, access rules, startup/shutdown
src/signaling.js     device registry + WebRTC signaling relay
src/cert.js          local CA + server certificate generation
src/network.js       LAN IP detection
src/access.js        LAN-only / loopback checks, key comparison
public/              dashboard, camera (phone), obs (output) and setup pages
public/js/receiver.js  WebRTC receiving logic shared by dashboard and OBS page
docs/                certificate + OBS guides
virtual-camera/      design notes for a future Windows virtual camera
test/selftest.js     npm test
data/                created on first run: config.json, certificates (git-ignored)
```

## Security and privacy

- **LAN only.** The server listens on `0.0.0.0` but refuses any request that doesn't come from a private address (10.x, 172.16–31.x, 192.168.x, link-local). Don't port-forward it on your router.
- **Access keys.** Phones need the random join key from the QR code. OBS URLs carry a separate view key, so someone with the phone link can't watch other cameras. Keys are kept in `data/config.json`.
- **Dashboard is PC-only.** The dashboard and its API only answer requests from the PC itself. Host-header checks block DNS-rebinding tricks.
- **Camera/microphone only with consent.** The phone never opens the camera until you tap *Enable camera* and the browser permission is granted. The microphone is off unless you tick it.
- **Nothing is stored.** No recording and no cloud. Video goes peer-to-peer over your Wi-Fi.
- **Reset everything:** stop the server and delete the `data` folder. New keys and new certificates are created on the next start. Phones then need the new certificate and must rescan.

## Windows Firewall

Phones can't connect if Windows blocks incoming connections.

1. The first time you run it, Windows shows *"Windows Defender Firewall has blocked some features of Node.js"*. Tick **Private networks** and click **Allow access**.
2. Your Wi-Fi must be set to a **Private** network: Settings → Network & internet → Wi-Fi → *your network* → Network profile type → **Private**.
3. If you clicked *Cancel* earlier, add the rule manually. Open **Command Prompt as administrator** and run (change the port if you changed it):

   ```bat
   netsh advfirewall firewall add rule name="LAN Camera Hub" dir=in action=allow protocol=TCP localport=3000 profile=private
   ```

   To remove it later: `netsh advfirewall firewall delete rule name="LAN Camera Hub"`.

WebRTC video uses random UDP ports. The Node.js rule from step 1 doesn't cover them, but the phone sends the video **out** to the PC's browser/OBS, which Windows allows. If the dashboard stays on *Connecting…* while the phone shows *PC connection: Connected*, allow Chrome/Edge/OBS on Private networks too (Windows Security → Firewall → Allow an app through firewall).

## Troubleshooting

| Problem | What to do |
|---|---|
| **Port already in use** | The server tries the next 9 ports automatically and shows the one it picked. To choose one yourself: `start.bat 4000`, or change it on the dashboard (Server → Port → Apply). |
| **No network connection** | The dashboard shows a warning when the PC has no LAN address. Connect Wi-Fi/Ethernet. The address and certificate update automatically. |
| **Wrong IP in the QR code** | PCs with VPN, Hyper-V, WSL or VirtualBox have extra adapters. Pick the Wi-Fi/Ethernet address in the **Local IP** dropdown and rescan. |
| **Phone page doesn't load** | Same Wi-Fi? (not guest Wi-Fi, not mobile data). Firewall rule? Router "AP/client isolation" off? Try opening `http://<PC-IP>:3000/setup` on the phone. |
| **"Your connection is not private"** | The certificate isn't trusted yet. Follow [docs/CERTIFICATE.md](docs/CERTIFICATE.md), or tap *Advanced → Proceed* as a quick fix. |
| **"This browser cannot use the camera"** | You opened the link inside a QR-scanner app or an old browser. Open it in Chrome (Android) or Safari (iOS). |
| **Camera permission denied** | The phone page explains how to re-enable it (Android: lock icon → Permissions; iPhone: Settings › Safari › Camera). |
| **No camera / camera busy** | Close other apps using the camera, then tap *Enable camera* again. |
| **Stream freezes when the phone screen turns off** | Keep the camera page open and in front. The page asks the phone to keep the screen awake while streaming. If the system stops the camera, it restarts when you come back to the page. |
| **Dashboard stuck on "Connecting…"/"Reconnecting…"** | It retries automatically. Check the firewall note above. Lower the quality to 480p on weak Wi-Fi. |
| **Phone disconnected** | The dashboard removes it automatically. When the phone reconnects, the dashboard and OBS pick it up again without restarting anything. |

## Testing

`npm test` runs the self-check (access rules, IP detection, certificate chain/SAN/rotation).

The full workflow was tested end-to-end with headless Chrome using its built-in fake camera as "phones". The test covered two phones streaming at the same time, the dashboard previews, per-device and "selected" OBS URLs, quality and fps changes pushed from the dashboard, camera flip, turning on the microphone (audio reaches the OBS page), phone reload with automatic OBS recovery, a server restart with everything reconnecting automatically, disconnecting a phone from the dashboard, and rejecting a wrong access key.

Still to check on your hardware: a real Android/iOS phone (certificate install and camera permission prompts) and a real OBS Browser Source. Follow the checklist in [docs/OBS.md](docs/OBS.md#test-checklist).

## Virtual camera

OBS Browser Source is the supported way to use the phone in OBS. If you need the phone as a webcam in other apps (Zoom, Teams…), use OBS's built-in **Start Virtual Camera**. For why there's no native "LAN Camera Hub Virtual Camera" yet and how one would be added, see [virtual-camera/README.md](virtual-camera/README.md).
#   L a n C a m H u b  
 