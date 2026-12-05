# @mizchi/vlmkit-mcp

MCP server exposing vlmkit's **deterministic** (no-VLM) verification
gates as tools, so any MCP client / coding agent can gate generated or
edited UI on them.

Drop-in usage guide (routing table, done-condition recipes, CLI
equivalents): [`docs/markup-assist.md`](../../docs/markup-assist.md).

## Connect to the hosted MCP

Connect to `https://vlmkit.<account-subdomain>.workers.dev/mcp` using Streamable HTTP. Replace the URL with the one printed by your deployment and give the client the Worker's `VLMKIT_MCP_TOKEN` as a bearer token.

**Codex**

```sh
codex mcp add vlmkit-worker --url 'https://vlmkit.<account-subdomain>.workers.dev/mcp' \
  --bearer-token-env-var VLMKIT_MCP_TOKEN
```

**Claude Code** (`.mcp.json`)

```json
{
  "mcpServers": {
    "vlmkit-worker": {
      "type": "http",
      "url": "https://vlmkit.<account-subdomain>.workers.dev/mcp",
      "headers": { "Authorization": "Bearer ${VLMKIT_MCP_TOKEN}" }
    }
  }
}
```

Make `VLMKIT_MCP_TOKEN` available in the client's environment. Start with `check_static` and a page on an allowed HTTPS origin. [Codex MCP settings](https://learn.chatgpt.com/docs/extend/mcp?surface=cli#streamable-http-servers) · [Claude Code MCP settings](https://code.claude.com/docs/en/mcp#environment-variable-expansion-in-mcp-json)

## Kitesurf coverage checklist

The checklist includes the hosted tools and the differences from the [local CLI](../../docs/features.md).

### Hosted checks

- [x] `check_layout` checks the inline `contract.rules` across the requested viewport widths, including visibility, count, width, row grouping and vertical order.
- [x] `check_copy` finds missing, forbidden, placeholder and invisible copy on the initial render. Stdio reads `manifest` and `forbid` from local paths. Direct HTTP takes their contents as strings.
- [x] `verify_flow` runs `click`, `press`, `fill`, `type`, `hover`, `focus`, `scroll` and `wait`. A flow stops after the first failed step.
- [x] `check_integrity` checks DOM text collisions, clipping, collapse, protrusion, occlusion, alignment, contrast, DOM-observable resource errors and horizontal overflow. The standalone tool supports `viewports`, `viewport` (such as `375x700`), `maxFindings` and `allow` and defaults to widths 1280, 768 and 375. Set `pixels: true` to add a blank-render check of the visible viewport.
- [x] `check_composition` checks proximity, alignment rails and heading hierarchy.
- [x] `check_design` checks role-based style signatures and spacing consistency.
- [x] `check_color` reports color roles, control boundaries and link cues.
- [x] `check_tokens` checks radius, spacing, z-index and shadow scales. Pass `config` to override scales and `strict: true` to fail on deviations.
- [x] `check_a11y_contrast` measures WCAG AA text contrast on solid backgrounds, supports selector exemptions and counts composite backgrounds it skipped.
- [x] `check_accessible_names` finds unnamed interactive controls and images in Kitesurf's accessibility tree. It takes `url` and an optional `root` selector.
- [x] `check_a11y_focus` walks focus with Tab and returns the focus stops and the CLI's findings. It takes `source`, an optional `viewport`, and an optional `maxSteps` (1–128, default 64).
- [x] `scan_scroll` inventories scroll containers, clipping, nested scroll and page-level horizontal overflow.
- [x] `check_scroll` drives scrolling and checks fixed and engaged sticky geometry and mandatory snap alignment.
- [x] `check_css` runs Veriss on the initial DOM and stylesheet text. It reports static CSS, symbolic layout and accessibility findings and explicit reasons for an `unknown` verdict.
- [x] `check_reset` analyzes Veriss's UA profile × reset stylesheet combinations on the captured DOM and CSS. `viewports`, `height`, `uas` and `resets` select up to 42 combinations.
- [x] `check_motion` inventories animations and transitions and checks for reduced-motion declarations with the CLI's motion judge.
- [x] `scan_style` returns `vlmkit-style-snapshot/1` from one render. Save the structured result as JSON to use with the CLI's `--from` option.
- [x] `scan_breakpoints` discovers authored media-query width boundaries.
- [x] `check_breakpoints` checks B−1, B and B+1 with separate renders and offers a bounded overflow sweep.
- [x] `check_responsive` checks layout integrity and starved text over explicit `viewports` or sampled widths around the discovered boundaries.
- [x] `check_a11y_touch` applies the CLI's WCAG AA or AAA touch-target policy, including spacing and inline exceptions and selector exemptions.
- [x] `check_a11y_tree` audits a `vlmkit-a11y/1` JSON file and optional PNG frame at allowed URLs for naming, reachability, touch size and pixel contrast.
- [x] `check_grounding` maps interactive targets on the initial screen and checks for occlusion, clipping and precision using browser hit tests.
- [x] `check_drift_component` compares the computed styles of a selector's visible instances, with `referenceIndex` and `allow` for deliberate variants.
- [x] `check_asset` analyzes a PNG at an allowed URL for size, aspect, transparency, occupancy, contrast and optional palette harmony.
- [x] `check_equivalence` returns the per-channel delta and pair image for each requested region against a target PNG at an allowed URL. Use `sourceIsPng: true` to compare two PNGs.
- [x] `stress_i18n` inflates text in an ephemeral render and reports overflow, protrusion and wrapping with the CLI's comparison logic.
- [x] `check_static` shares one initial render at one viewport across the selected gates, with a per-gate report.

