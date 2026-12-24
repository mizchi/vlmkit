/**
 * Every `vlmkit` command a workflow invokes must still exist.
 *
 * Two CI jobs were running commands the CLI had removed:
 *
 *   - `vlmkit compare …` (renamed to `diff html` in 0.9.1) — the `compare` job
 *     failed with "Unknown command" and an empty artifact, which reads like a
 *     broken fixture rather than a stale workflow.
 *   - `vlmkit smoke …` (now `inspect smoke`) — that step ends in `|| true`, so
 *     it kept reporting success while running nothing at all. Worse than a
 *     failure: a green job that measures nothing.
 *
 * Neither is detectable from inside the CLI, and CI cannot detect it either
 * when the step swallows the exit code. So it is checked here, at unit-test
 * speed, against the real dispatcher.
 *
 * Scope, stated honestly: this catches an unknown *verb* (`compare`) and an
 * unknown *group leaf* (`smoke` under no group, `foo` under `inspect`), because
 * those are the two things the dispatcher rejects by name. It does NOT catch a
 * misspelled sub-mode a command parses itself — `snapshot stabilityy` would be
 * read as a URL. Flags and arguments are out of scope too; this is a command
 * existence check, not a workflow simulator.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vite-plus/test";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const workflowDir = join(repoRoot, ".github/workflows");
const CLI = join(repoRoot, "src/cli/vlmkit.ts");

/**
 * Command tokens are the words after `vlmkit.ts` up to the first flag, line
 * continuation, or shell metacharacter. Two tokens is the deepest the
 * dispatcher goes (`diff html`, `inspect smoke`, `check a11y contrast` is three
 * but no workflow invokes one), and taking more would start matching arguments.
 */
function extractCommands(yaml) {
  const found = new Set();
  for (const match of yaml.matchAll(/vlmkit\.ts\s+([^\n\\|&;>]*)/g)) {
    const tokens = [];
    for (const token of match[1].trim().split(/\s+/)) {
      if (!token || token.startsWith("-") || token.startsWith("$") || token.startsWith('"')) break;
      tokens.push(token);
      if (tokens.length === 2) break;
    }
    if (tokens.length > 0) found.add(tokens.join(" "));
  }
  return found;
}

async function workflowCommands() {
  const byCommand = new Map();
  for (const entry of await readdir(workflowDir)) {
    if (!entry.endsWith(".yml") && !entry.endsWith(".yaml")) continue;
    const yaml = await readFile(join(workflowDir, entry), "utf8");
    for (const command of extractCommands(yaml)) {
      const files = byCommand.get(command) ?? [];
      files.push(entry);
      byCommand.set(command, files);
    }
  }
  return byCommand;
}

/**
 * `--help` rather than a bare invocation: `vlmkit bench` with no arguments
 * would run a fifteen-trial benchmark. Every group and leaf answers `--help`
 * without doing work.
 */
function resolves(command) {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", CLI, ...command.split(" "), "--help"], {
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const unknown = output.match(/Unknown (?:command|\w+ subcommand): .*/);
  return { ok: unknown === null, reason: unknown?.[0] ?? "", output };
}

describe("workflow CLI invocations", { timeout: 300_000 }, async () => {
  const byCommand = await workflowCommands();

  it("finds the commands the workflows actually run", () => {
    // A guard on the extractor, not on the CLI. If a refactor breaks the regex
    // this file would silently check nothing and pass, which is the failure
    // mode it exists to prevent elsewhere.
    assert.ok(byCommand.size >= 5, `only extracted ${byCommand.size} commands: ${[...byCommand.keys()]}`);
    assert.ok(byCommand.has("diff html"), "expected the VRT compare job's command");
  });

  for (const [command, files] of byCommand) {
    it(`\`vlmkit ${command}\` resolves (${files.join(", ")})`, () => {
      const { ok, reason } = resolves(command);
      assert.ok(ok, `${files.join(", ")} runs \`vlmkit ${command}\`, but the CLI says: ${reason}`);
    });
  }
});

