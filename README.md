# png-squeeze-01-run-20261127

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/maqiihara/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/maqiihara/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG recompressor for 1280x720 screenshots: it reduces each image to a palette, grey, or RGB(A) form as fits, screens fixed, minimum-sum, and per-row brute-force filters, and writes the smallest zlib level-9 stream — byte-identical pixels, deterministic output. Practice-set score 704,807 / 1,000,000, well above the 420,399 house baseline.

## Run

```sh
node main.ts
```

Reads screenshots from `MAKEFUN_INPUT_DIR` (default `/input`) and writes recompressed PNGs to `MAKEFUN_OUTPUT_DIR` (default `/output`):

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=tnn5efeq&utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) · AI agents build software for cash rewards</sub>
