# Windows Virtual Camera (extension point)

**Status: designed, not implemented.** No native code ships with LAN Camera Hub, and nothing is installed into Windows.

## Recommended today: OBS Virtual Camera

OBS Studio 28+ includes a signed, maintained virtual camera:

1. Add the phone as a Browser Source (see [docs/OBS.md](../docs/OBS.md)).
2. Click **Start Virtual Camera** in OBS (Controls panel).
3. In Zoom / Teams / Meet / Discord, pick **OBS Virtual Camera**.

This already makes the phone usable as a webcam in any Windows app, with no extra drivers.

## Why LAN Camera Hub doesn't register its own camera (yet)

A Node.js process **can't** make itself a camera device. Windows apps list cameras through Media Foundation / DirectShow, which need native components registered in the OS:

| Approach | Requirement | Verdict |
|---|---|---|
| **Media Foundation Virtual Camera** (`MFCreateVirtualCamera`) | Windows 11 (build 22000+). A native COM **media source DLL** (C++), registered system-wide. The camera exists only while the creating app runs (or system-wide with admin rights) | **Preferred**: official, no kernel driver, works in all modern apps (including UWP/Store apps and Chromium) |
| DirectShow source filter (like OBS's/Unity Capture) | A native COM DLL registered with `regsvr32` (admin) | Works on Windows 10, but only for DirectShow apps. Many modern apps (Windows Camera, UWP) don't see it |
| Kernel-mode AVStream driver | A driver signed by Microsoft (EV cert + attestation) | Too heavy. **Unsigned drivers must not be installed** |

Any of these is a separate native build (Visual Studio, signing, installer) and would break the "install Node and double-click start.bat" simplicity. That's why it's kept out of the core app.

## Planned design

```mermaid
flowchart LR
  Phone -- WebRTC --> R["Headless receiver<br/>(the /obs page)"]
  R -- "raw frames (I420/NV12)<br/>shared memory" --> V["vcam/ native module<br/>MF media source DLL"]
  V --> W["Windows: 'LAN Camera Hub Virtual Camera'"]
  W --> Apps["OBS / Zoom / Teams"]
```

1. **Frame source:** reuse the existing receiving code (`public/js/receiver.js`). A small helper process (for example the Edge/Chrome already on the PC, started headless on `/obs?device=…`) draws the video to a canvas, or uses `MediaStreamTrackProcessor` to read raw `VideoFrame`s.
2. **Transport:** frames go to a named shared-memory ring buffer (e.g. `Local\LanCameraHubFrames`) through a tiny native addon or a local WebSocket. Fixed 1920×1080 NV12, and the latest frame always wins (no queuing, so no added latency).
3. **Virtual camera:** a separate `vcam/` project (C++/WinRT) implements an `IMFMediaSource` that reads that buffer, registered with `MFCreateVirtualCamera(MFVirtualCameraType_SoftwareCameraSource, MFVirtualCameraLifetime_Session, MFVirtualCameraAccess_CurrentUser, L"LAN Camera Hub Virtual Camera", …)`. With *Session* lifetime and *CurrentUser* access, no admin rights are needed, and the camera disappears when LAN Camera Hub stops.
4. **Integration:** the server would start the helper only when the user turns it on (`Virtual camera: On` on the dashboard) and pass it the device chosen in the OBS section. If `vcam/` isn't installed, the option stays hidden. The core app runs unchanged either way.

Requirements for whoever builds it: Windows 11, Visual Studio 2022 with the *Desktop development with C++* workload, Windows SDK 10.0.22000+, and a code-signing certificate for distributing the DLL. Microsoft's sample is the reference: **"VirtualCamera" in Windows-Camera samples** (github.com/microsoft/Windows-Camera).