/**
 * Contexts GitHub rejects inside a job-level `env:` block.
 *
 * Learned the hard way: `${{ runner.temp }}` there makes the whole workflow file
 * invalid, and an invalid workflow file is nearly invisible. GitHub does not
 * report a syntax error on the PR — it creates a zero-second "failed" run with no
 * jobs, whose display name is the file path instead of the workflow's `name`. The
 * job simply never appears among the PR's checks, so nothing turns red that a
 * reader would connect to the file they just wrote. It cost two pushes to notice.
 *
 * The allowed set at that position is github / inputs / matrix / needs / secrets
 * / strategy / vars, so anything else is a validation error.
 *
 * Scope, stated honestly: this checks ONE position for this ONE class of error.
 * `actionlint` checks every position and much more, and is the right tool if
 * these files grow — this is the dependency-free guard for the specific mistake
 * that has already been made once.
 */
const CONTEXTS_ALLOWED_IN_JOB_ENV = new Set(["github", "inputs", "matrix", "needs", "secrets", "strategy", "vars"]);

/**
 * The `env:` mapping directly under a job, by indentation.
 *
 * A real YAML parse would be better, but the repo has no YAML dependency and
 * pulling one in for this would be a larger change than the check. Job-level
 * `env:` is at exactly four spaces in every file here (two for the job id, two
 * more for its keys), and a step's `env:` is deeper, so indentation separates
 * them unambiguously.
 */
function jobLevelEnvBlocks(yaml) {
  const blocks = [];
  const lines = yaml.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!/^ {4}env:\s*$/.test(lines[i])) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
      // Left the block once indentation returns to the job-key level or above.
      if (!/^ {6,}/.test(line)) break;
      blocks.push({ line: j + 1, text: line });
    }
  }
  return blocks;
}

