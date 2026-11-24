# iOS phones in a codespace (experiment)

Branch `ios-agent-sim`. Not in production. This page records what we measured when we ran
[agent-sim](https://github.com/Developing-Gamer/agent-sim) (x86Sim: Darling, dynarmic, Mesa lavapipe) in an
Emuly codespace. The setup script draft is `phone/scripts/ios-setup.sh`. The devcontainer is
`.devcontainer/ios/devcontainer.json`.

## Open decision: Apple's license

The phone runs Apple's iOS simulator runtime (24B8117, downloaded from Apple's CDN) on non-Apple hardware. A
shared codespace prebuild that holds the runtime, or the pre-translated code made from it, gives Apple's files
to other users. That is redistribution. The prebuild below holds only open-source parts until this is decided.

## Machine

`standardLinux32gb`: AMD EPYC 7763 (Zen 3), 4 CPUs, 15 GB RAM. This account gets only the 2-core and 4-core
sizes, so all numbers are for 4 cores.

| Disk | Size | Survives a stop |
|---|---|---|
| `/` and `/workspaces` (one loop disk) | 32 GB, about 27 GB free | yes |
| `/tmp` | 118 GB | **no**: a stop deletes it, and its default ACL comes back |

## Speed (bench/run, 3 runs each)

Each row changes one thing. "Slim" is `AGENT_SIM_SERVICES=lean AGENT_SIM_EXTRA_JOBS=com.apple.sleepd`.

| Change | Boot to home | Launch settled | Scroll | Touch to frame | Memory |
|---|---|---|---|---|---|
| Baseline: default services, LP 2 | 78.4 s | 2.6–3.2 s | 14.5 fps | 84.5 ms | 4869 MB |
| Second boot, warm caches | 87.2 s | 2.6–3.1 s | 18.0 fps | 31.8 ms | 4182 MB |
| LP threads 3 | 89.3 s | 2.6–3.3 s | 17.1 fps | 43.0 ms | 4322 MB |
| LP threads 4 | 90.7 s | 2.6–3.6 s | 17.5 fps | 53.0 ms | 4241 MB |
| Metal only for backboardd | 103.8 s | 2.6–3.2 s | 17.5 fps | 43.2 ms | 4486 MB |
| `AGENT_SIM_SERVICES=lean` | 40.5 s | 2.4–3.2 s | 19.0 fps | 43.2 ms | 3260 MB |
| Lean, second boot | 38.4 s | 2.6–3.1 s | 18.1 fps | 54.6 ms | 3210 MB |
| Lean, `bundle/` deleted | 38.6 s | 2.6–3.2 s | 18.4 fps | 39.4 ms | 3095 MB |
| Lean, software drawing (Metal only for icons) | 37.4 s | 3.0–3.7 s | 18.2 fps | 42.8 ms | 2784 MB |
| Lean, LP 3 | 38.1 s | 2.4–3.3 s | 20.0 fps | 36.4 ms | 2974 MB |
| Slim | 32.3 s | 2.5–3.4 s | 19.2 fps | 51.1 ms | 2941 MB |
| **Slim, LP 3** | **31.4 s** | 2.5–3.3 s | 19.5 fps | 42.2 ms | 2877 MB |
| Slim, LP 3, again | 31.1 s | 2.5–3.1 s | 19.5 fps | 46.4 ms | 2835 MB |
| Slim, LP 4 | 31.6 s | 2.5–3.1 s | 19.9 fps | 35.0 ms | 2877 MB |
| Slim, LP 4, huge pages `always` | 31.3 s | 2.5–3.3 s | 19.8 fps | 43.2 ms | 2895 MB |
| Slim, LP 4, 1x screen (402×874) | 37.4 s | 2.5–3.2 s | 19.1 fps | 60.1 ms | 2698 MB |
| Slim, LP 3, runtime from squashfs (zstd, 1 MB blocks) + overlay, cold | 47.1 s | 2.5–2.8 s | 18.6 fps | 42.2 ms | 2588 MB |
| Same, warm | 43.9 s | 2.3–2.6 s | 18.2 fps | 53.6 ms | 2578 MB |

What the numbers say:

- Background services are the largest cost on 4 cores. Slim boots 2.5 times faster than the default and uses
  2 GB less memory. The cost: Photos, Wallet and Watch do not open.
- With fewer services, 3 or 4 lavapipe threads help a little. With the default services they make it slower.
- Fewer pixels (1x) and huge pages do not help: the ARM to x86 translation uses the CPU, not the drawing.
- Software drawing makes app launches about 0.5 s slower. Keep Metal for backboardd and iconservicesagent.
- Touch to frame changes from run to run (31–60 ms). Differences under about 15 ms are noise.

Best settings: `AGENT_SIM_SERVICES=lean AGENT_SIM_EXTRA_JOBS=com.apple.sleepd LP_NUM_THREADS=3`, the default
Metal setting, 2x screen.

## Setup time (fresh codespace, `ios-setup.sh`)

| Step | Time | In a prebuild |
|---|---|---|
| Packages | 76 s | yes |
| x86Sim translator build | 169 s | yes (open source) |
| Darling for system mode (`/opt/x86sim`) | 12 s | yes |
| Runtime: download 23 s, decrypt 40 s, unpack 231 s, link repair 91 s, link check 74 s | 472 s | Apple's files |
| First boot (it learns what runs) | 510 s | Apple-derived |
| Pre-translation (AOT image, 1.8 GB code) | 113 s | Apple-derived |

Without Apple's files in the prebuild, a new phone needs about 18 minutes before its first fast boot.

## Disk

| Item | Size | Needed after setup |
|---|---|---|
| `runtimes/*/extracted` | 20 GB (7.8 GB as squashfs zstd) | yes |
| `runtimes/*/bundle` (Apple's disk image) | 7.8 GB | no: deleted by `ios-setup.sh` |
| `~/.cache/x86sim/jc-24B8117` (pre-translated code) | 7.1 GB | yes |
| x86Sim app, Darling, agent-sim | about 2 GB | yes |
| Phone (`var/device-a64-p`) | 1.2 GB | yes |

## Traps

- `/tmp` has a default ACL (`other::rw-`). New files become world-writable, iOS launchd refuses its plists
  ("Path had bad ownership/permissions"), and the first boot never shows a frame. Remove it with `setfacl -k /tmp`
  before setup (the `acl` package must be installed first).
- The codespace has no systemd. `ios-setup.sh` installs stand-ins for `systemd-run`, `systemctl` and `loginctl`,
  and starts a session D-Bus by hand. The stall check must count the CPU of all the user's processes.
- A root-owned `a64prefix-p/private/var/tmp/x86sim-a64` from the last boot stalls the next boot on the Apple
  logo. Delete it before each start.
- The boot writes into the runtime folder (`LaunchAngels`), so a read-only squashfs needs an overlay on top.
- The phone crashed once after Safari (darlingserver exited). This is a known agent-sim issue.
