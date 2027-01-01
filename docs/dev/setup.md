# Setup and commands

```bash
npm ci             # install the locked dependencies (Node 24, or 26 and later; `npm ci` refuses an older one, and 25 for Vitest)
npm run dev        # http://localhost:5173, opens on the Low Light example (?starter for the plain starter)
npm test           # unit tests + tests/architecture.test.ts (layering) + tests/status-subscriptions.test.ts
npm run typecheck  # tsc --noEmit
npm run build      # typecheck + production build
```

Browser checks build the production app and serve it on port 4173 themselves (`PW_PORT=4174` picks another):

```bash
npx playwright install chromium               # once after install and after Playwright upgrades
npm run test:smoke                            # every smoke group: fast UI checks
npm run test:smoke:group -- smoke-samples     # one group: pulse, workbench, timeline, samples or library
npm run test:audio                            # the audio specs: real worklet output
npm run test:browser                          # both: the smoke groups (two workers), then audio (one)
```

Which group to run when is in [verification](verification.md).

On Linux, install the browser's system dependencies with `npx playwright install --with-deps chromium`. Failures keep
screenshots and traces in `test-results/` and an HTML report in `playwright-report/`.

The engine's measurements run in Node and only when asked (keep the machine quiet, see
[verification](verification.md#the-cpu-harness)). The golden renders run in `npm test`, on their fingerprints and their
bytes; `npm run golden` adds the WAVs, and the preset gate is a run of its own
([verification](verification.md#golden-renders)):

```bash
# every file in tests/measure, one process each, on native modules
npm run measure
# one of them; MEASURE_OUT_DIR=<folder> also writes its JSON
npm run measure -- tests/measure/engine-nodes.measure.test.ts
# the golden check with the WAVs: what npm test holds, and every frame (38 to 39 s on an Apple M3 Pro)
npm run golden
# the preset gate: a test per Factory item (about 27 s on an Apple M3 Pro)
npm run test:gate
# render the reference set
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-references.ts
# render it again and check every hash
node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/render-references.ts --verify
```

The reference WAVs go to `renders/<commit>/` at the repository root, which git ignores: each checkout and worktree
renders its own set (`SFX_RENDERS_DIR` points elsewhere). Without them `npm run golden` holds what `npm test` holds, the
fingerprints and the bytes the manifest in `docs/measurements/engine-pi-i5/` records. What each measurement and each golden mode covers is in
[verification](verification.md#the-cpu-harness).

Profiling the UI's per-frame work: `scripts/profile-status.cjs` (setups and usage in its header). The F1 capacity
and review benchmarks are in [`scripts/review-benchmark/`](../../scripts/review-benchmark/README.md).

The historical diagnostic reproductions (2026-10-18) for review findings F2–F25 are not part of any suite. They describe
pre-fix defects and are not expected to pass:

```bash
npx vitest run --config docs/archive/2026-10-perf-library/diagnostics/claims.vitest.config.mts
```

## Deploying to GitHub Pages

Pull requests, pushes to `main`, pushed tags `v*` and runs started by hand all run the unit and architecture tests,
the typecheck, a production build and the Chromium smoke suite. PRs have read-only repository permissions. Only a
pushed tag `v*` or a run started by hand (**Actions → Deploy to GitHub Pages → Run workflow**) deploys through
`.github/workflows/deploy-pages.yml`, after those checks pass; a push to `main` only tests, so a merge does not
publish.

One-time setup: in the repository's **Settings → Pages**, set **Source: GitHub Actions**. Then, under **Settings →
Environments → github-pages → Deployment branches and tags**, choose *Selected branches and tags* and add a tag rule
`v*` and a branch rule `main` (and any other branch a hand run should deploy from); otherwise the deploy job fails
with "not allowed to deploy ... due to environment protection rules". The site is then at
`https://<user>.github.io/sfx-lab-poc/`.

What each suite covers, and CI, are in [verification.md](verification.md). Things that have bitten before are in
[gotchas.md](gotchas.md).
