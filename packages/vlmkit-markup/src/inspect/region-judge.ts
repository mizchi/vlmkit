#!/usr/bin/env node
/**
 * Visual equivalence judge for residual regions (issue #88, item 4).
 *
 * Two measured failure classes sit OUTSIDE the composition/height gates:
 * a paragraph reflow that is visually equivalent but keeps one "extra"
 * alive (S9), and metric-fitting fixes that satisfy the extractor while
 * drifting from the design (Sonnet's letter-spacing 0.2px). Both need a
 * judgment call — "does this region LOOK the same?" — which is exactly
 * the kind of task vision is for and pixel math is not.
 *
 * The judge never trusts vision alone (gemini-2.5-flash returned
 * no-diff on a 6% palette shift, 05/23; `diff region` needed the
 * refutation gate, 06/08):
 *
 *   - The measured mean per-channel delta over the region is computed
 *     deterministically and is part of every verdict.
 *   - `--vlm`: a forced-choice SAME/DIFFERENT read of the pair crop is
 *     cross-checked against the measurement. DIFFERENT below the
 *     refutation floor is REFUTED (hallucinated difference); SAME above
 *     the contradiction ceiling is CONTRADICTED (missed difference).
 *     Only agreement produces a confident verdict.
 *   - Keyless: pair crops (A above B) are written for a second reader —
 *     the S9-fresh lesson applies here too: the reader must not be the
 *     author of the pixels being judged.
 *
 * CLI:
 *   vlmkit check equivalence <attempt.html|png> --target <png>
 *     --region "x,y,WxH" [--region ...] [--out <dir>] [--json]
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { PNG } from "pngjs";
import { appendRunLedger } from "@mizchi/vlmkit-core/run-ledger.ts";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "@mizchi/vlmkit-core/terminal-colors.ts";
import type { RuleView } from "@mizchi/vlmkit-core/plugin/contract.ts";
import { ruleTier } from "@mizchi/vlmkit-core/plugin/rule-tier.ts";

import { buildPairImage, measureRegionDelta, parseRegionSpec, type JudgeRegion } from "./region-measurement.ts";
export { buildPairImage, measureRegionDelta, parseRegionSpec, type JudgeRegion } from "./region-measurement.ts";

/** Mean per-channel delta below this refutes a VLM "different" claim. */
export const REFUTE_FLOOR = 3;
/** Mean per-channel delta above this contradicts a VLM "same" claim. */
export const CONTRADICT_CEILING = 25;

export type VlmAnswer = "same" | "different" | "unparseable";

/** Forced-choice extraction: first standalone SAME/DIFFERENT wins. */
export function parseVlmAnswer(text: string): VlmAnswer {
  const m = text.match(/\b(SAME|DIFFERENT)\b/i);
  if (!m) return "unparseable";
  return m[1]!.toLowerCase() as VlmAnswer;
}

export type JudgeOutcome =
  | "same" // agreement: VLM same + measurement quiet
  | "different" // agreement: VLM different + measurement loud enough
  | "refuted" // VLM different, measurement below the floor
  | "contradicted" // VLM same, measurement above the ceiling
  | "pending-review"; // keyless — a second reader owns the call

export interface RegionVerdict {
  region: JudgeRegion;
  measuredDelta: number;
  pairImage: string;
  vlmAnswer?: VlmAnswer;
  vlmEvidence?: string;
  outcome: JudgeOutcome;
}

/** The cross-check that keeps vision honest. */
export function judgeOutcome(answer: VlmAnswer, measuredDelta: number): JudgeOutcome {
  if (answer === "different" && measuredDelta < REFUTE_FLOOR) return "refuted";
  if (answer === "same" && measuredDelta > CONTRADICT_CEILING) return "contradicted";
  if (answer === "different") return "different";
  if (answer === "same") return "same";
  return "pending-review";
}

export const JUDGE_PROMPT =
  "The image stacks TWO renderings of the same page region: version A above the gray bar, version B below it. Decide if a careful human reviewer would accept them as visually equivalent. Answer with exactly one word first — SAME or DIFFERENT — then one sentence naming the concrete pixel evidence (a color, a position shift, a wrapped word, a missing element). Layout shifts of one text line and color changes are DIFFERENT; antialiasing-level noise is SAME.";

export interface RegionJudgeOptions {
  source: string;
  targetPath: string;
  regions: JudgeRegion[];
  outDir?: string;
  /** Injectable VLM read of one pair image; absent = keyless mode. */
  readPair?: (pairPng: Buffer) => Promise<string>;
}

export interface RegionJudgeReport {
  source: string;
  target: string;
  verdicts: RegionVerdict[];
}

async function loadSourcePng(
  source: string,
  viewport: { width: number; height: number },
): Promise<{ data: Uint8Array; width: number; height: number }> {
  if (/\.png$/i.test(source)) {
    const png = PNG.sync.read((await readFile(source)) as Buffer);
    return { data: png.data, width: png.width, height: png.height };
  }
  const { renderHtmlToPng } = await import("../component/page-compose.ts");
  // Viewport-bounded at the target's own dimensions — the same render
  // regime the composition gate judges, so region coordinates line up.
  return renderHtmlToPng(source, viewport.width, viewport.height);
}

