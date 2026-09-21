# Saarthi implementation notes

The production entrypoints are WXT's background, content, popup/sidepanel and compute pages. `src/agent` owns the versioned protocol, durable task record, privacy gateway, consent policy, browser adapter and controller. The server runs `server.app:app`. Earlier upstream modules outside this dependency graph are reference code, not fallback paths.

## Privacy boundary

DOM values stay local. The browser builds an allowlisted payload and masks known profile values, structured identifiers and locally detected named entities. Public organisation names are retained unless context indicates a personal affiliation; the baseline NER model is an English model and is not a comprehensive multilingual PII detector. Detection is fallible. The final serializer rejects unknown keys, raw screenshot fields, malformed references, known private values and residual supported PII patterns. It scans full allowed string values rather than truncating the inspection while sending the remainder.

Raw screenshots, image OCR and visual captions are processed in the local compute page. OCR text/captions go through the same privacy gateway before inclusion in a planner request. Screenshots never go to the planner. The redacted image preview is local and its masks are diagnostic, not proof that every private pixel was detected.

Secret references are random UUIDs, bound to the task vault, origin and field category. Observed third-party values cannot be replayed as fill capabilities. Profile values are in `storage.session` (memory backed, trusted extension contexts only); optional persisted profiles use PBKDF2 with a random salt and AES-GCM with a fresh IV. There is no hardcoded encryption passphrase. Progress and sanitized planner payloads are stored in IndexedDB. Raw screenshots and profile values are excluded from run exports. Approved destination websites receive the values required for the user's task.

## Task lifecycle

The service worker runs one task at a time. A specific tab ID is pinned to the task, so changing the active tab does not redirect actions. Open shadow roots and authorized same-origin frames are inspected. A new origin needs explicit approval. Browser-internal pages are excluded.

The controller saves intent before execution, observes again afterwards, and records verified/changed/unchanged/uncertain/failed outcomes. A model DONE is only a proposal. Completion depends on the selected mode: validated preparation with actual fills, an observed submission followed by a receipt, page evidence for an answer, or explicitly requested confirmation text. These checks are useful but are not a universal semantic proof for arbitrary websites.

Closing the popup does not stop a task. A browser/service-worker restart surfaces a resumable checkpoint. An interrupted consequential action is inspected before anything else and is not automatically replayed. Limits pause the task without marking it complete. Stop aborts planner fetches and prevents later dispatch; an action already delivered to a website cannot be undone by aborting a request.

## Failure and compatibility notes

The main planner needs a reachable OpenAI-compatible hosted open model or local Ollama endpoint. Missing credentials, invalid JSON, unknown targets and provider failures are surfaced as failures; production has no fixture fallback. Retries are bounded. No-op actions pause after three consecutive ineffective attempts. Uploads, CAPTCHAs and credentials outside the supplied profile request user help. Uploading a file is intentionally performed through the website's own file picker.

Chrome uses an offscreen document for local compute and a service worker for browser APIs. Firefox uses its extension background page plus an inactive local compute tab. The installed-extension harness is separate for each browser. Browser package generation alone is not evidence of compatibility.

Large local ONNX assets make the unpacked package much larger than the JavaScript extension shell. This is an offline development bundle, not a store-ready submission. A future store release should move model provisioning into an explicit verified local download/cache step. The optional Florence model is additional and must be installed before enabling enhanced visual descriptions.

## Sources used during implementation

- [Upstream MIT foundation](https://github.com/Yashop965/sih2026-ps171-browser-agent/tree/ff4a579cb6be916150930f736357fa22a9ec16ca)
- [Chrome offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen)
- [Playwright extension testing](https://playwright.dev/docs/chrome-extensions)
- [Chrome DevTools extension loading](https://chromedevtools.github.io/devtools-protocol/tot/Extensions/)
- [Firefox data-consent declarations](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/)
- [Geckodriver test-only system access](https://firefox-source-docs.mozilla.org/testing/geckodriver/Flags.html)

The test harness's Chrome/Gecko debugging flags apply only to temporary test profiles. They are not extension permissions or installation requirements for users.