Start with `check_static` and pass a viewport when you want to check a particular screen size. Omit `checks` to run integrity, composition, design, color, tokens, contrast, and scroll. Select `check_css` or `check_motion` explicitly. The default viewport is 1280×900. A failed measurement appears as `not-judged` with an error while the other reports remain available.

```json
{
  "source": "https://example.com/",
  "viewport": { "width": 375, "height": 700 },
  "checks": ["check_integrity", "check_tokens", "check_a11y_contrast", "scan_scroll"]
}
```

To run Veriss, call `check_css` with `{"source":"https://example.com/","viewport":"375x700"}` or add `"check_css"` to `check_static.checks`. The selected viewport captures the initial DOM. Veriss checks widths **320–1920 CSS px** at the selected height. It is bundled in the Worker. Its CSS warnings have stylesheet and line information when available, and its layout and accessibility diagnostics remain in the response even when the verdict is `unknown`.

The Worker reads inline stylesheet text from the DOM and retrieves linked stylesheets from the page origin and configured resource origins. A missing, disallowed, redirected, or unsupported stylesheet is reported as incomplete evidence. A CSS `@import` can leave Veriss's model `unknown`. [Veriss](https://github.com/mizchi/veriss)

For an interaction check, pass an inline flow to `verify_flow`. This example opens the menu, measures it after the transition, and then checks that Escape restores focus.

```json
{
  "source": "https://mizchi.github.io/zust/",
  "viewport": { "width": 375, "height": 700 },
  "flow": {
    "steps": [
      {
        "do": { "action": "press", "selector": "#menu", "key": "Enter" },
        "expect": [{ "assert": "attr", "selector": "#menu", "name": "aria-expanded", "equals": "true" }]
      },
      {
        "do": { "action": "wait", "ms": 250 },
        "observe": { "boxes": ["#side"], "screenshot": true }
      },
      {
        "do": { "action": "press", "key": "Escape" },
        "expect": [{ "assert": "focused", "selector": "#menu" }]
      }
    ]
  }
}
```

The Worker runs the flow in a fresh page and applies the page origin and resource allowlists to intercepted requests.

`fill` replaces text and `type` sends keyboard input to the focused field. The Kitesurf text driver supports `textarea`, editable content and text, search, telephone, URL and password inputs. Use `{ "assert": "value", "selector": "#query", "equals": "日本語" }` to check the live value. Use `{ "action": "scroll", "top": 320 }` to scroll the page, or pass a container `selector`. A matching `assert: "scroll"` verifies the absolute offset within 1 CSS px.

Pass the viewport beside `flow` or inside it. If both are present, they must agree. The report includes the viewport used and the focused CSS selector after each inspected step.

`observe.boxes` measures the first match of each selector in viewport-relative CSS pixels. A selector with no match gets a null rectangle. `observe.screenshot` captures the viewport as a PNG in the same page, after the step's DOM inspection. Its `screenshot.contentIndex` points to the corresponding MCP image block. Combined base64 screenshots are limited to 8 MiB. If evidence collection fails, the step returns `observationError` and retains the evidence already collected.

