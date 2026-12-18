# vlmkit — Project Skills

## How to Update VLM Model Benchmarks

### Purpose
Periodically evaluate VLM (Vision Language Model) cost-performance for analyzing VRT diff images.

### Steps

1. **Check available models** (dynamically fetched from OpenRouter API):
```bash
pkf run vlm-bench -- --list --max-cost 0.001 --limit 30
```

2. **Run fix-loop with candidate models** (hard case: seed 11):
```bash
VLMKIT_VLM_MODEL="<model-id>" node --experimental-strip-types src/experiments/css-challenge/fix-loop.ts \
  --fixture page --seed 11 --mode selector --max-rounds 2
```

3. **Measure VLM quality** (token count, latency, CHANGE detection count):
```bash
pkf run vlm-bench -- <model1> <model2> <model3> --md
```

4. **Update results in the "VLM Model Comparison" section of `docs/knowledge.md`**

5. **Save report to `docs/reports/`**:
```bash
# Filename: YYYY-MM-DD-vlm-model-benchmark-vN.md
```

### Evaluation Criteria
- Fix Loop: whether seed 11 (`.readme-body pre` 6 props, 4.1% diff) reaches FIXED
- Speed: VLM latency (1-10s acceptable range)
- Cost: /call (guideline: below $0.5e-7 is cheap)
- CHANGE detection count: number of changes following structured format (7-15 is optimal)

### Current Recommendations (2026-05-19)
- **Default**: `bytedance/ui-tars-1.5-7b` (~1.35s, ~$0/call) — UI-domain-trained, fastest of the structured outputs. Verified FIXED in round 1 on seed 11 (.readme-body pre, 4.1% diff).
- **Stable / detailed**: `qwen/qwen3-vl-30b-a3b-instruct` (~2.0s) — emits hex codes directly.
- **Baseline fallback**: `amazon/nova-lite-v1` (~2.4s).
- **High coverage + prose root-cause**: `claude:claude-haiku-4-5-20251001` (~4.2s, ~$2e-6/call). Also FIXED in round 1 on seed 11 — works as Stage-1 VLM in the 2-stage pipeline despite format divergence; Stage-2 LLM handles it. The earlier "only when VLM is consumed directly" caveat was too conservative.

#### Avoid / re-evaluate
- `meta-llama/llama-4-scout` — regressed since 2026-04-04 (was 1.0s, now ~7s with conversational output)
- `meta-llama/llama-4-maverick` — claims "image not available" and returns methodology only
- `google/gemini-2.5-flash-lite` — hallucinates uniform `red → red` deltas

See `docs/reports/2026-05-19-vlm-haiku-vs-uitars.md` for today's 2-way re-bench (haiku + UI-TARS, both FIXED r1);
`docs/reports/2026-05-18-vlm-claude-vs-openrouter-vs-newcomers.md` for the 8-way bench from the prior week.

### `vlm-region-diff` CLI Default (2026-05-23) — DEPRECATED 2026-07-30

**`diff region` is deprecated**: net-negative for agent repair in every
controlled A/B (2026-06-06), and its role is now covered deterministically
by `diff png --elements-html`, `check integrity`, and `check equivalence`.
The model notes below are kept as bench history only.

The defaults above are for **fix-loop VLMs** (Stage-1 CHANGE list + Stage-2 LLM).
`src/experiments/migration/vlm-region-diff.ts` is a different tool — it asks
the VLM directly for `{verdict, regions, baselineColor, variantColor}`. The
two roles call for different models.

- **Default**: `anthropic/claude-haiku-4-5` (~$0.005/call). Only model that
  returned `diff` with correct *direction* on the 2026-05-23 bake-off
  (expressive-menu component pair, 86% changed pixels). Per-channel hex
  numbers are still off by ~±10 — treat them as vibes, not measurements.
- **Avoid as `vlm-region-diff` default**: `bytedance/ui-tars-1.5-7b` (returns
  `diff` verdict but every region reports `baselineColor == variantColor`),
  `qwen/qwen3-vl-30b-a3b-instruct` and `google/gemini-2.5-flash` (both
  return `no-diff` on a ~6% palette shift across the entire image).

The `ui-tars` recommendation in the section above is unchanged — it remains
the fix-loop Stage-1 VLM default. It just fails specifically at the
`vlm-region-diff` job of naming color literals.

Full bench: `docs/reports/2026-05-23-vlm-region-diff-bakeoff.md`.

**A/B caveat (2026-06-06)**: in the controlled control-vs-vlmkit repair
runs, `diff region` was net-negative for agent-driven repair in every
run that tried it (wrong selector attribution, fabricated deltas —
drafts 06/09). For agent repair loops prefer the deterministic
`diff png --elements-html` path (selector candidates + shift estimates,
no VLM). See `docs/reports/2026-06-06-ab-external-synthesis.md`.

**Refutation gate (2026-06-08)**: `diff region` now cross-checks each
VLM claim against the measured bbox pixels. When the measured average
channel delta is below `PIXEL_REFUTE_FLOOR` (3) the row is demoted to
`confidence: low`, flagged `verification.refuted` in the JSON report,
and segregated into an "Unverified — measured pixels refute the VLM
claim" markdown section. This blunts the worst of 06/09 (zero-delta
rows no longer read as findings) but the deterministic path is still
the recommended default.

### Stage-2 LLM Recommendations (2026-05-22)

Hard case: `ui-tars-1.5-7b` VLM + various LLMs, seed 11 selector mode.
Full bench: `docs/reports/2026-05-22-vlm-llm-coverage-bench.md`.

- **Default**: `google/gemini-2.5-flash` via OpenRouter — **7s total, ~$0.008/run**, FIXED r1 with 11 fixes. Beats the previous `claude:claude-haiku-4-5-20251001` default on both axes (~10s, ~$0.020).
- **Cheapest still-correct (batch / cost-sensitive)**: `google/gemini-2.5-flash-lite` — **~$0.002/run**, 43s, FIXED r1. Picks up 37 fix candidates; over-generation absorbed by the apply-and-rollback gate. Note: only suitable as LLM Stage-2 — its VLM mode is in the avoid list above.
- **Independent second opinion (no Google deps)**: `moonshotai/kimi-k2` — 20s, ~$0.011/run, FIXED r1.
- **Anthropic-direct baseline**: `claude-haiku-4-5-20251001` — 10s, ~$0.020/run, FIXED r1. Useful for cross-provider sanity.

#### Avoid for Stage-2 fix synthesis
- `moonshotai/kimi-k2-thinking` — hallucinates multi-token garbage selectors (`aside#cdl figcaptionSupplymonth proportionatefailures` etc.); 47s LLM latency.
- `moonshotai/kimi-k2.5`, `moonshotai/kimi-k2.6` — return 0 fixes despite VLM CHANGE list (emits prose-only, not structured JSON). LLM latency 40-100s also disqualifies them.
- `qwen/qwen3-coder` — generates plausible-looking fixes that over-correct the whole page (diff 4.1% → 46.7%); apply-and-rollback catches it but the loop never recovers.

## Zoom: let any VLM crop and magnify the original (`@mizchi/vlmkit-ai/zoom.ts`)

```bash
# Bench a model with and without zoom on the same image (needs that provider's key)
node --experimental-strip-types src/experiments/benchmark/vlm-bench.ts --zoom --max-zooms 6 qwen/qwen3-vl-30b-a3b-instruct
```

```ts
import { analyzeWithZoom } from "@mizchi/vlmkit-ai/zoom.ts";
const res = await analyzeWithZoom(await resolveModel("claude:claude-haiku-4-5-20251001"),
  [{ png: baseline, label: "Baseline" }, { png: current, label: "Current" }], "What changed?", { maxZooms: 4 });
// res.content, res.costUsd, res.zoom.zooms (view box + original box per zoom)
```

The technique of Anthropic's multimodal zoom cookbook, **with nothing provider-specific**: the loop
(`runZoomLoop`) talks to a `VisionChatDriver`, and three drivers render one transcript onto three wire
formats by `fetch` — OpenAI-compatible (OpenRouter, vLLM, Ollama), Anthropic, Gemini. Rules that make
it work, not to re-learn:

- **We choose the size the model sees.** Each image is resized to a budget (`DEFAULT_IMAGE_BUDGET`,
  1568px / 1.15MP) and the model is told `Image i (WxH pixels)`; a box it names is mapped onto the
  **original** and cropped there, then magnified to the budget. Providers that resize again by their
  own rules (OpenAI's high-detail path, Gemini tiling) can shift pixel boxes — use
  `coordinates: "normalized"` (0–1000) for those.
- **Where a zoom result's image goes is the only real provider difference.** Anthropic: inside
  `tool_result`. Gemini: beside `functionResponse`. OpenAI-compatible: `tool` messages take text only,
  so the crop follows as a user image labelled with the call id.
- **Models without function calling use the text protocol** (`protocol: "text"`, or a driver with
  `nativeTools: false`): the reply carries `ZOOM <image> <x1> <y1> <x2> <y2>` lines.
- A bad box or unparseable arguments are **answered** with an error, never dropped — an unanswered
  tool call is a 400 on the next request everywhere. The budget ends in a wrap-up turn with no tool.

**Whether zoom makes answers right is a separate bench** — `vlm-bench --zoom` only prints latency,
tokens and cost. The accuracy bench plants one change with a known answer in a full-page 2x capture of
each CSS-challenge fixture (a digit in ≤13px text, a short label's colour set to a seeded hue, an element
moved 1-6px and scored exactly, or nothing — only on elements topmost at their centre, `--variants N` per kind) and asks each model twice through the same driver, images and wording: `runSingleLook` (one
turn, no tool) and `runZoomLoop`. Answers are JSON, scored without reading prose; the report pairs the
two arms per case (fixed / broken by zoom) with an exact sign test, because 36 cases cannot carry a bare
accuracy difference.

```bash
B="node --experimental-strip-types src/experiments/benchmark/zoom-accuracy/zoom-accuracy.ts"
$B --self-check                                   # no key: 36 cases, oracle must score 36/36, "unchanged" 9/36
$B bytedance/ui-tars-1.5-7b claude:claude-haiku-4-5-20251001 --md docs/reports/YYYY-MM-DD-zoom-accuracy.md
$B --rescore --md report.md                       # re-score saved answers (test-results/zoom-accuracy/answers/)
$B --max-edge 1024 …                              # a harsher view budget, as a provider that resizes again would
```

**No API key: the agent's own vision is the model.** Do not stop at "no key" — export a packet per
arm, hand each to a fresh subagent that is given only the packet's `BRIEF.md`, and import what it writes:

```bash
$B --export-agent /tmp/p-single --arm single          # builds the cases; tasks under shuffled ids, images at the budget size
$B --export-agent /tmp/p-zoom --arm zoom --reuse      # same tasks; BRIEF.md adds the zoom helper (--agent-zoom), same budget as the loop
$B --import-agent /tmp/p-zoom/answers.json --arm zoom --model agent --md report.md
```

The packet is blind by construction and a test holds it there: no case id, fixture name or path to
`cases.json` appears in any file or file name in it — an id like `page-text` is the answer. Give each
arm to a different agent (one that has zoomed remembers the crops), and say in the report that the
arms were an agent's: it has a shell and its honesty is the one thing the packet cannot enforce.

Two things measured building it: the first full-page capture of `page.html` is 2 device px shorter than
every later one, so captures repeat until two agree (without it every `none` case differs everywhere);
and at the default budget a 2x capture is shown at ~0.8 CSS scale, where 12px text is still legible to a
careful eye — so a small single-look/zoom gap on `text` is a finding, not a broken bench.

**Measured with the coding agent's own vision**, twice. v1 (`docs/reports/2026-09-28-zoom-accuracy-agent-v1.md`)
tied at 35/36 — the bench was too easy: a nameable Tailwind colour, four guessable shifts with ±1px, a case
under a blurred modal nobody could read. v2 (`…-agent-v2.md`) fixed those (seeded hues, 1-6px shifts scored
exactly, unobstructed targets, `--variants 2`) and at the default budget **zoom scored 58/58 against the single
look's 48/58: 10 fixed, 0 broken, p = 0.002**. The whole gain is exact values — shift magnitudes (10/17 →
17/17) and colours (15/18 → 18/18); detection, ≤13px digits and "nothing changed" were perfect either way.
Cost ~1.4x tokens, ~3x time. So: turn zoom on when the answer is a measurement, not to notice a change.
No provider model has run it yet.

## Jev (TypeSafe System One): typed answers, `box` grounding (`@mizchi/vlmkit-ai/jev-client.ts`)

```bash
node --experimental-strip-types src/experiments/benchmark/jev-box/jev-box.ts --out test-results/jev-box --md r.md  # TYPESAFEAI_API_KEY, ~$0.045
node --experimental-strip-types src/experiments/benchmark/jev-box/jev-box.ts --rescore --out docs/reports/data/2026-10-16-jev-box
```

Jev writes no prose. You send a `state` and typed questions (`box` / `noul` / `choice` / `score`)
and get typed answers back. Images are asset keys referenced from strings and need
`TypeSafe-Danger-Zone-Images: true`. Each edge must be 280-1568px, and an image outside that is
rejected, not resized. Measured 2026-10-16 (`docs/reports/2026-10-16-jev-box-bench.md`), not to re-learn:

- **Box edges are two decimals** (12.8px on 1280). A single look gives 89% click hit with a 12px
  median edge error. A second `box` on a crop around it, magnified 4x, gives 96% and 5px. Pad
  before cropping.
- **`box.confidence` is uninformative** (AUROC 0.56 for a hit), and `box` has no "not found":
  ask presence as a `noul` (AUROC 0.98, 0/85 decoys accepted). The exception is placeholder text,
  which reads as not shown.
- **Pixels say where, Jev says what.** On a pixel-diff region's magnified crop, a `choice` of
  text / colour / position was 48/48. On the whole screenshot, Jev detected only 31% of 1-6px
  shifts, and it got shift direction from the crop only 8/16. Take values from the pixels.
- The image is read once per request, and each extra question on a shared state costs about 20
  tokens. A 1280x800 screenshot is about 3.1k tokens ($0.00013) and answers in about 0.2s.

**Easing from frames** (`docs/reports/2026-10-18-jev-easing.md`, bench `jev-easing/jev-easing.ts`):
asked as a `choice`, Jev named 7/21 from 11 frames and 4/21 from a contact sheet (chance 3/21),
with confidence no higher when right. A `box` per frame and `fitEasing` on the centres got 21/21
(6 frames too). Never ask Jev for an easing name: take positions from it and fit them.

**Jev is opt-in.** Where a command works without it, `--jev` turns it on and nothing asks Jev
otherwise (`diff png --jev`, `--kind` kept as its alias; `inspect motion --jev`). Commands with no
other engine (`inspect locate`, `inspect claims`, a `describe` click) need only the key.

**Shipped as `diff png --kind`** (now `--jev`; `@mizchi/vlmkit-ai/region-kind.ts`, `attachRegionKinds` in
`png-diff.ts`). It puts `regions[].kind = {label: text|color|position|presence, confidence,
uncertain, model}` on the regions the pixel diff found, one request per region, largest first up
to `--kind-limit` (12). Without a key it exits 2 before measuring anything. End-to-end round on real
`compareScreenshots` regions (`docs/reports/2026-10-16-jev-region-kind.md`, bench
`jev-box.ts --only regions`), not to re-learn:

- Text 14/14, colour 18/18, presence 17/17. Shifts of 1-6px were 11/16, and every miss was read as
  colour. **Confidence matters for a `choice`** (AUROC 0.97): all 5 misses were below 0.6, which is
  `REGION_KIND_SURE`, the `uncertain` flag. Re-measure it when the model changes.
- **Score a region against the planted kind only if it touches the planted element.** A digit
  that widens a badge moves every tab after it, and those `position` labels are right. Counting
  them as text errors was the scorer's bug.
- Captures of different sizes are skipped, not labelled: after a reflow one window shows two
  different pieces of content.

**Shipped as `inspect locate` and `click` with `describe`** (`@mizchi/vlmkit-ai/locate.ts`
`locateByDescription`; `packages/vlmkit-markup/src/inspect/locate-cli.ts`; the `describe` target in
`interact.ts`). Presence (`noul`) and a `box` in one request, then a `box` on the original's pixels
around it, magnified. Measured end to end (`docs/reports/2026-10-16-jev-locate.md`, bench
`jev-box.ts --only locate`), not to re-learn:

- 81/85 targets found and 80 of them with the point on the target (94% end to end); 85/85 decoys
  not found. All 4 misses were the presence question: 3 fields described by their placeholder,
  which `noul` reads as not shown, and 1 two-line dropdown label. Describe a field by its label;
  `--no-presence` returns the box anyway.
- Interact screenshots at `scale: "css"`, so the point is already in `mouse.click` coordinates.
  A 2x capture is shrunk for the first look only: the crop is cut from the original pixels.
- A `describe` click is refused before the browser starts without a key, or with both or neither
  of `selector` and `describe`. A not-found target is a step failure quoting presence, with no
  selector suggestions.

**Shipped as `inspect claims`** (`@mizchi/vlmkit-ai/claims.ts` `checkClaims`;
`packages/vlmkit-markup/src/inspect/claims-cli.ts`). Each `--forbid` / `--expect` statement is one
`noul` in one shared request. An `inspect` leaf, not a gate: it is a model's reading of the pixels,
so it never gates and the gate registry stays deterministic. Measured
(`docs/reports/2026-10-17-jev-claims.md`, bench `jev-box.ts --only claims`: 9 fixtures, clean and
with an error banner, modal, broken image, overlapping text or loading overlay planted), not to re-learn:

- 54 of 55 true cases caught (the miss: one loading overlay at 0.49), and **0 false alarms on 43
  clean-page cases**. Two "false alarms" on the clean fixtures were right: form-app shows a
  validation error, and stacking-context has a modal open. They are `CLAIM_NATIVE`, verified by looking.
  Look at a clean page's alarm before calling it wrong.
- The cross-plant alarms (11 of 172) are mostly `overlap` firing on plants that cover page text.
  The `uncertain` band (within 0.3 of the threshold) held 10 of the 12 wrong answers and 22 of the
  258 right ones: outside it, 236 right and 2 wrong.

**Shipped as `inspect motion`** (`@mizchi/vlmkit-judge/motion-path.ts` `judgeMotionPath`, pure;
`@mizchi/vlmkit-ai/motion-check.ts` `checkMotionFrames`; `packages/vlmkit-markup/src/inspect/motion-cli.ts`).
Is a CSS animation visually broken, for an agent to judge its own: frames on the held clock, one Jev
request per frame (presence + box per `--target`, a `noul` per `--forbid`), the motion judged from
those — never asked. Known answers: `fixtures/motion-defects/` (7 mistakes × intact/broken,
`build.mjs` writes them and `cases.json`); bench `src/experiments/benchmark/jev-motion/jev-motion.ts`.
Measured (`docs/reports/2026-10-18-jev-motion.md`), not to re-learn:

- 7/7 broken caught by the expected rule, 7/7 intact pass, with and without `--selector`.
  `check animation` exited 0 on all 14; `check integrity --timeline` named 3 of the 7 by a rule
  the intact page lacked. Every number here was found by agents using the tool on their own
  pages (three rounds), not by the fixtures, which a first version already passed.
- **Sample per segment, judge per segment.** 11 even frames over a 2.4s toast gave its 600ms
  entrance 2-3, and hold frames as a step's neighbours read as a jump. Each span some finite
  animation runs in gets its own 11 (`motionPlan`).
- **A box cut by the viewport is the visible part.** Its centre moves at half speed (fits linear
  for ease-out), and a half-visible frame read as lost. Within 1.25% of an edge (Jev's 1% steps
  put a box cut at 1280 at 1267) the centre is put back from the target's own size.
- **One look is 12.8px steps; ask the box again on a magnified crop** of the region it moves
  through (`refine`, default): centre error to the DOM 7.4 → 4.4px median.
- **Look-alike siblings get swapped** (three stat cards: one boxed 630px away and back). A box far
  off and back, or one two targets share, is `locate-unsure` (warn) and left out. `--selector`
  removes it: geometry, opacity, scale and the element's own `getComputedTiming()` time from the
  page — the only way staggered siblings in one segment each fit their own curve. With it, a
  target not rendered (opacity < 0.05) is not seen whatever Jev says, and a Jev "seen" whose box
  misses the element is unknown: one such reading on a card still in its delay made a false
  `target-lost`.
- **The overlap statement must be narrow.** "text overlapping other text so that it is hard to
  read" fired on an open dropdown over a page; "two lines of text printed on top of each other,
  their letters crossing" (`DEFAULT_MOTION_FORBID`) caught the claims round's planted overlaps 9/9
  with 0/36 cross-plant alarms (the broad one 10/36), on screenshots it was not chosen on.
- Positions from frames shown at ≥0.8 only: a fade's faint frames got boxes 40px off.
- **Without `--jev` it asks nothing** (no key): every target is a `--selector`, and presence is
  the share of a 5x5 hit-test of its box (inside the viewport) where it is topmost, with
  pointer-events forced on for the probe (a toast is often `pointer-events: none`). On the
  fixtures: 6/7 broken by the expected rule, 7/7 intact pass. The miss is `overlap-rest`, text
  on text, which is a `--forbid` statement (Jev) or `check integrity`'s `text-collision`.
- **A target never seen is a fail, with its cause** (`target-hidden`; `fixtures/motion-repair/`,
  `docs/reports/2026-10-19-motion-repair-v1.md`). Round 1's agents repaired all three pages, but
  `inspect motion` had passed every broken one: each rule compared frames that show the target,
  so a card clipped from first frame to last read "no fail, follows ease-out exactly". Measured,
  the line now names the clipping ancestor, or the cover and the stacking context trapping the
  target (they had found both only by reading the CSS). Holds between segments get three frames,
  and a measured box off-screen between shown frames is lost, not "leaving": the edge excuse is for
  a model's boxes only.
