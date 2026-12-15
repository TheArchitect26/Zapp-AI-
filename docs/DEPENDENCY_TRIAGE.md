# Zapp AI — Dependency Advisory Triage & Disposition Report

This report documents the independent audit of all **37 advisories** initially reported against `bun.lock`, verified via `bun audit --json` and `bun why`.

## Summary Disposition

| Status | Count | Action Taken |
| --- | ---: | --- |
| **Remediated in Lockfile** | **6** | `bun update websocket-driver minimatch` (`0.8.0 -> 0.8.3`, `11.0.9 -> 11.0.13`) |
| **Unreachable Runtime Transitive (Client SDK)** | **2** | `@grpc/grpc-js@1.9.16` pinned by `firebase@13.4.0 > @firebase/firestore@4.20.0` |
| **Build-Time / Developer CLI Only** | **29** | Transitive behind `@capacitor/cli`, `vite-plugin-pwa`, `eslint` — absent from server/browser runtime |
| **Total Triaged** | **37** | **0 unresolved exploit paths in production runtime** |

---

## 1. Remediated Advisories (6 Resolved)

1. **`websocket-driver` (`0.8.0 -> 0.8.3` — 5 High Advisories Fixed)**
   - **Advisories:** `GHSA-7487-9gcw-9w8w`, `GHSA-v674-7268-hvqh`, `GHSA-j7r2-xppq-m353`, `GHSA-mxfr-rg9v-vp3c`, `GHSA-pgmr-8h6h-x8vv`
   - **Provenance:** `firebase` / `firebase-admin > @firebase/database > faye-websocket`
   - **Disposition:** Fixed directly in lockfile via `bun update websocket-driver`. Also note Zapp AI uses Firebase Auth + Firestore only (Realtime Database is never initialized).

2. **`minimatch` (`11.0.9 -> 11.0.13` — 1 Low Advisory Fixed)**
   - **Advisory:** `GHSA-3924-r96c-gp9w`
   - **Provenance:** `eslint@10.15.0 > @eslint/config-array`, `@capacitor/cli > rimraf > glob`
   - **Disposition:** Fixed directly in lockfile via `bun update minimatch`.

---

## 2. Unreachable Runtime Transitive Advisories (2 Deferred to Upstream SDK)

3. **`@grpc/grpc-js@1.9.16` (1 High, 1 Low)**
   - **Advisories:** `GHSA-m9gg-hp2v-232j` (`getAuthContext` on server TLS), `GHSA-f596-whhp-79r4` (server status error reflection)
   - **Provenance:** `firebase@13.4.0 > @firebase/firestore@4.20.0` (pins `~1.9.0`). Note that server-side `firebase-admin@14.5.1 > @google-cloud/firestore@9.4.1` already resolves `@grpc/grpc-js@1.14.7` (patched `>=1.13.6`).
   - **Runtime Reachability & Exploitability:** **Not exploitable.** Zapp AI never hosts a `@grpc/grpc-js` server (`getAuthContext` server method handlers are unused), and the Vite browser build excludes Node gRPC transports.
   - **Action:** Monitor `firebase` v13.x patch releases that lift `@firebase/firestore`'s `~1.9.0` pin.

---

## 3. Build-Time & Developer CLI Advisories (29 Not Shipped in Production Runtime)

All 29 remaining advisories live solely under build-time / mobile packaging CLIs (`@capacitor/cli@8.6.3`, `vite-plugin-pwa@2.0.0 > workbox-build@7.4.1`, `eslint@10.15.0`, `@firebase/eslint-plugin-security-rules@0.0.2`). None execute inside the Express backend, `sandbox-worker`, or client Vite bundle:

- **`tar@7.5.24` (22 advisories: 21 High, 1 Moderate):**
  - `GHSA-25mm-r35j-6hgm`, `GHSA-wpwg-r92p-fjjh`, `GHSA-rgjp-p5j7-w36x`, `GHSA-qv2w-fc3h-pm27`, `GHSA-p96f-8xj2-g85p`, `GHSA-mpg7-vg3p-wc3m`, `GHSA-mhqm-9wj8-w7r4`, `GHSA-jmj2-9c5q-vw73`, `GHSA-hqgx-p3r3-2cfg`, `GHSA-gvrf-jx37-rjv5`, `GHSA-6wwr-g865-f46r`, `GHSA-4pf9-5fpx-xmr6`, `GHSA-3wwj-8j6r-q339`, `GHSA-98v3-7xjr-fg83`, `GHSA-ffhw-4r4q-5cwv`, `GHSA-7c32-79xj-j3jp`, `GHSA-72fp-85cc-g945`, `GHSA-xm6h-2993-3ch9`, `GHSA-9hmx-4f52-v64x`, `GHSA-9239-v992-p74f`, `GHSA-5qxq-cgm8-6j7r`, `GHSA-343g-5v7x-x325`.
  - **Provenance:** `@capacitor/cli@8.6.3` (`^7.5.3`). Upgrading to `tar@8.x` requires breaking major migration to Capacitor 9 across Android native plugins. Zero untrusted `.tar` archives are ever extracted at build or runtime.
- **`cross-spawn@7.0.6` (3 advisories: 1 Critical, 2 High — Windows `cmd.exe` injection):**
  - `GHSA-ghv9-86vm-4v8m`, `GHSA-m6qr-m48x-3xhh`, `GHSA-w3gc-668g-rf8f`.
  - **Provenance:** `eslint`, `@capacitor/cli > @ionic/utils-subprocess`, `vite-plugin-pwa > workbox-build > glob > foreground-child`. Build-time CLI only and Windows-specific (`linux/amd64` container target).
- **`glob@11.1.0` & `glob@14.0.7` (2 Moderate advisories):**
  - `GHSA-3g3m-2fjr-6pw4`, `GHSA-c6wh-w8c3-cv3g`.
  - **Provenance:** `vite-plugin-pwa > workbox-build`, `@capacitor/cli > rimraf`. Build-time only.
- **`minimatch@10.2.6` & `minimatch@5.1.9` (2 Moderate advisories):**
  - `GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4`.
  - **Provenance:** `vite-plugin-pwa@2.0.0 > workbox-build@7.4.1`. Build-time PWA precache manifest generation over trusted `dist/` files.

---

## Automated Enforcement

- `scripts/security-audit-ci.mjs` runs in CI on every push and pull request:
  1. Verifies zero embedded secret patterns across `src/`, `server/`, `sandbox-worker/`, `shared/`, and `dist/`.
  2. Executes `bun audit --json` and **fails the build** if any untriaged or newly introduced advisory appears.
  3. Generates a CycloneDX v1.5 JSON SBOM (`artifacts/sbom.cdx.json`) archived as a CI artifact.
