# CLI and API review of vlmkit 0.29.0

Reviewed at `7d7b4149`. The three everyday tasks below are a product choice based
on the existing quickstart and available defaults. There is no usage telemetry
in this review.

## Findings in priority order

1. **CI can reject an allowed change.** The reference combined
   `--fail-on-diff` and `--max-diff-ratio 0.01`. Each check can fail a run.
   Changing a heading in a local HTML fixture changed 873 of 1,152,000 desktop
   pixels (0.08%). The ratio alone exited 0. Adding the strict check exited 1.
   The guide now presents these as alternatives. New-baseline policy stays
   independent because the first capture writes files even on failure.
2. **Choosing a command required knowing the catalog.** The old first screen
   named 23 of 28 top-level commands and showed no complete task. It omitted
   `bench`, `manifest`, `migration`, `report` and `skill`. The snapshot usage
   mixed five operations and omitted another five. Keep the default path small
   and check the Advanced index against the dispatcher.
3. **Adding a file could publish an API.** The CLI package has three explicit
   entry points. Nine published workspace libraries and one private workspace
   package also have wildcard subpath exports. A reserved private directory now
   lets maintainers opt out. Modules outside it and symbols re-exported from
   public barrels still need review. Removing existing deep imports would
   affect other workspace packages and documented consumers. After the change,
   Node resolved all 349 tested module paths to the expected files and rejected
   a private probe in each of the ten packages.
4. **File resolution and failure policy shared a CLI module.** With an explicit
   working directory, capture and stability resolved local inputs against the
   process directory while output used the supplied directory. A regression
   test now checks both. The snapshot policy returns typed failures, leaving
   filesystem access, messages and exit codes to the CLI.

## What a caller chooses

| Task | Everyday input and result | Advanced decisions |
|---|---|---|
| Find defects | `check integrity page.html` → verdict, element and widths | Login state, navigation, custom widths, JSON and run recording |
| Track a page | `snapshot page.html` → first baseline, then differences | Storage location, review and approval, masks, CI failure policy |
| Compare files | `diff png before.png after.png` → pixel count and heatmap | Sensitivity, ignored regions, JSON and optional paid analysis |

For example, `snapshot page.html --output .vlmkit/snapshots` becomes
`snapshot page.html` in a project with that `outputDir` configured. That choice
moves to setup. Omitting it in an existing project without that configuration
would select a different baseline directory. Keep the original path until the
project default matches. No command or option was retired in this pass.

## Library callers

The root and `/client` imports resolve to the same `VrtClient`. Keep the
two HTML strings as the everyday inputs to `compareHtml`. A caller can
branch on `result.status` and inspect per-viewport ratios on failure.
Request objects, viewport overrides, thresholds and the Playwright adapter
belong in Advanced. The [client example](../cli-reference.md#typescript-client)
returned `fail` at three widths against the local API handler. The SDK
already returns structured data, so the CLI's output switches have no role here.

## Where to simplify next

- `check` alone has **32** leaves. Use `check auto --plan` when a caller needs
  help choosing checks. Keep a predictable fixed check for the daily verdict.
  Automatically running a changing set would change cost and the meaning of success.
- The **39** built-in gates declare **316** non-positional inputs with **126**
  distinct names, before shared flags. `--timeout` and `--wait-until` each
  occur on 33 gates and `--har` on 32. Evaluate a shared project navigation
  default before introducing another per-gate spelling. Preserve per-run
  overrides, explicit replay targets and performance measurement exceptions.
- `check integrity` has 15 local options plus 8 shared controls and help.
  Its image and element inputs form a separate mode. Group them together
  in the detailed help before considering a new verb. Keep one supported
  spelling in examples where aliases exist, such as `snapshot --output`.
- Snapshot accepts some options even when the selected operation ignores
  them. Scoped help reduces accidental use. Audit scripts before making an
  ignored option an error. Changing the parser would break such calls.

## Measurement scope

The index counts 19 direct commands and 9 distinct groups. The groups cover
28 dispatcher leaves and 39 registered gates. Nested operations on direct
commands such as `snapshot approve` are outside that leaf count. Counts exclude
project plugins. Reproduce the gate counts after building the workspace.

```js
// Run as a Node.js module from the checkout root.
import { loadGateRegistry } from "./src/cli/gate-registry.ts";
const registry = await loadGateRegistry({ builtinsOnly: true });
const gates = registry.list().map(({ gate }) => gate);
const flags = gates.flatMap(gate => gate.inputs.filter(i => i.positional === undefined));
console.log(gates.length, flags.length, new Set(flags.map(i => i.name)).size);
```