- **Where and when are measured, and fail only against an expectation** (round 3,
  `docs/reports/2026-10-19-motion-repair-v3.md`): a popover growing from the wrong corner and four
  entries "cascading" at one delay both passed every rule. Each line now names when the target's
  own animation begins (frame time less `elapsedMs`, the active time of its longest animation)
  and the point of its box a scale keeps in place (`o = (box - k B) / (1 - k)` against the
  largest-scale frame, median over frames scaled 2%+). `--expect-origin`, `--expect-start` and
  `--expect-stagger` turn them into `origin-mismatch` / `start-mismatch`. A transparent target
  names the ancestor whose opacity does it, and whether anything animates it.
- **Briefs never name the flag, and agents map them anyway** (round 5,
  `docs/reports/2026-10-19-motion-repair-v5.md`: "unfolds like a blind", "a wave in reading
  order", "straight away" → `--expect-origin top` / `--expect-stagger` / `--expect-start 0`, 6/6).
  Scale is read per axis (`scaleX`/`scaleY`): a `scaleY` drop-down read 1 from the matrix's first
  column and had no origin; one axis names an edge and is checked on that axis only. What needs
  no brief is a rule: `check animation`'s `delayed-entrance` (warn) — first keyframe hidden,
  backwards fill, delay ≥1000ms.
- **How long and how often** (round 6, `docs/reports/2026-10-21-motion-repair-v6.md`): a sheet
  rising in 1400ms for 280ms and a badge throbbing forever for three times passed every rule.
  The element's own timing gives `runs Nms` / `xN` / `repeats forever`; `--expect-duration` and
  `--expect-iterations` fail on them. A page whose animations are all infinite is sampled over
  its first three runs (4s at most) with no rest frame, instead of refused. With `--exits`, frames
  from the last segment on are leaving, not lost.
- **Which way, and after a click** (round 7, `docs/reports/2026-10-21-motion-repair-v7.md`): a
  panel entering from the wrong side, a `widht` transition and an accordion snapping open on
  `height: auto` passed every gate. Each segment names its direction (`--expect-direction`);
  `--click` drives the held page before sampling, and with nothing animating a changed target is
  `snapped`; timers are run to find a transition a script starts, its start put on the frame after
  the timer; `check animation`'s `unknown-transition-property` (suspect) names a property CSS does
  not know.
- **What a pointer or a scroll starts, and a placement the animation replaces** (round 8,
  `docs/reports/2026-10-21-motion-repair-v8.md`): a dialog whose keyframe `transform` dropped its
  `translate(-50%, -50%)`, a card whose transition was declared only on `:hover`, and a reveal whose
  `threshold: 1` never fires for a section taller than the screen. `check animation` passed all three
  (it sees motion from load only, and now says so). `--hover` / `--leave` / `--scroll` are actions
  beside `--click`, in order, each before the last run to its end; a jump from a target held still
  off its place names the replaced transform; `--expect-still` fails a centre that moves. With
  `--selector` an easing is fitted from 2px (a 4px lift read "static") and a scale's point is solved
  from 2% (a 96% dialog read "not checked"). `check integrity` exempts text hidden by an element wholly below the fold
  that is set to fade (a scroll reveal waiting for its scroll); on screen and transparent stays a fail.
- **A change of mind, a card turned over, and reduced motion that hides** (round 9,
  `docs/reports/2026-10-22-motion-repair-v9.md`): a menu whose second click restarted a
  `@keyframes` from fully open, a flip card without `backface-visibility: hidden`, and tiles left at
  opacity 0 by `animation: none` under reduce passed every gate (the last read "reduced-motion:
  honored"). `--wait <ms>` lets the next action land mid-motion and `interrupt-jump` fails a target
  that jumps as it does; facing is the z of the normal through every transform up the tree, so a
  face turned away is `mirrored` when its back is drawn, not judged edge-on, and not "absent" at
  rest, and a rotation is no longer read as a scale (3D column norms); `check animation`'s
  `reduced-motion-hides` (suspect, 222 rules) compares each animated element's rest with and
  without the preference. The timer search steps frame by frame (a click at 100ms and its reversal
  at 200ms in one jump read "no animation"). Its deferred items: `stress media`'s reduced-motion
  variant and `check integrity --reduced-motion` look at what is left on screen under reduce, `check
  motion` counts motion declared but not active at load, `--exit <css>` marks one target as leaving,
  and a target's turn (its normal's angle in 3D, else its 2D rotation) is fitted as a channel.
- **What moves something else, a seam at every loop, a stroke left unfinished** (round 10,
  `docs/reports/2026-10-23-motion-repair-v10.md`): a notice animating `margin-top` that shoves the
  article, a spinner ending at 350deg, and a check mark whose dash is shorter than its line. A
  target with no animation of its own that moves is `pushed` (warn, naming the layout property
  animated elsewhere) and `--still <css>` makes it a fail; `loop-seam` compares a repeating
  animation's pose either side of the end of a run; a dashed stroke's drawn share comes from its
  dash pattern, is a channel, and `stroke-incomplete` fails one that ends part drawn. Points of a
  target's box outside its own shape (a turned round box's corners, the empty part of a stroke's box)
  are not counted as covered. Its deferred items: `check animation` names all three with no target
  (`layout-animation` warn — the boxes of elements with no animation of their own at the start and
  end of an in-flow layout animation's first run; `loop-seam` and `stroke-incomplete` suspect; 225
  rules), `infinite-animation` on a loading indicator says it is meant to run forever, `snapshot
  storyboard` groups repeating returns into `loops`, integrity's ink counts a surface 3 levels off the
  page (a white card on `#f5f6f8` read as a near-empty render), and `diff html` says an absent Crater
  in one dim line.
- **A colour that steps, an entrance replayed by a re-render, an exit hidden before it plays**
  (round 11, `docs/reports/2026-10-27-motion-repair-v11.md`): a hover gradient on `transition:
  background`, a quote re-rendered by `innerHTML` every second, and a banner set `hidden` in the same
  task that starts its exit. `--selector` measures every colour a target paints and fits it as a
  channel, and a colour changed in one frame is `snapped` (a transition over a gradient is named);
  `check animation`'s `discrete-transition` (warn, 226 rules); after rest the page's timers run on
  3s and a target replaced by a new element that animates again is `replayed`; a target with no
  layout box is not rendered (not a box at 0,0) and a `snapped` one says the action hid it; a
  transparent target that still takes clicks at rest is `invisible-blocker`; a pass lists the
  `--expect-*` that held. Its deferred items: `check animation --virtual-time` names an animation a
  timer begins again (`animation-replayed`, suspect on a new element; 227 rules), and a sweep whose
  changes come only from a slow timer with no animation frame is an update, not motion (the virtual
  clock counts `runs()`: frames and timers), so a one-second ticker is not reduced-motion motion; an
  `inspect interact` frames step writes `before.png` (`source.before`) and `snapshot storyboard` says
  what changed before frame 0, and names a change largest at its start as an entrance played again;
  `check motion` marks a transition over a gradient; `replayed` looks up to 10s past rest.
- **A scroll timeline reset by a shorthand, an SVG turning about its viewBox, a label wrapping
  mid-widen** (round 12, `docs/reports/2026-10-27-motion-repair-v12.md`). A target on a scroll
  timeline is judged by sweeping the scroll (0..100% and back to 50%: progress per step,
  `scroll-static` / `scroll-mismatch`), not the clock. `check animation` lists scroll-driven
  animations instead of seeking them (seeking threw), and `zero-duration-animation` (suspect, 228
  rules) names a 0s animation: an `animation` shorthand after `animation-timeline` resets both. A
  point of an SVG group's box counts only where one of its shapes is. `size-jump` fails a box that
  steps in one frame while it eases (a label wrapping). A turn is reported with its way and rate, and
  `--expect-direction clockwise|counterclockwise` checks it; a turn about another point is
  `turn-off-centre` (warn), or a `still-mismatch` naming `transform-box: fill-box` on SVG.
  `inspect interact` leaves scroll-timeline animations on in its motion-off snapshots, and `check
  scroll` keeps a fixed element at `scaleX(0)`. Its deferred items: `check flash` says it did not
  judge animations on a scroll timeline, `check integrity --viewport WxH` is one viewport, an unknown
  gate option's warning names the nearest one, the ledger's creation is announced outside a git
  repository too, and with `--jev` a frame the page shows fully but the model calls not shown is
  unknown (`locate-unsure`), not `target-hidden`.
- **A panel opened from display: none, a fill holding transform over :hover, an unregistered
  custom property** (round 13, `docs/reports/2026-11-02-motion-repair-v13.md`). What plays at load
  ends before the first `--click` / `--hover` / `--leave` (a card hovered in its entrance delay read
  as a 12px jump on the broken page and its repair alike); a leading `--wait` or a first `--scroll`
  keeps the old timing. A gradient's stop positions and angles are the `gradient` channel (a conic
  ring filling read `target-static`). `snapped` from not rendered names `@starting-style`; a target
  leaving by a `display` transition is seen where it is on screen (Chromium leaves it out of
  hit-testing, and a correct close read "never seen"); `target-static` names a finished animation
  whose forwards fill still holds what `:hover` sets; a target's timing is from an animation still
  running (a finished, filled entrance gave a hover 400ms); `--expect-*` that no fitted path checked
  are `not judged`, not `held`; "no animation" names a transition on a custom property no
  `@property` registers. dynamic-markup fills entrances `backwards`, not `both`. Its deferred
  items: with more than one action the output says only the last one's motion was sampled;
  `channel-step` (fail in one frame, warn across a wider gap) replaces a curve fitted to a colour,
  gradient or shadow that changes all at once; a conic gradient's first arc is measured, so
  `--expect-direction clockwise` checks a ring that sweeps; `box-shadow` is a channel (`target-static`
  ignores it); a frame past a target's own end, where a non-forwards fill took the animation off,
  is at its own time 1, not the segment's clock; `--at` alone shoots a still page;
  `check animation`'s `unregistered-property-transition` (suspect, 229 rules) and a timer-started
  animation's start as a window between sweep instants.
- **A fade-out hidden by visibility, a rotate before its translate, an offset on a static box**
  (round 14, `docs/reports/2026-11-02-motion-repair-v14.md`). The targets are measured before the last
  action, and one shown then and hidden from the next frame is `hidden-at-once` (naming `visibility`
  left out of the transition), not "never seen"; `--expect-direction` fails a path more than 10° off
  its axis (naming the transform order when it turns too) and a target that does not move; the target
  line gives the path's part across its way (`rightwards (and 68px upwards)`); an own animation moving
  `left` / `top` on a `position: static` box is `inert-offset` (warn) and the cause in a direction
  fail, and `check animation`'s `inert-offset-animation` (suspect, 230 rules); `turn-off-centre` leaves
  out a centre the target's own translate explains; when no target is seen every `--expect-*` is not
  judged. The oracle replays an entrance before sampling: a `backwards` fill leaves a finished
  animation off its element and out of `getAnimations()`. Its deferred items: a target shown before
  `--leave` and gone at rest is taken as leaving; `--every-action` samples each action's motion in its
  own run (`action-N/`, worst exit code); `diff html` drops a global shift that leaves no fewer pixels
  differing; channels that follow one curve exactly are said once; `target-unchanged` (warn) when
  every target is still and a non-ancestor animates.
- **Held out, and what it found** (`fixtures/motion-heldout/`, `docs/reports/2026-11-02-motion-heldout-v1.md`):
  25 pages by an agent that never saw the code — the ten defect classes in other forms (WAAPI, the
  individual `translate`/`rotate`/`scale` properties, `offset-path`, `CSS.registerProperty`) and a
  correct page built to look like each. The first run caught 7 of 10 broken pages, failed 2 correct
  ones and `check animation` flagged 2 more. Not to re-learn: only `transform` was measured (now the
  individual properties are composed first); a threshold from one round's example (10° off the axis,
  now 5° and 8px); a seam on `steps()`; a mismatch claimed between curves within 1.5x
  (`easing-unchecked` warn); a jump needs 3x the segment's median speed too; a fill is named only for a
  property the element also transitions (`held-by-fill` when an action changes nothing); `clip` is a
  channel; registration is probed by computing `initial`. `motion-heldout.test.ts` holds all 25. The
  set is tuned against now: the next such check needs new pages.
- **A blur held at rest, a @keyframes name defined twice, a stagger with negative delays** (round 15,
  `docs/reports/2026-11-02-motion-repair-v15.md`). At 1x Chromium draws a blur under 1px as no blur, so the
  broken card's rest frame was byte-identical to its repair: only the computed style shows it. `filter` is a
  channel; a finished animation whose fill holds a filter that changes the picture is `held-filter` (warn, an
  identity filter is not); `duplicate-keyframes` names what each rule of one name animates (also the cause in
  a direction fail); a target begun before 0ms and half through at the first frame is said so, not "does not
  move"; `check animation`'s `duplicate-keyframes` (suspect), `negative-delay-entrance` and `held-filter`
  (warn), 233 rules, none firing on the repo's 72 other animated pages; an expectation checked on some
  targets is held and names the others; numbers in computed styles take exponents (`1.2e-05px` read as 5px);
  `diff png` counts pixels that differ under the threshold (`below:`, `belowThreshold`). Its deferred items:
  a region at most 8/255 off with no shift is a faint in-place `color-change` (a filter step read
  `layout-shift`); a page whose animations move nothing reads `reduced-motion: nothing to reduce`, not
  `honored`; `inspect motion` warns `duplicate-keyframes` with no `--expect-*` when the rules of one name
  animate different properties; a start-mismatch names the flags its time comes from; `--device-scale <n>`
  (not with `--jev`) shoots at that scale.
- **A lifted card under its neighbour, a flip without perspective, entrances a boot class holds** (round 16,
  `docs/reports/2026-11-03-motion-repair-v16.md`). The 5x5 hit-test never reaches an edge, so 48 points 2px
  inside it are probed too: `covered-edge` names the cover and the paint order (fail when the target is scaled
  up, never for a neighbour raised over it on purpose); `flat-3d` (warn) names a 3D turn with no perspective
  (`perspective` on the turning element gives depth to its children only); a transparent target names the
  `animation-play-state: paused` rule holding it, and `check animation`'s `held-paused-animation` (suspect, 234
  rules) does too, with reduced motion `not judged` beside it. Fixed before the agents ran: a `preserve-3d`
  container is mirrored only by a face turned away with its backface visible, and an animation the page paused
  and its CSS released at clock 0 is held from where it was paused (it had run out on the real clock). Its deferred items: a measured target still in its own animation when the rest frame comes was released
  late (a boot hold lifted 300ms after the fonts): frames are added to its end and the rest moves past it
  (`sampled again:`), where the frame had read a false `jump`; `motion-report.json` path entries carry the drawn
  `width` / `height`; `check animation` with `reduced-motion-ignored` as its only suspect says so on the
  status line (still a suspect, still exit 1).
- **A keyframe that steps, a bar that is a span, a media query nobody matches** (round 17,
  `docs/reports/2026-11-03-motion-repair-v17.md`). A `steps()` written inside a keyframe that overrides the
  element's smooth easing is the named cause of `jump` / `easing-mismatch` (else `keyframe-easing` warn; only
  stepped overrides, since per-keyframe curves are how a bounce is written); a box with no area is not seen,
  and an inline box animating `width` / `height` is named; a box growing from one edge says its centre is half
  the growth; an `@media` whose feature or value the browser does not know (Chromium keeps the text and
  evaluates it false: a known one matches exactly one of `(f)` and `not (f)`) is the cause in `inspect
  motion`'s "no animation" error. `check animation`: `stepped-keyframe` (warn), `inert-size-animation` and
  `unknown-media-feature` (suspect), 237 rules, none firing on the repo's 69 other correct animated pages;
  its motion region includes the first keyframe. `check motion` and `stress media` take motion given only
  under `prefers-reduced-motion: no-preference` as honouring the preference.
- **A fill that overrides an entrance, a token with no unit, a label that drifts** (round 18,
  `docs/reports/2026-11-03-motion-repair-v18.md`). Two animations on one element on one property: the later in
  `animation-name` wins wherever its fill reaches (a pulse's `both` fill held `scale(1)` through its delay and
  replaced a rise) — the cause in `direction-mismatch` / `target-static`, else `overridden-animation` (warn);
  `--expect-duration` holds by any of the target's runs, which the target line lists; a scale gives its range;
  a transition / animation duration `var()` that resolves to a bare number is the named cause of `snapped`
  (inside `calc()` it is a multiplier, not named); a curve with no name is said as the element's own timing
  function; `--every-action` takes one `--expect-direction` / `-duration` / `-iterations` value per action;
  a target that an ancestor turns says its angle on screen, and `--expect-upright` fails `upright-mismatch`
  when that changes by over 1°. `check animation`: `overridden-animation` and `unitless-duration-var`
  (suspect), `counter-rotation-drift` (warn), 240 rules, none of the rounds 16-18 rules firing on the repo's 72
  other correct animated pages; a counter-rotation's own turn is not blamed on a wrong sign.

**Writing motion from a brief, with vlmkit and without** (`fixtures/motion-authoring/`, v1 and v2; reports
`docs/reports/2026-11-05-motion-authoring-ab-v{1,2}.md`). The repair rounds gave agents a broken page. This A/B
gives fresh agents only a brief, half of them with vlmkit and half with only Playwright, and scores them with
a hidden oracle that uses plain Playwright. Measured, not to re-learn:

- **24 of 24 pages correct on both sides,** in v1 and in v2, where every brief was built on a trap the repair
  rounds had found (a lifted card under its neighbour, a clipped badge, an SVG pivot, a menu restarting, a
  label wrapping, reduced motion hiding everything). With the default model, pausing and seeking
  `document.getAnimations()` measures CSS animation exactly, and the agents knew the traps.
- **So vlmkit does not raise the success rate here; it costs more time.** It took 1.1-2.9x as long on 11 of
  the 12 briefs, and the control agent was slower only on v2's reveal. What it gives is named, repeatable checks
  the agent did not write (`held: …`). A difference in success rate needs a weaker model, or briefs where the
  browser's API cannot show the mistake.
