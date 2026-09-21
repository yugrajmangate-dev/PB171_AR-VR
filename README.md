# Saarthi — private browser assistant

Saarthi helps fill and navigate websites while keeping raw profile values and screenshots out of AI planning requests. The browser reads a page, masks private details locally, asks a model for one structured action, performs it, and checks the result. It saves progress and pauses with an explanation when it cannot verify the next step.

This is the implemented SIH26171 prototype, adapted from an MIT-licensed browser-agent foundation. See [provenance and licenses](THIRD_PARTY_NOTICES.md), [implementation notes](docs/IMPLEMENTATION.md), and [verification results](docs/VERIFICATION.md). Earlier upstream documents and modules outside `src/agent`, the current entrypoints, and `server/app.py` are historical reference material. Their benchmark claims do not describe this build.

## Current status

- Chrome MV3 and Firefox MV2 extension bundles, a React workspace/side panel, and a FastAPI planner gateway are implemented.
- Real local BERT entity detection, English/Hindi OCR, face detection, and optional Florence image descriptions use bundled assets. Models and screenshots are processed locally.
- Actual installed-extension tests exercise filling, dropdowns, checkboxes, review, approval, submission, confirmation, privacy checks, and recovery. Browser workflow tests use an explicitly controlled planner fixture. They do **not** measure live AI reasoning quality.
- The hosted planner is configured in `server/.env`, with `llama3.2:latest` configured as an automatic Ollama failover. The live gateway and local fallback smoke checks pass; provider availability can still change independently of the extension.
- This is an unpacked development prototype, not a signed store release or a claim of reliable automation on every website. See the verification report for untested requirements.

## Run on this computer

The environment, dependencies, models, and browser builds have already been prepared in this project.

1. Fill `server/.env` with your hosted model's `PLANNER_BASE_URL`, `PLANNER_MODEL`, and `PLANNER_API_KEY`. Keep the key in that file, not in chat or the extension. Use an OpenAI-compatible chat-completions endpoint that supports JSON-object responses.
2. In PowerShell in the project folder, run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts/start.ps1
   ```

   If another local program already owns port 8765, use `powershell -ExecutionPolicy Bypass -File scripts/start.ps1 -DemoPort 8766` and open the printed demo URL.

3. In Chrome, open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select the project's `dist/chrome-mv3` folder. Click Saarthi, then **↗** for a full workspace. After every rebuild, click Chrome's **Reload** button for Saarthi and refresh the website tab once; an already-open tab may still contain the old content script.
4. In Firefox, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `dist/firefox-mv2/manifest.json`. The temporary add-on must be loaded again after Firefox restarts. Firefox uses an inactive extension tab for local inference; keep that tab open.
5. Open [the local scholarship website](http://127.0.0.1:8765/scholarship). This is the demo website, while the planner is always on `http://127.0.0.1:8000`. If port 8765 is already occupied by another local program, start the demo on another port and select that page; a `{"detail":"Not Found"}` response on 8765 is a different server, not a planner failure.
6. Expand **My private details** and enter fictional details, for example `Ananya Sharma`, `ananya.synthetic@example.com`, and `9876543210`. Enter: “Complete this scholarship application using my details and choose Computer Science.” Select **Submission is confirmed**, with confirmation text `Application received`.
7. Start the task. Approve the final submission when prompted, or explicitly authorize consequential actions for this task before starting. Inspect **Privacy activity** to see the actual protected planner payload. The demo only submits to the local test website.

Use **Connection → Check connection** to inspect server configuration. A configured server is not proof that a provider key is valid; the first real task checks access. If a call fails, configure the server, restart it, then resume the saved task. Use the local details fields for private values rather than embedding them in the instruction.

After configuration, `npm run check:planner` sends a tiny synthetic question through the real gateway and checks that the live model cites its page evidence. Then run the browser demo to evaluate actual planning and task completion.

