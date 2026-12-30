# Deliberate failures

Node module load hooks changed one value in memory per run. Each process exited 1. No mutation was committed.

## Remove opening image quote

```text
✖ changing Google Play changes only the quoted image, preserving every screen and the final newline (5.0346ms)
```

## Remove final newline

```text
✖ changing Google Play changes only the quoted image, preserving every screen and the final newline (3.6446ms)
```

## Change Pixel 9 density to 421

```text
✖ changing Google Play changes only the quoted image, preserving every screen and the final newline (8.0333ms)
```

## Add Android 35 API image to TypeScript only

```text
✖ the images, machine and Android release agree with setup, prebuild, devcontainers and runner (6.9264ms)
```

## Use default preset instead of saved preset in setup

```text
✖ interrupted creation survives a restart, blocks replacement, and recovers the submitted display name across pages (213.0132ms)
✖ a pending start watches GitHub and starts setup when Available with saved settings (64.5579ms)
```

## Use generic instead of saved preset in runner updates

```text
✖ runner updates use saved screen and image (157.8357ms)
```