- **A smaller model does not change it** (`docs/reports/2026-11-06-motion-authoring-ab-small.md`, the same 12 briefs):
  every page's motion was right in both groups. The misses were static: both wrote `li.feature` for the brief's
  `div.feature`, and the vlmkit agent left a button at 41 for 40 (a card's 1px border), reading "stays put" as "at 40".
  So the edge that stays is now said with its place. Control was 1.5-5x faster. The oracle's fault found there:
  a CSS animation paused through the API outlives its `animation-name`, so `oracle.mjs` drops it after a class swap
  (`dropStale`), as v2's did.
- **What the agents' friction fixed:**
  - a swing is judged by the way it turns first, with its turning points, and a turn's pivot is held to
    `--expect-origin`;
  - `size-jump` ignores its own scale and turn;
  - no `loop-seam` where the view either side of the seam is the same;
  - a cover at 60% opacity or less dims, not hides;
  - the held clock honours a CSS `animation-play-state` pause;
  - new flags: `--expect-span-of`, `--expect-lines`, `--reduced-motion`, `--expect-start +N` / `any`;
  - `interrupt-jump` fires on a leap the other way from the motion that follows;
  - `text-wrap` when a target's text runs to more lines than it should.
- **Fixed after the small-model round:**
  - an `--expect-*` given once is the moving targets', not a `--still` / `--exit` one's, and failing
    one of several it says it was given once;
  - every per-target flag takes `any`;
  - `--expect-origin X,Y` is a turn's pivot in the element's own units (an SVG element's viewBox
    units, as transform-origin takes them), and `turn-off-centre` and a keyword's `origin-mismatch`
    print that point as the flag to give;
  - `--expect-origin` on a width or height change is judged by the edge that stays;
  - `covered-edge` probes only inside the target's rounded corners;
  - a target that fades out over the motion's last frames and is gone at rest is a warn, taken as
    leaving (a pop back to hidden is still a fail);
  - `--reduced-motion` on a page where nothing animates judges each target from the first frame:
    `reduced-motion-hides` and `reduced-motion-misplaced`, against where the page rests with motion;
  - wording: a turned box's bounds are no longer "grows from its edge", a settle-back says
    "shrinks towards", the scale range is in frame order, and a turn in place "stays in place";
  - a gate's unknown `--out` points at `--frames`, and a short flag no longer gets a two-letter
    "did you mean".
- **Still open:** a scale's peak is the sampled frames' (said as "peaking at … in the frames measured").

**Motion no element describes, and motion held to an approved run** (issues #213, #214; tests
`motion-track.test.ts`, `motion-baseline-cli.test.ts`). The A/B reports' fairer test was motion the
browser's API cannot show; these are its first two tools. Measured building them, not to re-learn:

- **`--track x,y,w,h`** (`@mizchi/vlmkit-judge/pixel-track.ts`, pure): the region the target fills in
  the last frame shot is the template, with a margin of its ground so a flat shape has edges; each
  frame is searched shrunk (template ~8px on its short side), then at full resolution around the
  best place, then a parabola gives the part of a pixel (a square 0.25px off is found within 0.1).
  The match against the template's own contrast is the share seen. Position only — not size,
  turn or opacity — and the output says so. Not `flash-motion.ts`'s block matcher: that follows a
  block between consecutive frames, this finds one picture in frames far apart.
- **A script's picture is the last animation frame's.** Shot between frames it is up to 16ms old,
  and a linear slide read a 17px jump into rest; with `--track` each instant is put on the nearest
  frame and the clock run to it. A span given by `--end` is shot at every frame (up to 120): with 11,
  a 200px jump where the slide is slow sat at the jump rule's threshold. A canvas page lists no
  animation, so it needs `--end` (the error says so). `fixtures/motion-track/slide.html` (intact,
  linear, jump, left) and its CSS twin read the same: 600px rightwards, ease-out exactly.
- **`--baseline <file>`** (`@mizchi/vlmkit-judge/motion-baseline.ts`, `vlmkit-motion-baseline/1`):
  written only by a passing run, from each target's line; held to with a frame for a time, 2px for a
  place, 2° for a turn, 5% for a travel, and an easing only when both runs fit theirs 1.5x ahead
  (`easing-unchecked`'s margin). Targets are matched by name. On the authoring fixtures each
  reference passes its own baseline, and tabs-ease, bell-centre, grid-linear, gauge-origin and
  label-wrap fail it naming the change; lift-noz holds it (its defect is paint order, which
  `covered-edge` catches: a baseline keeps motion numbers, not pixels).
- **`{ "motion": ... }` in `vlmkit.gates.json`** (issue #215, `@mizchi/vlmkit-core/motion-spec.ts`):
  per-target expectations compiled to the `inspect motion` command line at parse time, so the plan,
  suppressions and `gates list` see one command string; selector targets go before track ones (the
  order the command line measures them), per-target values are filled with `any`. `gates run`
  reads each `inspect motion` job with the motion CLI's own parser before anything runs.
  `fixtures/motion-authoring/vlmkit.gates.json` declares all 12 briefs: every reference passes and
  every mutant fails as compiled (`motion-spec-config.test.ts`). Declaring them found four things the
  flags had hidden, now fixed: `--expect-easing any` was refused even as one target's entry of a
  per-target list; `held:` repeated a per-target easing's "not checked on …" once per flag; a
  shimmer's expected `linear` failed on its parent's fade (its own opacity never changes: that
  fade is not its easing); and a click caught by an invisible element on top (`modal-blocker`'s
  backdrop at opacity 0) was a usage error, exit 2 — it is `action-blocked` (fail), naming the
  cover. `gates run` counted every failing `inspect motion` job "DID NOT RUN": its banner is
  `inspect motion: …`, not `vlmkit …`.

**`vlmkit check auto <page>`** (issue #216, `src/cli/commands/auto-cli.ts`): one probe reads the page
(text, controls, width queries, `prefers-color-scheme: dark`, animation / transition rules, scrollers,
sticky, snap, canvas, video), `chooseGates` (pure) picks the gates with a reason each, and they run in
parallel through the batch runner; `scan style` captures the page beside them and `check design` /
`composition` / `color` judge its snapshot with `--from` (no page: `runJob` passes none). Not chosen,
each named when the page suggests it: `check copy`, `verify flow`, `check layout`, `inspect motion` —
they need an input the page cannot give. Measured building it, not to re-learn:

- **A stylesheet linked from a `file:` page is cross-origin in Chromium**, so the CSSOM saw none of the
  demo sites' width queries and `check breakpoints` was never chosen. A sheet the page cannot read is
  read again outside it (from disk, or through the context's request) and scanned as text
  (`scanCssText`; a count, not a parse).
- **`check animation` only where something plays from load** (an animation rule or one running): on a
  page whose motion is hover transitions it evaluates 0 animations. magazine's log ran it seven times
  and each read 0; check auto leaves it out there and chooses `check motion`.
- `auto-cli.test.ts` holds each of the six demo sites to its judgment log: every gate the log ran that
  check auto can choose is chosen (magazine's `check animation` the one known exception, for the
  reason above). On checkout: 12 gates, 12.6s wall against 28.4s one by one.

## Generated figures (raster images)

Figures that state structure — dependencies, flows, states, sequences, measurements — are drawn with
code (mermaid; D2 in mizchi/explainer), because only a code-drawn figure can be checked against the code.
Claude has no image generation of its own. What code draws badly (an illustration, a concept picture,
a page that has to look like a page) is generated: Codex uses its own imagegen; anyone with
`OPENROUTER_API_KEY` uses `createImageGenClient()` from `@mizchi/vlmkit-ai/image-gen-client.ts`, whose
default is **`openai/gpt-image-2.5-flare`** (`VLMKIT_IMAGE_MODEL` overrides it).

```bash
B="node --experimental-strip-types src/experiments/benchmark/image-gen/image-gen-bench.ts"
$B --list                                   # OpenRouter's Images API catalogue
$B                                          # re-run every model of the saved evaluation (~$2, OPENROUTER_API_KEY)
$B openai/gpt-image-2.5-flare meta/muse-image --out test-results/image-gen/new
$B --report test-results/image-gen/new/evaluation.json --md table.md   # after scoring: validate + rank
```

The bench asks every model for three briefs with checkable claims (`briefs.ts`: a zoom whose enlarged
view must match its mark, a VRT diff whose panels must agree, exact Japanese labels with arrows the right
way). **It has no automatic score** — a run writes `evaluation.json` with every verdict null and one
contact sheet per brief, and a scorer (a person, or an agent's own vision) fills in pass / partial / fail
with a note. The saved round is `docs/reports/data/2026-09-30-image-gen/evaluation.json`
(`docs/reports/2026-09-30-image-gen-model-bench.md`); `score.test.ts` fails when a brief is edited (the
old verdicts answered a different question: re-run and save a new evaluation) and when the default model
does not have full marks in it. To change the default: re-run, score, save the new evaluation beside the
old one, point `SAVED_EVALUATION` at it, then change `IMAGE_GEN_DEFAULT_MODEL`.

Measured 2026-09-30, not to re-learn: nearly every model writes the exact text (13 of 14); what fails is
the relationship the figure claims — 5 of 14 drew a `current` panel identical to `baseline` and marked a
move in `diff` anyway. Usage rank is not quality: `seedream-4.5`, third by OpenRouter usage, scored 0/3.
`meta/muse-image` scored 3/3 at $0.010 but needs the account's 18+ confirmation
(`openrouter.ai/settings/preferences`), so it is not the default. `recraft/recraft-v4.1-vector` returns SVG.

### This repository's own art (`scripts/readme-art.mjs`)

The README hero, the landing page's section-05 illustration (`examples/vlmkit-intro-page/principle-{light,dark}.webp`,
one per theme, in that page's palette; the dark one is drawn against the light one as `reference`, so the theme
switch only recolours it) and the icon set (README tables, every `examples/*/README.md` heading, the demo
gallery's group headings, published at `/icons/` on Pages) are generated with that default model from
`scripts/readme-art.manifest.mjs` — one prompt per file, and `docs/assets/art.lock.json` records the
hash of the prompt each file was made from.

```bash
OPENROUTER_API_KEY=… node --experimental-strip-types scripts/readme-art.mjs            # missing or stale only
OPENROUTER_API_KEY=… node --experimental-strip-types scripts/readme-art.mjs wrench     # redo one; then LOOK at it
```

`tests/readme-art.test.mjs` fails when a prompt changes without regenerating, when an icon is unused,
and when a README names an icon the manifest does not have. Measured building it, not to re-learn:
line icons on transparent vanished on GitHub's dark theme and were unreadable at 20px, so every icon is
a filled `#2563eb` tile with a white glyph; the anchor icon is sent as `inputReferences` to every
other one (OpenRouter's `input_references` takes `{ type: "image_url", image_url: { url } }` — a bare
string or `{ url }` is a 400), which is what keeps 21 icons one set; about 1 in 5 tiles comes back with
a dark smudge of shadow on its edge, so look at every icon on light AND dark before committing and
regenerate the ones that have it.

## Component-focused VRT (fixing one component with a small image)

```bash
# Runnable example: a plain-JS gallery, no dev server or bundler needed.
cd examples/story-gallery
G="file://$PWD/index.html"
vlmkit check story components/Button/Primary Card/Default --gallery "$G"   # writes baselines
vlmkit check story components/Button/Primary Card/Default --gallery "$G"   # compares
vlmkit check story components/Button/Primary --gallery "$G" --update-baseline
```

Use this instead of `diff html` when repairing ONE component: the shot is the
component's own box (~47x fewer pixels than the viewport on the example), and a
change to one component does not make its neighbours report.

`check story` drives the Playwright **gallery contract** — `window.mount({ story,
props })` / `window.unmount()` rendering into `#root` — via `page.evaluate`, which
is how Playwright's own `mount` fixture works. Consequences:

- **No Playwright version floor.** The `mount` fixture is 1.62+; the peer floor is
  1.61 (the repo itself develops on 1.63) and this does not use the fixture. Do not
  add a peer-dep bump for it.
- The gallery is framework-specific and the project's to own; `examples/story-gallery/README.md`
  carries a React + Vite one to copy. Storybook needs a shim (no `window.mount`).
- Baselines are keyed on the story id **as written**, so `Button/Primary` and
  `components/Button/Primary` get separate baselines. List the canonical spelling
  in `vlmkit.gates.json`.

## Motion: the page clock held (`check animation --virtual-time`, `check integrity --timeline`)

```bash
vlmkit check animation page.html --virtual-time        # rAF / GSAP / canvas / timer motion measured, not "uncontrolled"
vlmkit check integrity page.html --timeline            # layout judged at instants of the page's motion
vlmkit check integrity page.html --timeline-at 0,250,500
```

Three ideas from HyperFrames (heygen-com/hyperframes), adapted. `virtual-clock.ts` in
`@mizchi/vlmkit-animation-eval` holds `requestAnimationFrame`, `performance.now`, `Date`,
`setTimeout` and `setInterval` at virtual 0 from document start and only the evaluator advances it,
one 60fps frame at a time with timers in order; `HOLD_TIMELINE_SCRIPT` pauses every animation as it
begins and seeks them all to one page time. `--timeline` runs integrity's layout judges at each
instant and tiers by persistence (`tierByPersistence`, `@mizchi/vlmkit-judge/persistence.ts`).
`seek-ineffective` (suspect) says when an animation's frames do not measure it. Since `check flash`
the hold also covers iframes (each on its own offset), open shadow roots, SMIL, `playbackRate` (from an
anchor, negative rates too), animations the page paused or cancelled (left to the page, never
revived), ones found finished at clock 0, nested zero-delay timers (clamped to 4ms past six levels, as
Chromium 141 does) and a page that navigates mid-sweep (`navigations()`); a held animation the seek
takes to its end is ended natively, so `finished` / `onfinish` chains run, and `animations()` /
`pending()` read every frame. `held-timeline.test.ts` plants each. Measured building them, not to re-learn:

- **A replay mismatch is not enough.** A capture can land before the compositor applies a seek: one
  replay flagged a pure-CSS `alternate infinite` badge in 2 runs of 30. Only three mutually
  different frames count (0 of 50 after; a rAF ticker over the element still fires every run).
- **A page that drives its own animations from a rAF loop needs the clock.** The (since deleted)
  `vlmkit-anim` runtime rewrote every animation's `currentTime` each frame, so on the wall clock
  every seek was overwritten and every animation read `seek-ineffective` — correctly. Use
  `--virtual-time` for such a page.
- **Mid-motion contrast is judged at full opacity only.** Without that, six of the eight
  dogfood-animation pages flipped to `defects` on their entrance fades; a fade at 40% is the
  animation. Text at full opacity whose background has not arrived is still held (`background-late.html`).
- **Held needs time as well as samples:** two consecutive instants AND ≥200ms. Instants from
  animation boundaries bunch up, and a solitaire card crossing its neighbour for 10ms of the deal
  read as held.
- **"Absent once it stops" is a separate rest instant**, past every finite animation's end and 2s —
  never the last instant asked for (`--timeline-at 0,250,500` ends mid-motion). It also replaces the
  wall-clock settled sweep as "rest": that sweep caught a rAF card mid-motion and called it resting.
- **Load with the clock held must not wait on page timers.** `settlePage`'s animation wait races a
  page `setTimeout` that never fires; both paths call `settlePage(page, 0, 0)`.
- **Count frames, never sum them.** Frame n is at `(n * 1000) / 60`. Summing `1000 / 60` drifted
  above the boundary (frame 6 summed to 100.00000000000001), so `advanceTo(100)` ran 5 frames and
  500 / 2000 ms — on `--timeline`'s default grid — each ran one short.
- **The held list is swept, not only event-fed.** `animationstart` fires when a CSS animation's
  delay ends in real time, so the list `--timeline` reads after load held only the animations whose
  delay had already passed. Which ones depended on load speed: solitaire's glimpses varied run to
  run (7 to 10) and are 10 every run now, and the rest instant could land before a delayed card
  finished. Both readers now sweep `document.getAnimations()`, which includes animations still in
  their delay.
- **Rest is past the animations the instants sampled, not every listed one.** An exit that begins
  after the last instant (a toast dismissed at 10s) put rest past it, and the label the toast
  covered, still, for 10s read as "absent once it stops" (`fixtures/integrity-timeline/late-exit.html`).
- The contrast collector resolves background from **ancestors only**: white text over a dark
  *sibling* reads as invisible at rest, with or without the timeline.

Fixtures: `fixtures/integrity-timeline/` (held, transient, clean, at-rest, script, fade-in,
background-late, late-exit). On the 21 animated pages of the repo `--timeline` changes no verdict and adds no
held finding (8 transient glimpses, 7 of them the solitaire deal). Round:
`docs/reports/2026-10-01-hyperframes-motion-v1.md`.

## Frames: the page at chosen instants (`vlmkit-frames/1`)

```bash
vlmkit check animation page.html --at 0..600/100 --frames out/f      # the viewport per instant, clock held
vlmkit check integrity page.html --timeline-at 0,250,500 --frames out/tl   # each judged instant + rest, per width
vlmkit inspect interact page.html --sequence s.json   # { "action": "frames", "name": "close", "at": "0..400/50" } after an action
vlmkit snapshot strip --manifest out/f/frames.json [--animated] [--max-frames 6]
```

One format for every numbered capture: `NNNN-t<ms>.png` (position zero-padded, so a glob is in
order) plus `frames.json` — `{format, source: {tool, url, viewport, deviceScaleFactor, browser,
clock: held|wall}, frames: [{n, file, atMs, stable, label?, shotMs?}]}`. The pure half is
`@mizchi/vlmkit-judge/frames.ts` (names, `parseInstants`, `thinEvenly`, `playbackDelays`,
`parseFramesManifest`); the capture half is `@mizchi/vlmkit-animation-eval/frames-capture.ts`
(`openHeldTimeline`, `captureStable`, `frameWriter`), which `check integrity --timeline` now
runs on too — one copy of the hold / advance / seek loop. Measured building it, not to re-learn:

- **One time grammar, `parseInstants`.** `numberList`'s `parseInt` read `--timeline-at 1.5s` as
  1ms. Bare numbers are ms; `s`, `ms`, `f` (60fps frames), `mm:ss.sss` and `a..b/step`. A range
  is `start + i * step` (in frames when written in frames), never a running sum — the same drift
  the held clock had.
- **A gate's value flags must be listed for `firstPositional`.** `check integrity --timeline-at
  0,150 page.html` read `0,150` as the page. List every new value flag.
- **Ranges and decimals are snapped.** `0 + 5 * frameTimeMs(5)` (the 5th value of `0..1s/5f`) is
  416.66666666666663, one ulp below frame 25, and `16.15 * 1000` is 16149.999999999998; both made
  the held clock stop a frame early. (`5 * (1000 / 60)` lands one ulp *above* frame 5, which runs
  the frame but made `0..10f/1f,5f` two instants.) A value within 1e-6ms of a whole ms or a frame
  boundary is put on it, and a range stepped in frames from a start on a frame (bare `0`
  included) is computed in frames.
- **A capture is two shots that agree** (at most three). A seek can be photographed before the
  compositor applies it; three that never agree are `stable: false` (video, animated image,
  worker), written anyway and counted, never passed off as the instant.
- **`check animation --frames` no longer writes the evaluation's internal captures** (`rest`,
  `anim-0-25`, `t-150ms`: each on its own clock, in an order no glob sorted). It captures the
  uncropped viewport per instant on a fresh held page; `--at` also names the strip's columns, which the
  2026-08-10 dogfood agent had looked for.
- **`inspect interact` records a `frames` step on a page of its own.** The main run — snapshots,
  transitions, step failures, the report — is the motion-off run a sequence without frames steps
  gets, byte for byte; a frames step is skipped there. Then each frames step gets its own page:
  the steps before it replay with motion off, motion goes on (removing `animation: none` restarts
  every CSS animation), what that restarted is landed, and the recorded action runs with every
  animation it starts held. Not to re-learn: three versions landed motion on the main run, and
  four review rounds kept finding pages each policy broke — holding everything froze a menu an
  earlier click opened; finishing everything before each action ran a toast's 4s auto-dismiss
  early; finishing nothing timed out a click on a 7s attention-seeker and on a self-restarting
  pulse. No landing policy matches motion-off for every page, so the main run gets none. The
  cost: the steps before each frames step run twice (a URL source with server state sees their
  requests twice). The 37 tests in the five `describe`s that follow `runInteract frames steps` in
  `interact.test.ts` cover what the rounds found. Inside the window, measured on Chromium 141:
  - Land by `finish()` (paused at its end, `finished` never resolves), only what is moving or due
    within 1s; an infinite animation, or a loop finished 5 times in one landing, is paused at 0;
    one the page paused, cancelled or set to rate 0 is the page's.
  - `document.getAnimations()` leaves out shadow roots, and `animationstart` / `transitionrun`
    are not composed: walk open shadow roots.
  - A scroll-driven animation's `endTime` is a percentage (`CSSUnitValue`); hold only
    `DocumentTimeline` animations.
  - Once paused through the API, a CSS animation outlives its `animation-name`: cancel one whose
    name its element no longer lists — compared escaped too (`slide:in` serialises as `slide\:in`).
  - Setting `currentTime` on a cancelled (`idle`) animation revives it.
  - Position by `playbackRate` and direction; take over one the page resumes or reverses after it
    was held; hold `el.animate()` a microtask later (a scrubber paused at once is the page's);
    take its start as `now - currentTime` (`animationstart` fires after the delay); and leave
    what was already running when armed (a toast's exit in its delay) at its real time.
  - A stage chained on a held animation's end is timed from THAT end: ends one at a time,
    earliest first, each used once (a pulse restarted on its own end matched its first stage);
    the origin goes to what begins while the end event — or a Web Animation's `finish`, listened
    to from creation, before the page's `onfinish` — is dispatched, and is swept in the task
    after, since a class added there (or in a `finished` promise, or behind `stopPropagation`)
    becomes an animation only when style is computed. More than 16 ends before one offset are
    finished together.
  - Time is `timeOrigin + now`; every evaluate survives up to 5 navigations, and the document is
    checked again after each frame is shot. A page that closes itself is not a navigation: the
    step stops, what was shot keeps its `frames.json`, and the run's report is still written.
  - Every wait on rendering is bounded (250ms): a page that stubs `requestAnimationFrame` hung the
    run forever.
  Offset 0 is two rendering updates after the action returns; a timer's work is on the real clock
  (`shotMs`, read just before the shot that is kept); a held animation the page cancels or
  retargets mid-window is counted and named. Left as limits: CSS inside an iframe is not held
  (its frames read unstable), and an infinite CSS animation paused at 0 ignores the page's
  `animation-play-state` from then on.
- **Seeking a paused CSS transition past its end fires `transitionend`** (Chromium 141). Measured on a drawer
  that hides itself on it: the handler runs between frames. Each frame's drawer edge is right to
  within 0.01 of the antialiased pixel's coverage (0.55 at 50ms of a 220ms slide, where 154.55px is due).
- **`setContent` runs no init script**, so the held clock needs a navigated page (`--frames` on
  inline HTML is refused). `interact` injects its script after load for that reason, and also
  registers it as an init script so the document after a link or a reload has it.

### What a sequence shows happening (`snapshot storyboard`)

```bash
vlmkit check animation page.html --at 0..1s/1f --frames out/f   # exits 1 on a suspect, frames written all the same
vlmkit snapshot storyboard out/f/frames.json
# → out/f/storyboard/: story.json, SUMMARY.md, sheet.png (box outlined), narrate/BRIEF.md (+ keyframes, crops)
```

States and events from the pixels alone, relative to an anchor (the frame of the state the page is in):
**glitch** one frame off and back; **transient** back within 5000ms whatever it held (a toast is
one); **change** not back, ending at the first 100ms of byte-identical frames — the next state, whose frame
is the anchor from then on (an earlier state's own frame when the hold is within its floor);
**drift** a change no step of which, inside its box, crosses the floor (a channel moving by more than 8);
a **loop** three or more returns from one state over one box, of one length, one period apart (a
spinner read as a transient a second, every second — `story.json` `loops`, the events kept). Pure half
`@mizchi/vlmkit-judge/storyboard.ts` (`buildStoryboard`, `storyboardSummary`, `storyboardBrief`);
CLI `src/cli/commands/storyboard-cli.ts` (an artifact command on the SPECS path, exits 0, no verdict:
the brief is for the agent's own vision and nothing reads its answer back). Measured building it,
not to re-learn:

- **Anchor-relative, never merge-then-split.** k blinks are k events and their gaps none; a fade is
  compared with the anchor, so it accumulates until it shows, and `movedAfter` names the last frame
  of the visit in which the event's own box was still byte-identical to the state. A random-plant property test (glitches, sliding transients, changes,
  5000 seeds once, 200 kept) holds every event to the frames and box it was planted on.
- **Durations need the same epsilon as instants.** Frame 10 minus frame 4 is 99.99999999999999, so a
  seven-frame 100ms hold never settled and the change ran on into the next event.
- **A fixture's motion must not return by symmetry.** A two-tone square turned 12° a frame equals
  itself after 180°, so the "spinner" read as transients; the planted one is asymmetric, 7° a frame.
- **What nothing holds swallows the sequence.** A video or an unheld spinner makes every frame differ
  and one change never settles; `--ignore x,y,w,h` (the frames' pixels) takes its box out, and the
  never-settling event's box is the one to pass.
- **The sheet holds cells, not frames.** The layout is solved on sizes alone and each cell is decoded
  and shrunk before the next, and segmentation decodes through a byte-bounded cache: every frame of a
  1000-frame 2x capture at once would be 15GB.
- **The anchor is the state's frame, on a return too.** Anchored on the hold it landed in, a hold
  within the floor of S0 was S0 once and a new state the next time, and a later fade measured from
  the hold called "identical to S0" a frame that was not. (Within the floor is not transitive, so
  equal bytes can still carry two ids; that is not claimed away.)
- **`movedAfter` is the event's own pixels.** The last frame of the visit in which they were exactly
  the state's, found inside the event's box. Tracked across the frame, a fade elsewhere, or a
  residue a toast left within the floor, gave an unrelated glitch a "moving since" seconds early.
  The search decodes nothing when a frame's changed pixels miss the box, and a repeated box resumes
  its last search: without both, a blink repeating over a pixel held a level off the anchor cost
  49927 decodes for 3000 frames.
- **Drift is judged inside the event's box.** Measured across the frame, a sub-floor wiggle beside a
  fade made the fade a change (step 14 between two frames each within the floor of the anchor).
- **Step before anchor on the 5s look-ahead.** The window is 300 frames at 60fps and the cache a few
  dozen; computing the anchor-independent step first lets a re-scan after a change answer identical
  frames without decoding (5247 decodes → 1174 for a 1000-frame, 16-change sequence through a
  36-frame cache; a test holds 450 for 400 frames, 1534 without it).
- **The outline is never over the box.** A 1px top bar at the frame's edge was hidden under its own
  clamped outline; it now sits outside the box, in 2px of the cell's gap. `boxOnSheet` inverts
  `scalePngData`'s float sampling (`105 * (1440 / 175)` is 863.99…), not the exact ratio.

Known answers: `fixtures/storyboard/planted.html?kind=…` (static, glitch, blinks, toast, slide, fade,
spinner), each required back on its frames in `storyboard-cli.test.ts`.

(`check flash` and external recordings through the user's own decoder, `scan video`, the first two of
the research's list, are below; the third, a noise floor for lossy storyboards, is the next section.)

### Lossy recordings: the noise band (`snapshot storyboard --lossy`)

```bash
vlmkit scan video rec.mp4 && vlmkit snapshot storyboard rec.mp4.frames/frames.json --lossy
vlmkit snapshot storyboard frames.json --noise 16,40     # a band of your own on any frames: still,floor[,radius]
```

A codec does not give back the picture it was given, so `--lossy` compares a lossy recording's
frames through a band (`LOSSY_NOISE`, `NoiseFloor` in `storyboard.ts`). On vlmkit's own captures
and lossless recordings it changes nothing (stdout says so); `--noise` applies a band to any frames
and keeps `--lossy`'s hold and keyframe bands. The rules, all on each pixel's 3x3 mean:

- **In the state** while no mean is past the floor (32) of the state's picture: staying, a return
  and a visit to an earlier state are all judged within the floor.
- **A hold** (where a change settles) is 100ms of frames whose means stay within `still` (24) of the
  hold's first frame AND whose mean over the change's box stays within `holdMean` (3) of it, with
  no 16x16 block creeping more than 16 from it within 1s without a sharp step (`creeps`), and never
  a run that ends with the frames. A line's thin side (under 4px, the other 16px or more) is grown
  to whole 8x8 blocks for that mean.
- **Drift or change**: a step reaches back max(`SMEAR_MS` 50ms, `SMEAR_FRAMES` 3 frames); a step
  inside `still` is none. Under a band which of the two a change is follows the codec and the rate.
- **GOPs** come from frames.json `gop` (`scan video` counts them in decode order by `pkt_pos`, so
  an open GOP's leading B-frames are in the GOP they are decoded in, and a `--at` selection keeps
  them); without it a keyframe after a predicted frame begins one. A run of keyframes is one GOP,
  and only keyframes shown one after another are a run.
  A GOP's opening is its first frame through its keyframe (`opensGop`), and a GOP is known for the
  state only from its keyframe on. A GOP whose keyframe the frames leave out (a selection that
  skipped it) is opening throughout and never known; SUMMARY.md says so.
- **Keyframes** (`reencodes`): on a GOP's opening, the state is read again (`reread`) when the
  frame is its picture as a keyframe re-encodes it — no 8x8 block mean past 24, no 16x16 block
  mean past `KEYFRAME_REGION` (12) and no mean past 40; or no mean past 48 and no more than a
  quarter of the means past the floor past 40 (`tailFits`), spread like a re-encoding
  (`REENCODING_SPOTS`: three separate spots together across a quarter of the frame's width or
  height, or spots whose box spans a quarter of both) or in two or more spots apart whose 8x8
  means moved by `KEYFRAME_REGION` at most — never one spot (around an event, for a return's
  `reencodedOutside`, one spot too; on a leading frame whose keyframe passes and shows that spot,
  `shownBy`, the keyframe's re-quantization arriving early). Where the state's picture was predicted (`predicted`: what
  differs past the floor from its GOP's keyframe, a change made after it, out to whole 8x8 blocks)
  a keyframe codes it afresh: there, from the keyframe on (not on leading frames), means past 40
  to 56 (`recodedTop`), however many, in 8x8 blocks that moved by 12 at most. Every frame of an
  opening is tested against the state's picture from before it. A leading frame that passes, whose
  keyframe does not and
  moves a mean past 40 where the leading frame departs (`echoes`), is that change's pre-echo: held
  — neither read again nor an event — so the change begins on the keyframe. Inside a run of
  keyframes only spread, and only when the page then holds.
- **Returns and settles across a GOP** only in a GOP that began during the event (`valid` holds
  the GOPs the state's picture is known in): within the bands (8x8 ≤ 24, means ≤ 96), nearer the
  state than the event inside its first box and clear of it there (`leftEvent`, per 8x8 block),
  away from that box a keyframe's re-encoding (`reencodedOutside`), the rest of the frame one
  picture with its GOP's keyframe, or its first frame before the keyframe is shown (`agreesOutside`,
  outside everything past the floor where the event began on a keyframe the state is not known
  in), and for a return the page holding after it. The event's box and picture there are taken
  over the codec's smear (`SMEAR_FRAMES` / `SMEAR_MS` from its first frame, in its GOP, while its
  region is still apart), for a return (a settle uses the box it measured). Inside the box no mean
  may be past `recodedTop` (56) from both the state's picture and the event's (`newInside`): that
  is something new there. Dated back to the first frame of the GOP within `still` of the hold,
  read again at the hold.
- **Boxes** are the decoded pixels past the floor inside the means' box grown by 2·radius, each
  frame against the state's picture in its own GOP. In a GOP where that picture is not known and
  whose keyframe (or, for a leading frame, the frame itself) moved a mean past the floor of the
  anchor away from the event as drawn so far (`noisy`; for an event that begins on the keyframe,
  a cluster of means past the floor that looks like a re-encoding — none past 40; none past 48,
  spread or its 8x8 means moved by 12 at most; or none past 56 with them so, spread or inside the
  anchor's predicted picture — apart from the event's own, `eventClusters`), only near blocks past
  re-quantization: an 8x8 mean moved past 24 or 3x3 means past 48, at least `TAIL_RUN` (2) of
  them in the block and its eight neighbours (`pastTail`), plus the event's clusters that do not
  look like a re-encoding (a 1px rule beside a label), those on its first frame only. An event that
  begins on such a keyframe has departed only where it is drawn so: the rest of the frame is held
  to a re-encoding by `reencodedOutside`.

Known answers: `fixtures/storyboard/planted-ui.html` (the planted kinds on an application-like page,
plus caret, digit, cursor, scroll), five encodings held by `storyboard-lossy.test.ts`. Rounds:
`docs/reports/2026-10-16-storyboard-noise-floor-v1.md`. Measured building it, not to re-learn:

- **Exact comparison never settles a lossy recording**: on VideoCUA's H.264 desktop recordings 9 of
  562 consecutive pairs were identical, so one change ran the whole clip.
- **The band was chosen by the storyboard over known answers, not by pair statistics** (VP8 keeps
  refining a picture for frames after a change, which reads as noise between frames the capture had
  as identical). 18 lossless captures x 14 encodings, each scored event by event against the
  lossless storyboard, plus 30 harsher encodes from the first review, 12 intra-only / two-frame-GOP
  ones: right on all 208 cases outside the two limits (fades, crf 45), with every matched event's
  kind right (261 of 261), 27 of the 30 (the other 3 a crf 35 keyframe) and 6 of the 12 (the
  intra-only first frame); box IoU median 1.00 (intra-only x264 aside: the codec re-codes around a
  change, 0.22). The second review's 375 harsher cases: 288 right, and every miss a limit below (52
  fades, 16 at crf ≥ 35 or 300 kb/s, 7 intra-only first frames, 6 intra refresh, 6 springs).
- **Ringing is high-frequency, so 3x3 is the size.** Still text decodes up to 64 levels apart per
  pixel (x264 crf 18) and ~16 as 3x3 means; a 12px digit's change is ~148 raw, 64-73 as 3x3 means on
  a keyframe at crf ≤ 28 (x265 crf 28 brings it in over the next two frames) and 4-5 as 8x8 block
  means. A 5x5 mean lost the digit on three encodings.
- **Per pixel alone, a fade is a run of holds.** A fade slower than 24 levels per 100ms stayed within
  `still` of each hold's first frame: one fade became one-frame drifts through made-up states. The
  region mean (`holdMean`) is what moves; a codec's noise cancels over the box — over a block,
  not a sliver of one: over a 1px line's 3px-tall box the mean moved past 3 at every keyframe (x264
  crf 18) and the line never settled, so a line's thin side is grown to whole blocks. Only a
  line's: grown everywhere, a 16x12 ramp's box was 32x24 and held a frame early, and a digit x265
  brings in over four frames (its first box 2x1) settled a frame early as a drift.
- **The keyframe test is a band, so it is kept narrow.** What it admits is not seen: a change
  whose means pass the floor by at most 8 (by at most 16 where they are spread, or in two spots or
  more whose 8x8 means barely moved; by 24 inside a predicted picture), with no 8x8 block past 24
  and no 16x16 block past 12, is read as
  the page re-encoded where it lands on a GOP's opening, and anywhere in a run of keyframes when
  spread — a label recoloured 40% at a 30-frame GOP's keyframe was lost, the same change mid-GOP
  reported (on x264; VP9 at crf 33 codes it under the floor mid-GOP too), and two labels
  recoloured 45% at once count as spread. A wider band (no mean past
  48) swallowed real 33-48 level changes and fired on a fade's first frame; "noise spread over a
  quarter of the frame" alone counted the change's own pixels (24 counters, a 1px scroll, a 1px
  text shift and a 16-level tint read as the page re-encoded). Planted exactly on a forced
  keyframe through x264, x265, VP9 and AV1, a still page's keyframe moved means by 36 at most up to
  crf 28 (54 at crf 35), a digit by 64-73, a caret by ~80, counters 71-78, a scroll or a shift
  73-94, and a 16-level tint moved 16x16 blocks by 16-20 against a keyframe's 8. x264's last
  keyframe in a stream is coded coarser (41-46, with 1-3 of 15-17 means past 40, in 5-8 spots
  across the page, or only two: 5-8 means past the floor, one past 40, 8x8 means 5-11): hence a
  tail to 48 — but only spread or in spots apart, since a label recoloured 45% has one too (39
  means past the floor, 2 to 41, one 64x16 region, 8x8 means 23) and was lost at a GOP start on
  x264, AV1 and MJPEG. Never in one spot: a letter changed on a keyframe (means to 44-48, 13 past
  the floor, 2-3 past 40, 8x8 means 7-9) is one, and taken for a keyframe's tail it was lost on
  x264, VP9 and AV1 where the same change mid-GOP was reported. Except on a leading frame whose
  keyframe passes and shows the same spot: x264 `open-gop` at crf 32 brings a keyframe's
  re-quantization in on the frame before it (6 means past the floor, one to 42, 8x8 means 3.4; the
  keyframe, four spots), and refused as one spot, every such opening of a still page was a change
  (11 of the 432 open-GOP encodes, right before).
- **A keyframe re-codes what prediction coded.** "A still page's keyframe moves means by 36 at most
  up to crf 28" holds for a page a keyframe had coded before. A change made mid-GOP is coded only
  by prediction until the next keyframe codes it afresh: a glyph changed mid-GOP was re-coded to
  means of 45-49 there (x264 and x265 crf 28, 4-5 of 6 past 40, 8x8 means 7.5-9.9), and a cursor
  moved mid-GOP (8x8 means 10) — both read as changes of their own until the tail was widened
  there (`predicted`, `recodedTop`). Only there: the same tail on a page a keyframe had coded is
  the letter above. Only from the keyframe on: a counter that ticked on a leading frame inside the
  last tick's box (means to 49, as the glyph's re-coding) was read again as the page; on the 546
  open-GOP planted cases, leaving leading frames out loses nothing. And only past 40: a red badge
  re-coded within 40 moves its 8x8 means by more than 12, and tested as a re-coding it kept a
  toast over it from coming back.
- **A run of keyframes is one GOP.** MJPEG decodes a still picture byte-identically 61 frames of 61.
  x264 at one keyframe a frame re-quantizes once, between its first two frames (rate control) — 56
  in the means and 14 in a 16x16 block on the planted page, past the keyframe test, so an intra-only
  x264 stream of a still page begins with a flagged change. Read again freely inside a run, a fade a
  level a frame was lost at every frame; hence "only when the page then holds". And only spread: a
  run has no re-quantization to read again but rate control's (MJPEG decodes a still page byte for
  byte), so a localized step there is a change, and a label recoloured on MJPEG or an intra-only
  x264 stream, which holds, was read again as the page.
- **An open GOP's re-quantization arrives over its opening.** Its leading B-frames are decoded after
  the keyframe and counted in its GOP, so the GOP number changes on the first of them, which is
  part-way to the keyframe's picture (means 22-27 against 34 on x264 open-gop crf 28). Read again
  only where the number changed, those frames made the GOP known within the floor and the keyframe,
  past it, was an event at every keyframe (x264 `open-gop`, x265's default CRA): a still page read
  as a transient over 165 frames. Any frame of the opening may be read again now, against the
  state's picture from before it, and only frames from the keyframe on make a GOP known. Read frame
  by frame, a digit brought in over the leading frames was absorbed a few levels at a time.
- **A leading frame's pre-echo is held, never read again and never an event.** x265's leading
  B-frames are predicted from the keyframe after them and show part of a change that lands on it
  (a digit 37 off on frame 28, 71 on keyframe 30, the keyframe within the floor of the leading
  frame on another encode). Read again there, the rest of the digit was within the floor of the
  half-changed picture and read as a transient that came back. Read again only with its keyframe's
  approval (the fourth round), a pre-echo gone on the next leading frame was a glitch before the
  change, and a leading frame that only re-quantized a spot elsewhere began the event there and
  joined that spot to it (a toast that never came back, a box of 509x363): 17 of 1022 planted
  cases, all x265. Held where the keyframe moves a mean past 40 (`echoes`), read again elsewhere;
  the change's step is measured across the held frames too (from the frame before them), or the
  pre-echo split it into steps under the floor and it read as a drift. A pre-echo past the band
  that is gone before the keyframe stays a glitch before the change: one that came back was merged
  into the keyframe's change for a try, and lost blinks 3 frames apart.
- **A change inside an event's box while it is up is not a re-quantization.** A counter that ticked
  inside a toast's or a focus ring's box (3x3 means 66-74 from both the page and the event, 8x8
  means 4-5) passed `leftEvent` (it refuses only blocks still showing the event) and the bands, and
  the count was lost with any keyframe in the event; hence `newInside`, at 56, past what a crf 35
  keyframe moves a still page (54).
- **Only keyframes shown one after another are a run.** x264 `--open-gop` with a GOP no longer than
  its B-frames decodes the IDR and the next keyframe back to back, the B-frames shown between them
  after both; counted as a run, that keyframe was in GOP 0, neither an opening nor a run as shown,
  and its re-quantization was a 55-frame transient that swallowed every caret blink in it.
- **A return across a GOP needs the GOP to have begun during the event, and the frame outside the
  event to be the state.** Tested in any other GOP, a counter that ticked while a toast was up read
  as the page come back (its 8x8 means move by 5): lost on default x264, x265, VP9 and AV1. Where
  the return candidate was its GOP's first frame, nothing else looked outside the event; hence
  `reencodedOutside`. Dated back within the floor of the hold, a toast fading out across a keyframe
  was read again at a frame 33 levels off the page and the rest of the fade read as a drift.
- **A transient spanning keyframes drew the page into its box** (IoU 0.03 on a toast across two
  10-frame GOPs at crf 23; a never-settling spinner, 573x205 for 24x24). Whether a GOP is noisy is
  asked of its keyframe against the anchor, outside the event as drawn so far: asked of the step from
  the frame before, outside that frame's departure, the previous keyframe's noise spot was inside
  the departure and the next GOP was drawn whole (452x297 for a 150x32 toast). A leading frame is
  asked on its own: it is predicted from both GOPs and carried the previous one's spot where the
  keyframe did not (415x240 for 150x32 on x264 open-gop keyint 6).
- **Past re-quantization is a block or a run of means.** Judged by 8x8 means alone (past 24), a 2x2
  mark or a digit beginning on a noisy keyframe had no departure of its own and never came back,
  and a 1px rule beside a label (3x3 means 46-49, 8x8 means 17) was cut from the box. 3x3 means
  past 48 are past what a keyframe moves a page it had coded (36 up to crf 28) — two of them
  around a block (`TAIL_RUN`), not one: at 1080p x264 crf 32 a keyframe pushed two lone means far
  apart to 49, and taken for the event they drew a toast's box over the page (1281x806) and kept it
  from coming back; three lost a digit decoded weakly beside a spinner (two means past 48, side by
  side) from the spinner's box. A cluster past 40 in one spot whose 8x8 means moved (the rule's 17) does not look
  like a re-encoding, so it is the event's; one that barely moved does (a keyframe's lone spot, 41
  with 8x8 means 7, was boxed with a toast 508x372 for 150x32). The departure is taken over the
  codec's smear: x265 brings a digit in over 3-4 frames, the first of which departed as one pixel,
  and a return in a later GOP looked only there.
- **A frame's means were the cost.** 1920x910: ~200ms a frame walking columns, ~70ms in memory order
  with a division table; the CLI's reader is the fast PNG decoder (47 → 26ms); a 16x16 block
  signature per frame answers "these two are apart" without re-reading a frame (sound: a mean of
  differences is never larger than the largest), with its 8x8 block means from the same pass. Both
  are kept for the 5s window plus 64 frames (the 8x8 means up to 512 MB, 258 frames at 4K), and each
  state's picture is pinned (a ticking counter cost 4665 means for 80 states at 1080p with them
  evicted). 563 frames at 1920x910: > 10 min → about 2 min.
- Not seen (the output does not say which): a change smaller than the floor over a 3x3 mean (a 6%
  fade; fades begin late and end early by their part inside the floor); a change inside the
  keyframe test's band that lands on a GOP's opening, or anywhere in a run of keyframes when spread
  (above; several changes made at once count as spread, and so do two in spots apart whose 8x8
  means barely moved); inside what changed since the GOP's keyframe, a change to 56 with its 8x8
  means barely moved landing on the next keyframe; a change inside that band made elsewhere on
  the page while an event that spans a keyframe is up, which the return across the GOP admits; an
  oscillation that holds at a slow turning point (a spring: its next swing is a second event); x264
  crf 45, where the codec destroys the content. Cut from a box: a faint part of an event (a 2px
  underline far from a toast, means 39) that looks like a keyframe's re-encoding on the keyframe it
  began on. Merged: blinks whose off-time is at most the 100ms hold, the first beginning on a noisy
  opening (its return across the GOP needs the hold); a change inside an event's box that settles
  within 100ms of a keyframe, which breaks the hold, with the event. Reported and wrong, flagged as
  beginning on a keyframe: x264 at crf 35 and above, x264 `open-gop` at crf 32, a 1080p page at
  x264 crf 32 (a still page's keyframes there move means past 48), the last keyframe of an x264 or
  x265 stream (coded coarser) from crf 27-29, intra refresh; a pre-echo past the band on an x265
  leading frame that is gone before the keyframe, as a glitch before the change; and, said by the
  run note, x264's intra-only first frame. For a lossy recording SUMMARY.md says when keyframes
  are not known (an import without ffprobe's `key_frame`, a selection without GOP numbers, a GOP
  whose keyframe a selection left out, only frame 0 marked: shorter than one GOP, or intra
  refresh) and when every frame is one (a run), names the first 12 frames read again and how each
  was judged (story.json's `reread` has them all; a leading frame is named as one), and says when
  keyframes fell inside an event that never settled (its box takes from those GOPs only blocks
  past re-quantization: `--ignore` what never settles).

On eight VideoCUA desktop tasks (H.264, 1366x716 to 1920x1080) 9 of 10 logged clicks and keys are
followed by an event within 1s. That is weak evidence on its own: an event begins within that window
of a random instant 74% of the time (chance: 7.4 of 10, P(≥9) = 0.21; without the action-caused
events, 5.0, P = 0.009). The other events looked at are real changes (carets blinking, typed
characters, a widget refreshing once a second), and no real keyframe needed reading again. It is
not a shot detector: inside a moving shot a change never settles and runs on through the next cut
(AutoShot: 5 events for 18 cuts; every cut reached in a state did begin one).

## Flashing (`check flash`, WCAG 2.3.1)

```bash
vlmkit check flash page.html                         # every 60fps frame of 2-10s of page time, held clock, 1280x720
vlmkit check flash page.html --frames out/flash --strip worst.png   # keep the frames; ONE still sheet of the worst window
vlmkit check flash out/flash/frames.json             # the saved frames judged again, no browser, same answer
```

Pure half: `@mizchi/vlmkit-judge/flash.ts` (per-pixel zig-zag, ΔL ≥ 0.1 with the darker state
< 0.8; red: u′v′ > 0.2 with a saturated-red end; > 6 transitions in (t − 1s, t]; the flashing pixels
closed 3x3 and measured in the best 341x256 field, 21,824 CSS px² the limit) and `flash-motion.ts`
(`classifyFlash`). Browser half: `packages/vlmkit-markup/src/inspect/flash-check.ts`. Known answers:
`fixtures/flash/` + `expected.json`. Measured building it, not to re-learn:

- **The limit is 21,824 (G176: 25% of the field), not 87,296** — the Understanding text's number is the
  whole field. The solitaire deal's per-pixel area, 31,862, sits between the two.
- **Red needs a magnitude floor.** R/(R+G+B) has none, and black takes the white point, so
  `#000`↔`#010000` was a full-field red flash. IRIS's (R − G − B)·320 > 20 on linear channels.
- **Per-pixel counting is literal, so a failing run is re-counted with motion compensated.** Scrolling
  text fails per pixel; the deal fails per pixel. DOM attribution must never excuse anything: a
  `scale(1)↔scale(0)` strobe, a teleport and a background toggle on a slowly translating box are
  transform-only animations and real flashes. Only pixels decide (block matching); the animations are
  named, never trusted.
- **Two tests, either fails it.** The field's mean colour, from per-frame block sums (a ticker over a
  full-screen strobe), and the tracked residual: each pixel's state — its zig-zag leg and last
  transitions — is carried along its 16x16 block's motion and stepped only by what the moved previous
  frame does not reproduce. Whole runs are re-counted (merged spans, a 1200-frame budget past which a
  run is not excused). What this replaced, each a measured hole: a 3x3 envelope that accepted a
  strobe's falling step as an antialiased blend; a reset on every explained step, so a smooth pulse
  behind moving text never added up; a 2s cap that excused a strobe beginning later in a run.
- **Between pixels, a step is checked against predictions, never a range.** The range of the 2-4
  source pixels explained a light strobe behind text moving 2.5px a frame (beside ink, the step toward
  the darker level lands inside it). The two predictions are the matcher's: forward (previous frame
  resampled) and backward (a half-pixel layer renders blurred and only the sharp frame resampled gives
  it), bilinear in encoded luminance, 0.01 tolerance. A state also keeps where in its pixel its content
  is: `Math.round(2.5)` always rounds up, so states slid half a pixel a frame along what they counted.
- **What may establish motion is narrow, and every gate was a hole first.** A match: texture ≥ 0.03,
  mean residual ≤ 0.04 encoded and under half of not moving, on the part of the block whose source is
  in the frame (at least half). Without that, the frame's edge column never matched while text
  scrolled in and its raw steps were carried across the frame: 61,757 px² left on a pure scroll.
  Refused when: a level change in place explains it as well; it has no direction (the reverse also
  matches — 20px stripes moved 20px are counterphase); it jumps > 24px beyond the source block's OR this
  block's own last motion (the second reference is what lets a carousel's entering band be trusted);
  it reverses > 6 times within a second, untrusted over the whole cluster (applied as it went, a 20px
  shake was untrusted only after seven excused reversals, too late for the window to see it). A
  reversal is a quarter turn or more (dot ≤ 0): a shake around a square path never reversed past 90°.
- **A state carries only what is the content's.** Steps a state took in place before its last one stay
  with the place: a stock that card after card appears on filled every card's ring, and the deal read
  flash at 23,341 px²; trimmed, 13,187 (15,825 with the place ring below). Content replaced under motion — what was at a pixel moved on by
  trusted motion and what is there now moves on by the next frame's — starts fresh: a slide's entering
  band. A separate location layer for untrusted steps was tried and lost a teleport while drifting: at
  a fixed place, its returns no longer line up; on the drifting content they do.
- **…and the place keeps what is the place's.** A screen-fixed ring beside the content state holds the
  in-place steps a moving state leaves behind, and level steps taken under content that travels on (a
  block untrusted between two trusted frames). Without it, text that steps across a strobe now and
  then, or scrolls through a stationary strobe box, carried the strobe out on itself (residual 0).
  Content and places are TWO areas, each closed and measured in its best field: measured as one, the
  deal's stock and its cards came to 18,136, 3,688 under the limit; apart, 15,825. Fed from every
  in-place step, the place made the deal a flash (26,390), so motion untrusted throughout feeds it
  nothing.
- **A sum stopped at the best ties.** The coarse search left its sum at 0 once an exact match was
  found, so every later offset tied and the shortest, (0, 0), won: a carousel's 64px frame unmatched.
- **Entering content has no history**, so a strobe behind content that crosses the view in under ~1.75s
  is counted only on what has been in view a second (the synthetic case scrolls 2px a frame through
  400px for that reason). A grating of bars narrower than a 16px block moving less than half its period
  a frame reads as motion; one whose bars are a block wide or more (16px bars at 4px a frame) reads as
  flash, since a block inside a bar is flat and nothing matches its motion (found in scan-video-v1).
- **What the held clock cannot hold is reported, never passed.** A `<video>` is paused (and searched for
  again during the sweep); an animated image runs on the browser's clock, sniffed from its frames, not
  its header (`@mizchi/vlmkit-core/animated-image.ts`), wherever it is drawn — `<img>`, CSS
  backgrounds, masks, border images, list markers, pseudo-element content, SVG `<image>`, shadow
  roots — and read across origins through the context's own request; an image whose bytes cannot be
  read is `unreadable-image`, not still. Probe shots in real time at gaps with no common period (three
  shots 150ms apart aliased with a 6.7 Hz strobe), and every 10th changed frame shot again 50ms later
  (something unheld that moves makes every frame "new", which counted real time as page time).
  Unmeasured pixels count beside measured flashing (`withUnknown`): two sub-limit halves are no pass.
- **The held clock now holds** iframes (every frame advanced, each on its own offset from when its
  document appeared: an iframe inserted at 1s ran its first second in one step), open shadow roots,
  SMIL (each SVG's own timeline), animations at their own `playbackRate` from an anchor the page's own
  setters move (a strobe set to rate -1 never moved), never one the page paused or cancelled (a seek
  revives a cancelled one, which kept a replayed highlight from replaying), one found finished while
  the clock is still at 0 (real time spent loading is page time 0), nested zero-delay timers clamped
  to 4ms (a `setTimeout(f, 0)` loop spun the clock's guard every frame), and a page that navigates
  mid-sweep. **A held animation the seek takes to its end is ended natively** (`finish()`), so
  `await anim.finished` and `onfinish` run: a paused animation never finishes, and a strobe chained on
  an intro was never created. `onfinish` fires only at the next rendering, so the step waits for one.
- **The window comes from every frame and is reconsidered at its end.** An iframe's animations and
  timers count (`timeline.pending()`, `animations()`), and what the page began during the sweep — an
  animation an `animationend` or a later timer started, an interval set up late — extends it. The
  one-frame `still` shortcut never applies with `--window`, iframes, timers or `vlmkit:seek`
  listeners, and the sweep's decisions are written into the manifest (`source.sweep`).
- **Media is found in every frame and told apart by element**, not by style path (three videos in
  one grid were one region). `blob:` images are read through the frame that shows them, and `data:`
  URLs as the URL standard reads them (a stray `%` in inline SVG threw). Unmeasured pixels over the
  limit together with the flashing beside them are a suspect, as alone: a not-judgeable verdict
  exited 0.
- **Capture cost was the gate's cost.** pngjs's decode took 19 of 24s of judging 181 frames; a decoder
  for RGB/RGBA rows (`@mizchi/vlmkit-core/png-decode.ts`) plus CDP `captureScreenshot` with
  `optimizeForSpeed` (rows filtered "up" only) halved capture (93 → 40ms) and decode. A frame that
  differs from the previous one is taken in one shot; an equal one is shot again (a stale capture is the
  previous frame). The field test reads per-frame 16px block sums, so it decodes nothing.
- **The strip is one still PNG, always.** An animation of a failing window would strobe for whoever
  opens the review.
- **The per-pixel record keeps 16 transitions**, so a peak of 16 reads "8+ flashes/s".
- Not judged, said so in the output: WCAG's 0.1° exception for fine balanced patterns (a 2px
  inverting checkerboard is reported), a page's own video, states behind interaction, HDR.

## Recordings through the user's own decoder (`scan video`)

```bash
vlmkit scan video rec.mp4                         # every frame → rec.mp4.frames/NNNN-t<ms>.png + frames.json (stream clock)
vlmkit scan video rec.mp4 --from 10s --to 20s     # frames on screen during the span; --at 0..3s/250ms: the one at each instant
vlmkit check flash rec.mp4 --display-width 1280   # the same as scan video, then check flash rec.mp4.frames/frames.json
vlmkit check flash rec.mp4 --from 10s --to 12s    # the 3s before the span decoded as history, windows ending in it judged
vlmkit scan video frames/ --pts frames/pts.txt --every-frame   # frames another decoder wrote (or --fps 30)
```

vlmkit ships, depends on and downloads **no decoder** (ffmpeg-static is GPL and 80 MB; Playwright's
private ffmpeg decodes VP8/MJPEG only). `@mizchi/vlmkit-core/video-decode.ts` spawns the user's ffmpeg
and ffprobe, 5.1 or later (`--ffmpeg`, `VLMKIT_FFMPEG`, PATH — resolved by vlmkit, never the working
directory; ffprobe beside ffmpeg or its symlink target) with arguments, never a shell;
`video-frames.ts` is the pure half (probe JSON, frame table, timelines, colour, the filter chain,
showinfo) and `image-timing.ts` reads GIF / APNG delays and loop counts from the bytes. Tests need
ffmpeg on PATH, as the user would; CI installs it (`unit-tests.yml`), and without it they fail naming
it, not skip. The frames are `vlmkit-frames/1` on `clock: "stream"`: `atMs` is presentation time on the
stream's own timeline (a browser's `currentTime`), `index` the position among the frames the recording
shows, `key` / `gop` its keyframe flag and its GOP counted in decode order (ffprobe's `pkt_pos`: an
open GOP's leading B-frames are in the GOP they are decoded in, and keyframes are a run only when
shown one after another too; every frame carries it, so `--at` keeps where the codec re-quantized), `source.video` how it was decoded. An import gets both from
ffprobe's `key_frame,best_effort_timestamp_time,pkt_pos` lines (the `--help` recipe). Measured with ffmpeg 6.1.1 (and 8.0.1, below) and Chromium 141 / 149, and by an
adversarial review (54 findings), not to re-learn (`docs/reports/2026-10-13-scan-video-v1.md`):

- **ffprobe's decoded frame list is ffmpeg's output, one to one, with `-copyts` and `-fps_mode
  passthrough`** — 15 inputs: B-frames, VFR mp4/mkv, an edit-list cut (90 packets, 75 frames), mpegts,
  a mid-GOP start, VP8's hidden alt-ref (91 packets, 90 frames), VP9 superframes, GIF, APNG. Packet
  counts and `nb_frames` are not frame counts. Without `-fps_mode` image2 goes CFR and duplicates and
  drops; `vfr`/`cfr` drop frames that share a pts; output-side `-frames:v` / `-t` make showinfo print
  frames that are never written. Without `-copyts` every timestamp is shifted by the *format*
  start_time, which is not the first shown frame's (a mid-GOP mpegts started at 0.5s). So the table
  is ffprobe's `best_effort_timestamp` in integer ticks, frames are chosen by index (`select`), and
  every written frame is checked against it through showinfo's integer pts — a selection one frame off
  fails even on a constant rate, where spacing alone agrees. Never `pts_time` (`%.6g`: 10ms steps past
  1000s), never frame durations (missing on VFR mp4, 0 in showinfo, 1ms on every mkv frame), never
  `-ss` (it takes the frame after a time, a player shows the one before).
- **One filter graph, and size changes refused from the table.** ffmpeg rebuilds the graph on a size
  or pixel-format change, and `select`'s n restarts at 0 (wrong frames written); with
  `-reinit_filter 0` it does not, but the graph then scales a 96x64 frame to the first 64x48 without a
  word. So `-reinit_filter 0`, and every frame's size read from ffprobe's table before decoding.
- **showinfo is read from its own prefix only** (`[Parsed_showinfo_N @ 0x…]`, bare hex on Windows):
  a recording's comment printed at info level injected frames; `AV_LOG_FORCE_COLOR` in the user's
  environment split every line (the child gets `AV_LOG_FORCE_NOCOLOR=1`, escapes are stripped too).
- **Frames that share a timestamp are real** (0, 0, 0, 33ms in an mkv). Only the last is ever on screen;
  the others are dropped and counted (`video.hidden`), in an import too. Timestamps that go back are
  refused. A raw elementary stream has none (ffmpeg makes them up): refused, with a lossless re-encode
  at its rate (a stream copy cannot give reordered B-frames a time).
- **Untagged colour is BT.601 limited** — ffmpeg's default at every size, Chromium's for VP9 at every
  size, and what ffmpeg's encoder and Playwright's recordVideo write. Chrome guesses BT.709 for untagged
  H.264 from 720 lines up, which misreads ffmpeg's own default 720p output by 39 levels, so it is not
  copied; the assumption is recorded and `--color-matrix` / `--color-range` override it. It decides
  verdicts: an untagged BT.709 `#00ff00`/`#00d700` strobe passes read as BT.601 (green clips, ΔL 0.229
  → 0.019) and fails read as BT.709 (`flash-video.test.ts`). VP9 always carries its range bit, so only
  its matrix is ever assumed. A tag the conversion cannot apply (ycgco) is refused, not called untagged.
- **`scale=…:flags=accurate_rnd+full_chroma_int`**: ±1 level (0 on 10-bit); the default errs 2-3, and
  `accurate_rnd` alone is worse than the default (808080 → 7e7e7e). `format=rgb24` always: a 10-bit
  source otherwise writes 16-bit PNGs (pngjs fallback, 4x slower). PNGs at `-compression_level 1`
  with unfiltered rows (2x faster to write, 3-7x faster to read than sub/up/paeth); showinfo without
  checksums (they doubled a 1080p decode).
- **Strip the PNG colour chunks and ICC profile** (`setparams=…=unknown`, then `sidedata=…ICC_PROFILE`,
  both after `format=rgb24` — before it the matrix falls back to BT.601). ffmpeg copies the stream's tags
  into cICP / cHRM / gAMA and Chromium colour-manages them: grey 808080 showed as 8c8c8c, a SMPTE-170M
  frame shifted 63 levels. vlmkit's decoder reads the bytes, so the judge was right and every strip,
  crop and sheet a person or model looked at was wrong.
- **Each step's place in the chain is measured** (`filterChain`): non-square pixels resampled square
  after RGB, nearest, expanding (a YUV-domain bicubic resize blended a red/blue edge and, on a
  full-range stream, squeezed it to limited range first: 0/255 came out 16/235); alpha composited over
  white / black by multiplying the colour by its own alpha plane (`split`, `alphaextract`, `blend`
  multiply; the negative, for white), so every frame keeps its timestamp — an
  `overlay` on a colour source takes that source's constant rate; dropping alpha showed the colour under
  transparent pixels (a hidden strobe, or a visible one hidden). Interlaced: split into fields at twice
  the rate (woven, a field-rate strobe was a still comb; bwdif missed it too) — **frame by frame, by each
  frame's own flag**, one ffmpeg per named graph (`showinfo@fields`, `showinfo@frames`): a
  broadcast capture that turns interlaced after 2s read as one still comb when the first 30 frames
  decided, and a container's `tt` tag over progressive x264 frames strobed every 1px row. Only a codec
  that flags no frame is split by the tag. The line-doubling `scale` keeps the display aspect, so it
  doubled the SAR (NTSC 8:9 → 16:9, frames 1280 wide): `setsar=sar/2` undoes it. A turned interlaced
  stream runs with `-noautorotate` and the chain turns it after the split (`rotationFilters`, ffmpeg
  6.1's own mapping): autorotate turned it first, so 90° split columns and 180° reversed the fields.
  Split by the tag, the frames get the tag's order first (`setfield`): `separatefields` reads each
  frame's flag, and utvideo / ffvhuff / magicyuv / v410 flag nothing, which reads bottom first (a
  tt ramp came out reversed). FFV1 v3 codes each frame's structure, so it counts as a flagging codec.
  HEVC field pictures (each decoded frame one field, top and bottom alternating) are line-doubled
  as they are, never split again (split, a 30,000 px² box was judged at 15,200). Still fine detail
  in frames flagged interlaced (a text slide, PsF) is line-doubled into a field-rate twitter that the
  woven frames cannot tell from a field-rate strobe, so a fail that neither field parity repeats
  judged a frame at a time says it is not decisive (`report.fieldDetail`); a strobe on one parity
  (5 Hz at 50i, every tenth field) fails that parity and gets no such note. HEVC field pictures are
  detected per frame (a splice where two top fields meet had sent a stream back to the double split)
  and carry `fields` and each frame's parity.
- **A YUV codec's grey frames are luma** (AV1 4:0:0, HEVC RExt; any grey tagged limited, or given
  `--color-range`): limited unless tagged, and converted through YUV — swscale's grey → RGB applies no
  range (16 stayed 16, measured), so limited grey is expanded by a `lut` first and carried as full
  range, with `scale=in_range=pc:out_range=pc` before the step to YUV, since the scaler `format`
  inserts reads grey as full and writes YUV as limited (150/172 came out 145/164).
- **HDR is refused**: ffmpeg passes PQ / HLG code values through as SDR, no tone map, no gamut map.
- **ffmpeg 8 is held by CI too** (`video-ffmpeg-latest`: ubuntu-latest's apt ffmpeg, 8.0.1 when added,
  beside the main job's 6.1 on 24.04). What it changed, measured there:
  - `-autorotate 0` is a flag and an output file named `0` (the decode was refused): `-noautorotate`.
  - Its scaler leaves grey 16/235 at 16/235 whatever `in_range` says: the `lut` above (identical to
    6.1's levels on 8 bits, within 1 on 10).
  - Its `premultiply` rounds 255·255 down, so opaque black over white came out 1: `blend` multiply,
    exact on both.
  - Each filter graph runs on its own thread (since 7), and showinfo writes a frame's line in several
    log calls, so two graphs in one decode interleaved: a frame, or a graph's time base, went missing
    run to run. One process per graph (a stream mixing interlaced and progressive frames decodes twice).
  - The encoder takes colour and field tags from the frames: `-color_trc` / `-color_primaries` /
    `-color_range` / `-field_order` on an output no longer reach the stream. Test fixtures set them with
    `setparams` (or a stream-copy remux with `-field_order`).
  - Its GIF demuxer decodes an image with no graphic control extension as its own frame, so that GIF
    is scanned (both images, as a browser shows them), not refused.
- **A GIF / APNG is timed and looped as a browser plays it**, not as ffmpeg decodes it. Chromium 141 and
  149 hold any frame of 10ms or less for 100ms — computed on whole ms, so an APNG 1/95s frame is 10 and
  held 100; ffmpeg gives a GIF's 1cs frame 10ms and an APNG's 0 delay 1/15s, and its demuxer delay
  options changed nothing. ffmpeg decodes one pass; a browser loops (NETSCAPE2.0 or ANIMEXTS1.0; loop
  count N plays N + 1 times). A two-frame black/white GIF looping at 100ms is five flashes a second on
  screen and one transition in one decoded pass, so the loop is unrolled — as far as `--at` / `--to`
  reach, and by default to the frame on screen one second past one pass (whole extra passes made a
  2000-frame GIF 4000), each decoded frame decoded once and copied. ffmpeg's GIF demuxer merges an image
  with no graphic control extension into the one before (Chromium shows both): refused, never judged on
  fewer frames. So is a GIF ffmpeg composites otherwise (`gifCompositingProblem`). ffmpeg fills with
  the global table's background colour, opaque, only when there is a global table and the image has
  no transparent index (otherwise it fills transparent, as Chromium does — measured pixel for pixel),
  so refused: a first image larger than the screen (Chromium grows the canvas, ffmpeg crops); one
  smaller, opaque; a frame disposed to background, opaque, that the next does not paint over (a
  black/white strobe passed, a static white GIF failed); and restore-to-previous over that fill
  (ffmpeg restores it, Chromium a cleared canvas) — tracked frame by frame: a sprite restored over an
  opaque first frame restores that frame's pixels in both, and refusing it hid a real strobe. The refusal carries an ImageMagick coalesce recipe
  whose import repeats the loop (`scan video <dir> --loop`: its pts end with the pass's end); one
  pass marked `--every-frame` was the false pass again. A GIF's aspect byte and a PNG's pHYs are not
  applied (a browser lays an image out at its pixel size). An APNG plays the frames its `acTL`
  declares, and its own extension is `.png`: `check flash` sniffs it by walking chunk headers to
  `acTL` (a first frame over 1 MiB hid the second `fcTL`), and it is decoded with `-f apng` — ffmpeg's
  probe gives up past ~2 KB of metadata before the first frame and reads one still. A span with no
  `--to` on a forever loop runs a pass and a second past `--from`; after a finite one's last pass its
  last frame stays on screen.
- **A recording's frames are its whole content only when they are all of it.** `check flash` counts
  consecutive indices from the first frame to the last as whole: a pass on 25fps is a real pass, and at
  6fps or less nothing can fail — nor in a span decoded with its history (`coverage.complete`, not
  `whole`, decides; a 6fps span read NOT JUDGEABLE). A span is not whole: judged as whole, a 0.5s span
  of a 5 Hz strobe passed. So `check flash rec.mp4 --from/--to` decodes `SPAN_HISTORY_MS` (3s) before the
  span (`selection.leadInMs`) and judges only the windows that end inside it (`createFlashJudge`'s
  `judgeFromMs`) — **the window ending at the start is judged even with no transition on it** (it holds
  the most; a strobe stopping just before `--from` passed), and the start is the one asked for, not
  the start of the frame on screen then (in a 3s hold that window ended before the hold). The history
  is 3s, not 1: a pixel's count depends on whether the change it is in was already counted, and with
  one second a 0 → 0.06 → 0.12 step lost its first transition (both a false pass and a false fail,
  measured). Warmed for two more, a difference needs one slow change through all three, and a verdict
  one transition decides says so (`report.history`) — decided by area (`margins` in the judge: the
  best field of the pixels one short, ≥ 6, in windows that hold a seventh frame, and of those one to
  spare, ≥ 8), not by the peak, which a small region strobing more hid. The motion re-count of a run
  starts `MOTION_LEAD_MS` (2s) before its first window, the same warm-up as a span's history (at
  250ms a still field read "motion flicker", and a small object moving beside it hid the guard), a
  re-count that explained no step never excuses a run, and in a span it judges only the windows
  ending in it (a strobe in the history had failed the span). A span without its history, or of a
  damaged recording, is `flash-undersampled` — and still judged only from its start. An import is complete only with `--every-frame` (a `-vf fps=5` export of a
  strobe passed as whole). `check flash rec.mp4` and `scan video` + `check flash frames.json` give the
  same report (a test holds it). The area is CSS px: `--display-width` (a 160x120 strobe passes at its
  size, fails at 320 wide); at most 4096 a side.
- **Codec noise does not invent or hide a full-field strobe** (crf 23/35/45, Playwright's VP8, 25/30/60
  fps); it does move areas near the limit (4:2:0 took a red/black box's 1px rim off, fail → pass;
  ringing grew a black/white one 3%) — said as "not decisive" within 5% — and a two-frame GOP at crf 45
  made dense static text fail on its own (said when a failing lossy stream has > 3 keyframes a second).
  The red track's real hole was near-black: a codec decodes black as (1,0,0), red's own chromaticity,
  and a 148x148 red strobe passed at crf 35 and 45; `flash.ts` now treats luminance ≤ 0.001 as black for
  chromaticity. Not fixed, found here: a 1D grating whose bars are as wide as a 16px block (32px
  period) moving 4px a frame reads as flash even losslessly (`flash-motion.ts` says so; 8px bars read
  as motion).
- **The output directory** is `<recording>.frames/` (`clip.mp4` and `clip.webm` shared `clip.frames/`
  and the second scan deleted the first), cleared of the previous scan only once the new frames are
  decoded and checked (a failed re-scan had deleted the last good one), never of the recording itself
  (an APNG named `0000-t000000.png` was overwritten by its own frame 0: such a name is refused, through
  symlinks too), and refused when another tool's `frames.json` is in it — by an import as well, which
  had replaced a `check flash` manifest and disarmed that check. A lock file names the scan writing
  there (two scans into one directory deleted each other's work); a dead one's is taken over. A
  killed run's ffmpeg is killed too (it kept writing gigabytes as an orphan), by signal listeners that
  exist only while a decoder runs (left installed, they swallowed Ctrl-C for the minute a judge holds
  the event loop); its work directory, and `check flash`'s pid-named temp frames, are removed by the
  next run. The decoder's errors are kept by level (`-loglevel level+info`, error or worse, from the
  demuxer and decoder): a keyword list missed Matroska's `File ended prematurely` and HEVC's damage,
  and caught a title with "Truncated" in it. A stream whose frames end well before its stated
  duration says the file may be cut short. On PATH only absolute entries are searched, POSIX for an
  executable file, Windows for the `.com` / `.exe` a shell-less spawn runs. A dropped packet is said
  only as a warning (`Packet corrupt`, `corrupt input packet`): those are kept too and make the
  recording `damaged`, so a pass on it is not backed (a TS that lost a white blip passed as complete).
  The lock and the temp frames carry a host + PID-namespace identity: a pid from a container sharing
  the directory reads as dead here, so another identity's is taken as abandoned only after a day, and
  a second scan into the same directory in one process is refused. The recording is guarded as it
  resolves too (a symlink elsewhere to a frame-named file in `--out`) and against the work-dir sweep's
  `.scan-video-*` names. A stream's stated end (start + duration) is where its last frame is on screen
  until when it decoded cleanly: an MP4 with B-frames gives a held last frame's duration to a frame in
  decode order. A file that ends short with decoder errors (`File ended prematurely`) is cut short,
  not held: a span in its lost part is refused, and the recording is `damaged` (judged as a held
  frame, a truncated strobe passed as complete).
- **`snapshot storyboard` refuses a lossy recording without `--lossy`**, which compares it through the
  noise band (above); SUMMARY.md names the events that begin on a keyframe and the keyframes it read
  again. A lossless one (ffv1, png, qtrle; not rpza, a vector quantizer) is segmented exactly like any
  capture: a planted glitch and transient come back on their frames. On the stream clock 16.67ms gaps
  are a recording's rate, never "every 60 fps frame".

## A session as a Playwright test (`vlmkit record`, `export playwright`)

```bash
vlmkit record page.html --out trace.json                      # a person clicks through a headed browser
vlmkit act page.html --goal "…" --expect … --trace trace.json   # an agent's kept steps, the same trace
vlmkit export playwright trace.json --out tests/x.spec.ts --verify   # spec, then run twice with @playwright/test
```

One trace for every session (`vlmkit-trace/1`, `@mizchi/vlmkit-judge/session-trace.ts`, pure:
`diffObservations`, `compileTrace`), one recorder (`packages/vlmkit-markup/src/record/trace-recorder.ts`,
`TraceRecorder`: `step()` for a driver, `listen()` for a person), one runner
(`record/run-spec.ts`: a temp dir linking `@playwright/test`, its CLI by path). Each step's
expectations are what it was observed to change; the compiler asks no model. Known answers:
`fixtures/record/app.html` (toggle, counter, form, list, dialog, navigation, a ticking clock) and
`app--broken.html` (adds two), held by `trace-recorder.test.ts`: recorded from the page's own
events, the spec passes twice and fails on the mutant. Measured building it, not to re-learn:

- **Read the page inside the event's own capture listener.** Read from Node after the event, a
  quick next action's effects landed in the previous step (the email fill took the plan's new
  value). Each step's "before" is read in the page as the event fires, its "after" when the page
  is quiet for 400ms or when the next event begins, whichever is first.
- **A checkbox is already toggled when its click is dispatched, and a select's change fires after
  its value changed**: their "before" is patched to the old state, or the step's own outcome
  vanishes.
- **A value that changes while nothing happens is volatile** (a clock): the page reports keys that
  change between idle reads, and two reads in Node catch the rest.
- **One outcome, said once**: a dialog shown, not each line in it; a count, not the sentence
  around it; no "hidden" for the old page after a navigation. An element held to its text is not
  found by that text.
- **A label's name leaves out the control inside it** (a select's options made "Plan Free Pro").
- `record` needs a display; in this sandbox it refuses and points at `act --trace`.

## A browser agent whose steps are verified (`vlmkit act`)

```bash
vlmkit act page.html --goal "put two mugs in the cart" --expect 'text:#count=2'        # --planner llm (default): needs an LLM key
vlmkit act page.html --goal "…" --expect 'visible:#details' --plan steps.json          # a fixed list of actions, no key
vlmkit act page.html --goal "…" --expect 'url:/thanks/' --planner-cmd "my-agent"        # any program: context JSON in, action JSON out
vlmkit act page.html --goal "…" --expect … --runs 10                                    # the verified success rate
```

Issue #220. Plan a step → act → verify → keep it, or roll it back (reload and replay the kept
steps) and tell the planner why. Verify is deterministic: no `check integrity` fail the page did not
have before the step (`newFindings`, the same kind+selector-or-gist match `stress data` uses), a
clicked toggle's panel follows its `aria-expanded`, and the run is `verified` only when every
`--expect` holds. "done" before that is `claimed` — the failure browser agents report as success.
Pure half `@mizchi/vlmkit-judge/act.ts` (postcondition syntax, action schema, verdict); browser half
`src/cli/commands/act-cli.ts` (observation with `eN` control ids, a replay selector per kept step).
Known answers: `fixtures/act/store.html` (a step that overflows the page, a toggle whose panel never
shows, a working one), held by `act-cli.test.ts` with keyless planners. Measured building it, not to
re-learn:

- **`locator.evaluate` takes a function, not a function's source.** A string is evaluated as an
  expression, so the replay selector came back `undefined` and every toggle check read `null`.
- **A grouped finding's message changes number** ("6 elements" → "1 element"), so the gist folds the
  plural as well as the counts.
- Not measured yet: the verified success rate with a real LLM planner — no key in this sandbox. On
  `examples/sites/shop` a two-step plan (`#qty-inc`, `#add-to-cart`) is VERIFIED by `text:#cart-count=2`.

## A phone, not a narrow window (`check mobile`)

```bash
vlmkit check mobile page.html                      # as a touch phone, 390x844: zoom, swipes, the keyboard, the notch
vlmkit check mobile page.html --device 412x915 --keyboard 300 --insets 24,16
```

Issue #219. The page is opened with `isMobile` and `hasTouch` (new `OpenPageOptions` fields), so its
viewport meta is honoured, and four things are judged (`@mizchi/vlmkit-judge/mobile.ts`, pure;
browser half `packages/vlmkit-markup/src/inspect/mobile-check.ts`):

- **`zoom-disabled`** (suspect): `user-scalable=no` / `0`, or `maximum-scale` under 2 (WCAG 1.4.4).
  `no-viewport-meta` (warn) when there is none.
- **`swipe-unsnapped`** (suspect): each carousel (a horizontal scroller whose items are at least half
  its width; chips scroll freely) is swiped 60% of its width by CDP `Input.dispatchTouchEvent`, held
  100ms before the finger lifts (no fling), and must rest with an item's start, centre or end lined up.
- **`keyboard-covers-input`** (suspect): each text field is focused with a keyboard over the bottom
  40%. Chrome's default (`resizes-visual`) shrinks the visual viewport only, so the probe overrides
  `visualViewport.height` and fires `resize`; `interactive-widget=resizes-content` shrinks the
  layout viewport instead. The field is scrolled into what is left, as the browser does, and one still
  under the keyboard (a composer fixed to the bottom that does not follow `visualViewport`) fails.
- **`safe-area-overlap`** (suspect): only with `viewport-fit=cover` (without it the browser keeps
  content out of the insets). `Emulation.setSafeAreaInsetsOverride` sets 47px / 34px and text or a
  control under the notch at the top of the page, over the home indicator at its end, or under either
  while fixed or stuck to the screen fails.

Known answers: `fixtures/mobile/` (`build.mjs`: an intact page and one mutant per rule; `keyboard.js`
is the intact page's `visualViewport` follower), held by `mobile-check.test.ts`. Measured building it,
not to re-learn:

- **`Input.synthesizeScrollGesture` with `gestureSourceType: touch` did not move a scroller** in
  headless Chromium 141; dispatched touch events do (a swipe without snap rested at 235px of 390, with
  `scroll-snap-type: x mandatory` at 390).
- **`Emulation.setSafeAreaInsetsOverride` exists in Chromium 141** and `env(safe-area-inset-*)`
  follows it live, with no reload.
- On the six demo sites no rule fires: none asks for `viewport-fit=cover`, and kanban's board, the one
  carousel, snaps. It is Chromium's phone: iOS ignores `user-scalable=no`, and Safari's keyboard and
  fixed elements behave differently.

## CSS the browser silently ignores (`check css`)

```bash
vlmkit check css page.html                 # declarations Chromium dropped or that do nothing; @media it cannot evaluate; with veriss, its static W_CSS_* / W_HTML_* checks at widths 320-1920 (what veriss can decide; Unknown is left out)
vlmkit check css page.html --viewport 375x812   # rules under a query that matches only there
```

veriss's static §1/§2 rules (mizchi/veriss rule catalog), decided by the rendering browser instead of a
grammar: each declaration in a rule matching one of the first 3000 elements carries CDP's `parsedOk`
(`CssInspector.unparsedDeclarations`, `stress/responsive-css.ts`), each `@media` atom is evaluated as `(f)`
and `not (f)` (`MEDIA_ATOM_PROBE_JS` in `@mizchi/vlmkit-judge/css-check.ts`, shared with `check animation`'s
`unknown-media-feature`). Rules `dropped-declaration`, `unknown-media-feature` (suspect) and
`vendor-declaration-dropped` (info: `-moz-*` fallbacks are written for another engine on purpose). Known
answers: `fixtures/css-check/` (`build.mjs`), held by `inspect/css-check.test.ts`; the six demo sites are
silent. Not to re-learn:

- **The protocol, not the CSSOM**: a linked `file:` sheet is cross-origin and `cssRules` throws; CDP reads
  it (the intact fixture links one), and an inline `<style>`'s ranges are offset by its header's `startLine`.
- **An unknown property is `parsedOk: false` too**; `CSS.supports(p, "initial")` tells it from a bad value,
  and the nearest computed-style property name is the "did you mean".
- **Only rules that match now are read**: a dropped declaration under a media query that does not match
  at the viewport is not seen. `--viewport` moves it.

**`inert-declaration` (warn)** is veriss's §3 (`W_LAYOUT_DECLARATION_INERT`): a declaration parsed and applied
that does nothing where it is — an offset or `z-index` on a static box, `flex` / `order` / grid placement
under the wrong parent, container properties on a block, size / vertical margin / transform on a plain
inline box, `background-size` with no image, `border-width` with no style, `text-overflow` with nothing
clipped, `object-fit` on a non-replaced box, scroll-snap / overscroll on a non-scroller. The table is
`inertReason` in `@mizchi/vlmkit-judge/inert-declaration.ts`, the context each element's computed style
(`INERT_CONTEXT_FN`). Measured building it, not to re-learn:

- **One width calls responsive CSS a mistake.** At 375px the landing page had 16 "inert" grid placements
  and templates: desktop declarations a mobile query turns off with `display: block`. So it is judged at
  one width per regime of the page's width queries (`regimeWidths`) and kept only when inert at EVERY width
  where its rule matches (`mergeInertWidths`); `--viewport` judges that width alone. Left: 1 real one
  (`.header-link { justify-self: end }` under a flex parent).
- **Inert on every element the rule matches, then removed and measured.** A shared class that works on some
  elements is not a mistake. Each candidate is blanked in its sheet (`CssInspector.withoutRanges`: spaces
  keep every other range in place, `CSS.setStyleSheetText`, then the text put back) and every box and every
  full-page pixel must stay the same; a table entry the browser disagrees with is dropped, not reported.
- **Two captures must agree first** (at most five): the first capture after the protocol pass landed before
  the landing page settled and made the whole page "unstable" — nothing could be confirmed.
- On the six demo sites and the nine css-challenge fixtures: no candidate at all.

**With veriss** (mizchi/veriss, npm `veriss`: an optional peer `^0.1.0`, and a devDependency here; the name is
`VERISS_PACKAGE` in `inspect/veriss-bridge.ts`). veriss decides from HTML and CSS, at every width at once and
without rendering; vlmkit gives it what it cannot get on its own — the DOM after the page's scripts ran (head cut
to meta and title) and the text of every sheet the protocol reports, joined — and keeps only what needs the
browser: `parsedOk`, `matchMedia`, and removing a declaration and comparing pixels. `static-css` (warn) is
veriss's `W_CSS_*` / `W_HTML_*` (not `W_CSS_SHORTHAND_CONFLICT`: hand-written CSS overrides one side that way;
veriss runs with `shorthandConflicts: 'warning'`), its `W_LAYOUT_DECLARATION_INERT` joins `inert-declaration`, and
one declaration both judged is one finding ending "veriss agrees (CODE)" (`mergeStaticFindings`,
`@mizchi/vlmkit-judge/css-static.ts`; joined-CSS lines put back with `locateLine`). `never-matching-media` was
removed: veriss's `W_CSS_MEDIA_NEVER` decides it over all widths. Without veriss the header says so and the
browser's rules run alone. Measured building it, not to re-learn:

