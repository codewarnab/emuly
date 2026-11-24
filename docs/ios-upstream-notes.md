# Upstream notes: x86Sim, dynarmic, Darling, metal2vulkan, Mesa

These are findings for the open-source projects under [agent-sim](https://github.com/Developing-Gamer/agent-sim).
Each one is useful to any user of these projects, not only to Emuly. We do not open PRs from here. Each item
gives the evidence, so that a maintainer or a later PR can use it.

Test machine for all items: GitHub Codespaces `standardLinux32gb` (AMD EPYC 7763, Zen 3, 4 vCPU, 16 GB, no GPU),
Ubuntu 24.04 container, Linux 6.8.0-1070-azure (Hyper-V guest). x86Sim v0.5.2 with agent-sim's 2 patches,
iOS runtime 27.2 (24B8117), iPhone 17 Pro at 2x.

Status words: **Found** (seen and measured), **Tested** (a change exists and we measured it), **Idea**
(not tried).

## x86Sim / agent-sim (setup and docs)

### 1. The AOT image does not cover app code until apps run — Tested

- **What:** `x86sim aot build` after the first boot covers only the code that the boot ran. WebCore,
  JavaScriptCore, SwiftUI, NewsFeed and other app frameworks stay live-translated. `aot status` showed
  "present, not current", 205 of 1529 chunks stale (WebCore had 136791 live-translated blocks).
- **Effect:** Apps showed black screens for many seconds, and launches were slow. After we opened the apps and
  ran `aot update` (50 s): Calendar launch 3.9 s to 2.5–3.0 s, Maps 4.3 s to 3.0 s. Two later demos had no
  darlingserver crash (two earlier demos crashed); the link to the crash is not proven.
- **Proposal:** a setup step that opens each built-in app (and loads a page in Safari) before `aot build`, or
  ship a training profile for the common apps.

### 2. Lean services: Maps needs `geod` — Tested

- **What:** with `AGENT_SIM_SERVICES=lean`, Maps draws only black. Its log shows
  `failed to do a bootstrap look-up: xpc_error=3` for `com.apple.geod` and
  `GEOErrorDomain Code=-15 "Unable to connect to geod"`.
- **Effect:** lean plus `com.apple.geod com.apple.locationd com.apple.Maps.mapssyncd com.apple.pasteboard.pasted
  com.apple.calaccessd com.apple.usernotificationsd` draws the Maps UI. Boot 51 s against 48 s for lean.
  The map tiles stay empty (not solved yet).
- **Proposal:** add `com.apple.geod` to `LEAN_JOBS` (the comment says lean is "only the services the built-in
  apps need to open").

### 3. Codespace (no systemd, `/tmp` ACL) — Found

- `/tmp` in a codespace has a default ACL `other::rw-`. Files under it become world-writable, and launchd_sim
  refuses its plists ("Path had bad ownership/permissions"). The first boot never shows a frame. A setup check
  for a default ACL on the install root would save hours.
- No systemd in the container: `systemd-run`, `systemctl` and `loginctl` are missing. We used small stand-ins.
  A documented "no systemd" mode would help all container users.

### 3a. `agent-sim open URL` hangs Safari when Safari is not running — Found

- **What:** with Safari closed (`agent-sim terminate com.apple.mobilesafari`), `agent-sim open https://...` starts
  MobileSafari, but no WebKit web process starts. Safari waits in `skb_wait_for_more_packets` (a socket read)
  for minutes, and `snapshot` says "not answering yet". Reproduced 3 times.
- **Works:** `agent-sim launch com.apple.mobilesafari`, wait, then `open URL`: the page loads (13.8 s warm).
- **Also seen:** once, during this hung state, a following `launch --logs` was followed by a darlingserver exit
  (the whole phone stopped). No core dump: the host's `core_pattern` pipes to apport, which skipped it
  ("over core_pipe_limit"). Set `core_pattern` to a file to catch the next one.
- **Proposal:** in `open`, launch the app first and wait for it to answer, then send the URL; and find why a
  cold start with a URL never creates the web process.
- **Update (gdb on a debug darlingserver, cold `open`, 2026-11-24):** the web processes do start (WebContent,
  Networking, GPU). The hang is a lost Mach reply:
  1. Safari's main thread (and one more thread) wait on a user-space lock (futex, value `0x2102`).
  2. The lock owner is Safari thread 27451 (thread port `0x2103`). It holds the lock and waits in `mach_msg` on
     its special reply port (`ip_specialreply = 1`, 31 messages received before, 0 queued).
  3. One send-once right to that reply port exists (`ip_sorights = 1`), but no task's port space holds it, and no
     queued message on any task's port carries it. So the right is held outside all tasks: by a kernel-owned port,
     by a dead process that was not cleaned up, or it leaked. The reply can never come.
  - Next: log in darlingserver when a send-once right to a special reply port is made and when it is used or
    destroyed, then find the step that loses it.

### 3b. Maps tiles need a Mac's `GeoServicesData` — Found

`boot-a64.sh` prints "no runtimes/macos-host/System/Library/GeoServicesData ... Maps has no tiles". The data
comes from a real Mac (`fetch-macos-host.sh`). On a Linux-only host, Maps can only draw its UI. A doc line on
this in the README would save time.

### 3c. Page load is limited by one thread — Found

A perf profile of a warm Wikipedia load (13.8 s): 50% of the 4 CPUs idle. The WebKit web process uses about one
core. In that process: AOT code about 41%, live translation (`libarm64jit.so`: `RegAlloc`, `EmitX64`) about 23%,
Linux kernel about 23%. So for page loads, single-thread speed and AOT coverage matter, not core count.

## Darling / darlingserver

### 4a. darlingserver panics during Safari use (the "phone crash") — Found, 2 core dumps

The whole phone stops when darlingserver aborts. With `core_pattern=/tmp/cores/core.%e.%p` and `ulimit -c
unlimited` we caught 2 aborts in about 10 minutes of Safari page loads (Wikipedia, example.com). The panic text
is in the core (darlingserver prints it to stdout, which nobody logs):

1. `darlingserver duct-tape panic: "semaphore_block\n"` at `duct-tape/xnu/osfmk/kern/sync_sema.c:635`.
   Stack: `MachMsgOverwrite` → `mach_vm_remap_external` → `dtape_hook_task_map_file` → `Process::mapFile` →
   `Thread::mapFile` → `Thread::_mmap` → `Thread::_s2cPerform` → `dtape_semaphore_down_simple` →
   `semaphore_wait_internal` → `panic`. A `thread_block` with a continuation returned, which XNU never expects.
2. `darlingserver duct-tape panic: "Bad tailq elm ... next->prev != elm @20"` at `duct-tape/src/condvar.c:20`
   (the `TAILQ_REMOVE` in `dtape_condvar_signal`). Stack: `ThreadSuspended::processCall` →
   `Thread::waitWhileUserSuspended` → `dtape_thread_wait_while_user_suspended` → `dtape_condvar_signal` → `panic`.
   The condvar wait queue is corrupt.

Both are in the emulation of thread suspend and resume. A theory for (2), not proven: `dtape_condvar_wait` and
the mutex code share one link (`thread->mutex_link`). A thread can get two resumes (a spurious
`Thread::resume()` plus the condvar signal). The second resume then wakes it from a later mutex wait while its
link is still in the mutex queue, so the next queue operation finds a broken list. Both crashes come under
heavy load (WebKit starts and stops many processes and threads), which matches what we saw: crashes stopped
for a while after the AOT update lowered the load.

**Root cause (found):** `Thread::resume()` (`src/thread.cpp`) resumes any suspension and does not check its
reason. A resume that is meant for one reason can reach a thread in an unrelated XNU wait (a "stray resume").
`thread_block()` then returns while the thread is still `TH_WAIT`, with `wait_result == THREAD_WAITING`, and
XNU callers panic. The main source: `thread_release()` (`duct-tape/src/thread.c`) resumed the thread each time.
JavaScriptCore's garbage collector suspends and resumes its threads many times each second, so the chance of a
stray resume grows with load and with run time. That is why the phone crashed after about 25 minutes.

**Fix (local patch v3, `phone/patches/darlingserver/0001-thread-wait-stray-resume.patch`):**

1. `thread_release()` resumes only if the thread is suspended for a user suspend (`waiting_suspended`).
2. `x86sim_end_stray_wait()` runs after each suspend in `thread_block_parameter()` and
   `thread_continuation_callback()`. If `TH_WAIT` is still set, an interruptible wait ends as
   `THREAD_INTERRUPTED` (with `clear_wait()`), and a `THREAD_UNINT` wait suspends again.
3. `thread_mark_wait_locked()` sets `TH_UNINT` for `THREAD_UNINT` waits, as XNU does. Darling dropped it, so
   `clear_wait()` could end uninterruptible waits (an `mpsc_queue.c:273` assertion under fault injection).
4. The condvar has its own queue link (`condvar_link`), not `mutex_link`.
5. `semaphore_convert_wait_result()` maps `THREAD_WAITING` to `KERN_ABORTED`, not `panic("semaphore_block")`.
6. `panic()` also writes to `dserver.log`, and each stray resume is logged with its source.
7. Fault injection for tests: `DSERVER_FI_STRAY=N` (or the file `/tmp/x86sim-fi-stray`, because the Darling
   launcher clears the environment) makes 1 in N waits return at once, as a stray resume does.

**Tests** (4-core Codespace, Safari loads 5 Wikipedia pages in a loop; a failed page restarts Safari):

| Build | Run | Pages loaded / failed | darlingserver |
|---|---|---|---|
| original | 25 min | 8 / 4 | panic |
| v3 without the `TH_UNINT` change | 36 min | 20 / 5 | alive, 0 stray resumes |
| v3 without `TH_UNINT`, fault injection 1 in 100 | 1 min | — | `mpsc_queue.c:273` assertion |
| v3, fault injection 1 in 100 | 21 min | 8 / 2 | alive, no panic |
| v3, fault injection 1 in 20 | 19 min | 2 / 3 | alive, no panic (slow: 1 in 20 waits interrupted) |
| v3, no fault injection | 2 h | SOAK_RESULT | SOAK_ALIVE |

The failed pages are a separate Safari hang (item 3a). `phone/scripts/ios-watchdog.sh` restarts the phone if
darlingserver stops, and keeps the panic lines and the core in `/workspaces/ios-crashes`.

**Proposals for upstream:** log darlingserver's stdout to the phone log, so that each panic is visible; make
`Thread::resume()` carry a reason, or give each wait a generation number, so that a resume can only end the wait
it was meant for.

**Also:** the host's `core_pattern` (Ubuntu: apport) dropped all cores ("over core_pipe_limit"), because 100
processes die together when darlingserver goes. A doc line for debugging: set `core_pattern` to a file.

### 4b. No `process_vm_readv` on some microVM kernels (Docker cloud sandboxes) — Found

On a Docker cloud sandbox (Linux 6.12.114, microVM, 16 vCPU), launchd (`mldr`) exits at once, and
`dserver.log` shows `Failed to write 704 byte(s) ... : 38 (Function not implemented)`. The kernel has no
`process_vm_readv`/`process_vm_writev` (`CONFIG_CROSS_MEMORY_ATTACH` off). darlingserver uses them in
`Process::_readOrWriteMemory` (`src/process.cpp`). The translator uses them for self-reads in 12 places
(`linux/arm64jit/jit.cpp`, `handlers.cpp`, `host.cpp`, `signals.cpp`). **Proposal:** on `ENOSYS`, fall back to
`pread`/`pwrite` on `/proc/<pid>/mem` (jit.cpp:293 already does this in one place). Also on that host: Darling's
overlay prefix cannot live on an overlay root filesystem ("not supported as upperdir"), and `setup-vm.sh` needs
`USER` set (`line 53: USER: unbound variable`).

### 4. `PROCMAP_QUERY` fallback parses all of `/proc/<pid>/maps` on Linux < 6.11 — Found

- **What:** `Process::lookUpRegion` (`src/process.cpp`) uses the `PROCMAP_QUERY` ioctl (Linux 6.11+). On an older
  kernel it falls back to reading and parsing the whole `/proc/<pid>/maps` text for each lookup.
  `dtape_share_region` (`duct-tape/src/memory.c`, about line 1182) also reads the whole file with
  `std::ifstream`. Each `mach_make_memory_entry` (each xpc_shmem, each xpc_data > 16 KB) does this.
- **Evidence:** a perf profile during a Safari page load on Linux 6.8: darlingserver had 5.8% of all CPU samples.
  Its top kernel symbols are the maps text generation: `mangle_path`, `show_vma_header_prefix`,
  `seq_put_hex_ll`, `prepend_path`, `strchr`. WebKit processes have very many VMAs, so each read is long.
- **Why it matters:** many hosts run older kernels: Ubuntu 22.04/24.04 GA kernels, cloud VMs, Codespaces (6.8).
- **Ideas:** cache the parsed map per process and drop the cache on the process's next mmap/munmap/mprotect
  (darlingserver sees those calls); or read only from the address with a binary search over a cached list; or
  use `/proc/<pid>/map_files/` for the inode check.

## dynarmic (x86Sim fork)

_(next: profile of translate time against run time; build flags)_

## Mesa lavapipe / metal2vulkan

_(next: draw cost per frame)_
