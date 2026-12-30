# iOS screen controls

This is the first part of the iOS runner. A running x86sim phone in the Codespace can use the same screenshot, tap and swipe handlers as Android. The dashboard cannot create an iOS phone yet.

## Try a running simulator

From the repo root in a Linux Codespace with the simulator already booted, set X86SIM_ROOT to the absolute runtime directory containing cli/x86sim. Use Python 3 with NumPy and Pillow. Start the capture service as the simulator user. It reads SIMFB_RING_LINUX and listens on a private Unix socket.

```sh
python3 -I phone/ios/screenshot.py serve /tmp/ios-screenshot.sock
```

In another terminal with the same simulator environment, run this read-only check.

```sh
node --input-type=module <<'JS'
import { createIosScreenRoutes } from "./phone/ios/screen.mjs"
const routes = createIosScreenRoutes({
  root: process.env.X86SIM_ROOT,
  socket: "/tmp/ios-screenshot.sock"
})
const { png } = await routes["GET /screenshot"]()
console.log(png.length, "PNG bytes")
JS
```

Use the existing runner request bodies for POST /tap and POST /swipe. Coordinates are pixels of the full screenshot. Only the simulator adapter knows how to invoke x86sim. The capture service always reads a fresh frame and reuses the encoding only when the frame number and pixels match.

## Next integration steps

- Select the adapter when provisioning an iOS Codespace and manage the capture service with the simulator.
- Connect the handlers behind runner authentication. Report only supported operations in health.
- Connect browser video and touch, then verify the same phone through the browser and agent API. Agent operations must keep working with the browser closed.

Keep Android setup independent of the iOS runtime. No Apple software or simulator images are included.