- **Neither covers the other.** On the inert fixture veriss found 1 of the 4 (the page is Unknown for it at
  `(width >= 40em)`, range syntax it does not read); on kanban it found an over-constrained inset and `color` on a
  native radio that vlmkit's table has no row for; `colr` (a misspelt property) only the browser sees.
- **Running veriss on rendered pages found three veriss bugs** (fixed in veriss): a bare `:focus-visible` reported
  on every non-focusable element (350 on kanban), `:focus` on a scroll container (Chromium and Firefox Tab to it),
  and `border: 5px solid var(--c)` + `border-width: 0 0 5px` verified at 20px where browsers draw 25px. The
  devDependency follows npm (`^0.1.0`): bump it when veriss publishes a fix check css needs.
- veriss's `W_CSS_STATE_SHADOWED` prints a var() value as `initial` (its message, not its decision).
- **What veriss is given has to be the page the browser laid out**, or it judges another page. Measured after the
  first review, each was a false or lost finding: the viewport height (without it veriss leaves every explicit block
  size Unknown, so it decided almost nothing), the sheets in document order (the protocol reports them as they load:
  a body `<style>` came before the head's and its rule lost the cascade), each sheet's `media` attribute (read from its
  owner element; `CSS.getMediaQueries` does not say which sheet it is), and the body's `<style>` / `<script>` /
  `<link>` kept as an empty `<template>` where they were (removed, `:first-child` moved; left empty, veriss cannot lay
  them out). A sheet with no owner element (an `@import`, a constructed sheet) has no known place in the cascade, so
  the static half is skipped there and says so.
- **veriss is given the natural size of every image the page loaded** (`images`, keyed by the `src` or the `srcset`
  candidate as written). veriss 0.1.1 trusts an img's `width` / `height` attributes only under `trustImageAttributes`
  (the attribute ratio holds until the file loads), so without the sizes an img sized by its ratio is `U_LAYOUT_IMAGE`;
  with them it is decided from the file, and a file whose ratio differs from the attributes is `E_LAYOUT_IMAGE_RATIO`.
  An image still loading, broken or lazy and not yet requested is left out (Unknown, never the attributes).
- `regimeWidths` gives no widths when a width query is not a px / em / rem number (a `calc()`, a `vw`): inert is then
  not judged across widths (the output says so; `--viewport` judges one), nor when the queries make more than 16 regimes (a thinned set could leave out the one where the declaration works), and a width a query matches exactly
  (`(width: 600px)`) is always one of the samples.

## Every UA × reset branch (`check reset`)

```bash
vlmkit check reset page.html                          # chromium, firefox, webkit × veriss's 7 resets = 21 branches
vlmkit check reset page.html --uas firefox --resets none,destyle --viewports 1280,375
```

The browser-measured counterpart of veriss's static `analyzeResetMatrix` (`veriss/reset-matrix`). Each branch is one
UA and one reset from veriss's `veriss-resets/1` manifest (`veriss/resets/manifest.json`), put in front of the page's
sheets by an init script (`resetInitScript`: a `<style data-vlmkit-reset>` prepended to `<html>`, checked to be
`document.styleSheets[0]` in every branch), judged by `check integrity`'s layout judges (`judgeIntegrityInstant`) at the
widths `regimeWidths` gives (read in a Chromium probe with no reset). Pure half `@mizchi/vlmkit-judge/reset-matrix.ts`
(`describeBranchSet` — a port of veriss's, held equal to it on all 511 subsets of a 3 × 3 space —
`summarizeResetMatrix`, `compareVerissClaims`, `judgeResetMatrix`); browser half
`packages/vlmkit-markup/src/inspect/reset-matrix.ts`. Rules: `every-branch`, `branch-defect` (suspect when a `none` branch
has it, warn when only resets the page does not ship bring it), `branch-unmeasured`, `veriss-disagrees` (warn), `redirected`.
Known answers: `fixtures/reset-matrix/` (list padding, a textarea's UA border, heading margins, a clean page), held by
`inspect/reset-matrix.test.ts`, which CI runs in its own `reset-matrix` job (the only one with firefox and
webkit). Not to re-learn:

- **veriss's box paths are rooted at its `name` option**, not at a fixed `Document`: with `name: "page"` every claim read
  `page/0/0/0/0`, matched no browser box, and veriss looked wrong on the one branch it was right about. The analysis is
  run with `name: "Document"`; under `<html>` head and the injected reset are not boxes, below it every element counts
  (a `<template>` too).
- **The comparison is veriss's own e2e contract and no more**: `E_LAYOUT_ITEM_SIZE` on the inline axis against "the
  border box sticks out past the parent's content box". veriss's silence is compared only in a branch with no Unknown;
  a branch it left Unknown is counted, not compared. On pages with text veriss is Unknown nearly everywhere (heading
  margins, automatic text height), so agreement is measured on box fixtures (list-padding: 42 of 42 pairs decided and
  agreeing, 15 claims).
- **macOS WebKit is not veriss's WebKit**: its textarea has padding 2px 5px, so the textarea fixture overflows in
  webkit × none, normalize on a Mac and `veriss-disagrees` names webkit:none (veriss's profile was measured on Linux;
  its e2e skips controls on macOS WebKit for the same reason). The test holds that fixture on Chromium and Firefox.
- **Firefox and WebKit stay out of the main `test` job.** Their `--with-deps` install extra system fonts, and with them
  `motion-baseline-cli.test.ts`'s system-ui label read 45px and 54px in two runs of one job (2 of 3 CI attempts failed,
  0 of 15 on main without them). That job's `pnpm test` sets `VLMKIT_TEST_EXCLUDE` (comma globs, read by
  `vite.config.ts`) to leave out the three-engine file.
