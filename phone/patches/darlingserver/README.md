# darlingserver patches (iOS experiment)

Local fixes for x86Sim's darlingserver (`x86sim/darlingserver`, pinned by x86Sim v0.5.2, commit `76ab857`). These
are not sent upstream yet. The evidence is in `docs/ios-upstream-notes.md`, item 4a.

| Patch | What it fixes |
|---|---|
| `0001-thread-wait-stray-resume.patch` | darlingserver aborted (and the whole phone stopped) under Safari load: `panic "semaphore_block"` (a `thread_block()` returned on a resume that was not its wakeup, with `THREAD_WAITING`) and `panic "Bad tailq elm"` in `condvar.c` (condvar and mutex waits shared one queue link). v3: `thread_release()` resumes only a user-suspended thread; after a stray resume an interruptible wait ends as `THREAD_INTERRUPTED` and a `THREAD_UNINT` wait (now marked `TH_UNINT`, as in XNU) suspends again; the condvar has its own link; `THREAD_WAITING` becomes `KERN_ABORTED` in `semaphore_convert_wait_result()`; `panic()` and stray resumes go to `dserver.log`. Fault injection for tests: put N in `/tmp/x86sim-fi-stray` (1 stray resume in N waits). |

Test numbers are in `docs/ios-upstream-notes.md`, item 4a. `phone/scripts/ios-watchdog.sh` restarts the phone if
darlingserver stops and keeps the panic lines and the core.

Patch 0001 matches the saved clean `v4.diff`. Its stray-resume logs use the error level.
The old soak binary used warning logs, which the default log filter drops.
An empty log from that binary cannot prove zero stray resumes.
The temporary reply tracing fields and logs are not part of patch 0001.
There is no patch 0002. Upstream `x86sim/darlingserver` head `e5438f3` fixes the crash (`757f254`) and the Safari
hang (`49d3107`). It passed 30 of 30 cold Safari opens with no panic. Use that head, not patch 0001, when you build
darlingserver. Patch 0001 stays only for the pinned `76ab857`.

## Build and install

darlingserver builds only inside Darling's CMake tree (it needs Darling's `mig`).

```sh
cd x86sim/external/darling            # x86Sim v0.5.2, submodules over HTTPS
git submodule update --init --recursive --depth 1
git -C src/external/darlingserver apply /path/to/0001-thread-wait-stray-resume.patch
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=RelWithDebInfo -DCMAKE_C_COMPILER=clang \
  -DCMAKE_CXX_COMPILER=clang++ -DCMAKE_INSTALL_PREFIX=/opt/x86sim/darling -DTARGET_i386=OFF \
  -DCOMPONENTS=stock -DENABLE_METAL=OFF
ninja -C build darlingserver          # 34 s on 4 cores after configure
sudo install -m 755 build/src/external/darlingserver/darlingserver "$(readlink -f /opt/x86sim/darling)/bin/darlingserver"
```

Ubuntu 24.04 needs the Darling build packages (`pkg-config bison flex libfuse-dev libcap-dev ...`). Clang 18 does
not know `-fno-objc-constant-literals` (x86Sim's release build passes it); darlingserver does not need it.
Restart the phone after the install.
