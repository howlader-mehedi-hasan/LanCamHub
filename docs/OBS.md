# OBS Studio integration

LAN Camera Hub gives each phone a **clean video page** that OBS shows with its built-in **Browser Source**.
The page receives the phone's existing WebRTC stream, so OBS never asks for camera permission. It shows only the video: no borders, buttons or text. The aspect ratio is kept, and it reconnects automatically.

## Which URL to use

| URL | Use it when |
|---|---|
| `http://127.0.0.1:3000/obs?device=selected&k=<viewKey>` | You want **one** OBS source and switch phones from the dashboard (*OBS Integration → Camera for OBS*) |
| `http://127.0.0.1:3000/obs?device=<deviceId>&k=<viewKey>` | You want a **fixed source per phone** (multi-camera scenes). Copy it from each camera card: **Copy OBS URL** |
| `https://<PC-IP>:3000/obs?device=…&k=…` | OBS runs on **another PC** on the LAN (that PC must trust the certificate, see [CERTIFICATE.md](CERTIFICATE.md)) |

- `k` is the **view key**. Without it (or with a wrong key) a LAN client can't watch. OBS on the same PC is trusted anyway.
- A phone keeps its device id across reloads and reconnects (saved in the phone browser), so per-phone URLs keep working. They change only if you clear the phone's browser data or use a private tab.
- If you change the port on the dashboard, update the URLs in OBS.

## Set it up step by step

1. Run `start.bat`. Connect the phone (scan the QR code), tap **Enable camera** → allow → **Start streaming**.
2. On the dashboard, in **OBS Integration**, pick the phone under *Camera for OBS*. The status says *Ready – waiting for OBS*.
3. Click **Copy** next to the OBS Browser Source URL. **Preview** opens the same output in a browser window if you want to check it first.
4. In OBS Studio, in the **Sources** panel, click **+** → **Browser** → *Create new*, name it "Phone camera" → **OK**.
5. In the properties window:
   - **URL**: paste the URL.
   - **Width / Height**: your canvas size, e.g. **1920 × 1080** (Settings → Video → Base resolution). The video is letterboxed inside, never stretched.
   - **Control audio via OBS**: tick it if the phone streams its microphone (the audio then shows in the OBS Audio Mixer).
   - **Shutdown source when not visible**: leave **unticked**, so the stream stays connected when you switch scenes.
   - **Refresh browser when scene becomes active**: leave unticked (not needed).
   - Clear the **Custom CSS** box (OBS's default CSS is harmless, but not needed).
6. Click **OK**. The phone video appears within a second or two. The dashboard status changes to **Sending to OBS (1 output)**, and the phone shows *PC receiving: Yes – Dashboard + OBS*.
7. If the source isn't full-frame: right-click it → **Transform → Fit to screen** (Ctrl+F).

**Multiple phones:** add one Browser Source per phone with each phone's **Copy OBS URL** link.

**Save resources:** on the dashboard, click **Pause preview** on a camera card. OBS keeps receiving and the phone encodes one stream less.

## Resolution, frame rate, aspect ratio

- Change quality on the phone, or from the dashboard camera card (480p / 720p / 1080p, 15 / 24 / 30 fps). The new resolution reaches OBS **without reconnecting**.
- The dashboard OBS section shows the actual **resolution** and **aspect ratio** being received.
- A phone held **upright** sends portrait video (e.g. 9:16). OBS shows it pillarboxed. Hold the phone sideways for 16:9.
- The phone's own encoder adapts to Wi-Fi conditions. On weak Wi-Fi it may lower the resolution or frame rate temporarily.

## Audio

1. On the phone, tick **Send microphone audio** (the phone asks for microphone permission. It is never turned on otherwise).
2. In the OBS Browser Source properties, tick **Control audio via OBS**.
3. Audio and video come in the same WebRTC stream, so they stay in sync. If you still see a small offset, use OBS's *Advanced Audio Properties → Sync Offset*.

Audio and the dashboard: dashboard previews start muted. Use **Unmute** on a camera card to listen on the PC.

## Reconnection behaviour

| Event | What happens |
|---|---|
| Phone Wi-Fi drops briefly | WebRTC tries to recover by itself. After about 4 s OBS reconnects |
| Phone reloads the page / the browser is closed | OBS goes black (clean output). When the phone streams again, OBS shows it automatically |
| You stop streaming on the phone | OBS goes black. Start streaming, and it comes back |
| LAN Camera Hub restarts | OBS and the phones reconnect automatically. Phones that were streaming resume |
| You switch *Camera for OBS* on the dashboard | `device=selected` sources switch to the new phone |

## Test checklist

1. Start LAN Camera Hub (`start.bat`).
2. Connect a phone using the QR code.
3. Grant camera permission.
4. Start streaming on the phone.
5. Open OBS Studio.
6. Add a Browser Source (steps above).
7. Paste the OBS URL.
8. Check that the phone camera appears with the correct aspect ratio.
9. Change the resolution (480p → 1080p) on the phone or dashboard, and flip front/rear: the video keeps playing. Double-click the **Preview** window to test fullscreen.
10. Turn the phone's Wi-Fi off and on, or reload its page and start streaming again: OBS recovers without touching it.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Black source, dashboard says *Ready – waiting for OBS* | The URL isn't loaded: re-paste it. Make sure *Shutdown source when not visible* is unticked. Right-click the source → *Refresh*. |
| Red text *Invalid OBS access key* | Copy the URL again from the dashboard (keys change if you delete `data/`). |
| Black source, status *Camera connected, not streaming* | Tap **Start streaming** on the phone. |
| Black source, status *Camera offline* | The phone is disconnected. Reopen the camera page on the phone. |
| No sound | Tick *Send microphone audio* on the phone and *Control audio via OBS* in the source. Check the mixer isn't muted. |
| OBS on another PC shows nothing | Use the `https://<PC-IP>` URL, trust the CA on that PC, allow the port in the firewall. |

## Use the phone in Zoom/Teams/Meet

In OBS click **Start Virtual Camera**, then pick **OBS Virtual Camera** in the other app. See [../virtual-camera/README.md](../virtual-camera/README.md).
