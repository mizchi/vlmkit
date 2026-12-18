# vlmkit configuration

Setup and configuration reference. The README covers the two-minute
version; this page has everything else.

## Install

```bash
npm install -D @mizchi/vlmkit     # per project (use with npx vlmkit …)
npm install -g @mizchi/vlmkit     # or global
npx playwright install chromium   # once, if you don't have a Playwright Chromium
```

Requires Node 24+. Every gate is deterministic and key-free; only the
`[key]`-marked features (LLM/VLM assists such as `heal markup` or
`check copy --vlm`) need one of the API keys below.

vlmkit uses the project's `playwright` through a required peer dependency and
accepts an existing `@playwright/test` through an optional peer. In a project
that already has the test runner, the CLI resolves its Playwright installation
and browser build. If the browser is missing, the error names the resolved
Playwright version and prints a command targeting that installation directly.

## URL loading and deterministic network replay

`check integrity` and `check design` default to a 30-second `networkidle`
navigation. Data-driven pages with polling or a long-lived request can choose a
different milestone and timeout:

```bash
npx vlmkit check integrity http://localhost:3000/ \
  --wait-until domcontentloaded --timeout 60000
```

For reproducible third-party responses, record a HAR and replay it during the gate.
Requests absent from the HAR are aborted rather than sent to the live network:

```bash
npx vlmkit snapshot record-har http://localhost:3000/ --out fixtures/app.har
```

It records the way a gate replays — `load` rather than `networkidle`, since the whole
reason `--har` exists is a page that never reaches idle — plus a short settle for late
XHR, and it prints which origins the file covers.

```bash
npx vlmkit check integrity http://localhost:3000/ --har fixtures/app.har
npx vlmkit check design http://localhost:3000/ --har fixtures/app.har
```

Two things a recording will eventually do to you, both now reported rather than
left as a caution:

- **It goes stale.** When the page starts requesting an endpoint the recording does
  not hold, that request is aborted, and the page is measured without it. `check
  integrity` reports this as `stale-har-fixture` — "this is a stale fixture, not a
  broken page" — instead of blaming the page's resources, and says the rest of the
  run is suspect because the page rendered incomplete.
- **It is keyed on the full URL, so it is host- and port-bound.** Replay a recording
  made against `:5811` at `:5822` and even the document request misses, which used
  to surface as a raw `net::ERR_FAILED` stack. It now names the mismatch, the file,
  and the origins the file actually contains.

`check design` can omit vendor-owned DOM before it computes component reuse and
spacing. Exclusions are repeatable and remain visible in text and JSON reports;
a selector that matches nothing is warned as stale:

```bash
npx vlmkit check design http://localhost:3000/ \
  --exclude ".maplibregl-ctrl" --exclude ".third-party-player"
```

## MCP server

Connect a Streamable HTTP client directly to your hosted Kitesurf Worker's
`/mcp` endpoint. Use `VLMKIT_MCP_TOKEN` as the bearer token. The Worker offers
deterministic checks including screenshots, responsive sweeps and Veriss.
Available tools depend on the Worker configuration. After connecting, use
`tools/list` to see which tools the deployment exposes.