export async function runRegionJudge(options: RegionJudgeOptions): Promise<RegionJudgeReport> {
  const target = PNG.sync.read((await readFile(options.targetPath)) as Buffer);
  const source = await loadSourcePng(options.source, { width: target.width, height: target.height });
  const outDir = options.outDir ?? join(dirname(resolve(options.source)), ".vlmkit-region-judge");
  await mkdir(outDir, { recursive: true });

  const verdicts: RegionVerdict[] = [];
  for (let i = 0; i < options.regions.length; i++) {
    const region = options.regions[i]!;
    const measuredDelta = measureRegionDelta(source, target, region);
    const pair = buildPairImage(source, target, region);
    const pairBuffer = PNG.sync.write(pair);
    const pairImage = join(outDir, `pair-${i + 1}.png`);
    await writeFile(pairImage, pairBuffer);

    if (options.readPair) {
      const raw = await options.readPair(pairBuffer);
      const answer = parseVlmAnswer(raw);
      verdicts.push({
        region,
        measuredDelta,
        pairImage,
        vlmAnswer: answer,
        vlmEvidence: raw.trim().slice(0, 300),
        outcome: judgeOutcome(answer, measuredDelta),
      });
    } else {
      verdicts.push({ region, measuredDelta, pairImage, outcome: "pending-review" });
    }
  }

  appendRunLedger({
    tool: "region-judge",
    source: options.source,
    target: options.targetPath,
    headline: {
      regions: verdicts.length,
      same: verdicts.filter((v) => v.outcome === "same").length,
      different: verdicts.filter((v) => v.outcome === "different").length,
      refuted: verdicts.filter((v) => v.outcome === "refuted").length,
      contradicted: verdicts.filter((v) => v.outcome === "contradicted").length,
      pending: verdicts.filter((v) => v.outcome === "pending-review").length,
    },
  });
  return { source: options.source, target: options.targetPath, verdicts };
}

export function formatRegionJudgeReport(report: RegionJudgeReport, rules?: RuleView): string {
  const lines: string[] = [];
  // The outcome IS the rule id here — `different`, `contradicted`, `refuted`, `pending-review`
  // are both, which is why the mapping is a lookup and not a decision. `../gates/equivalence.gate.ts`
  // emits the first two as suspect and the rest as warn.
  const tierOf = (outcome: string) =>
    ruleTier(rules, outcome, outcome === "different" || outcome === "contradicted" ? "suspect" : "warn");
  const offOutcomes = new Map<string, number>();
  lines.push(`${BOLD}${CYAN}vlmkit check equivalence${RESET}`);
  lines.push(`${DIM}source: ${report.source}${RESET}`);
  lines.push(`${DIM}target: ${report.target}${RESET}`);
  lines.push("");
  for (const v of report.verdicts) {
    const where = `(${v.region.left},${v.region.top}) ${v.region.width}x${v.region.height}`;
    const tier = v.outcome === "same" ? undefined : tierOf(v.outcome);
    if (tier === "off") offOutcomes.set(v.outcome, (offOutcomes.get(v.outcome) ?? 0) + 1);
    const color = v.outcome === "same" ? GREEN : tier === "off" ? DIM : tier === "warn" ? YELLOW : RED;
    const retuned =
      tier !== undefined &&
      tier !== "off" &&
      tier !== (v.outcome === "different" || v.outcome === "contradicted" ? "suspect" : "warn")
        ? ` ${DIM}[${v.outcome} re-tuned to ${tier}]${RESET}`
        : "";
    lines.push(
      `${where}: ${color}${v.outcome.toUpperCase()}${RESET} — measured mean channel delta ${v.measuredDelta.toFixed(2)}${retuned}` +
        (tier === "off" ? ` ${DIM}— NOT reported (${v.outcome} off)${RESET}` : ""),
    );
    if (v.vlmEvidence) lines.push(`  ${DIM}vlm: ${v.vlmEvidence}${RESET}`);
    if (v.outcome === "refuted") {
      lines.push(
        `  ${DIM}the measured pixels refute the VLM's difference claim (delta < ${REFUTE_FLOOR}) — treat as same${RESET}`,
      );
    }
    if (v.outcome === "contradicted") {
      lines.push(
        `  ${DIM}the measurement contradicts the VLM's same claim (delta > ${CONTRADICT_CEILING}) — re-read the pair image yourself${RESET}`,
      );
    }
    lines.push(`  pair: ${v.pairImage}`);
  }
  if (offOutcomes.size > 0) {
    const detail = [...offOutcomes].map(([outcome, n]) => `${outcome} x${n}`).join(", ");
    lines.push("");
    lines.push(
      `${DIM}${[...offOutcomes.values()].reduce((a, b) => a + b, 0)} region verdict(s) measured and NOT reported — rule turned off (${detail})${RESET}`,
    );
  }
  // `pending-review` off means the project accepts unjudged regions, so the block demanding a
  // human reader would be asking for work it has said it does not want.
  const pending =
    tierOf("pending-review") === "off" ? 0 : report.verdicts.filter((v) => v.outcome === "pending-review").length;
  if (pending > 0) {
    lines.push("");
    lines.push(
      `${BOLD}ACTION REQUIRED — keyless mode:${RESET} ${pending} pair image(s) need a reader. Version A is above the gray bar, B below. The reader must not be the author of the pixels being judged (S9-fresh: same-eyes review misses its own errors).`,
    );
  }
  return lines.join("\n");
}

/**
 * CLI entry removed: this module is measurement code now, not a command.
 * `check equivalence` is declared in `../gates/equivalence.gate.ts` and driven by the core runner
 * (`@mizchi/vlmkit-core/plugin/runner.ts`), which owns argument parsing,
 * `--json`, `--advisory`, the run ledger and the exit code.
 */