Kitesurf `press` supports `Tab`, `Shift+Tab`, `Enter`, `Escape`, `Space`, the four arrow keys, `Home`, `End`, `PageUp`, `PageDown`, `Backspace`, and `Delete`.

If the CDP connection closes during `check_a11y_focus`, the tool returns the stops it captured and marks the walk `not-judged`. You can set `maxSteps` to check a shorter prefix of the focus order.

### Checks available with direct CDP

- `check_breakpoints` and `check_responsive` accept `liveResize: true`. They keep one page and resize it through the requested widths in ascending order. The default still opens a fresh page at each width. When widths are discovered from CSS, discovery uses a separate initial render.
- `check_integrity` accepts `diagnostics: true`. It observes initial `console.error`, uncaught exceptions and HTTP error responses on the same page as the DOM checks. HTTP failures use the CLI resource judge. Runtime events are warnings, and an empty event list means only that Kitesurf emitted none during the capture. `pixels: true` captures that same page.
- `check_theme` compares light and dark viewport pixels using the CLI theme detector and pixel-delta metric. Pass `darkSelector` to override the detected root class or attribute, or `screenshot: true` for both PNGs.
- `scan_a11y` returns the browser accessibility tree with live roles and names, bounded by `maxNodes`. Use `screenshot: true` for a PNG of the same viewport. The result is a web AX tree. `check_a11y_tree` accepts the separate `vlmkit-a11y/1` platform format.
- `check_animation` samples opacity, transform and geometry at 10%, 50% and 90% of a finite animation's active duration. Use `selector` to scope the scan. Set `reducedMotion: "native"` to compare computed motion after verifying that both `matchMedia` and CSS switched. Use `"css"` to compare the post-load effects of the two preference branches in readable document stylesheets. The CSS comparison reports changed positive-duration animation and transition styles in `preference.changes`, with `null` for an inactive before or after state.
- `scan_handlers` reports startup listener registrations, inline handlers and common event properties on the initial page. It reports counts and element paths without executing handlers. Its `partial` verdict indicates a capped inventory.
- `check_interactions` discovers controls and probes keyboard activation, changes to ARIA, visibility, focus and live regions, and Escape after an observed disclosure. Use `selector` and `maxElements` to scope the run. Probes run in sequence on one page and skip links, form controls and disabled controls. After discovery the tool blocks new requests it can intercept and reports their count.
- `check_mobile` opens a narrow viewport and tests whether Kitesurf actually delivers trusted touch input to a test target. Pass `gesture: { "selector": "#carousel", "kind": "swipe-left", "mode": "synthetic" }` to replay DOM touch and pointer handlers on an element. Synthetic replay reports untrusted events, target state changes and observed scroll deltas. Native scrolling, zoom and touch default actions require a browser that delivers trusted touch. Pass `kind: "tap"` or `"swipe-right"` for those gestures.

These tools use the WebSocket transport. Direct integrity diagnostics and live resize accept `waitUntil: "domcontentloaded"` or `"load"`.

### Remaining work for the available checks

- [ ] `check integrity` parity for runtime error attribution and timing, transport errors without HTTP responses, declared-but-unapplied CSS, blank-render checks beyond the viewport and stale HAR fixtures. HAR replay, browser storage state and timeline sampling remain local.
- [ ] `check copy` parity for opening disclosure controls, waiting for animations to settle, and comparing text against a target image.
- [ ] `check css` parity for declarations rejected by Chromium and for confirming inert declarations by comparing renders. The remote check currently covers Veriss diagnostics.
- [ ] `check reset` parity for real Chromium, Firefox and WebKit renders and comparison against the Veriss model. The Worker models those UA profiles over one captured DOM.
- [ ] Full `check responsive` and `check breakpoints` parity for input variants such as text scale and media preferences, exact failure intervals and CSS cause attribution. Worker width sweeps report out-of-range, omitted and failed measurements.
- [ ] `check grounding` parity for an action sequence, probes of caller-provided points and marked screenshots. `check drift component` parity for per-instance pixel and palette comparisons.
- [ ] `stress i18n` parity for before/after screenshots and local Markdown report output.
- [ ] `check a11y contrast` parity for explicit color-scheme selection and local screenshot and Markdown report output.
- [ ] Local HTML and offline scene inputs. Pages must be on the configured HTTPS origin. Checks with a `viewport` field accept capture widths of 128–1280 CSS px and heights of 128–1080 CSS px. The composition, design and color tools leave `--from` style snapshots, `--elements` scene inputs and explicit `--color-scheme` selection to the CLI. Per-gate options such as token scales or integrity exemptions use the standalone tools.

