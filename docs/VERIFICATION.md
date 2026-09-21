# Verification record

Checked on 20 September 2026 on this Windows development computer (approximately 16 GB RAM). This report distinguishes software integration checks from live model quality and broad privacy benchmarks.

## Automated checks

| Check | Evidence and scope |
|---|---|
| Production TypeScript | `npm run typecheck`; current extension entrypoints and their production dependencies |
| Unit checks | 18 passed: privacy serialization, scan boundaries, secret scopes, malformed actions, completion evidence, encrypted profile round-trip/tampering, endpoint restrictions |
| Backend checks | 11 passed: shared contract validation, origin rejection, stream limits, rate limits, provider-error handling, controlled provider responses, unknown actions and targets |
| Installed Chromium | Final packaged-build run recorded in `artifacts/browser-results.json`; browser version supplied by Playwright's Chromium installation |
| Installed Firefox | `artifacts/firefox-results.json`; Firefox 155, real extension installed from its built directory |
| Asset integrity | 45 prepared runtime/model files checked against the locally generated SHA-256 manifest before building |
| Packages | `dist/packages.json`; extension-only ZIPs, member integrity checked, whole-archive SHA-256 recorded |

The Chromium suite covers real multi-page form submission, one-time approval, rejection of premature completion and malformed actions, repeated no-ops, budget extension, pinned-tab execution, local NER, image OCR, real Florence descriptions with automatic GPU selection and forced WASM, image-only private text masking before transmission, positive face detection, popup closure, shadow roots, same-origin frames, provider outage/resume, Stop during a planner request, approval invalidation after a page change, new-origin approval, worker restart, and interruption after an actual submission.

The restart checks reset a worker-local marker and verify that it is gone after stopping the Chrome worker. In the submission-interruption check, the website receives one actual POST, the worker stops before its response, and the resumed controller recognizes the confirmation without issuing a second POST. Merely reloading the UI is not counted as a worker-restart test.

Firefox performs a complete application with approval and a second complete application with real local NER enabled. It then runs real OCR, initializes face detection, generates a real Florence caption, and detects a positive face fixture. Both complete applications assert that synthetic name/email/phone values are absent from planner requests.

## What the planner tests establish

Browser workflow tests use a clearly labeled, controlled planner fixture. The form fields are actually filled, the page actually navigates, and the local website actually accepts a submission. These tests establish that observation, privacy processing, action execution, consent, verification, and checkpoint recovery work together for the tested cases.

The FastAPI provider tests use an HTTPX test transport. They check the real gateway contract and failure handling. Neither suite is a live hosted-model benchmark. Production has no scripted planner fallback.

**Live hosted AI remains unverified.** The existing development credential returned HTTP 401. `server/.env` requires a valid endpoint, model, and credential. `npm run check:planner` provides a synthetic live-provider smoke check after configuration; the complete browser workflow must then be evaluated against that provider.

## Local model observations

Real models used: quantized BERT NER, Tesseract English/Hindi assets, MediaPipe BlazeFace CPU detection, and Florence-2-base-ft q4. Florence ran on WebGPU in Chromium and on WASM in both browser harnesses. Exact values from the latest runs are in `artifacts/vision-automatic-results.json`, `artifacts/vision-wasm-results.json`, and `artifacts/firefox-results.json`.

Observed cold visual runs varied substantially with model loading and concurrent system work: basic OCR/face processing took several seconds; enhanced descriptions took roughly 16–35 seconds with WebGPU and about 70–73 seconds with WASM in the runs before final packaging. These are individual observations, not p50/p95 benchmarks. Enhanced descriptions are off by default. Standard local processing is bounded to 90 seconds; the opt-in enhanced Florence path allows one bounded 180-second local run because CPU/WASM inference is slower. Both report a recoverable failure if their limit is reached.

Face detection uses a whole-image pass plus overlapping crops so that small faces in desktop screenshots retain useful detail. A positive NASA portrait fixture is checked, but this does not establish face recall across lighting, pose, skin tones, or crowded images. OCR text masks and NER can still produce false positives and false negatives.

## Remaining release gates

1. Supply valid model access and measure live planning success on the demo and several representative websites. Confirm the selected provider's structured-output compatibility and response latency.
2. Evaluate labeled PII corpora in English and relevant Indian languages. Publish recall, precision, missed canaries and confidence intervals. Zero leaks of the particular synthetic canaries used here is not a zero-leak guarantee.
3. Benchmark latency, memory and battery on modest hardware, including repeated warm runs. The approximately 644 MB unpacked bundle includes offline models; packaging size and provisioning need work before a store release.
4. Evaluate long workflows, framework-specific forms, dynamic tables, authentication, and additional authorized origins. Closed shadow roots and arbitrary canvas/pixel clicking are not implemented. Uploads and CAPTCHAs ask for user assistance.
5. Review distribution permissions, dependency/model licenses and packaging for the intended release; prepare signed store submissions and a reproducible external security review.

Completion is bounded by the chosen rule and observed website evidence. It is not proof of arbitrary business outcomes or answer correctness. A website can show misleading confirmation text. Task-scoped approval also does not prove that every action selected by a model matches the user's intent.

## Evidence files

- `artifacts/workspace-completed.png`: the extension's real completed fixture run; its result explicitly names the fixture planner.
- `artifacts/local-vision.png`: local OCR/redaction workspace.
- `artifacts/face-redaction.png`: local positive face fixture with detected regions covered.
- `artifacts/verified-run.json`: measured Chrome run events and request counts.
- `artifacts/browser-results.json`: last full Chromium suite result.
- `artifacts/firefox-results.json`: Firefox workflow and local-model checks.
- `dist/packages.json`: verified package file sizes and hashes.

Two deprecation warnings originate in the installed Starlette test-client stack. They did not fail the backend tests. No unresolved application failure should be treated as a successful check; consult the saved reports for the latest run status.
