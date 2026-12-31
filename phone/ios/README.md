# iPhone simulator (experimental)

Select **iPhone (Beta)** in New phone or send `{"device_preset":"iphone"}` to `POST /v1/phones`. For a branch preview set `EMULY_TEMPLATE_REF` to the branch containing the iOS devcontainer before starting Emuly. The default Android presets and Google Play image stay separate.

## What runs where

- The saved preset selects a privileged Ubuntu Codespace. Darling needs mounts and namespaces. Use a dedicated Codespace, keep unrelated credentials out of it and install only software you trust.
- The normal setup tunnel uploads the iOS manifest. `run.sh` installs the x86sim payload and iOS 26.5 runtime, builds the cache, then boots and checks for a changing frame on Settings and Home. A Codespaces prebuild for `.devcontainer/ios/devcontainer.json` saves Linux dependencies and x86sim tools. Each phone fetches its own runtime, then saves its restart archive in the background after boot. Stopping before the archive finishes can require another download. Phone data lives outside the archive. Allow about 25 minutes and an 11 GB download on first use. GitHub clears `/tmp` on stop. The runner keeps a compressed copy of the runtime and a separate device directory under `/workspaces/.emuly-ios`. A wake extracts the runtime again and updates its dyld cache for the new filesystem. A container rebuild can require setup again. No Apple images are distributed with Emuly.
- The private runner uses the existing runner key, direct tickets, revocation and relay. The browser shares a single H.264 encoder across viewers. It starts on demand. A drag goes to the simulator input socket and ends on release or disconnect.
- The capture service reads frames on a private Unix socket. The agent does not need a browser or a video encoder. Use `GET /v1/phones/{id}/screenshot` for a full PNG. Send one of these bodies to `POST /v1/phones/{id}/input` with the same bearer key.

```json
{"type":"tap","x":393,"y":852}
```

```json
{"type":"swipe","x1":393,"y1":1300,"x2":393,"y2":400,"ms":300}
```

Coordinates use the 786 × 1704 screenshot. After a timeout, check the screen before repeating a gesture. A timeout can arrive after the gesture ran.

## Scope

The browser supports single-finger gestures, Home, recording and a separate browser window. Updated iPhone runners also accept App Switcher, US keyboard input and single-line printable ASCII paste (up to 2,000 characters). Select Audio before creation to enable sound and volume controls. See [iPhone boot options](../../docs/ios-service-options.md).

Reading the iPhone clipboard, native desktop mirroring, Android app management, adb, UI tree and agent-device are unavailable. The API keeps the existing `android_state` lifecycle field for compatibility. A new simulator or encoder must keep the runner health, screen and video contracts. Keep new iOS-only dependencies in the iOS group of `lib/phone/phone-setup-files.ts`.