### Local checks and workflows without a Kitesurf equivalent

- [ ] Per-component theme parity and native mobile environment checks such as carousel snapping, the on-screen keyboard and safe-area insets (`check theme`, `check mobile`).
- [ ] Native platform tree collection (`scan a11y`).
- [ ] Full handler invocation probes and interaction parity for reference comparison and popup focus traps (`scan handlers` probe modes, `check interactions`).
- [ ] Virtual-time replay, native reduced-motion emulation, flashes and motion paths (`check animation`, `check flash`, `inspect motion`).
- [ ] Data and media stress tests (`stress data`, `stress media`).
- [ ] Cross-page visual drift (`check drift pages`) and gallery baseline comparison (`check story`).
- [ ] Reference-based done conditions and gallery workflows (`verify markup`, `build page`, `build gallery`). The markup verdict combines composition, dynamic checks, pixel comparison and a selector-level fix list.
- [ ] Full visual regression workflows (`diff png`, `diff html`, `diff browsers`, `snapshot`, `baseline`). The Worker offers same-engine screenshot capture and fixed-viewport RGB statistics over HTTP.
- [ ] Automatic gate selection (`check auto`), batch and project gate configuration (`batch`, `gates`, `rules`, custom plugins and the run ledger).
- [ ] Web Vitals and alternate renderer checks (`check perf`, `check crater`).