describe("workflow expression contexts", async () => {
  const files = (await readdir(workflowDir)).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"));

  it("finds the job-level env blocks it is meant to check", async () => {
    // Same extractor guard as above: a parser that matches nothing passes
    // vacuously, which is the exact failure this file exists to prevent.
    let total = 0;
    for (const file of files) {
      total += jobLevelEnvBlocks(await readFile(join(workflowDir, file), "utf8")).length;
    }
    assert.ok(total > 0, "extracted no job-level env entries from any workflow");
  });

  for (const file of files) {
    it(`${file} uses only contexts allowed in a job-level env block`, async () => {
      const yaml = await readFile(join(workflowDir, file), "utf8");
      for (const { line, text } of jobLevelEnvBlocks(yaml)) {
        for (const match of text.matchAll(/\$\{\{\s*([a-zA-Z_][\w-]*)\s*\./g)) {
          const context = match[1];
          assert.ok(
            CONTEXTS_ALLOWED_IN_JOB_ENV.has(context),
            `${file}:${line} uses \${{ ${context}.… }} in a job-level env block.` +
              ` GitHub rejects the whole FILE for this, reporting a zero-second failed run with no` +
              ` jobs rather than an error. Allowed here: ${[...CONTEXTS_ALLOWED_IN_JOB_ENV].join(", ")}.` +
              ` For runner.temp, set the variable in a step via $RUNNER_TEMP and $GITHUB_ENV instead.`,
          );
        }
      }
    });
  }
});

/**
 * No workflow may run a vitest test file with `node --test`.
 *
 * This shipped THREE times. The suite moved to vitest on 2026-08-13, and every test file gained
 * `import { test } from "vitest"` — which throws on import outside the vitest runner
 * ("Vitest failed to find the current suite"). `deploy-pages.yml`, `heal-test.yml` and
 * `skill-package.yml` all still said `node --test`, so all three steps could not pass at all:
 *
 *   - deploy-pages was invisible because the workflow had not run since 2026-08-07, and
 *     `page.test.mjs`'s own assertion pinned the broken command in place.
 *   - heal-test and skill-package failed on the first PR that touched their paths, which is how
 *     this got found — after the deploy-pages one had already been "fixed" in isolation.
 *
 * Fixing the occurrence you found and not sweeping for siblings is the mistake this encodes. A
 * step that cannot run is worse than a missing step: the workflow claims the contract is verified.
 *
 * Matched on `run:` lines only, so a comment explaining why `node --test` is wrong does not trip
 * it — that exact false positive happened while writing the deploy-pages fix.
 */
describe("test runners in workflows", async () => {
  const files = (await readdir(workflowDir)).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"));

  for (const file of files) {
    it(`${file} does not run a vitest file with node --test`, async () => {
      const yaml = await readFile(join(workflowDir, file), "utf8");
      const offenders = yaml
        .split("\n")
        .map((line, index) => ({ line: index + 1, text: line }))
        .filter(({ text }) => /^\s*-?\s*run:.*\bnode\s+--test\b/.test(text));

      assert.deepEqual(
        offenders.map(({ line, text }) => `${file}:${line} ${text.trim()}`),
        [],
        `use \`pnpm exec vp test run <paths>\`. Every test file in this repo imports from vitest,` +
          ` which throws when imported outside its runner, so \`node --test\` cannot pass.`,
      );
    });
  }

  it("would catch a reintroduced node --test line", () => {
    // The extractor, proven against a sample rather than trusted: a regex that matches nothing
    // passes every file vacuously, which is the failure mode this whole file exists to prevent.
    const sample = [
      "      - run: node --test 'src/**/*.test.ts'",
      "      # `vitest run`, not `node --test` — a comment must not trip the rule",
      "        run: pnpm exec vp test run packages/vlmkit-heal/src",
    ];
    const matched = sample.filter((text) => /^\s*-?\s*run:.*\bnode\s+--test\b/.test(text));
    assert.deepEqual(matched, ["      - run: node --test 'src/**/*.test.ts'"]);
  });
});

/**
 * The workflow that runs the FULL suite must trigger on every root the suite reads.
 *
 * `pnpm test` was one step inside `vrt-compare.yml`'s `bench` job, so the unit
 * tests inherited whatever `paths:` that workflow declared for its own VRT
 * purposes. Four of the five roots `vite.config.ts` reads were missing from
 * it — `packages/**`, `tests/**`, `examples/**` and `worker/**` — so a PR
 * confined to any of them ran no unit tests at all. `packages/` alone holds 188
 * test files. The suite lives in `unit-tests.yml` now, which is also why this
 * check names no workflow: it finds whichever one runs a bare `pnpm test`, so
 * moving the step again cannot outrun it.
 *
 * Measured before fixing it: none of the previous 25 merged PRs actually hit
 * this, because every one that touched `packages/**` also touched `src/**` or
 * `fixtures/**` and was covered by coincidence. That is exactly why it needs a
 * test and not just a fix — the symptom is silence, and silence from a path
 * filter looks identical to "there was nothing to run".
 *
 * The required roots are DERIVED from the vitest config, not restated here, so
 * adding an `include` glob for a new directory fails this until the trigger
 * learns about it.
 *
 * Scope, stated honestly, in three parts.
 *
 * It checks that the root of each include glob appears as a `paths:` prefix. It
 * does not verify the glob depth (`packages/*​/src/**` is satisfied by
 * `packages/**`, which is correct but coarser), and it says nothing about
 * `push:` triggers or about workflows that run a subset of the suite on purpose
 * (`pnpm test:examples`, `vp test run <file>`).
 *
 * It covers where tests LIVE, not where their INPUTS live. 49 test files read
 * `fixtures/`, and no config names that directory, so `fixtures/**` is in the
 * trigger by hand rather than by derivation. Deriving input roots was tried and
 * rejected: the per-directory reference counts are fixtures 49, src 40,
 * packages 21, examples 17, docs 14, tests 10, skills 9, scripts 8 — a gradient
 * with no natural cutoff, so any threshold would be a free parameter tuned to
 * produce the answer already wanted, which measures nothing. (`docs/`,
 * `skills/` and `scripts/` are therefore uncovered by the full suite, as they
 * were before the split; `skill-package.yml` covers the last two in part.)
 *
 * And it cannot tell that a workflow runs the suite for a REASON. If the step
 * moves to a workflow whose trigger happens to be broad enough, this passes
 * while the coupling that caused the original bug is back.
 */
const vitestConfig = join(repoRoot, "vite.config.ts");

/** First path segment of each `include` glob — the directory a trigger has to name. */
async function suiteRoots() {
  const source = await readFile(vitestConfig, "utf8");
  const block = source.match(/include:\s*\[([^\]]*)\]/);
  assert.ok(block, "could not find the `include` array in vite.config.ts");
  const roots = new Set();
  for (const match of block[1].matchAll(/["']([^"']+)["']/g)) {
    const root = match[1].split("/")[0];
    if (root && !root.includes("*")) roots.add(root);
  }
  return roots;
}

/** Workflow files with a step running the BARE `pnpm test`, i.e. the whole suite, in one job or in shards. */
async function fullSuiteWorkflows() {
  const hits = [];
  for (const entry of await readdir(workflowDir)) {
    if (!entry.endsWith(".yml") && !entry.endsWith(".yaml")) continue;
    const yaml = await readFile(join(workflowDir, entry), "utf8");
    // `pnpm test:examples` and `pnpm exec vp test run <paths>` run a subset and
    // are not this invariant's business, so the match has to end at `test` — or go straight on to
    // `--shard=`, whose shards add up to the whole suite.
    if (/^\s*-?\s*(?:run:\s*)?pnpm test(?:\s+--shard=.*)?\s*$/m.test(yaml)) hits.push({ file: entry, yaml });
  }
  return hits;
}

/** The `paths:` entries under `on: pull_request:`, by indentation. */
function pullRequestPaths(yaml) {
  const lines = yaml.split("\n");
  const start = lines.findIndex((l) => /^ {4}paths:\s*$/.test(l));
  if (start === -1) return null;
  const paths = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const item = line.match(/^ {6}- ["']?([^"']+)["']?\s*$/);
    if (!item) break;
    paths.push(item[1]);
  }
  return paths;
}

