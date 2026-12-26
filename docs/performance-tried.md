# Performance ideas that did not help

Read this before you try to make phones or agent calls faster. Each idea below was tested or checked, and gave no gain or did harm.
If you try one again, say what is different this time. Add new failed ideas here, with numbers and the number of runs.

Full results: [performance report, 22 December 2026](reports/performance-2026-12-22.md).

## Tried on 21 and 22 December 2026

| Idea | Result | Why |
|---|---|---|
| Keep an unused phone connection open for 15 min, not 2 min | No gain: 1,936 ms and 1,902 ms for a call after 45 s (6 runs each). Reverted | The wait is GitHub's token check, not the connection. GitHub's session cookie works for 30 s only |
| Larger memory pages for the emulator (`transparent_hugepage` = `always`) | No gain: 31.6 s and 31.2 s for a boot with all files in memory (2 runs each) | The emulator already gets about 2.1 GB of large pages with the normal setting |
| Pre-read the boot files in the order that Android needs them, on a wake | No gain: 55.8, 57.8 and 60.9 s. With no pre-read: 52.4 and 57.0 s | The disk speed sets the time, not the order |
| Pre-read with 64 reads at a time, not 8 | No gain: 1,180 MB took 107 s (1 run) | The disk gives about 10 to 20 MB/s after a start, however many reads wait |
| Read the boot files early on a new phone, from a list made in the prebuild, before Emuly connects | Slower: median 82.2 s from start to Android ready, against 71.2 s (4 runs each) | Android booted about 6 s faster, but the early reading slowed the setup step from about 31 s to 53 s. Both use the same slow disk |
| Compress `system.img` and `vendor.img` (qcow2) in the prebuild | No gain: median 73.6 s, against 71.5 s (4 runs each) | A boot reads about 780 MB, not 1,145 MB, but the time stays the same. It works, and it makes the saved copy 3 GB smaller, so it can still be useful for storage cost |
| Send GitHub's session cookie to the public port | No gain: about 235 ms with it and 175 ms without it (14 calls each) | The public port has no token check to skip |
| Make screenshots smaller on the host, not in Android | Not built: about 0.3 s, and only on photo-like screens | Files also grow by 5 to 15% |
| Release the boot lock 10 s after the emulator starts | Harmful: a second emulator started on the same disk | On a cold disk the emulator needs more than 10 s to become qemu. The lock must wait for qemu |
| Find a ready-made tool for the slow Codespaces disk | None found | The disk is GitHub's own network image (`csfs-fuse`). ureadahead, eStargz and Nydus use ideas that we can copy |

## Rejected before, with the details elsewhere

| Idea | Where |
|---|---|
| Save and load an emulator snapshot: 163 to 201 s, against 108 to 145 s for a cold boot | Top of `phone/scripts/boot.sh` |
| 3 or 4 CPU cores for Android; the SwANGLE renderer | Comments in `phone/scripts/boot.sh` |
| Read the whole system image before the boot; a longer Android start limit | [cold-boot-disk-warmup-plan.md](cold-boot-disk-warmup-plan.md) |

## Not tested

- **Boot data packed together in the image.** Continuous reads gave about 15 MB/s just after a start, and scattered 128 KB reads 1.3 MB/s. But a third less data gave no gain (see above), so do not expect much.
- **All of this on a real new phone.** The tests restarted a phone and removed Emuly's files. Only a real GitHub prebuild can test a new phone's first boot with a changed image. Two real creates took about 138 s.
- **Google Play phones and the writable system option** with a compressed image.

## Mistakes that gave wrong numbers

- **A second test on the same machine.** GitHub often starts a codespace on the machine it had before, and that machine can still have the data. One pre-read took 16 s, most likely for this reason, and 107 s in another codespace. A high `/proc/uptime` right after a start means a reused machine: do not trust one fast run there.
- **A restart too soon.** GitHub gave the phone the same machine again, and today's setup went from 109 s to 65 s. Wait 3 to 4 min after the stop, and compare `/proc/sys/kernel/random/boot_id` between runs: a new value means another machine.
- **A pause that is too short.** With 3 s between calls, the session cookie was still valid, so a change looked ten times faster. Use a pause of more than 30 s.
- **A boot without the app's own calls.** The server also sends `/boot`. Without that call, the double emulator start did not show.
- **One run.** Boot times on the same phone differ by 5 to 10 s, and one wake took 114 s for no known reason. Use at least 3 runs, and swap the order of old and new.
- **Many test programs at once on the laptop.** Twelve Node programs that started together made each first call look 1 to 2 s slower.
- **`drop_caches` as a cold start.** It empties the memory only. The files are then on the local disk already, so the boot is much faster than after a real stop and start.
