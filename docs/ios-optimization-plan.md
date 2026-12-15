# iOS phone in a codespace: optimization plan

Goal: get the fastest iOS phone that a 4-core, no-GPU codespace can run. All 4 layers are open source
(x86Sim with dynarmic and AOT, Darling, Mesa lavapipe, metal2vulkan), so we can change any of them.

## How we iterate (the loop)

1. **Measure** with one fixed benchmark: the same scenarios, 3 runs, on the same machine size.
2. **Profile** to find the largest cost, and the layer that has it.
3. **Change one thing** in that layer.
4. **Measure again.** Keep the change only if it beats the noise (about 15 ms for touch, 2 s for boot).
5. **Record** the result in `docs/ios-agent-sim.md`, then go back to step 2.

Always fix the largest cost first. A 50% gain in a layer that uses 5% of the time gives only 2.5%.

## Phase 0: measurement (do this first, about 1 day)

| Item | What to add |
|---|---|
| Benchmark | `bench/run` has boot, launch, scroll, touch and memory. Add: Safari page load (example.com, wikipedia.org), Maps first draw, News first draw, and a cold launch of each app. |
| Correctness check | A screenshot per app, with a check that the screen is not black or empty. A fast black screen is a failure. |
| Profiler | `perf record -a -g` on the codespace during each scenario. Split the CPU time by layer: translated ARM code, the translator itself, darlingserver, lavapipe and llvmpipe, metal2vulkan, and the Linux kernel. |
| Per-layer counters | Count new translated blocks (AOT misses), Mach messages through darlingserver, and the frames and draw time in lavapipe. |

Output: a table such as "Safari page load = 9 s: 40% translation, 25% darlingserver, 20% drawing...".
This tells us which phase to do next. The phases below are guesses until we have that table.

## Phase 1: settings only, no code change (fast wins)

| Change | Why it can help |
|---|---|
| AOT training run: open each app, load pages and scroll before `aot update` | It removes live translation, the first cause of black and slow apps. Already proven: launches went from 3.9 s to 2.5 s. |
| A service set for each use case, built from the per-app needs (Maps needs `geod`) | Each daemon that we do not need costs CPU and memory. |
| `agent-sim effects reduced` (no blur, no transparency) | Blur is very expensive on a CPU GPU. |
| Keep Mesa's shader cache and metal2vulkan's cache on `/workspaces` | Shaders compile once only, not on each boot. |
| JavaScriptCore: check whether its JIT is on | If JavaScript runs in the interpreter only, a JIT can make it 5 to 20 times faster. |

## Phase 2: dynarmic and AOT (translation, likely the largest cost)

- Build with `-O3 -march=znver3` (the codespace CPU is AMD Zen 3), with LTO and then PGO.
- Turn on dynarmic's speed options: fastmem, block linking, the return stack buffer, and its unsafe float
  options (for example, skip NaN accuracy).
- Make the AOT cover whole hot libraries (WebCore, JavaScriptCore, UIKitCore), not only the blocks that ran.
- Check the size of the code cache. Make it larger if code gets thrown away and translated again.

## Iteration tracker (stability first)

| # | Item | State |
|---|---|---|
| 1 | darlingserver crash (stray resume), patch v3 | Fixed locally (2-h soak: 57 pages loaded, 14 failed, no panic). **Fixed upstream** in `x86sim/darlingserver` `757f254` (19 Nov). |
| 2 | **Find why Safari hangs**. Cold opens can hang. Other apps can also hang when they start XPC services (Maps, News, Mail). | Trace build reproduced a hang. A cfprefsd reply entered send, with no later copyout in the sample. **Fixed upstream.** `x86sim/darlingserver` head `e5438f3`: 30 of 30 cold opens loaded, 0 hangs, 0 panics (24 November 2026, 22:00 IST). |
| 2b | Likely cause (24 November 2026, 20:30 IST): `dtape_thread_sigexc_enter()` in `duct-tape/src/thread.c` sets `wait_result = THREAD_INTERRUPTED` even when a wakeup came first. `ipc_mqueue_post()` had already given the reply to the thread (`ith_kmsg`, `THREAD_AWAKENED`). `mach_msg` then returns `MACH_RCV_INTERRUPTED`, libsystem receives again, and the reply is lost. Trace: cfprefsd `send` to Safari's reply port, then no `copyout` and no `destroy`. Our fix v2 still hung on the first open. Upstream fixed it in `49d3107` ("don't turn a wait that a wakeup already ended into an interruption"), with `48e647f`, `d4f4c8b` and `e483b7a` for lost replies. | Closed: use upstream |
| 3 | Every built-in app draws | First screen: 21 apps x 3 cold launches, 63 of 63 drew (old build, `docs/ios-evidence/sweep-base/`). Deep use not tested. |
| 4 | Page load < 8 s, launch < 2 s, setup < 3 min | Open |
| 5 | **Race hunt and all-app bug list** (user request): Mach-right invariant checks, a PCT test mode (random microthread order with a fixed seed) in darlingserver, then a sweep over every installed Apple app (cold launch, draw check, hang and crash capture). Output: one list of every bug found, with evidence. | Launch sweep done: no bugs. Next: sweep with app use (search, scroll, open items) on the upstream build. |

| 6 | **Use upstream darlingserver**: x86Sim v0.5.2 pins `76ab857`, 67 commits behind. Ask for a release with `e5438f3` or later, then drop patch 0001. | Open |

Steps for item 2 (see `docs/ios-upstream-notes.md`, item 3a):

1. Make the hang occur. List the processes: does `com.apple.WebKit.WebContent` start, or start and stop?
2. Read launchd and `dserver.log` lines from the time of the hang.
3. Read the Safari thread stacks: which Mach port or socket does it wait on, and who should reply?
4. Compare the hang rate on the original darlingserver and on v3 (a lost Mach message would point to darlingserver).
5. Do a cold launch of each built-in app 10 times, and count the hangs, to see if other apps have the same bug.

## Phase 3: Darling (kernel imitation, cause of the crashes)

- Count Mach messages and system calls per scenario. Each one makes a round trip to `darlingserver`.
- Find the most frequent calls. Answer them in the process (shared memory) without a trip to the server.
- Add a watchdog that restarts the phone, and collect a core dump when darlingserver stops, so that we
  can find the crash bug and fix it.

## Phase 4: lavapipe and metal2vulkan (drawing on the CPU)

- Build Mesa with a new LLVM and `-march=znver3`.
- Draw only the parts of the screen that changed (damage regions), not the full 804×1748 frame.
- Tune `LP_NUM_THREADS` again after each phase, because the free CPU changes.
- Profile metal2vulkan's translation of each frame, and cache what it can.

## Phase 5: the codespace

- Put a prebuild in place for the open-source parts, so setup drops by about 4 minutes.
- Keep the runtime (squashfs) and the AOT cache on `/workspaces`, so a stop does not mean a new setup.
- Larger machines: this account has only the 4-core size. An 8-core or 16-core size gives the largest
  single gain, if Emuly's users can get it.

## Rules

- Keep our changes to the 4 projects as patches in our repo, with the upstream version pinned. Send good
  patches upstream so that we do not carry them forever.
- Each change needs a "before" and "after" number from the benchmark.
- Apple's license question stays open. It affects what a prebuild can hold.
