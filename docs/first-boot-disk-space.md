# Free disk space on a new codespace

Measured 29 December 2026 on two fresh codespaces without a prebuild (Android 12 and 13, 4 cores, 32 GB, Central India).

## What fills the disk

`/` and `/workspaces` share one 32 GB disk with the Docker data of GitHub's machine. A new machine keeps old Docker images there: about 19 GB on Android 12, counted as used space that no file in the container shows. Docker removes them about 2 minutes **after** the codespace finishes its creation commands:

| Codespace | Creation finished | Docker image folder changed | Wait |
|---|---|---|---|
| Android 12 | 05:59:13 | 06:01:03 | 110 s |
| Android 13 | 06:03:05 | 06:05:07 | 122 s |

On Android 12, free space rose from 3.5 GB to 22.5 GB. `onCreateCommand` runs before the cleanup, so a wait in `prebuild.sh` cannot work. The wait is in the setup that the server starts.

## What needs the space

The emulator makes a data partition only when 1.2 times its size is free. It counts a smaller partition as 6 GB.

| Partition | Free space needed (emulator 37.3.10) |
|---|---|
| 2, 4 or 6 GB | 7,373 MB |
| 8 GB | 9,830 MB |
| 10 GB | 12,288 MB |
| 12 GB | 14,746 MB |
| 14 GB | 17,203 MB |

The Android 13 standard image is 8.2 GB. Its install used 9.9 GB at the peak, because the zip and the unpacked files are on the disk together. The Android 12 image is 4.3 GB. After the cleanup and the install, three Android 13 codespaces had 18.7, 16.8 and 15.0 GB free, because GitHub leaves a different amount of Docker layers on each one. So 14 GB does not always fit there.

On a fourth one GitHub's cleanup kept its old `universal:6` image, and only 7,583 MB was free after the install: too little for a first boot. But 5.2 GB of the 8.2 GB `system.img` is empty blocks. `fallocate --dig-holes` gave them back in 14 seconds with the same SHA-256, and the phone started with 10 GB.

## What the scripts do

- `phone/scripts/env.sh` has the limits and `wait_for_disk`. Every wait ends 5 minutes after the creation, because no more space comes later.
- `setup.sh` waits for room for the image, then for the data partition. 14 GB is the goal, and room for 12 GB ends the wait. The phone gets the largest size that fits. If 6 GB does not fit, setup fails and the phone says that the disk is full.
- After the install, `setup.sh` releases the empty blocks of `system.img`.
- `prebuild.sh` never waits. It leaves the install or the first boot to the server's setup.
- A phone that has its Android data never waits, and its data disk is never made again or resized.