- **A package's own devDependency wins resolution**: `vlmkit-markup` had `veriss ^0.1.1` from npm, so the manifest
  resolved from `packages/vlmkit-markup/src` was the release without resets and only `none` ran under vitest while the CLI
  (resolved from the root) ran all seven. Both devDependencies and both peer ranges are `^0.1.2`, the first release with
  `veriss/reset-matrix`; with an older veriss the gate runs reset `none` alone and says so.

## Data the page was not built with (`stress data`)

```bash
vlmkit stress data page.html                         # every list-like group emptied / cut to one / x5, long names, 9,999,999, broken images; 1280 and 375
vlmkit stress data page.html --variant long-text     # replay one variant (every finding prints its --variant)
```

Issue #218. A probe finds repeated groups (3+ visible siblings of one shape, at least 60% of the
children; navigation, header and footer left out; the 4 largest), the short text leaves in their
items, the counts (`12`, `(3)`) and the images, and plans the variants from what it found
(`planVariants`, pure). Each variant is applied to a fresh load and judged with `check
integrity`'s judges (`judgeIntegrityInstant`) at each width; what the page already had at rest is
not reported again. Two rules of its own: `empty-collapses` (an emptied group with no height and no
`::before` / `::after` to say it is empty) and `broken-image-collapses` (an image that fails to load
and loses half its area). Code: `packages/vlmkit-markup/src/stress/data-stress.ts`; gate
`stress.data` in `stress.gate.ts`. Known answers: `fixtures/data-stress/` (`build.mjs`: an intact
product list, and one mutant each for a long unbreakable name, a fixed-width badge, an avatar with
no size of its own and a list with no empty state), held by `data-stress.test.ts`. Measured building
it, not to re-learn:

- **A page's own finding comes back under another selector.** Integrity groups findings ("6
  elements: …"), and with one item left the group's selector is that item's, so a contrast defect
  the page had at rest read as new in `one:`. The baseline is matched by kind and selector AND by
  the message with counts, quoted text and nth paths taken out.
- **A broken image's alt text is clipped by design**, so in `broken-images` a finding on an `img`
  is not reported; its collapse is `broken-image-collapses`.
- **Footer and nav groups are noise**: a column of footer links emptied is not a list the data
  fills. They are skipped.
- On the six demo sites every one fails `long-text` somewhere (text-collision, page-overflow-x,
  container-protrusion) and 4-7 groups per site have no empty state; the intact fixture passes all
  six variants at both widths.

## Responsive layout as a property-based test (`check responsive`)

```bash
vlmkit check responsive page.html                    # seed 1, 60 cases: every transition's two sides + random viewports per regime
vlmkit check responsive page.html --text-scale 2     # also generate root font-size 1..2x (WCAG 1.4.4)
vlmkit check responsive page.html --width 768 --height 900   # replay one case — every failure prints this line
vlmkit check responsive fixtures/responsive-patterns/mutants/card-grid--fixed-four.html   # a worked failure
```

The viewport is a generated input; the page's own media queries partition it (`matchMedia` decides,
parsed numbers only seed the sampling, so em / range syntax / `calc()` partition correctly); the
properties are `check integrity`'s layout judges run per case plus `text-starved`. Each case is one
resize of one loaded page, never a reload. A failure is shrunk before it is shown — every dimension
but width back to the base case (so `needs height=578` means it only happens on short screens), then
the width to its exact failing interval, which is anchored to the transitions, then ddmin over the
declarations whose override clears it. Pure half: `@mizchi/vlmkit-judge/pbt.ts` (seeded generator,
`shrinkRecord`, `failingInterval`, `minimizeSubset`) and `responsive.ts` (regimes, anchoring, ranking,
`judgeStarvedText`); browser half: `packages/vlmkit-markup/src/stress/responsive-pbt.ts`, whose
`runResponsiveOnPage(page, { properties })` takes a caller's own properties.

