# Changelog

All notable changes to this project will be documented in this file.
Dates are YYYY-MM-DD.

## 0.30.0 — 2026-12-18

- The CLI and quickstarts lead with `check integrity`, `snapshot` and `diff png`.
  Use `vlmkit help` for the full index and append `--help` to a command for its options.
  The Claude Code Marketplace and APM skill include both the everyday and Advanced examples.
- `snapshot flipbook` now reads saved differences from `snapshot-report.json` when given
  no PNG paths. Passing PNG paths still creates a single HTML player with `--out`.
- Snapshot capture and stability checks resolve local files relative to the requested
  working directory. Snapshot and migration reports share threshold checks.
- Workspace packages reserve `./internal/*` for private implementation modules.
  Existing public entry points remain available.
- Removed the standalone CSS challenge demo and two development probes. Use
  `vlmkit bench --trials 1` to run a single challenge.

## 0.29.0 — 2026-12-12

Added:

- `scan video --overview` saves representative frames at regular intervals and scene changes,
  with a configurable frame budget. Add `--whisper-model` for local speech recognition with
  segment timestamps on the recording clock. The bundled video analysis guide covers captions,
  silent recordings, and inspecting selected spans at source quality.
- `check css` reports declarations Chromium rejects and checks the rendered page with Veriss.
  It uses the natural dimensions of loaded images and evaluates potentially inert declarations
  across responsive widths.
- `check reset` measures the page under user-agent and reset combinations in Chromium, Firefox,
  and WebKit and compares the renders with the Veriss model.
- The Cloudflare Kitesurf MCP Worker exposes deterministic browser checks over Streamable HTTP,
  including screenshots, layout, accessibility, and responsive widths. The CLI provides the
  Playwright-based local MCP server.

Fixed:

- The skill checks the project-local CLI before adding the scoped `@mizchi/vlmkit` package.

## 0.28.0 — 2026-11-27

Changed:

- Dependencies are updated. The ones with major versions:
  - zod 3 → 4, through `@mizchi/vlmkit-mcp`. MCP tool input schemas are now zod 4 schemas
    (`Record<string, z.ZodType>`), and the MCP SDK is 1.32.
  - pixelmatch 7 → 8. Its colour difference is now OKLab/HyAB instead of YIQ, so pixel-diff
    ratios differ from 0.27.0 on the same images. The `threshold` scale is unchanged.
  - `@hono/node-server` 1 → 2.
- The other updates include Playwright 1.65.1, used in development and CI. The peer range stays
  `>=1.61 <2`.
- `typescript` stays a 6.x dependency. `vlmkit-generate` parses with its compiler API, which
  TypeScript 7 no longer exports.

Fixed:

- `verify markup` no longer prints a REGRESSION (and tells the agent to revert) when the only
  change is the pixel-diff metric. The run ledger now records which metric measured `pixelDiff`
  (`pixelMetric`), and a previous run's pixel diff is compared only when it was measured with the
  same one. Before this fix, an unchanged page could read as worse right after the pixelmatch 8
  upgrade.

Development:

- The toolchain is mise and Vite+, not Nix and direnv. `mise.toml` pins node 24, pnpm 10, pkspec,
  pkfire, pkl, apm and ast-grep, loads `.env.local`, and runs `pkf hooks install` on entering the
  repository. `flake.nix`, `apm.nix`, `.envrc` and the root `justfile` are gone. The justfile's
  tasks are now `vp run` tasks in `vite.config.ts`.
