# Documentation index

## Start here

[Check a page, track visual changes, or compare screenshots](../README.md#when-to-use-what)
with the default settings. [日本語](./ja/README.md)

For a longer introduction, see [English](./introduce.md) or [日本語](./introduce.ja.md).

## Advanced

These guides cover supported options, automation and extensions. For the
exact options in your installation, run `vlmkit <command> --help`.

| Doc | What it is |
|---|---|
| [`features.md`](./features.md) | Commands grouped by the question they answer |
| [`markup-assist.md`](./markup-assist.md) | Choosing checks, interpreting results and deciding when to stop |
| [`cli-reference.md`](./cli-reference.md) | CLI examples, HTTP endpoints and TypeScript entry points |
| [`configuration.md`](./configuration.md) | Install, MCP and skill setup, environment variables, snapshot and CI config |
| [`a11y-tree.md`](./a11y-tree.md) | The `vlmkit-a11y/1` contract for apps with no DOM, and how to write a collector |
| [`authoring-gates.md`](./authoring-gates.md) | Adding a gate of your own: the contract field by field, testing, publishing |
| [`knowledge.md`](./knowledge.md) | Accumulated findings: detection rates, model comparisons, fix patterns |
| [`reports/`](./reports/) | Dated experiment and evaluation reports, the evidence behind the numbers elsewhere |
| [`crater-css-status.md`](./crater-css-status.md) | Which CSS the Crater renderer supports |
| [`reset-css-comparison.md`](./reset-css-comparison.md) | Reset CSS domain notes used by the migration VRT |
| [`SPEC.md`](./SPEC.md) | The test-spec checklist (pending and active cases) |

## Design (landed)

Design notes and history below record implementation decisions. They may
describe older versions and carry no behavior or compatibility guarantees.

| Doc | What it is |
|---|---|
| [`design/gate-plugin-architecture.md`](./design/gate-plugin-architecture.md) | The gate contract, rule settings, and the table of all gates and their rule counts |
| [`design/package-decomposition.md`](./design/package-decomposition.md) | Splitting vlmkit by layer (collector / pure judge / driver / loop) |
| [`design/moonbit-boundary.md`](./design/moonbit-boundary.md) | The TypeScript ↔ MoonBit boundary, and what belongs on each side |
| [`design/composition-metrics.md`](./design/composition-metrics.md) · [`design/design-policy-metrics.md`](./design/design-policy-metrics.md) | Why `check composition` and `check design` measure what they do, and the metrics rejected |
| [`design/creative-markup-eval.md`](./design/creative-markup-eval.md) | Evaluating markup with no reference: the scenario behind `check integrity` |
| [`design/generated-asset-eval.md`](./design/generated-asset-eval.md) | The slot contract behind `check asset` |
| [`design/mcp-and-agent-expansion.md`](./design/mcp-and-agent-expansion.md) | MCP exposure (part A, landed) and the verified browser agent (part B, now `vlmkit act`) |
| [`heal-loop-design.md`](./heal-loop-design.md) | `@mizchi/vlmkit-heal`: the selector and markup repair loop |
| [`crater-breakpoint-discovery-design.md`](./crater-breakpoint-discovery-design.md) | Breakpoint discovery through Crater |
| [`flaker-integration-design.md`](./flaker-integration-design.md) | Running vlmkit under flaker / metric-ci |
| [`spec-to-playwright-skill-design.md`](./spec-to-playwright-skill-design.md) | The `spec-to-playwright` skill |
| [`ui-contract-dsl-moonbit-renderer.md`](./ui-contract-dsl-moonbit-renderer.md) | UI Contract IR as the design target (`contract introspect / validate / scaffold`) |

## History

| Doc | What it is |
|---|---|
| [`architecture.md`](./architecture.md) · [`project-structure-diagram.md`](./project-structure-diagram.md) | The layout as of 2026-05 (marked as such at the top) |
| [`api-design.md`](./api-design.md) | The pre-1.0 CLI / library API exploration (marked as such at the top) |
| [`migration-0.5.md`](./migration-0.5.md) | The 0.4.x → 0.5.0 command reorganisation |
| [`heal-loop-plan.md`](./heal-loop-plan.md) · [`spec-to-playwright-skill-plan.md`](./spec-to-playwright-skill-plan.md) | Implementation plans for the two designs above, both carried out |
| [`vrt-review-design.md`](./vrt-review-design.md) | A model judging whether a failed `toHaveScreenshot` is acceptable: approved as a design, not built |
| [`feature-review.md`](./feature-review.md) | A review of the feature set as of 2026-05-19 (Japanese) |
| [`pipeline.md`](./pipeline.md) · [`research.md`](./research.md) | The early three-source diff pipeline and the research behind it |
| [`landmark-drilldown-design.md`](./landmark-drilldown-design.md) · [`markup-implementation-flow.md`](./markup-implementation-flow.md) · [`design-pattern-feasibility.md`](./design-pattern-feasibility.md) · [`blog-design-ai-flow.md`](./blog-design-ai-flow.md) | Notes from the 2026-05 AI-mock-to-markup dogfood (partly Japanese) |