describe("full-suite workflow triggers", async () => {
  const workflows = await fullSuiteWorkflows();
  const roots = await suiteRoots();

  it("finds the workflow that runs the whole suite, and the roots it must cover", () => {
    // Both extractors guarded: either one matching nothing would pass every
    // assertion below vacuously.
    assert.ok(workflows.length > 0, "no workflow runs a bare `pnpm test` — did the step move?");
    assert.ok(roots.size >= 3, `only derived ${roots.size} suite root(s): ${[...roots]}`);
    assert.ok(roots.has("packages"), "expected `packages` among the vitest include roots");
  });

  for (const { file, yaml } of workflows) {
    it(`${file} triggers on every root the suite reads`, () => {
      const paths = pullRequestPaths(yaml);
      assert.ok(paths && paths.length > 0, `${file} runs the full suite but declares no pull_request paths`);
      const missing = [...roots].filter((root) => !paths.some((p) => p === root || p.startsWith(`${root}/`)));
      assert.deepEqual(
        missing,
        [],
        `${file} runs \`pnpm test\` but its pull_request paths do not cover ${missing.join(", ")}.` +
          ` vitest reads those roots, so a PR confined to one of them would run no unit tests` +
          ` and report green. Add "<root>/**" to the paths list, or move the step to a workflow` +
          ` whose trigger covers the suite.`,
      );
    });
  }
});