- vite-plus 1.0 → 1.8. `pnpm typecheck` is `vp check` (tsrs, TypeScript 7's checker) over the same
  files tsc checked, in 0.35s instead of 7s.
- CI sets up Node.js and pnpm with `voidzero-dev/setup-vp`. `publish.yml` keeps `actions/setup-node`
  for npm Trusted Publishing. The spec gate installs pkspec and pkfire with `jdx/mise-action`.

## 0.27.0 — 2026-11-14

Added:

- `vlmkit record <page>` opens a headed browser and records what a person does there. It writes
  a session trace (`vlmkit-trace/1`).
  - Each step records the click, fill, select, checkbox or key (with held modifiers such as
    `Shift+Tab`), and what that step changed: URL, ARIA state, a `<details>` or `<dialog>`
    opened, text that appeared or changed, an element shown or gone, and where focus went.
  - The page is read inside each event's own listener, so a quick next click or key does not lend
    its effects to the step before it. Focusing a text field starts no step of its own, so a field
    focused right after a click can show up as that click's focus change. Values that change on
    their own, such as a clock, are left out.
  - Multiple selects, contenteditable fields and a field still being typed in at the end are all
    recorded. Actions lost because the window closed before they were read are counted and
    reported.
  - Options: `--out`, `--spec`, `--viewport`, `--color-scheme`, `--reduced-motion`,
    `--storage-state`, `--headless` and `--for <ms>`. Without a display, `record` refuses and
    points at `act --trace`.
- `vlmkit act … --trace <file>` writes the same trace from an agent's run. Only the steps it
  kept are written; with `--runs`, each run gets its own file.
- `vlmkit export playwright <trace>` compiles a trace into an `@playwright/test` spec. It asks no
  model: the same trace gives the same spec.
  - Each action uses the best locator that resolves to its element alone: test id, role and
    name, label, placeholder, text, then a CSS path.
  - Observed changes become `expect`s: at most six per step, and only those a locator resolves to
    alone (`record` counts the ones dropped for want of one). Review the spec for what it covers.
  - A URL is matched by its whole path, query and hash, on any origin; a `file:` URL by its file
    name, query and hash only. Text is matched by `innerText`, as it was recorded.
  - `--verify [n]` runs the spec n times (2 by default) with Playwright's own runner. It exits 1
    unless every run passes, and with no `--out` it prints the spec only after the runs pass.
  - `--out`, `--title` and `--base-url` (URLs under that origin are written as paths).
- `@mizchi/vlmkit-judge/session-trace.ts` is the trace format and its compiler (pure), and
  `TraceRecorder` in `@mizchi/vlmkit-markup` is the recorder.

Docs:

- `docs/features.md` lists every command in one line, grouped by the question it answers. A test
  fails when a command is missing from it or the gate and rule counts drift.
- `docs/README.md` indexes every document under `docs/`.

## 0.26.0 — 2026-11-08

Added:

- `vlmkit act <page> --goal "…" --expect <postcondition>` runs a browser agent that verifies each
  step.
  - Each step is planned, done, then checked. A step that brings in a `check integrity` defect,
    fails to run, or clicks a toggle whose `aria-expanded` and panel disagree is rolled back, and
    the planner is told why.
  - The run is VERIFIED only when every `--expect` holds. Postcondition forms: `url:`, `visible:`,
    `hidden:`, `text:`, `count:`, `value:`.
  - A planner that says done before that is reported as CLAIMED, NOT VERIFIED.
  - Planners: `--planner llm` (needs an LLM key), `--plan steps.json`, or `--planner-cmd "<cmd>"`
    (context as JSON on stdin, one action as JSON on stdout).
  - `--runs N` prints the verified success rate. Exit 0 only when every run is verified.
- `check mobile` opens the page as a touch phone (390x844, `isMobile`, `hasTouch`). It has five
  rules:
  - `zoom-disabled`: `user-scalable=no` or `maximum-scale` < 2 (WCAG 1.4.4);
  - `no-viewport-meta` (warn): the page has no viewport meta;
  - `swipe-unsnapped`: a carousel swiped with real touch events comes to rest between slides;
  - `keyboard-covers-input`: a focused field stays under a software keyboard covering 40% of the
    screen (it follows `interactive-widget`);
  - `safe-area-overlap`: with `viewport-fit=cover`, text or a control sits under the notch or
    home-indicator insets.

  `--device`, `--keyboard` and `--insets` change the phone.
- `stress data` loads the page once per data variant and judges each with `check integrity`'s
  layout judges, at 1280 and 375. Only what a variant adds over the page as it is is reported.
  - Variants: every repeated group emptied, cut to one item and multiplied by 5; unbreakable long
    names; counts set to 9,999,999; images failing to load.
  - Its own rules: `empty-collapses` (an emptied list shows nothing and says nothing) and
    `broken-image-collapses` (a failed image shrinks its slot).
  - `--variant <id>` replays one variant.
- `check auto <page>` probes the page once, chooses the gates that apply with a reason for each, and
  runs them in parallel with one verdict. The style gates judge a `scan style` snapshot from the
  same run. `--plan` prints the choice without running it.
- `inspect motion --track x,y,w,h` follows a target by its pixels, with no element to read: a
  canvas, a script-drawn scene or a video. It measures position only, and the output says so.
- `inspect motion --baseline <file>` holds a passing run's motion to an approved one: start,
  duration, runs, travel, direction, easing, origin, pivot, turn and rest place, each with its own
  tolerance. `--update-baseline` writes the file, only from a passing run.
- `{ "motion": { … } }` entries in `vlmkit.gates.json` declare a brief's expectations per target.
  They are compiled to the `inspect motion` command line, so the plan and suppressions see one
  command.
- `--color-scheme light|dark` on the gates that read paint: `check integrity`, `check a11y
  contrast`, `check color`, `check design`, `check composition` and `scan style` (which records it
  for `--from`).
- `OpenPageOptions` takes `isMobile` and `hasTouch`.

Changed:

- 37 gates and 248 rules, up from 35 and 240: `stress data` adds 3 rules and `check mobile` adds 5.
- `inspect motion`:
  - `--expect-easing any` is accepted as one target's entry in a per-target list;
  - a click caught by an invisible element on top is `action-blocked` (fail), naming the cover,
    instead of a usage error;
  - a fade a target inherits from its parent no longer counts as its easing.
- `gates run` recognises a failing `inspect motion` job as run, not "DID NOT RUN".

Docs:

- Four CSS animation demos checked with `inspect motion`.
- CLAUDE.md, the CLI reference and markup-assist routing cover each new command.

## 0.25.2 — 2026-11-06

Added:

- `inspect motion` flags for what a brief asks:
  - `--expect-span-of <css>`: at rest, the target's left and right edges match that element's;
  - `--expect-lines <n>`: its text stays on n lines in every frame;
  - `--reduced-motion`: the page loads under `prefers-reduced-motion: reduce`;
  - `--expect-start +N`: a start counted from the last action;
  - `--expect-origin X,Y`: a turn's pivot in the element's own units (viewBox units on SVG).
- `any` leaves a target out of every per-target `--expect-*`, and `--still` / `--exit` name their own
  `--selector`.
- `--expect-origin` judges a turn's pivot, and a width or height change by the edge that stays put.
- New `inspect motion` rules:
  - `text-wrap` and `lines-mismatch`: text that runs to more lines mid-motion, or other than expected;
  - `span-mismatch`: the edges at rest are not the named element's;
  - `reduced-motion-moves`: under `--reduced-motion`, a target still moves;
  - `reduced-motion-hides` and `reduced-motion-misplaced`: with `--reduced-motion` and nothing
    animating, a target not shown from the first frame, or off where it rests with motion.
- `interrupt-jump` also fires on a leap backwards.
- A swing is reported by the way it turns first, with its turning points.

Changed:

- An `--expect-*` given once applies to the moving targets, not to `--still` / `--exit` ones. When it
  fails one of several targets, the message says it was given once.
- A target that fades out over the motion's last frames and is gone at rest is a warn, taken as
  leaving. A target that pops back to hidden is still `absent-at-rest`.
- Wording:
  - the edge that stays put is given with its coordinate;
  - a settle-back says "shrinks towards";
  - the scale range is in frame order;
  - a turn in place "stays in place".
- A gate's unknown `--out` points at `--frames`, and a short flag no longer gets a two-letter
  "did you mean".

Fixed:

- False alarms found by agents writing motion from a brief:
  - `size-jump` on a box's own scale;
  - `loop-seam` on a ticker one copy long and on a shimmer clipped at both ends;
  - `covered-edge` outside a round target's corners;
  - a 50% backdrop read as hiding what it dims;
  - occluded transparent text in `check integrity`.
- The held clock honours a CSS `animation-play-state: paused`.
- The frame a motion begins on was dropped when the clock's running sum came out a rounding error
  past it.

Docs:

- Three A/B rounds of agents writing CSS animation from a brief, with vlmkit and without, scored by
  hidden oracles: `docs/reports/2026-11-05-motion-authoring-ab-v1.md`, `-v2.md` and
  `2026-11-06-motion-authoring-ab-small.md`.

## 0.25.1 — 2026-11-04

Fixed:

- `scan video` and `check flash` on a recording work with ffmpeg 8, as well as 6.1. CI now also runs
  the video tests on ubuntu-latest's ffmpeg, 8.0.1 when this was written. What changed:
  - a turned interlaced recording was refused, because ffmpeg 8 reads `-autorotate 0` as a flag
    followed by an output file named `0`; the decode now uses `-noautorotate`;
  - limited-range grey was left at 16/235; a `lut` now expands it, to the same levels 6.1 gives;
  - in a recording with alpha, opaque dark pixels came out a level light, because of ffmpeg 8's
    `premultiply` rounding; compositing now uses `blend`, which is exact on both versions;
  - a recording that mixes interlaced and progressive frames could lose a frame's showinfo line,
    because each filter graph runs on its own thread; each graph now gets its own ffmpeg process;
  - a GIF whose image has no graphic control extension is scanned, not refused, when ffmpeg decodes
    that image (8 does).

## 0.25.0 — 2026-11-04

Changed:

- `check animation` has 240 rules, up from 228, and the new suspects can turn a passing page into exit 1:
  - suspects: `unregistered-property-transition`, `inert-offset-animation`, `duplicate-keyframes`,
    `held-paused-animation`, `inert-size-animation`, `unknown-media-feature`, `overridden-animation`,
    `unitless-duration-var`;
  - warns: `negative-delay-entrance`, `held-filter`, `stepped-keyframe`, `counter-rotation-drift`.
- `check motion` and `stress media` accept motion given only under `prefers-reduced-motion: no-preference`.
- `reduced-motion-ignored` is still a suspect. When it is the only one, the status line says so.

Added:

- `inspect motion`, shaped by motion-repair rounds 13-18 and a held-out set of 25 pages built by an agent that
  never saw the code:
  - Expectations: `--expect-upright` (its angle on screen through every transform up the tree).
    `--every-action` samples each action's motion in its own run, and takes one `--expect-direction` /
    `-duration` / `-iterations` value per action.
  - Options: `--device-scale <n>`.
  - Channels measured: filter, box-shadow, clip-path, gradient stops, colour, and the individual
    `translate` / `rotate` / `scale` properties.
  - Failures it names include:
    - `covered-edge`, `flat-3d`, `hidden-at-once`, `inert-offset`, `held-filter`;
    - `duplicate-keyframes`, `keyframe-easing`, `overridden-animation`, `upright-mismatch`;
    - `channel-step`, `target-unchanged`, `held-by-fill`, `easing-unchecked`.
  - Causes it names on screen, so an agent need not find them in the CSS:
    - `animation-play-state: paused` held by a rule;
    - a box with no area, and an inline box animating `width`;
    - an `@media` with an unknown feature;
    - a unitless duration token;
    - a later animation's fill override;
    - a negative delay.
  - An animation released late, after the plan was made at load, is sampled again to its end. Path entries in
    `motion-report.json` carry the drawn width and height.
- `diff png` counts the pixels that differ under the threshold (`belowThreshold`). A faint region with no
  shift reads as a faint in-place `color-change`.
- The router skill has a "Files it writes" section (the run ledger, `--ledger`, `--no-ledger`).

Fixed:

- A correct `preserve-3d` flip card no longer reads `mirrored`.
- An animation that a page paused and whose CSS released it at load is held on the page clock.
- `reduced-motion: honored` is no longer printed when nothing moves (`nothing to reduce`), or when animations
  are held paused (`not judged`).
- Numbers in computed styles take exponents (`1.2e-05px` had read as 5px).

## 0.24.0 — 2026-11-02

Breaking:

- `@mizchi/vlmkit-anim` and the explanation skills moved to mizchi/explainer, and the package is deprecated.
  `@mizchi/vlmkit-animation-eval` stays here.
- TypeSafe Jev is opt-in. `--jev` turns it on (`diff png --jev`, with `--kind` kept as an alias; `inspect motion --jev`).
  Without it, nothing asks Jev.

Added:

- `check flash` judges WCAG 2.3.1 (Three Flashes) over the page's own time on a held clock. Motion is compensated,
  and a page's video or animated images are reported as not measured.
- `scan video` decodes recordings through the user's own ffmpeg (5.1+) into `vlmkit-frames/1`.
  `check flash` also judges a video, GIF or APNG directly.
- `vlmkit-frames/1` is one format for numbered captures:
  - `check animation --at/--frames`;
  - `check integrity --timeline-at/--frames`;
  - `inspect interact` frames steps;
  - `snapshot strip --manifest`.
- `snapshot storyboard` finds a frame sequence's states, events and loops from the pixels. `--lossy` and `--noise`
  compare lossy recordings through a noise band that knows the codec's GOPs, and `--floor` sets the floor.
- `scan a11y --app` collects and judges a macOS window's Accessibility tree.
- Jev commands:
  - `diff png --jev` labels each region;
  - `inspect locate` and interact `click` with `describe`;
  - `inspect claims`.
- `inspect motion` judges whether a CSS animation is visually broken, from frames on the held clock. With
  `--selector` it needs no key. Twelve rounds of agent repair shaped it.
  - It checks against expectations: `--expect-easing`, `-origin`, `-start`, `-stagger`, `-duration`, `-iterations`,
    `-direction` (sides, and clockwise or counterclockwise), and `-still`.
  - Actions run before sampling: `--click`, `--hover`, `--leave`, `--scroll`, `--wait`.
  - Failures it names include:
    - `target-hidden`, `snapped`, `replayed`, `pushed`, `interrupt-jump`, `loop-seam`;
    - `stroke-incomplete`, `size-jump`, `invisible-blocker`, `turn-off-centre`;
    - `scroll-static` and `scroll-mismatch` (a scroll-timeline target is judged by sweeping the scroll).
- New `check animation` rules: `delayed-entrance`, `unknown-transition-property`, `reduced-motion-hides`,
  `layout-animation`, `loop-seam`, `stroke-incomplete`, `discrete-transition`, `animation-replayed`,
  `zero-duration-animation`. Scroll-driven animations are listed rather than seeked. 228 rules in all.
- `check animation --frames-reduced-motion`. `check integrity --viewport WxH` checks one viewport.
- An unknown gate option's warning names the nearest option.

Changed:

- Tests and library builds run on Vite+ (`vp test`, `vp pack`). TS/JS formatting is checked in CI.
- Several fixes to the held clock:
  - it counts frames instead of summing them;
  - it lists animations still in their delay;
  - the rest instant is bounded by the animations sampled.
- `check theme` compares a component's pixels, not their averages. `check palette` names each colour by a hex the
  image holds.
- `check flash` says when it did not judge animations on a scroll timeline. The run ledger's creation is announced
  outside a git repository too.

## 0.23.2 — 2026-10-02

- Add `check animation --virtual-time`: the page clock (`requestAnimationFrame`, `performance.now`, `Date`,
  `setTimeout`, `setInterval`) is held from document start and advanced by the evaluator, so script-driven motion
  (rAF loops, GSAP tickers, canvas, timer carousels) is measured — where it moves and when it settles — instead
  of reported as `uncontrolled-motion`, and the reduced-motion pass covers it. New rule `clock-motion-unsettled`.
  A page can draw on demand by listening for `vlmkit:seek`.
- Add `seek-ineffective` to `check animation`: an animation the page cancelled or re-created, or whose replayed
  sample does not reproduce, is reported as not measured instead of `visible` or `no-visible-effect`.
- `vlmkit-anim eval` holds the page clock by default (`--real-clock` opts out): its runtime's rAF master clock
  overwrote every seek on the wall clock.
- Add `check integrity --timeline` / `--timeline-at`: the layout judges run at instants of the page's motion with
  the clock and animations held, tiered by persistence — held for two instants and 200ms keeps its severity, a
  single glimpse is `info`. `tierByPersistence` is exported from `@mizchi/vlmkit-judge/persistence.ts`.

## 0.23.1 — 2026-10-01

- Route image generation through OpenRouter's Images API in `@mizchi/vlmkit-ai`'s `createImageGenClient()`:
  any `vendor/model` id runs there with `OPENROUTER_API_KEY`, the default is `openai/gpt-image-2.5-flare`
  (`IMAGE_GEN_DEFAULT_MODEL`, overridden by `VLMKIT_IMAGE_MODEL`), and requests take `aspectRatio` and
  `inputReferences`. A bare `gpt-image-2` still goes to api.openai.com.
- Add a re-runnable image-generation model bench with the 2026-09-30 evaluation of 14 models saved beside it
  (`docs/reports/2026-09-30-image-gen-model-bench.md`).
- The agent skill's router (and the Claude Code plugin) now routes accessibility for apps whose UI is not the
  DOM — Flutter web, Android, canvas renderers — to `scan a11y` → `check a11y tree`, and lists the 0.23 gates
  (`check design`, `check composition`, `check color`, `check responsive`, `check grounding`, `scan style`).
- The `spec-to-playwright` CI templates run in `mcr.microsoft.com/playwright:v1.63.0-noble`.

## 0.23.0 — 2026-09-30

- Add `vlmkit-anim why` to explain canvas size, layering, container allocation and edge routing.
- Include the elements responsible for oversized canvases and crossings in `check` diagnostics.
- Size container bands by their content and share canvas estimation between module maps and diagrams.
- Add `check composition` to detect spacing, alignment and heading-hierarchy inconsistencies.
- Add `check color` to inspect palette roles, text-field boundaries and links distinguished only by colour.
- Add `check grounding` with actionable screenshot coordinates, numbered markers (`--mark`), coordinate
  hit testing (`--at`) and scroll guidance for clipped targets.
- Add `check grounding --after` to map the screen that clicks, hovers and scrolls leave, not only the first
  load, and to report what the last action changed and where its click landed. Map labels are no longer cut
  before the word that tells two targets apart, a row its scroll container cuts is measured on the strip
  that is painted, and each finding names its map row.
- Add `check copy --forbid <file>` to detect prohibited copy, including hidden text.
- Add a provider-neutral zoom loop to `@mizchi/vlmkit-ai` (`analyzeWithZoom`, `runZoomLoop`): a vision model
  crops and magnifies the full-resolution original through a `zoom` tool, over OpenAI-compatible,
  Anthropic and Gemini APIs, or a plain-text `ZOOM` protocol for models without function calling.
  `vlm-bench --zoom` asks each model with and without it.
- Add a zoom accuracy bench (`src/experiments/benchmark/zoom-accuracy/`): known-answer changes planted in
  full-page captures, each model asked with a single look (`runSingleLook`, new) and with zoom, scored from
  JSON answers and paired per case with a sign test. `--self-check` validates the cases without a key.
- Add the zoom accuracy bench's agent mode (`--export-agent` / `--agent-zoom` / `--import-agent`): with no API
  key, blind packets let the coding agent's own vision be the model. First measurement:
  `docs/reports/2026-09-28-zoom-accuracy-agent-v1.md`.
- Harden the zoom accuracy bench's cases (seeded hues, exact 1–6px shifts, unobstructed targets,
  `--variants`); with them zoom scored 58/58 against a single look's 48/58 (p = 0.002),
  `docs/reports/2026-09-28-zoom-accuracy-agent-v2.md`.