To stop services started by the helper:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/stop.ps1
```

After changing `server/.env`, stop and start the server to load the new values. A local Ollama failover is documented in `server/.env.example`; its model must already be downloaded and the Ollama service running. This build has been checked with `llama3.2:latest` through Ollama's OpenAI-compatible endpoint.

## Move to another computer

The complete implementation is in the private `saarthi-complete` branch of `yugrajmangate-dev/SIH_PB_171`. On the other computer, use:

```powershell
git clone --branch saarthi-complete --single-branch https://github.com/yugrajmangate-dev/SIH_PB_171.git
cd SIH_PB_171
npm ci
```

Then follow **Reproduce from a fresh checkout** below. Copy your model endpoint settings into `server/.env` on that computer; the real key is deliberately excluded from GitHub. Generated browser bundles, local model assets, `node_modules`, and the Python environment are also regenerated locally.

## Reproduce from a fresh checkout

Tested with Node 24, npm 11, and Python 3.11 on Windows. Reserve several GB for dependencies, browser downloads, model assets, and both browser packages. Assets are downloaded from pinned model revisions during preparation, not at runtime.

```powershell
npm ci
python -m venv .venv
npm run server:install
npm run assets
npm run build
npm run build:firefox
npx playwright install chromium firefox
Copy-Item server/.env.example server/.env  # only if .env does not already exist
```

`npm run assets` includes Florence and records file sizes and SHA-256 hashes. Builds check that the prepared assets remain intact. This detects local corruption relative to the generated manifest; it is not a signed supply-chain attestation. The large offline model bundle is intentional for development. Its download/package size still needs optimization before a store release.

## Verification commands

```powershell
npm test                  # production type check, unit checks, backend checks
npm run test:browser      # installed Chromium extension; controlled planner
npm run test:firefox      # installed Firefox extension; controlled planner
npm run package           # ZIP packages for both browsers
```

The Chromium harness owns port 8765. Stop the demo helper before running it. Firefox uses port 8766 and can locate the Playwright-downloaded browser; set `FIREFOX_BINARY` to use a different installed Firefox. These tests use temporary browser profiles, never your personal browsing profile. `npm run test:e2e:headed` shows the browser while tests run.

Reports and screenshots are written to `artifacts/`. `artifacts/browser-results.json` reports the last Chromium invocation. The fixture planner is test code only; it is not an AI model or a hidden fallback in the app.

## Project map

| Path | Responsibility |
|---|---|
| `src/agent/controller.ts` | Task loop, saved progress, retries, recovery |
| `src/agent/privacy.ts` | Local secret vault, masking, final outbound validation |
| `src/agent/policy.ts` | Action grounding, consent, completion checks |
| `src/agent/protocol.ts` | Strict shared action and payload contract |
| `src/entrypoints/content.ts` | Real page observation and DOM execution |
| `src/entrypoints/compute/main.ts` | Bundled local NER, OCR, faces, Florence |
| `src/ui` | Workspace, progress, privacy inspection, configuration |
| `server/app.py` | Validated hosted/local model gateway |
| `scripts/demo-server.mjs` | Synthetic multi-page website and edge-case fixtures |
| `tests/unit`, `tests/backend`, `tests/browser`, `tests/firefox` | Current verification suites |

## Practical boundaries

Detection can miss private information, especially in languages outside the English NER model's coverage. Hindi OCR is packaged, but broad Hindi PII accuracy has not been established. Zero synthetic canary leaks in these tests is not a guarantee of zero leaks on arbitrary websites.

The executor uses DOM controls, open shadow roots, and authorized frames. Visual perception supplies context and a local redaction preview; arbitrary pixel-only/canvas clicking is not implemented. Uploads and CAPTCHAs request user help. Closing the popup does not stop the task; a browser worker restart requires resuming its saved checkpoint. Actions already delivered to a website cannot be undone by Stop.

Completion checks are deliberately bounded: visible required fields and verified fills for preparation, a new confirmation after a consequential action for submission, or page evidence/expected text. They do not prove arbitrary business outcomes or answer accuracy. Broad real-site evaluation, measured privacy recall/precision, resource benchmarks on modest hardware, and live hosted-model evaluation remain release gates.
