# Local HTTPS certificate

## Why it's needed

Mobile browsers only allow `getUserMedia()` (camera/microphone) on **secure pages**: `https://` or `localhost`.
Your phone reaches the PC through its LAN IP (for example `https://192.168.1.100:3000`), so the PC must serve HTTPS. A self-signed certificate alone isn't enough: until the phone **trusts** it, the browser shows *"Your connection is not private"*, and some browsers then block or limit secure-only features such as WebSockets.

## What LAN Camera Hub does

On first start it creates, in the `data/` folder:

| File | What it is |
|---|---|
| `ca.crt` / `ca.key` | A private **root certificate authority** ("LAN Camera Hub Local CA"), valid 10 years, unique to your PC |
| `server.crt` / `server.key` | The HTTPS certificate for `localhost`, `127.0.0.1` and all of the PC's current LAN IPs, signed by that CA (valid 800 days; iOS rejects more than 825) |

You install the **CA** on the phone once. If the PC's IP changes (another Wi-Fi, a new DHCP lease), the server re-issues `server.crt` with the same CA. The phone keeps trusting it, and you don't need to reinstall anything.

`ca.key` never leaves the PC. Keep the `data/` folder private. Anyone with `ca.key` could make certificates your phone would trust.

## Install the certificate on the phone

On the PC dashboard click **Certificate setup (first time)** and scan the QR code. This opens `http://<PC-IP>:<port>/setup`. It is deliberately plain HTTP, because it has to work before the certificate is trusted. The page shows a live **Certificate status** (*Trusted ✓* / *Not trusted yet*).

### Android (Chrome)

1. On the setup page tap **Download certificate** (`LANCameraHub-CA.crt`).
2. Open **Settings → Security & privacy → More security settings → Encryption & credentials → Install a certificate → CA certificate**.
   The menu names differ by brand: on Samsung it's *Biometrics and security → Other security settings → Install from device storage → CA certificate*. Searching Settings for **"CA certificate"** always works.
3. Tap **Install anyway** and pick the downloaded file. Android requires a screen lock (PIN/pattern) for this.
4. Fully close and reopen Chrome, then reload the setup page. It should say **Trusted ✓**.

Chrome on Android trusts user-installed CAs. Firefox for Android does **not** by default, so use Chrome.

### iPhone / iPad (Safari)

1. Open the setup page in **Safari** (not Chrome or a QR app) and tap **Download certificate** → **Allow**.
2. Open **Settings**. Tap **Profile Downloaded** near the top, or go to **General → VPN & Device Management** → *LAN Camera Hub Local CA* → **Install** (enter your passcode) → **Install**.
3. **Important step people often miss:** go to **Settings → General → About → Certificate Trust Settings** and switch **LAN Camera Hub Local CA** **on** → Continue.
4. Reload the setup page. It should say **Trusted ✓**.

### Quick alternative (no install)

Open the camera link and accept the warning (Android Chrome: *Advanced → Proceed to …*; Safari: *Show Details → visit this website*). Camera access usually works afterwards, but the warning comes back, and the connection can fall back to slower polling. Installing the CA is the reliable option.

## On the PC

Nothing to do. The dashboard and OBS use `http://localhost` / `http://127.0.0.1`, which browsers already treat as secure. Only OBS running on **another** PC uses the `https://<PC-IP>` OBS URL. That PC needs the CA in *Trusted Root Certification Authorities* (double-click `ca.crt` → Install Certificate → Local Machine → Trusted Root Certification Authorities).

## Remove / reset

- Phone: Android: *Encryption & credentials → User credentials* → remove. iPhone: *General → VPN & Device Management* → remove the profile.
- PC: stop the server and delete `data/` (this also resets access keys and the port). A new CA is created on the next start, so phones must install it again.