[Hosting and client setup](../packages/vlmkit-mcp/README.md#connect-to-the-hosted-mcp) · [Coverage](../packages/vlmkit-mcp/README.md#kitesurf-coverage-checklist)

### Local MCP with Playwright

`.mcp.json` in your project:

```json
{
  "mcpServers": {
    "vlmkit": { "command": "npx", "args": ["-y", "@mizchi/vlmkit", "mcp"] }
  }
}
```

Eleven tools (`verify_markup`, `check_integrity`, `check_copy`,
`check_interactions`, `scan_handlers`, `build_page`, `build_gallery`,
`check_story`, `check_layout`, `check_equivalence`, `verify_flow`). Tool table:
[`packages/vlmkit-mcp/README.md`](../packages/vlmkit-mcp/README.md).

## Environment Variables

| Variable | Purpose | Default |
|----------|---------|---------|
| `VLMKIT_LLM_PROVIDER` | LLM provider — `gemini` \| `anthropic` \| `openrouter` | gemini |
| `VLMKIT_LLM_MODEL` | LLM model | provider default (`openrouter`: qwen/qwen3-vl-8b-instruct) |
| `VLMKIT_VLM_MODEL` | VLM model (OpenRouter id, or `gemini:` / `claude:` for a direct call) | bytedance/ui-tars-1.5-7b |
| `VLMKIT_IMAGE_MODEL` | Image-generation model (any OpenRouter id, or `gpt-image-2` for api.openai.com) | openai/gpt-image-2.5-flare |
| `VLMKIT_BASE_URL` | Base URL for workflow capture | — |
| `VLMKIT_CAPTURE_BACKEND` | Capture backend override | playwright |
| `VLMKIT_CONFIG_PATH` / `VLMKIT_CONFIG_FILE` | Config path override | — |
| `VLMKIT_PROJECT_ROOT` | Project root override | cwd |
| `OPENROUTER_API_KEY` | OpenRouter API key | — |
| `GEMINI_API_KEY` | Google AI API key | — |
| `ANTHROPIC_API_KEY` | Anthropic API key | — |
| `VLMKIT_CRATER_BIDI_URL` | Crater BiDi WebSocket URL, including `/session/...` when required | `ws://127.0.0.1:9222` |
| `VLMKIT_CRATER_ROOT` | Crater checkout containing `.bidi-ws-url` from `just start-bidi-with-font` | — |
| `VLMKIT_CRATER_WASM_MODULE` | Crater layout JS/WASM module path for `POST /api/crater/layout` | — |

Only the `VLMKIT_*` names are supported. Project state is written below
`.vlmkit/`, and snapshot/workflow configuration is loaded from
`vlmkit.config.json` or `vlmkit.config.toml`.

### Reaching an OpenAI model

The LLM client has no `openai` provider: its OpenAI models are served through OpenRouter,
which is what the `openai/` prefix on the id means. The separate image-generation client defaults to
OpenRouter's Images API (`OPENROUTER_API_KEY`, model `VLMKIT_IMAGE_MODEL`); only its bare `gpt-image-2`
id uses `OPENAI_API_KEY` and the OpenAI Images API. `VLMKIT_LLM_PROVIDER=openai` fails with
`INVALID_PROVIDER` — the message names this route.

```sh
export OPENROUTER_API_KEY=...
export VLMKIT_LLM_PROVIDER=openrouter
export VLMKIT_LLM_MODEL=openai/gpt-5.6-luna
export VLMKIT_VLM_MODEL=openai/gpt-5.6-luna
```

`openai/gpt-5.6-luna` is the default this project uses for OpenAI, and an OpenAI-based agent should
set it for itself — see [`AGENTS.md`](../AGENTS.md). A half-name is an error rather than a guess:
`gpt-5.6-luna` resolves (one whole path segment) and `gpt-5.6` does not (Luna, Luna Pro, Terra, Sol
and their `:batch` variants all match it).

## Snapshot and CI configuration

The first `vlmkit snapshot page.html` saves a baseline. Repeat with the same
input and output directory. By default, review the diff in
`test-results/snapshots/snapshot-report.json`. Use `outputDir` in
`vlmkit.config.json` to set a project default. An explicit `--output`
overrides it for one run. Use the same directory for approval.

```bash
# Fail CI on a change or a missing baseline.
vlmkit snapshot page.html --fail-on-diff --fail-on-new-baseline
```

To tolerate up to 1% change per viewport, use `--max-diff-ratio 0.01` in
place of `--fail-on-diff`. The two checks run independently. If both are
enabled, any difference still fails the run. A new baseline is a separate
decision. Use `--fail-on-new-baseline` to catch an unexpected first run.
This still writes the baseline.

Run `vlmkit workflow init` to scaffold the project configuration. See the
[CLI reference](./cli-reference.md) for thresholds, routes, approval rules
and PR checks.

## Agent Skills

Follow the [installation instructions](../README.md#install-agent-skills) for
APM, the skills CLI or the Claude Code plugin.

Try “check the keyboard behavior of this page” or “turn this story into
stable Playwright tests.” On first use, the agent detects
the repository's package manager, reuses or adds `@mizchi/vlmkit` locally, and
installs Chromium only if a selected gate reports it missing.

See the [workflow catalog](../.claude/skills/README.md) for individual
workflows, inputs and completion criteria.