- Add `check responsive`, a property-based responsive check: the page's media queries partition the width
  range, generated viewports (plus height, `--text-scale` and colour scheme) are checked with the integrity
  layout judges and a new `text-starved` rule, and each failure is shrunk to its exact width range, anchored
  to a breakpoint (whose move is tried before it is suggested) and explained by the declaration that causes it.
- Add bundled workflows for explanatory animations, code-grounded diagrams, D2 diagrams and HTML slide decks,
  with figure fact checks and slide review tools.
- Install the agent skills inside Claude Code with `/plugin marketplace add mizchi/vlmkit`, alongside the
  existing APM and skills-CLI routes.
- Publish a feature demo gallery at <https://mizchi.github.io/vlmkit/demos/> (`examples/demos/`): fifteen
  pages, each a page with a known defect (mostly the repo's own fixtures), the command that finds it, its
  whole output and screenshots from the same run. `capture.mjs` re-runs them; the README's demo table is
  generated from the same manifest.
- Fix contrast checks for modern CSS colours such as `oklch()` and `lab()`.
- Reduce false positives in composition and grounding checks.
- Fix wrapped bullets, blockquotes and ordered lists in generated slide decks.
- Add `@mizchi/vlmkit-judge`, the browser-independent judges behind `check composition`, `check color`,
  `check design` and `check integrity`; existing import paths re-export them unchanged.

## 0.22.0 — 2026-09-09

- Add `@mizchi/vlmkit-anim/remark` to embed animated or still scenes in Markdown.
- Add `vlmkit-anim import mermaid` for flowcharts, sequence diagrams and state diagrams, with diagnostics
  for unsupported features.
- Automatically size diagram canvases and improve nested-container layout and edge routing.
- **Breaking:** remove the `cluster` layout option; nested group structure now controls container layout.

## 0.21.0 — 2026-09-09

- Add `vlmkit-anim diff` to visualise added, removed, moved and relabelled modules and dependencies.
- Add `diff --expect` to validate changes against a fact sheet.
- Support dashed outlines on module and diagram nodes.

## 0.20.0 — 2026-09-09

- Add `vlmkit-anim review --still` to export a figure, its facts and a review brief, and score reader answers.
- Detect overlapping containers and improve container-label placement, arrow spacing and annotation routing.

## 0.19.0 — 2026-09-09

- Add sequence diagrams with calls, returns, asynchronous messages, activation bars, loops and alternatives.
- Support nested groups in module maps and diagrams, including parent and cycle validation.
- Validate sequence message order with `check --expect` and detect activation bars obscuring text.

## 0.18.0 — 2026-09-08

- Add flowcharts with decision branches, traversal animation and fact-sheet validation.
- Add Gantt charts with task dependencies, milestones, owners and status updates.
- Support cascading schedule changes with `slip` and `cascade: true`.

## 0.17.0 — 2026-09-08

- Extend `check --expect` to graph, state-machine and distributed scenes.
- Add `vlmkit-anim facts` to generate module-map fact sheets from a directory's import graph.
- Accept qualified message references in `after` to disambiguate repeated labels.
- Fix state-machine spacing, token placement and graph-label collisions.

## 0.16.0 — 2026-09-08

- Expand canvases in any direction to accommodate annotations on their requested side.
- Route callout pointers around labels and boxes, including pointers attached to bent edges.
- Warn when an annotation cannot be placed on its explicitly requested side.

## 0.15.0 — 2026-09-08

- Add `accent`, `bad` and `muted` tones to modules, nodes and edges.
- Add `implements` dependency arrows and `equals` relations.
- Include accent highlights in fact-sheet validation.

## 0.14.0 — 2026-09-07

- Improve label sizing and wrapping for CJK, Hangul, emoji and other Unicode text.
- Route state-machine transitions around intervening states and keep labels clear of nodes.
- Reduce false crossing reports for hidden strokes and keep relation labels within the canvas.

## 0.13.0 — 2026-09-07

- Add shared annotations: values, callouts, snapshots, groups, text and relations.
- Add `compose` scenes for multiple panes and `modules` scenes for dependency maps.
- Add `vlmkit-anim repo` and `pr` to generate repository and branch-change visualisations.
- Add `still`, `layout` and `review` for cropped figures, collision diagnostics and visual review.
- Add `check --expect` to validate module maps against facts, including forbidden dependencies and highlights.
- Improve automatic annotation placement, dependency layering and edge routing.

## 0.12.0 — 2026-09-05

- Introduce `@mizchi/vlmkit-anim`, a standalone explanatory-animation tool with 14 scene kinds,
  semantic checks, narration, SVG frames, HTML playback, contact sheets and video export.
- Support typed scene authoring and scene modules in `.ts` / `.mjs`, alongside JSON.
- Extract `@mizchi/vlmkit-animation-eval`, shared by `check animation` and `vlmkit-anim eval`.
- **Import changes:** move `@mizchi/vlmkit-markup/style/animation-eval.ts` to
  `@mizchi/vlmkit-animation-eval`, `stable-selector.ts` to `@mizchi/vlmkit-core/stable-selector.ts`,
  and `rule-prose.ts` to `@mizchi/vlmkit-core/plugin/rule-prose.ts`.

## 0.11.1 — 2026-08-18

- Fix delegated drag detection, including detached sources and Escape cancellation.
- Suppress `dragover-not-prevented` when the source/target search is incomplete and raise its pair limit.
- Add `--probe dblclick`, unintended text-selection checks and drag-ghost legibility diagnostics.
- Wait for painted frames before taking mid-gesture screenshots.
- Exclude `auto` margins and screen-reader-only spacing from token violations; reject non-PNG palette inputs clearly.
- Add skill version checks and OpenAI-agent configuration guidance using the OpenRouter provider.
- Publish the playable solitaire demo and fix its drag feedback, stock-state cues and mobile navigation.

## 0.11.0 — 2026-08-16

- Add real drag, wheel, hover, touch, context-menu and text-input probes through `scan handlers --probe`.
  Detect intercepted gestures, missing feedback, inaccessible hover content and cancellation failures.
- Add animated PNG output to `snapshot strip` and `check animation --strip`.
- Apply rule settings consistently to all gate reports.
- Fix contrast deduplication and alpha compositing; report gradient/image backgrounds as unmeasurable.
- Reduce false collision and focus-order findings for clipped text, multi-column layouts and pinned controls.
- Detect class- and attribute-based themes, with a `--dark-selector` override.
- Wait for fonts, client rendering and finite animations before measuring pages.
- Fix installed-package CLI execution, workflow path resolution, route configuration, masks and `file://` inputs.
- Make `diff-pr` report failed captures, missing viewports, readiness timeouts and failed pin/post operations.
- Improve handler diagnostics, JavaScript-error attribution, flag validation and help output.

**Compatibility changes**

- Contrast checks may now fail pages whose defects were previously lost during deduplication.
- `check a11y touch` defaults to AA (24px), with inline and spacing exceptions; use `--level AAA` for 44px.
- Replace direct use of the removed capture spec and `vrt` / `vrt-update` tasks with `workflow capture`.
  `workflow init --config <absolute-path>` writes beside that config; capture exits 1 for non-2xx routes.
- Put subcommands before positional arguments. Ambiguous model names now raise `MULTIPLE_MATCHES`; use a full ID.
- Rename the `vrt-test`, `vrt-demo*` and `vrt-help` pkfire tasks to `vlmkit-*`.
- `composeFilmstrip` treats non-positive `maxWidth` as uncapped; OpenRouter token totals fall back to
  prompt plus completion tokens when the provider omits the total.

## 0.10.0 — 2026-08-14

- Add custom gate plugins through `@mizchi/vlmkit-core/plugin` and `/plugin/browser`, plus reusable
  deterministic collectors and judges through `@mizchi/vlmkit-markup/rules`.
- Add per-rule severity settings, expiring exceptions, `vlmkit rules`, `bench gates` and `--timing`.
- Add `gates init`, managed `webServer` configuration, structured batch results and `--ledger` / `--no-ledger`.
- Add component-scoped VRT with `check story`, `build gallery`, corresponding MCP tools and a bundled workflow.
- Add screenshot strips, optional WebP output, HAR recording/replay and `diff png --ignore-region`.
- Add selector-specific exceptions for design, contrast, touch-target and component-drift checks.
- Report measurement coverage, skipped judgements, warnings and stale HAR fixtures explicitly.
- Fix local asset loading, animation sampling, overflow attribution, interaction results and rule suppression.
- Fix CLI dispatch, source/flag parsing, workflow error handling and duplicate run-ledger entries.

**Compatibility changes**

- Gate JSON uses `{ gate, command, verdict, counts, findings, suppressed, retuned, report }`;
  read the previous payload from `.report`. MCP results are unchanged.
- Suspect findings now exit 1 for motion, animation, touch, focus, component/page drift, i18n, media and
  scroll-scan gates. Use `--advisory` to keep reporting without failing; `--fail-on-suspect` is a no-op.
- `check perf` uses exit 1 for poor results and exit 0 for warnings; exit 2 is removed and `--strict` is a no-op.
- Resolve paths in `vlmkit.gates.json` relative to that file. A11y and component-drift output directories
  gain per-source subdirectories; set `--output-dir` to retain a fixed path.
- Integrity contrast uses 4.5:1 for normal text and 3:1 for large text, with findings grouped by colour pair.
- Use CLI commands instead of executing gate measurement modules. Imported command modules no longer
  auto-run; call their exported runners. Snapshot and workflow runners return exit codes.
- Import gate argv helpers from `@mizchi/vlmkit-core/plugin`. Remove uses of `formatGateVerdict`,
  `computeLandscapeClampByte` and `ExploreOptions.strict`; CLI `--strict` for exploration remains available.
- `parseCraterSmokeArgs` no longer handles help or returns `json`; the gate runner owns those options.
- `vlmkit gates` rejects unknown commands and missing required flags before running a plan.

## 0.9.1 — 2026-08-04

- Add `--timeout`, `--wait-until` and `--har` to integrity and design checks.
- Add `check design --exclude` for vendor-owned subtrees.
- Make contrast failures exit 1 and keep installed skill templates out of consumer test discovery.
- Reuse the consumer's Playwright via a `>=1.61 <2` peer dependency and improve browser-install errors.
- Simplify top-level help and refresh the introduction with installation and verification examples.
- **Breaking:** remove deprecated CLI/workflow aliases and `diff region`; use grouped commands and
  deterministic `diff png --elements-html`, integrity or equivalence checks.
- **Breaking:** remove `checkA11yTree`, `evaluateDomEquivalence`, `deriveComponentContractRuntime`
  and the ignored `minOverlapRatio` option.
- **Breaking:** use only `.vlmkit/`, `vlmkit.config.*`, `VLMKIT_*` and `diff-report.json`;
  legacy `vrt` discovery and `migration-report.json` support are removed.

## 0.9.0 — 2026-08-02

- Add reference-free design checks, concurrent/sharded `batch` runs and declarative `vlmkit.gates.json` plans.
- Add reasoned integrity exceptions, expiring suppressions and authenticated-page support via `--storage-state`.
- Add URL support to a11y/design checks and JSON output to a11y/i18n checks.
- Fix relative asset loading, redirect detection and premature measurement of client-rendered pages.
- Improve text-collision, occlusion and overflow attribution; detect copy inside open shadow roots.
- Fix viewport-specific exceptions, numeric flag validation, truncated reports and mixed JSON/prose output.
- **Breaking:** copy, asset, scroll and breakpoint checks fail on suspect findings by default;
  use `--advisory` to opt out. Malformed or empty `verify flow` definitions are rejected before execution.
- Known limitation: some command output still references the old `vrt` name.

## 0.8.1 — 2026-08-01

- Publish compiled JavaScript and declarations for all public workspace packages, preserving deep imports.
- Fix planner/generator executable targets and include the markup package's generated MoonBit runtime.

## 0.8.0 — 2026-08-01

- Add contract-driven page scaffolding and deterministic `build page` / `verify markup` loops.
- Add breakpoint, scroll, animation, copy, integrity, layout and visual-equivalence checks.
- Add mock images, stronger region matching and guarded Stage-2 auto-fixes.
- Add event-state maps, handler checks and browser flows with explicit DOM post-conditions.
- Expose deterministic verification through `vlmkit mcp` and bundle internal runtimes into the root CLI.
- Improve verification of hidden text, occlusion, clipping, overflow and interactions.

## 0.7.0 — 2026-07-01

- Add `markup-loop init|observe|doctor|run` and ship planner, generator and healer runtime packages.
- Add contracts for generating and repairing Playwright smoke tests from UI observations.
- Add image dimensions, height deltas, region translation estimates and DOM selector candidates to `diff png`.
- Improve recolour classification and omit uninformative identical-colour samples.
- Downscale oversized inputs to `diff region`, restore original coordinates and retry truncated responses.

## 0.6.0 — 2026-05-19 (rebrand: vrt → vlmkit)

- **Breaking:** rename `@mizchi/vrt` and `@mizchi/vrt-*` packages to `@mizchi/vlmkit` and `@mizchi/vlmkit-*`.
- **Breaking:** replace the `vrt` binary and `dist/vrt.mjs` with `vlmkit` and `dist/vlmkit.mjs`.
- Move the repository to `mizchi/vlmkit` and deprecate the old npm package.
- Preserve `.vrt/` state and deprecated subcommand shims in this release.

## 0.5.0 — 2026-05-19 (first public release)

- Publish the root CLI and core, capture, AI and markup workspace packages.
  Library exports are TypeScript and require Node.js 24+ with type stripping or a compatible bundler.
- Group commands under `diff`, `check`, `inspect`, `stress`, `scan`, `build` and `snapshot`;
  retain old command names as forwarding aliases with deprecation notices.
- Fix command dispatch in the bundled CLI.
- Add five installable skills for visual diff, migration evaluation, markup synthesis, regression watch and CSS repair.
- Use `diff-report.json` as the canonical report name while retaining the `migration-report.json` alias.
- Migrate repository tasks from `justfile` to `Taskfile.pkl` (`pkf run`).

## 0.5.0 — design-md scenario branch (2026-05-15)

- Add approval manifests, file watching, pinned baselines and `diff-pr` CI verification.
- Add visual, accessibility, media-variant and cross-browser gates with Markdown summaries.
- Add selector-specific CSS suggestions for structural changes, reflow and viewport-dependent differences.
- Add cross-run change tracking, baseline/variant/heatmap triptychs and DESIGN.md token matching.
- Fix false passes caused by missing stylesheets and improve render-failure diagnostics.

## 0.5.0 — Markup-assistance toolkit (2026-05-13)

- Add screenshot-driven component generation with layout, typography, palette and interaction-state comparisons.
- Add theme parity, media-variant, cross-browser and internationalisation checks.
- Add design-token validation, contrast checks, touch-target checks and keyboard-focus analysis.
- Add component consistency checks within and across pages.
- Add scripted interaction capture and visual-stability metrics, including CLS, LCP, FCP and TTFB.
- Register the commands in the unified CLI and fix development-mode dispatch.

## 0.4.0 — Prior releases

See git history for earlier changes.