Three things measured while building it, not to re-learn:

- **The page's CSS is read and edited through the DevTools protocol, not the CSSOM.** A sheet
  linked from a `file:` page is cross-origin in Chromium (so is a CDN one) and `cssRules` throws:
  the CSSOM version tested no declaration on any demo site. `stress/responsive-css.ts` uses
  `CSS.getMatchedStylesForNode` (the cascade as computed, in order) and `CSS.setMediaText`.
  Never "fix" this with `--allow-file-access-from-files` — that hands the page under test the disk.
- **A suggested breakpoint is tried, not printed.** The conditions on both sides of the anchoring
  transition are rewritten, the interval re-checked and every property re-checked there; only
  then does the report say `verified`. A move that trades the failure for another says what it breaks.
- **The first declaration that clears a squeeze is usually `padding: 0`.** It clears almost any of
  them and names nothing, so candidates are ranked — rules inside the anchoring `@media` (or an
  `@container`) first, sizing and wrapping before spacing, larger forced size first — and the first
  single override that clears it wins, with two alternatives. `text-starved` holds display type
  (≥24px) to the 4em tier only: a 42px Japanese headline in four lines of five characters is a
  typographic choice, and was the one false positive on the live corpus.

Catalog of eleven responsive patterns with one mutant each (every intact page silent, every mutant
reported with its breakpoint and cause): `fixtures/responsive-patterns/` (`build.mjs` writes the
mutants). Round: `docs/reports/2026-09-26-responsive-pbt-v1.md`.

## Accessibility with no DOM (`scan a11y` → `check a11y tree`)

```bash
vlmkit scan a11y https://example.com/flutter-app/ --click Practice --out a11y.json   # Flutter web
vlmkit scan a11y ui.xml --density 420 --frame frame.png --out a11y.json            # Android uiautomator dump
vlmkit scan a11y --app TextEdit --out a11y.json                                    # macOS window via AX (on a Mac)
vlmkit scan a11y a11y.ax.json --out a11y.json                                      # re-import a saved AX dump, any OS
vlmkit check a11y tree a11y.json      # unlabelled-control / unreachable-content / contrast-below-aa / target-undersized
```

For apps whose DOM is not the UI — Flutter web paints a canvas and its accessibility DOM is
transparent, so the DOM gates' contrast rules read every label as 1.00:1 — and for platforms
with no DOM at all. The contract is `vlmkit-a11y/1` (`@mizchi/vlmkit-judge/a11y-tree.ts`):
role, name, rect, states, actions, plus the frame. Paint comes **only from the frame's pixels**,
never from the tree. Any platform's script can write the file; `docs/a11y-tree.md` has the
schema and `docs/reports/2026-09-25-a11y-tree-v1.md` the round on ofc-app's real build.

Three things measured there, not to re-learn:

- Pixel contrast drops ink components that are rules or outlines — spanning the rect's width
  AND thin or spanning its height. Width alone dropped whole glyphs in a tight text rect.
- Text size is the tallest inked-row run / 0.9, never the rect's height: a rect-height floor
  held 14px red card labels to 3:1 and passed them at 3.68:1.
- `scan a11y` pins `--locale en-US`: a Flutter build with no locale throws in `Intl.Locale`
  before its first frame, and the page reads as not-Flutter.

**macOS (`--app`)** compiles a Swift collector (`macos-ax-dump.swift.ts`, a string so it survives
`vp pack`) once with `swiftc`, walks one window's `AXUIElement` tree in points and captures the
window; `macos-ax.ts` maps the dump, and is the only half Linux tests reach. The other half is
`.github/workflows/macos-ax.yml` on a hosted `macos-15` runner, which grants Accessibility and
Screen Recording: an AppKit fixture with planted defects, collected, judged and re-imported.
Read its log through the MCP `get_job_logs` (the built-in `gh` cannot fetch logs). Measured
there, not to re-learn:

- An AX frame is the bezel (40x32 `NSButton` → 28x22), so plant geometry by AX frames.
- Overlay scroll bars expose arrows/pages as `AXButton`s (two 0x0): dropped as scroller parts.
- Title-bar buttons have only `AXRoleDescription`; named by it, contrast read the red close disc
  as text (4.29:1) — hence `nameDrawn: false` for names that are announced, not painted.
- swiftc 6 timed out type-checking a five-term `+` chain of optionals; build strings in steps.
- AppKit's default placeholder colour is 1.83:1 on white: a real 1.4.3 failure, left reported.

In this sandbox Chromium cannot verify the egress proxy's CA, so a live site is replayed from a
HAR recorded through Node (`NODE_EXTRA_CA_CERTS=/root/.ccr/ca-bundle.crt NODE_USE_ENV_PROXY=1`)
with `--har` — never by turning TLS verification off.

## Explanatory figures: mizchi/explainer; `vlmkit-anim` is gone

The `d2-diagram` / `d2-slides` skills live in [mizchi/explainer](https://github.com/mizchi/explainer)
since 2026-10-02. `vlmkit-anim` (`@mizchi/vlmkit-anim`) went there with the `explain-with-anim` /
`explanatory-animation` skills and was then **deleted** (explainer 0.5.0; deprecated on npm):
explainer's figures are Mermaid / D2 text held to fact sheets, and nothing is animated. The rounds
that shaped it stay here as history only — `docs/reports/2026-09-0{4..9}-anim-ir-v*.md`,
`docs/reports/2026-09-14-d2-diagram-v{1,2}.md` — and describe a tool that no longer exists.

This repository depends on it for nothing. The README's workspace map is drawn by a local script
(the `pr-visual` change-map workflow was removed with the package):

```bash
node scripts/workspace-map.mjs --write      # regenerate the README's mermaid map; tests/readme-workspace-map.test.mjs holds it to the manifests
```

The frame-sampled evaluator, `@mizchi/vlmkit-animation-eval`, stays here: it is
`check animation`'s measurement (it was split out so `vlmkit-anim eval` could share it; that consumer
is gone, the package boundary stays).

**In this repository, explain concepts with mermaid.** Animated reviews read badly: a GIF or a
contact sheet has to be played or scanned to get what one static figure says, and it cannot be
diffed or edited in review. So a PR description, a design doc, a report or a reply that needs a
figure carries a ```` ```mermaid ```` block (flowchart / sequenceDiagram / stateDiagram-v2) that
GitHub renders inline.

## Design quality: the three gates, and which sees what

Three deterministic gates measure "does this look right", on disjoint evidence.
Run all three — none subsumes another, and the proof in each case is measured:
`check design` prints **byte-identical** findings on
`fixtures/composition/proximity-broken.html` and on the intact page, and
`check a11y contrast` **passes every** `color-only-link` that `check color`
reports (caniuse's `#0046d1` note links are 8.2:1 against the page and 2.8:1
against the sentence they sit in — a different criterion, correctly satisfied).

```bash
vlmkit check design      page.html   # 反復: are components styled consistently (style signatures)
vlmkit check composition page.html   # 近接/整列/対比: label grouping, page rails, declared type hierarchy
vlmkit check color       page.html   # the palette by role, and where colour alone carries a meaning

# All three from ONE page load: capture once, judge with no browser (reports equal the live runs)
vlmkit scan style page.html --out snap.json
vlmkit check design --from snap.json; vlmkit check composition --from snap.json; vlmkit check color --from snap.json
```

| Principle | Where it lives | The measurable claim |
|---|---|---|
| 近接 proximity | `check composition` / `proximity-inversion` (warn) | A label's gap to its content is >=1.5x its gap to the boundary above AND >=8px wider, so it groups upward |
| 整列 alignment | `check composition` / `rail-near-miss` (**info**) | Two **siblings** sit on rails 2-8px apart, so the same edge was available to both. A12 in `check integrity` (`near-misalignment`) shares the 2-8px window but needs siblings that already share an edge exactly, so it is **not** a duplicate: of the three rail mutants it catches `rail-broken` only, and misses `-shrink` and `-nested` (measured 2026-09-24) |
| 反復 repetition | `check design` / `component-drift` | Instances per distinct style signature, below 3x |
| 対比 contrast | `check composition` / `flat-heading-step`, `no-type-contrast` (warn) | Two DECLARED heading levels render at one size and weight; or nothing is >=1.3x body size and nothing >=200 weight heavier |

Both report **inconsistency, never which value is correct**, and nothing exceeds
`warn` — taste stays with humans.

**The three share their plumbing — a fourth style gate reuses it rather than copying a sibling.**
Each collector splices `STYLE_SAMPLING_JS` (`style/style-sampling.ts`: `visible` / `px` / `path`),
and each judge filters `--allow` through `selectorAllowFilter` (`inspect/selector-exemption.ts`).
Composition had been pasted from design and colour re-typed from both; the re-typed copies were
where the defects were — an SVG's class read as `svg.[object`, a mistyped `--allow` that said
nothing. `path` matters most: it is the selector every finding carries and the string `--allow`
matches, so two spellings of it break exemptions across gates. A gate that needs a different
answer names it next to its collector instead of redefining the shared word — colour's `painted`
keeps an off-screen `content-visibility: auto` footer that the shared `visible` skips, and drops
closed-`<details>` content, which a size test alone had counted as paint.

### What was rejected, so it does not get re-proposed

Six candidate metrics were measured against paired mutants and thrown out. Read
`docs/design/composition-metrics.md` before adding a fifth composition rule; the
two traps worth knowing up front:

- **Per-container alignment is free.** A column rail score is 1.00 on 14 of 16
  pages, because block layout hands every child the same left edge. Same trap as
  the 4px-grid metric: it measures CSS, not design.
- **Two candidates ran BACKWARDS.** Designed pages use *more* font sizes (3-14
  vs 2-4) and *more* near-equal size pairs than generated ones. Contrast is only
  judgeable against the hierarchy the page itself declares.

The corpus split `check design` was built on (designed vs agent-built pages) is
**unusable** for composition: the agent fixtures are app shells with zero
heading-led groups, so the groups differ by page kind rather than by quality.
Use paired mutants — break one principle with injected CSS and require the rule
to fire on that mutant and stay silent on the other seven.

Fixtures: `fixtures/composition/` (one intact page plus one per broken
principle, each the intact page plus a single overriding rule — and **three**
for 整列, because one shape of a defect cannot tell a real narrowing from a
lucky one: `rail-broken` shifts sections by a compensated margin,
`rail-broken-shrink` by an uncompensated one so the width changes too, and
`rail-broken-nested` indents the subsections inside a section).
Reports: `docs/reports/2026-09-21-composition-principles-v1.md` (the paired-mutant
round that set every threshold), `docs/reports/2026-09-22-composition-live-corpus-v2.md`
(14 mirrored production pages — the round that found the verdict flipping on 7 of
them, all false positives, and fixed the three mechanisms) and
`docs/reports/2026-09-23-composition-rail-classification-v3.md` (every
`rail-near-miss` on that corpus classified: 46 findings, none a misalignment,
fixed to 0 by one predicate).

**Before touching `proximity-inversion`, know its two live-corpus lessons.** A
**kicker** — a breadcrumb, date or eyebrow at most half the heading's type size —
is climbed THROUGH, not measured against; the first version of that test used
text length instead of rank, absorbed a 74-character body paragraph and invented
an inversion where the real gaps were 32 and 32. And the boundary above must be a
preceding **sibling**: a container's padding-top is not something a label can be
mis-grouped with. One false-positive class is knowingly left in — a card title
bonded to its date, whose gap ratio (5.2) is *higher* than the mutant's (3.7), so
no threshold separates them. Use `--allow` for it rather than adding a fourth
number.

### `check color`: the palette by role, and colour carrying meaning alone

Extracts **surfaces / ink / marks** ranked by painted area, and names three
colours: the **base** (largest surface), the **body ink** (largest by area) and
the **link ink** (the most-used interactive ink that is **not** the body ink).
Then two rules, both carrying WCAG's own 3:1 rather than a number this repo
chose:

| Rule | Criterion | The measurable claim |
|---|---|---|
| `control-boundary-invisible` | WCAG 1.4.11 | A text field's fill or strongest border is <3:1 against the surface behind it, with no shadow or outline either |
| `color-only-link` | WCAG 1.4.1 / G183 | A link inside a flow that holds its own prose, with no underline, weight step, border or fill, <3:1 against that prose |

**Two definitions had to be measured into existence, and both are the same
lesson.** The base cannot be "the largest declared background" — danluu.com
declares **zero** backgrounds on 625 boxes, so the composited page background
stands in. And the link ink cannot be "the most-used interactive ink": that named
the **body** ink on 7 of the 14 corpus pages, because nav items, card titles and
logos are links set in the body colour on purpose. Interactive ink is also
counted **once per control**, not per box inside it — counting descendants made
css-tricks' nav (every link wrapping a span) outvote its real link colour 404 to
410.

**Before proposing a fourth colour rule, read the three that were rejected**
(`docs/reports/2026-09-23-color-roles-v1.md`); the first two run backwards:

- **base/main/accent against 70:25:5** — the 13 measurable designed pages miss it
  by **15 to 55 points**, base shares 39.6% to 97.6%. Every one would report wrong.
- **palette sprawl** — 3 to 35 distinct colours, no clustering, and the most
  careful pages are at the top. Same trap as the type-scale candidates.
- **accent role collision** — fires on 13 of 15, and the collisions are the body
  ink (Wikipedia: 257 static elements and 5 links at `#202122`).

**The round's largest finding was not a new rule.** `parseColor` in
`CONTRAST_BACKGROUND_JS` matched `rgba?()` only, and Chromium serialises
non-legacy colour functions verbatim — a Tailwind v4 `oklch()` token computes to
`lab(1.90334 0.278696 -5.48866)`. Every caller drops a colour it cannot parse, so
`check a11y contrast` **inspected 10 of 1068 elements** on tailwindcss.com/docs
and reported one bogus `#ffffff on #ffffff` failure. It now rasterises a pixel
and reads it back, which is the browser's own conversion and gamut mapping: 501
elements inspected, the bogus row gone, four real AA failures found. 566 of that
page's 576 text-bearing elements were unreadable; the other 13 corpus pages had
none, plus 4 `oklch()` backgrounds on MDN. So the blindness is narrow in
population and **total** where it applies.

## Demo sites and judgment logs (`examples/sites/`)

Six agent-built sites (docs, shop, dashboard, magazine, checkout, kanban), the landing page and the
gallery that lists them are published on Pages **beside the log of how each was judged**:
`/sites/<name>/` and `/sites/<name>/judgment/`, `/judgment/` for the landing page, `/sites/judgment/`
for the gallery. Solitaire predates the log and its card says so. Every gate run and screenshot goes
through `examples/sites/judge.mjs`, which keeps a run's exit code and whole output, takes one screen
per image, and makes a defect name the look or gate run that found it:

```bash
J="node examples/sites/judge.mjs examples/sites/docs"
$J status; $J check                                  # where the log stands; what it needs before done
$J round --actor reviewer "what this pass is"        # any change to a judged page is a new round
$J gate check integrity index.html                   # any vlmkit command, paths relative to the site dir
$J shot index.html --full --viewport desktop,mobile  # then Read EVERY file it prints
$J look S12 - <<'EOF' … what is in the picture … EOF
$J done - <<'EOF' … EOF                              # refuses until check passes; renders the log page
node examples/sites/gallery.mjs                      # after any log changes: the gallery is generated
node examples/vlmkit-intro-page/server.mjs           # the Pages layout on :4190 — the gallery and the landing log only resolve there
```

The protocol is `examples/sites/PROTOCOL.md`; the round's findings are
`docs/reports/2026-09-23-demo-sites-v1.md` — **135 of 179 defects across the eight logs were found by
looking, not by a gate**, which is why `markup-assist`'s done condition now ends with "then look at it".

- **A log is one file, `judgment.sqlite`** (events, every gate output, the screens it keeps), next to
  `JUDGMENT.md` (text, no pictures; links into the published page). `judgment/` beside it is a
  gitignored **export** — the screens `shot` writes for you to Read, the page `render` writes — so
  never commit it and never treat it as the record. The loose-file version was 2107 files for eight
  logs. Query it with any SQLite reader: `events(seq, kind, id, round, json)`, `outputs(path, text)`,
  `screens(path, webp)`.
- **A finished round keeps one full-page walk per width.** `done` (and `render`) drop every other
  screen of the rounds it closes — close-ups, states, repeat walks — keeping the last walk at desktop,
  tablet and phone width that shows the page as a visitor lands on it. The shots, looks and defects
  stay; only their pictures go (1418 screens → 554 on the first eight logs). So **write every look
  before `done`**: `look` refuses a shot whose screens are gone, and a state you want pictured after
  the round has to be shot again.
- **Held by tests, not by care.** `examples/sites/sites.test.mjs`: every log passes its own `check`
  and ends in `done`, its database holds exactly the gate outputs it names and the screens it keeps,
  and its committed `JUDGMENT.md` equals a fresh render; the gallery equals a fresh `gallery.mjs`.
  `tests/pages-site.test.mjs`: the published tree is the manifest file for file, byte for byte
  against the database for a log's page and screens, and all ~1300 relative links on the 19
  published pages resolve. The deploy workflow also runs
  `gates run --config examples/sites/vlmkit.gates.json` (its `webServer` starts the intro server).
- **Published half only.** `build-pages.mjs` publishes a log's page and the screens it keeps, read
  out of its `judgment.sqlite`. The database itself (raw events, gate outputs the page inlines) and
  whatever a gate wrote to `test-results/` stay in the repo or local.
- **The local server reads the logs per request**, so a screen taken while it runs is served without
  a restart. It still builds the runtime-file routes at startup.
