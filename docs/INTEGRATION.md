# Saarthi runtime integration

Saarthi is split into a browser extension, a local planner gateway, and on-device perception. The pieces communicate through the versioned protocol in `src/agent/protocol.ts` and `shared/protocol.schema.json`.

## Browser extension

The Chrome MV3 and Firefox MV2 bundles provide the side panel, content observer, background coordinator, local compute page, privacy gateway, and action executor. Page DOM values remain in the browser. The extension sends only the allowlisted, redacted observation required for one planning step.

## Planner gateway

`server/app.py` exposes the OpenAI-compatible `/v1/plan` and `/v1/health` endpoints. It validates every request and decision against the shared schema, applies bounded retries, and supports a primary hosted provider plus an optional local Ollama provider. Provider credentials are read only from `server/.env`; they are never bundled into the extension.

## Local perception

The offscreen compute page runs entity detection, OCR, face detection, and optional visual descriptions on the device. Visual processing is controlled by the `visualMode` and `enhancedVision` settings. A captured page image is used for local analysis only; the planner receives text evidence and protected metadata, never a raw screenshot.

## Task loop

Each cycle observes the selected page, protects the observation, asks for one structured action, executes that action, and verifies the changed page. The task record and checklist persist between cycles, so a temporary provider failure or page reload can be resumed without replaying an uncertain consequential action.

## Cross-site workflows

Named services such as Gmail, ChatGPT, and WhatsApp are represented as approved workflow destinations. The controller opens or switches tabs, completes the current service objective, verifies visible evidence, and advances the checklist. Consequential actions remain subject to local approval.

## Local development

Use the root README for installation, model configuration, browser loading, and verification commands. The test suites use synthetic pages and a controlled planner so they do not send personal data to a live service.
