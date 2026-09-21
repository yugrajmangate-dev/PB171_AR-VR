# Cross-site workflows

Saarthi now treats an explicit Gmail → ChatGPT → WhatsApp request as one durable workflow. The route is created locally from the user’s words; the language model chooses page actions inside the current service. It also recognizes an explicitly named ordinary destination such as Google and can complete a simple search locally after moving the active tab there.

## How a run behaves

1. The extension detects the named services and creates an ordered route.
2. Each service gets a reusable browser tab. Login state stays in the user’s browser.
3. The planner receives the current service, route checklist, and sanitized page context.
4. The browser executes one validated action, observes the page again, and records a checkpoint.
5. A service is marked complete only after confirmation evidence appears. The next service then opens automatically.
6. Sending, deletion, purchases, login, OTP, CAPTCHA, file selection, and uncertain outcomes pause safely for the user.

The extension never accepts a model-supplied URL for these services. `OPEN_APP` contains only an app name; the local registry resolves it to the approved service origin. Ordinary destinations use the same fixed registry; a hostname must be named by the user and match an approved entry before navigation is allowed.

## Planner configuration

Set a strong OpenAI-compatible planner in `server/.env`:

```text
PLANNER_BASE_URL=https://your-provider.example/v1
PLANNER_MODEL=your-strong-reasoning-model
PLANNER_API_KEY=your-key
```

An optional local failover can be configured with Ollama:

```text
PLANNER_FALLBACK_BASE_URL=http://127.0.0.1:11434/v1
PLANNER_FALLBACK_MODEL=llama3.2:latest
PLANNER_FALLBACK_API_KEY=
```

`llama3.2:latest` is the recommended local text planner for this extension. If
vision-specific local planning is needed later, the installed `qwen2.5vl:3b`
model can be selected instead. The server tries the hosted planner first and
then the configured Ollama model after rate limits, provider errors, or invalid
model output. Both models are kept local to the laptop when Ollama is used.

If both planners fail, Saarthi pauses and preserves the checkpoint. It never invents a browser action or reports success from a mock response.

## Current service scope

The generic DOM executor works on Gmail, ChatGPT, and WhatsApp Web when the user is already signed in and the site exposes normal accessible controls. Google and YouTube have fast local paths for common search, play, and watch goals. Human help is still required for CAPTCHA, OTP, closed shadow DOM, arbitrary canvas controls, file pickers, or an ambiguous contact. These are intentional safety boundaries.