- **`shot --element` takes the first match** (`footer` hit a pull quote's `<footer>`), and a full
  walk stops at 16 screens — the `[judge]` line says `STOPPED SHORT` and `check` refuses the shot as
  the round's full page until `--max-tiles` reaches the end.
- **The paint-reading gates take `--color-scheme dark`** (`check integrity`, `check a11y contrast`,
  `check color` / `design` / `composition`, `scan style`, which records it for `--from`; since
  2026-11-06, issue #217). Before that no gate emulated `prefers-color-scheme`, which is why the demo
  sites use `?theme=dark` and `shot --dark` exists. The flag is a fragment of its own
  (`COLOR_SCHEME_INPUT` in `page-load.ts`), not part of `PAGE_LOAD_INPUTS`: a gate declares it only
  when it honours it. Known answers: `fixtures/color-scheme/follows-os.html`, held by
  `gates/color-scheme.test.ts`.
- **`--allow` matches the path a gate prints** (`ul.grid>li.card>div.body>h2>a`), not a CSS selector,
  and says "matched nothing" when it does not apply.

## Feature demos (`examples/demos/`)

```bash
pnpm build                                                        # capture runs the CLI from dist/
node --experimental-strip-types examples/demos/capture.mjs        # every demo: run, shoot, render (+ README table)
node --experimental-strip-types examples/demos/capture.mjs copy zoom
node examples/demos/render.mjs                                    # prose edits in demos.mjs only — no browser
```

One page per feature at `/demos/<id>/` on Pages, listed in the README's generated table. `demos.mjs` is the
manifest (page under test, the command, prose, shots); `capture.mjs` runs each command for real and keeps
its output in `<id>/result.json`; `render.mjs` is pure. Rules the pipeline enforces, not to work around:

- **The page under test is a fixture, copied byte for byte** (`demos.test.mjs` compares them). Change the
  fixture and re-capture; never edit `<id>/page.html` of a fixture-backed demo.
- **An outline on a screenshot may only mark a selector the command printed** — `capture.mjs` refuses
  otherwise. `check copy` prints text, not selectors, so its shot has no outlines.
- **Every number in a demo's prose is in its output.** Re-read the prose after a re-capture; the output
  changes when a gate does. (Found building it: `check copy` passes an ellipsis-truncated line on purpose —
  integrity calls `text-overflow: ellipsis` intentional — so that defect was dropped rather than claimed.)
- A published copy manifest is `manifest.txt`: the Pages test refuses any published `copy.txt`.

## Measuring Gate / Rule Execution Cost

```bash
# One run, per-phase split (parse / run / findings / rules / format / ledger)
vlmkit check integrity page.html --timing

# Every gate that works from a bare page (18 of 26 when measured 2026-08-06; `check story`
# landed the next day), ranked by cost, with yield
vlmkit bench gates fixtures/css-challenge/page.html --repeat 3

# Full corpus + the "does turning rules off save time" probe, as markdown
vlmkit bench gates fixtures/css-challenge/{page,dashboard,form-app}.html \
  --repeat 3 --probe-suppression --md --out docs/reports/YYYY-MM-DD-gate-bench.md
```

**Per-rule cost is attributed, not isolated, and that is structural.** A gate does
one measurement (`run`) and every rule it declares reads that same report, so
`run` is ~100% of wall clock and the projection is under a millisecond across all
18 gates. Consequences worth remembering before optimizing anything:

- `--rule x=off` does **not** speed up a run (settings apply after the
  measurement). Measured at +0.4% — noise.
- The cost unit is the **gate**. Spend less by dropping a gate or narrowing its
  inputs (fewer viewports, no `--sweep`, shorter `--observe`).
- Four gates are ~60% of a full sweep: `check interactions`, `stress media`,
  `check perf`, `check integrity`. `check interactions` varies 5x by page.

Baseline: `docs/reports/2026-08-06-gate-rule-cost-bench.md`.

## Running CSS Challenge Benchmarks

### Cross-fixture Matrix
```bash
NO_IMAGES=1 node --experimental-strip-types src/experiments/css-challenge/css-challenge-bench.ts \
  --fixture all --mode selector --trials 10 --no-db
```

### Crater Prescanner Bench (requires crater server running)
```bash
# Start crater
cd ~/ghq/github.com/mizchi/crater && just build-bidi && just start-bidi-with-font

# Run bench
pkf run css-bench-crater -- --fixture page --trials 30
```

### Tracking Detection Rate
```bash
pkf run css-report  # Aggregate accumulated data
```

## Running Migration VRT

```bash
# Tailwind → vanilla CSS
pkf run migration-tailwind

# Reset CSS comparison
pkf run migration-reset

# File comparison
vlmkit diff html before.html after.html

# URL comparison
vlmkit diff html --url http://localhost:3000/ --current-url http://localhost:8080/

# With masks (exclude dynamic content)
vlmkit diff html --url http://localhost:3000/ --current-url http://localhost:8080/ --mask ".marquee-container,.hero-badge"
```

## Snapshot (URL → multi-viewport capture)

```bash
# First run: create baseline. Subsequent runs: baseline + diff
vlmkit snapshot http://localhost:3000/ http://localhost:3000/about/ --output snapshots/

# With masks (exclude animated/dynamic elements)
vlmkit snapshot http://localhost:3000/ --mask ".marquee-container,.hero-badge"
```

## Dogfooding

```bash
# luna.mbt (requires: npx serve ~/ghq/.../luna.mbt/dist/luna -p 4200)
pkf run dogfood-luna

# sol.mbt (requires: npx serve ~/ghq/.../sol.mbt/website/dist-docs -p 3000)
pkf run dogfood-sol

# False positive test (compare same URL twice)
pkf run false-positive --url http://localhost:3000/luna/
```

## Running Fix Loop

```bash
# Property mode (delete 1 CSS property)
pkf run fix-loop -- --fixture page --seed 42

# Selector mode (delete 1 selector block)
pkf run fix-loop -- --fixture page --seed 11 --mode selector --max-rounds 3

# Specify a VLM model
VLMKIT_VLM_MODEL="bytedance/ui-tars-1.5-7b" pkf run fix-loop -- --fixture page --seed 11 --mode selector
```

## Environment Variables

| Variable | Purpose | Default |
|------|------|----------|
| `VLMKIT_LLM_PROVIDER` | LLM provider | gemini |
| `VLMKIT_LLM_MODEL` | LLM model | Provider default |
| `VLMKIT_VLM_MODEL` | VLM model (OpenRouter / `gemini:` / `claude:`) | bytedance/ui-tars-1.5-7b |
| `OPENROUTER_API_KEY` | OpenRouter API key | — |
| `GEMINI_API_KEY` | Google AI API key | — |
| `ANTHROPIC_API_KEY` | Anthropic API key | — |
| `TYPESAFEAI_API_KEY` | TypeSafe Jev API key (`jev-client.ts`, `jev-box` bench) | — |
| `VLMKIT_IMAGE_MODEL` | Image-generation model (any OpenRouter id, or `gpt-image-2` for api.openai.com) | openai/gpt-image-2.5-flare |
| `DEBUG_VLMKIT` | Enable debug logs | — |

### Which model to set, by who is asking

Set your own family's model so a run is reproducible from the transcript. The same table is in
[`AGENTS.md`](../AGENTS.md), which is what a non-Claude agent reads, and
`tests/agent-model-defaults.test.mjs` pins the two to each other and to the code.

- **Claude Code** (this file's reader): `VLMKIT_VLM_MODEL=claude:claude-haiku-4-5-20251001`,
  `VLMKIT_LLM_PROVIDER=anthropic` — the benchmarked recommendations above.
- **Codex / any OpenAI-based agent**: `VLMKIT_VLM_MODEL=openai/gpt-5.6-luna` and
  `VLMKIT_LLM_PROVIDER=openrouter VLMKIT_LLM_MODEL=openai/gpt-5.6-luna`.

`openai` is **not** an LLM provider name — the LLM and VLM clients have no `api.openai.com` route
(only the image client's bare `gpt-image-2` does, with `OPENAI_API_KEY`), and the `openai/` in the id
is an OpenRouter catalogue prefix. Setting
`VLMKIT_LLM_PROVIDER=openai` fails with `INVALID_PROVIDER`; the message now names the route, and
`OPENAI_DEFAULT_MODEL` in `packages/vlmkit-ai/src/llm-client.ts` is the one place the id is written.

## Public interfaces

- **T1** applies to a task after setup. Keep everyday commands, operands and observable effects in
  `src/cli/help.ts` and the English and Japanese quickstarts. Verify each with no extra flags.
- **T2** covers supported options, automation, setup and recovery. Put these in Advanced and the
  relevant command's `--help`. Before adding an option, identify two cases requiring different
  choices. Prefer an existing input or project setting when it already expresses the choice.
- **T3** is implementation only, with no behavior or compatibility guarantee. Put new private
  workspace modules under `src/internal/` in their package and use relative imports within it.
  Keep them out of barrels, public help, examples and references. Existing published imports
  and flags need a compatibility review before removal.
- Parse arguments, resolve paths, perform I/O and map results to exit codes at the CLI boundary.
  Domain policy accepts data and returns typed outcomes. See `src/vrt/policy.ts`, `src/cli/report-status.ts` and
  the [v0.29.0 interface review](../docs/reports/2026-12-18-interface-tiers.md).

## Package Layout

This repository is a pnpm workspace.

| Path | Contents |
|------|----------|
| `packages/vlmkit-judge/` | **Pure judges** (`judgeComposition`, `judgeColorRoles`, `judgeDesignPolicy`, the 15 `check integrity` judges, both `--allow` parsers, `UsageError`): snapshot in, findings out. Zero deps, no DOM / Playwright / `node:*` — `purity.test.ts` enforces it, `scene-graph.test.ts` judges a non-DOM game menu. The bottom layer (`judge ← core ← capture ← markup`); markup re-exports every moved symbol from its old path. `scene.ts` is the **scene contract** — the image-mode `--elements` JSON as `SceneElement`, plus `sceneFromTree` (engine-style local coordinates) and adapters to integrity, composition, colour and design — each reachable as `--elements` on its gate (`check color` reads `role: field | link | button`; `check design` groups by any `role`; `check composition` reads boxes, `heading`, font, and background / border / radius as a group's painted edge; `check copy` sorts drawn strings with the page's invisible-reason classes from `opacity` / `color` / `background`, the judgement itself in `copy.ts`); `integrity-image.ts` is only its file-reading half. `a11y-tree.ts` is the second contract, for what a platform *announces* rather than paints — `vlmkit-a11y/1`, judged by `check a11y tree` with contrast read from the frame's pixels. `color.ts` is the page's colour arithmetic as pure functions, and `vlmkit-markup/src/contrast-parity.test.ts` holds the two to each other (functions over a grid, and the real `COLLECT_TEXT_CONTRAST` vs the scene adapter on one page). Rule: the collector resolves colours, the judge composites and measures. Both DOM contrast collectors follow it: `COLLECT_TEXT_CONTRAST` ships `TextContrastSample`s (colour, background layers, opacity, font) to `textContrastCandidates`, and `COLLECT_COLOR_ROLES` ships `ControlSample` / `LinkSample` to `controlBoundary` / `linkCue`; each move was proven by byte-identical `--json` on 15-16 pages. `pbt.ts` is the property-based search (seeded generator, greedy shrink, failing-interval bisection, ddmin) and `responsive.ts` the viewport space it searches for `check responsive` — both pure, both usable for any property with an async oracle. `frames.ts` is the `vlmkit-frames/1` contract and its time grammar, and `storyboard.ts` segments such a sequence into states and events over any `FramePixels` (`snapshot storyboard`); `flash.ts` and `flash-motion.ts` are WCAG 2.3.1's arithmetic over one (`check flash`). Plan for the rest of the split: `docs/design/package-decomposition.md`. |
| `packages/vlmkit-core/` | Image / CSS / DOM / a11y diff engine + shared types and CLI helpers. No Playwright or AI deps required to import core types. |
| `packages/vlmkit-core/src/plugin/` | **Gate plugin runtime**: the contract (`defineGate` / `definePlugin`), rule tables and settings, the registry, and the core runner that owns `--help` / `--json` / `--advisory` / the run ledger / the exit code. Core never imports a gate — definitions are handed to it. |
| `packages/vlmkit-markup/src/gates/` | Gate definitions (`*.gate.ts`) + the main built-in plugin (`index.ts`) — 37 of the 39 gates. Wraps existing measurement code; adding a gate is `defineGate` + one line in `index.ts`. |
| `packages/vlmkit-capture/src/gates/`, `src/gates/` | The other two built-in plugins: `check crater` (capture) and `check perf` (app-side). Composed by `src/cli/gate-registry.ts` alongside any `vlmkit.config.json` `"plugins"`. |
| `packages/vlmkit-capture/` | Playwright / Crater capture infrastructure, viewport discovery, prescanner. |
| `packages/vlmkit-ai/` | VLM / LLM clients, reasoning pipeline, NLP helpers. |
| `packages/vlmkit-markup/` | VLM-driven markup tooling: component extract / from-image, design tokens, theme parity, i18n stress, palette, dep-graph, selector-heal, smoke-runner. |
| `packages/vlmkit-animation-eval/` | **Frame-sampled animation evaluator** (`runAnimationEval`): the measurement behind `vlmkit check animation` and `check integrity --timeline`'s clock. Depends on core, judge (pure: the frame format and the timeline instants) and Playwright; split out for the (since deleted) `vlmkit-anim eval`, and kept as the first evaluation tool usable without the rest of vlmkit. Also the frames half: `frames-capture.ts`. |
| `src/cli/` | CLI entry + router + workflow command implementations (split per-command under `cli/workflow/`). |
| `src/api/` | HTTP API server (deep-imports vlmkit-markup smoke-runner + experiments/css-challenge). |
| `src/experiments/` | migration, css-challenge, detection, benchmark, flaker. |
| `src/demo/` | Demo scripts. |
| `src/util/` | App-side helpers (agent, goal-runner, skill, perf, integration tests). |
| `src/vrt/snapshot/`, `src/vrt/compare/` | Baseline / snapshot / flipbook workflow. |

Cross-package imports use `@mizchi/vlmkit-<pkg>/<path>.ts` or the curated barrel `@mizchi/vlmkit-<pkg>`. Within a package, use relative imports. The barrel excludes Playwright-bound and CLI-entry modules — deep-import those. (This line said `@mizchi/vrt-<pkg>`, which no package has been called since 0.6 — an import written from it does not resolve.)

**Toolchain: Vite+ (`vite-plus`, `vp`).** One `vite.config.ts` holds the test config (`vp test`, Vitest 5),
every library build (`vp pack`, tsdown 0.23) and the lint / format settings. Tests import from
`vite-plus/test`, which re-exports Vitest itself, so it throws on import outside the runner just as
`vitest` did. Run one file with `pnpm exec vp test run <path>`. `pnpm-workspace.yaml` overrides `vite`
and `vitest` to the copies Vite+ bundles; bump them together with `vite-plus`: the `vite` alias is
`npm view vite-plus@<version> dependencies.vite`, the `vitest` pin is `pnpm exec vp toolchain vitest`
after the install. Things to know before changing it:

- **The toolchain is mise + Vite+, not Nix** (since 2026-11-27). `mise.toml` pins node 24, pnpm 10,
  pkspec, pkfire (`pkf`), pkl, apm and ast-grep; `mise install` gives all of them. There is no
  `.envrc` / direnv: mise's `[env]` loads `.env.local` (the API keys). CI gets Node.js and
  pnpm from `voidzero-dev/setup-vp` (pinned by SHA; `node-version: 24`, pnpm from `packageManager`),
  except `publish.yml`, which stays on `actions/setup-node` for npm Trusted Publishing, and
  `spec-gate.yml`, which installs pkspec / pkfire / pkl with `jdx/mise-action`. `moon` and `ffmpeg`
  are not in mise.toml: MoonBit has no mise backend, and ffmpeg is the user's own on purpose.
- **`pnpm typecheck` is `vp check --no-fmt --no-lint src packages examples/gate-plugin`**: tsrs, the
  TypeScript 7 checker Vite+ bundles, 0.35s against tsc's 7s, on the same 743 files tsconfig.json
  includes. Two things measured moving it: tsrs checks every file the linter visits, not
  tsconfig's `include` (66 errors in skill templates and example specs), so the paths are passed;
  and `vp run` does not expand globs (`packages/*/src` read 223 files), so `packages` is passed
  whole and `packages/vlmkit-heal/smoke/**` (never in tsconfig, stale against `HealDeps`) is in
  `lint.ignorePatterns`. The `typescript` dependency stays 6.x: `vlmkit-generate` parses with the
  compiler API, and TypeScript 7's package exports only `version.cjs` and `unstable/*`.
- **The root justfile is gone; its tasks are `vp run <task>`** (`run.tasks` in vite.config.ts:
  `jev-plan`, `jev-check`, `verify-skill-package`, `smoke-skill-installers`; `sync-skill-package` was
  `pnpm sync:skills` already). The bench / demo / migration runners stay in `Taskfile.pkl` (`pkf run`).

- **A `vp pack --filter` string matches a config's `name` or its `cwd` exactly.** A `/regex/` given
  on the command line matched nothing and exited 0 with no `dist/`. So the root build is
  `vp pack --filter .` (the three configs whose cwd is the root), and each package's own `build`
  is `vp pack --filter @mizchi/<name>`. `vp pack` has no `--config`, so all twelve builds live in
  that one `pack` list.
- **pnpm stays 10.** `vp migrate` pins pnpm 12 through `devEngines`, even with
  `VP_PACKAGE_MANAGER=pnpm@10…` set. It also runs Oxfmt over every file it rewrites, which turned an
  import rename into 24,568 changed lines. The migration was redone by hand for that reason. Never
  run `vp migrate` on this repository to "update" Vite+: bump the versions instead.
- **Formatting is enforced: run `pnpm fmt` before committing.** The `format` workflow runs `pnpm fmt:check`
  (`vp fmt --check`) on every PR and fails on any file Oxfmt would change. The scope is TS/JS only.
  `fmt.ignorePatterns` in vite.config.ts leaves out Markdown, JSON, HTML, CSS, YAML, the browser
  scripts of the judged pages (`examples/sites/*/`, the landing page's `app/content/preferences/scenarios.js`,
  solitaire's `game.js`) and `design-runs/`. Their bytes are compared elsewhere (fresh renders,
  fixture copies, judgment rounds), so formatting them would turn a style change into a behaviour
  change. `vp lint`'s rules are configured but not yet enforced (its type-aware path is: typecheck above).
- **`clearMocks: false` and `deps.resolveDepSubpath: true` keep the Vitest 4 / tsdown 0.21 behaviour**, and
  the comment beside each says how to drop it. With them, `vp pack` emits the same files with the same
  exported names as tsdown 0.21 did. The JavaScript differs only by `/* @__PURE__ */` notes and constant
  folding, and the declarations only by inline `export` instead of a trailing export list.

Run tests for a single package: `pnpm --filter @mizchi/vlmkit-core test`. From repo root, `pnpm test` runs all. **Editing a `packages/*/src` file and then running the CLI shows the OLD behavior**: `@mizchi/vlmkit-*` resolves through `exports` to `dist/*.mjs`, so `pnpm build` has to run in between (and never pipe its output to `head` — SIGPIPE leaves a half-deleted `dist/`).

Run `pnpm test:mutation` for pure calculations or add `--since origin/main` to check changed code and tests.
`tsconfig.mutation.json` lists the source files. Each runs with its adjacent `.test.ts` and needs no build,
browser or API key. See the [mutation testing report](../docs/reports/2026-12-19-mutator.md) for scope,
timings and how to review an undetected change.

The `vlmkit-markup` markup-core tests build MoonBit sources on demand and need the `moon` CLI. The module file is `moon.mod`, not `moon.mod.json`: CI installs the latest `moon`, and a release between 2026-10-11 and 2026-10-12 refuses the JSON form (`moon fmt` migrates it, but also reformats every `.mbt`; take only the `moon.mod` it writes). If tests fail with `spawnSync moon ENOENT`, add it to PATH first (it is often installed but not on PATH in sandboxes): `export PATH="$HOME/.moon/bin:$PATH"`. If it is not installed at all: `curl -fsSL https://cli.moonbitlang.com/install/unix.sh | bash`. Without it ~138 tests fail on the toolchain rather than on anything real, so install it before trusting a red suite.

**After editing anything under `.claude/skills/`, run `pnpm sync:skills`.** The content lives there once and is copied into two installer packages (`skills/vlmkit/workflows/`, `.apm/skills/vlmkit/`); `tests/skill-package.test.mjs` fails if the three drift, and hand-editing a copy is the wrong repair.

There are **three** publication routes and still only those **two** copies. The third is the Claude Code plugin marketplace, `.claude-plugin/marketplace.json`, whose one plugin's `source` is `./skills/vlmkit` — the package the npm installer already publishes. So it adds no third copy and nothing new for `pnpm sync:skills` to remember; `tests/skill-package.test.mjs` asserts that (the plugin root holds `SKILL.md` and no `skills/` subdirectory, which is what makes it a single-skill plugin needing no `plugin.json`). A new directory under `.claude-plugin/` would be a fourth copy and is the wrong repair for anything. The manifest deliberately carries no `version`: with a relative source in a git-hosted marketplace, update detection falls back to the commit SHA, so every skill edit ships — pinning a version would hide edits until someone bumped it, and `package.json`'s version is the CLI's, not the skills'.

**Commands invoked from `.github/workflows/` are checked by `tests/workflow-commands.test.mjs`.** Renaming or removing a CLI verb fails that test rather than a 15-minute browser job — or, worse, than nothing at all when the workflow step ends in `|| true`.

## Releasing to npm (`.github/workflows/publish.yml`)

```bash
node scripts/publish-npm.mjs --dry-run      # pack all 10 public packages, npm publish --dry-run; no credential needed
git tag v0.23.0 && git push origin v0.23.0  # the release: publish.yml runs the script with --tag
```

npm **Trusted Publishing** (OIDC): no token exists anywhere, and each package's trusted publisher on
npmjs.com names this repo and `publish.yml`. The script refuses a tag that is not the packages' one
version, packs with pnpm (a tarball still holding a `workspace:` range stops the run before the first
publish) and publishes dependencies first (`judge` → … → the root CLI); a version already on npm is
skipped, so a failed run is re-run as is. A trusted publisher can only be added to a package that
exists, so **a new package's first version is published by hand** — `@mizchi/vlmkit-judge` was the
case at 0.23.0.

## Documentation Structure

| File | Contents |
|---------|------|
| `docs/features.md` | **Every command, one line each**, grouped by the question it answers; `tests/features-doc.test.mjs` fails when a gate, a dispatcher leaf or a top-level verb is missing, or the gate / rule counts drift |
| `docs/README.md` | Index of every document under `docs/`: reference, design (landed) and history; the same test fails when a doc is not listed |
| `docs/a11y-tree.md` | **Accessibility with no DOM**: the `vlmkit-a11y/1` contract (role / name / rect / states / actions + frame), `scan a11y`'s Flutter web and Android collectors, `check a11y tree`'s four rules, and how a collector for another platform writes the file |
| `docs/markup-assist.md` | Context-free guide to the deterministic markup gates (CLI / MCP / skill install, task routing, done-condition recipes) |
| `docs/cli-reference.md` | Advanced CLI reference, examples, workflows, HTTP and TypeScript APIs |
| `docs/configuration.md` | Setup detail moved out of README (install, MCP/skill, env vars, snapshot/CI config, agent setup) |
| `docs/knowledge.md` | Accumulated experiment findings (detection rates, VLM comparisons, fix patterns, etc.) |
| `docs/api-design.md` | CLI / library API design |
| `docs/reports/2026-08-06-gate-rule-cost-bench.md` | Measured gate/rule execution cost: where a ruleset's time goes, why per-rule cost is attributed rather than isolated, why suppression saves nothing |
| `docs/authoring-gates.md` | **User-facing how-to for adding a metric**: the contract field by field, choosing severities/categories, reading project config, browser measurement, testing, publishing. Runnable examples in `examples/gate-plugin/` |
| `docs/design/package-decomposition.md` | **Splitting vlmkit by layer** (collector / pure judge / driver / loop / diagrams): what was measured, phase 1 (`vlmkit-judge`) and the proposed phases 2-5 |
| `docs/design/gate-plugin-architecture.md` | Gate plugin contract, rule settings, the 39 gates + 259 rules, behavior changes, what is deliberately not a gate |
| `docs/design/moonbit-boundary.md` | **TS ↔ MoonBit boundary**: what the positional FFI costs (61 commands, 233 args, 2 duplicated dispatch tables), the JSON boundary that replaces it for new logic, how to add a command, and which pure logic belongs in MoonBit versus which deliberately does not |
| `docs/crater-css-status.md` | Crater CSS rendering verification status |
| `docs/reset-css-comparison.md` | Reset CSS domain knowledge |
| `docs/reports/` | Individual experiment reports (dated) |
| `TODO.md` | Done / Evaluation / Backlog |