The Worker uses isolated Quick Actions for static checks. Set `VLMKIT_KITESURF_TRANSPORT=websocket` and `VLMKIT_BROWSER_RUN_ACCOUNT_ID` in the build environment to opt in to direct CDP for interactive checks. Add `VLMKIT_BROWSER_RUN_TOKEN` to the private `.env.worker` secrets file with Browser Rendering Edit permission. The default code path uses the Browser Run script binding. [Kitesurf Quick Actions and CDP](https://developers.cloudflare.com/browser-run/kitesurf/)

## Host on Cloudflare Workers

Run these commands in `packages/vlmkit-mcp` after installing the repository's dependencies. The build needs MoonBit on `PATH` for the touch and accessibility tree policies. Generate the token once and keep `.env.worker` private.

```sh
pnpm exec cf auth whoami
(umask 077; set -C; printf 'VLMKIT_MCP_TOKEN=%s\n' "$(openssl rand -hex 32)" > .env.worker)
export VLMKIT_ALLOWED_ORIGINS='https://www.example.com,https://preview.example.com'
pnpm deploy:worker --dry-run
pnpm deploy:worker
```

The deploy script builds the workspace packages and Worker, then uploads with the declared secret. Set `VLMKIT_ALLOWED_ORIGINS` to the exact comma-separated HTTPS origins that the server may inspect. `compare_screenshots` can compare pages from two explicitly allowed origins, such as production and preview. Use screenshots captured by the same engine as baselines.

Each Browser Run request allows the page origin and any origins in `VLMKIT_ALLOWED_RESOURCE_ORIGINS`. The Worker configuration defaults this resource list to `https://fonts.googleapis.com,https://fonts.gstatic.com` for Google Fonts. Set it to an empty string to use only the page origin, or set a comma-separated list of exact HTTPS origins to override the default.

Check the deployed endpoint with a page from the list:

```sh
node --env-file=.env.worker scripts/check-remote.mjs \
  'https://vlmkit.<account-subdomain>.workers.dev/mcp' 'https://www.example.com/'
```

The check discovers the HTTP tools and tests plain element inspection and an in-page layout measurement of the `body` element. Omit the page URL to check only authentication and MCP discovery.

Tools that inject in-page probes, such as `check_static` and `check_copy`, read the measurement from the rendered HTML returned by Browser Run's `content` action. Plain element inspection uses `scrape`. A missing measurement is reported as an error. [Browser Run issue #194](https://github.com/cloudflare/developer-platform/issues/194)

For development against hosted Kitesurf, set `bindings.browser({ dev: { remote: true } })` in `cloudflare.config.ts` and run `cf dev` with the origin setting and a local `.dev.vars` token. [Browser Run binding](https://developers.cloudflare.com/browser-run/kitesurf/#use-kitesurf-with-the-browser-binding)

### Additional HTTP tools

- [x] `capture_screenshot` returns a PNG at a fixed viewport.
- [x] `compare_screenshots` reports the number and fraction of changed RGB pixels, plus maximum and mean channel deltas.
- [x] `inspect_elements` returns selector match counts, bounding boxes and inner text (up to 20 matches per selector and 512 characters per match).
- [x] `check_box_layout` evaluates box count, width, height, items per row and vertical order with vlmkit's layout evaluator.
- [x] `check_element_copy` checks required, forbidden and placeholder text in one element's `innerText`.

`check_box_layout` counts nonzero boxes from Kitesurf's scrape output. This measures geometry, including elements that occupy space under `visibility: hidden`. [Browser Run scrape output](https://developers.cloudflare.com/browser-run/quick-actions/scrape-endpoint/)

For example, call `compare_screenshots` with `{"baseline":"https://example.com/baseline","current":"https://example.com/current","viewport":{"width":800,"height":600}}`. Use two stable pages on allowed origins.

Call `check_box_layout` with `{"url":"https://example.com/","viewport":{"width":800,"height":600},"rules":[{"selector":".card","count":4,"perRow":2,"minHeight":40}]}` to check a two-column card grid at that viewport.

Use `check_element_copy` with `{"url":"https://example.com/","selector":"main","required":["New pricing"],"forbidden":["Old pricing"]}` to match case-sensitive substrings after normalizing whitespace. The selector defaults to `body` and must match one element. The tool evaluates the captured `innerText`. Use `check_accessible_names` with the same URL and optional `root` selector to audit names in the browser's accessibility tree. [Browser Run accessibility tree](https://developers.cloudflare.com/browser-run/quick-actions/accessibility-tree-endpoint/)

## Local stdio tools

`vlmkit mcp` runs the 11 local tools below. To use the hosted Worker from a stdio-only client, run `vlmkit mcp --kitesurf` with `VLMKIT_KITESURF_MCP_URL` and `VLMKIT_MCP_TOKEN` in its environment. That bridge forwards the compatible tools and accepts local paths for `check_copy`'s manifest and forbidden-copy list.

| Tool | What it gates | Key inputs |
|------|----------------|-----------|
| `verify_markup` | done-condition verdict + paste-ready kickback (selector attribution, kind tags, near-miss, pixel-confirmed demotion) | `attempt`, `targets[]`, `reference?` |
| `check_interactions` | a11y-event state map; `reference` makes it a behavioral contract; `handlers` adds the wired-callback surface | `source`, `reference?`, `handlers?` |
| `scan_handlers` | every wired callback + **pointer-only-control** detection | `source` |
| `check_integrity` | reference-free defect gate: JS errors, empty render, broken resources, text collision/clipping/protrusion, collapsed containers, overflow, invisible text, near-misalignment, unstyled page (multi-viewport; intentional patterns reported in `exempted`) | `source`, `viewports?` |
| `check_layout` | layout contract: widths, per-row counts, stacking order, visibility per viewport — a brief's structural requirements as a machine-checkable spec | `source`, `contract` |
| `check_copy` | placeholder scan + `manifest` verification against VISIBLY rendered text (disclosure-state sweep; invisible matches report `copy-invisible` with a reason class, suppressible per class via `allowInvisible`) + `target`-image contact sheets | `source`, `manifest?`, `target?`, `allowInvisible?` |
| `build_page` | raw composition diff (matched/missing/extra/ordering/gap) | `target`, `current` |
| `build_gallery` | converged page → story gallery + per-story threshold derived from each component's area; the construction → maintenance handoff. Discovery proposes (evidence per candidate); `selectors` overrides it | `source`, `out?`, `selectors[]?` |
| `check_story` | one mounted component vs its approved baseline — a component-sized diff that does not cascade to neighbours. Needs a gallery (`build_gallery` makes one) | `story`, `gallery`, `threshold?` |
| `check_equivalence` | measured per-channel delta + pair images for a second reader (keyless advisory) | `source`, `target`, `regions[]` |
| `verify_flow` | scripted browser flow: action → deterministic post-condition assert; fails at first unmet | `source`, `flow` |

## Design

Thin JSON-in/out wrappers over the same pure functions the CLI calls —
no behavior fork. Path inputs (no base64); Playwright is dynamic-imported
inside the pure functions. A result's `isError` is true when the gate
failed; the kickback text is the next-fix list. A residual is real
unless the tool itself marks it demoted/pixel-confirmed.

See `docs/design/mcp-and-agent-expansion.md`.
