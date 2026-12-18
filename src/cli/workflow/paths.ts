import { readdir } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { readEnv } from "@mizchi/vlmkit-core/project-config.ts";

/**
 * Shared paths for `vlmkit workflow` commands.
 *
 * - `HARNESS_ROOT` is the installed vlmkit package root (used to locate
 *   `e2e/vlmkit-capture.spec.ts` — the name here said `vrt-capture.spec.*`,
 *   which is what `workflow.ts` looked for while both commands were dead, so
 *   this comment is kept honest deliberately).
 *   Resolved by walking up from the CLI entry until a `package.json` is
 *   found, so it works in both the source layout (`src/cli/vlmkit.ts`) and
 *   the bundled CLI (`dist/vlmkit.mjs`).
 * - `PROJECT_ROOT` is the *target* project — where baselines, snapshots,
 *   output, and report files land. Overridable via `VLMKIT_PROJECT_ROOT`;
 *   defaults to the caller's cwd.
 *
 * The two were previously conflated under a single project-root setting, which
 * broke for the packaged CLI: `paths.ts` sat several directories deep
 * and `resolve(import.meta.dirname, "..", "..", "..")` skipped past
 * the package root after tsdown flattened everything into `dist/`.
 */

function findHarnessRoot(): string {
  const start = process.argv[1] ? resolve(process.argv[1]) : fileURLToPath(import.meta.url);
  let dir = dirname(start);
  for (let i = 0; i < 12; i++) {
    if (existsSync(join(dir, "package.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // Fallback: this file's grandparent (source layout: src/cli/workflow → src/cli → src → repo)
  return resolve(fileURLToPath(import.meta.url), "..", "..", "..", "..");
}

export const HARNESS_ROOT = findHarnessRoot();
export const PROJECT_ROOT = resolve(readEnv("PROJECT_ROOT") ?? process.cwd());

export const BASELINES_DIR = join(PROJECT_ROOT, "baselines");
export const SNAPSHOTS_DIR = join(PROJECT_ROOT, "snapshots");
export const OUTPUT_DIR = join(PROJECT_ROOT, "output");
export const REPORT_PATH = join(PROJECT_ROOT, "vrt-report.json");
export const EXPECTATION_PATH = join(PROJECT_ROOT, "expectation.json");
export const SPEC_PATH = join(PROJECT_ROOT, "spec.json");

export async function listFiles(dir: string, suffix: string): Promise<string[]> {
  try {
    const entries = await readdir(dir);
    return entries.filter((e) => e.endsWith(suffix));
  } catch {
    return [];
  }
}
