import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { source, trialsPerCase, toolCallBudget, timeoutSeconds, readOnlyTools, cases } = JSON.parse(
  readFileSync(new URL("./cases.json", import.meta.url), "utf8"),
);
const endpoint = process.env.VLMKIT_KITESURF_MCP_URL?.trim();
if (!endpoint) throw new Error("Set VLMKIT_KITESURF_MCP_URL for the hosted endpoint");
if (!process.env.VLMKIT_MCP_TOKEN?.trim()) throw new Error("Set VLMKIT_MCP_TOKEN for the configured endpoint");

const flags = [
  "exec",
  "--skip-git-repo-check",
  "--ignore-user-config",
  "--ephemeral",
  "--sandbox",
  "read-only",
  "--disable",
  "shell_tool",
  "--disable",
  "unified_exec",
  "--disable",
  "apps",
  "--disable",
  "multi_agent",
  "--disable",
  "multi_agent_v2",
  "--model",
  "gpt-6.2-sol",
  "-c",
  'approval_policy="never"',
  "-c",
  'web_search="disabled"',
  "-c",
  "project_doc_max_bytes=0",
  "-c",
  'model_reasoning_effort="low"',
  "-c",
  `mcp_servers.vlmkit.url=${JSON.stringify(endpoint)}`,
  "-c",
  'mcp_servers.vlmkit.bearer_token_env_var="VLMKIT_MCP_TOKEN"',
  "-c",
  `mcp_servers.vlmkit.enabled_tools=${JSON.stringify(readOnlyTools)}`,
  "-c",
  'mcp_servers.vlmkit.default_tools_approval_mode="approve"',
  "-c",
  "mcp_servers.vlmkit.required=true",
  "-c",
  "mcp_servers.vlmkit.tool_timeout_sec=40",
  "--json",
];
const run = mkdtempSync(join(tmpdir(), "vlmkit-mcp-eval-"));
const workspace = mkdtempSync(join(tmpdir(), "vlmkit-mcp-executors-"));
const cliVersion = spawnSync("codex", ["--version"], { encoding: "utf8" });
if (cliVersion.status !== 0) throw new Error("Could not run codex --version");
writeFileSync(
  join(run, "run.json"),
  JSON.stringify(
    {
      endpoint,
      source,
      cliVersion: cliVersion.stdout.trim(),
      flags,
      trialsPerCase,
      toolCallBudget,
      timeoutSeconds,
    },
    null,
    2,
  ),
);
console.log(run);

for (let round = 1; round <= trialsPerCase; round++) {
  for (const { id, task } of cases) {
    const evidence = join(run, id, String(round));
    mkdirSync(evidence, { recursive: true, mode: 0o700 });
    const cwd = mkdtempSync(join(workspace, "trial-"));
    const prompt = `You are a fresh evaluator of a hosted UI. Target: ${source}

${task}

Use only the vlmkit MCP tools for observations. The page is read-only. Do not access source, the browser outside MCP, or any other network or filesystem tools. Use at most ${toolCallBudget} MCP calls, including retries. The MCP tool list and their descriptions are the supplied interface.

Write a short report with each requested outcome, the evidence from an actual tool response (name and exact selector or returned value), and any unknowns. Describe obstacles and the retry count. If the interface cannot establish something, describe the missing capability without assuming what the page does.`;
    writeFileSync(join(evidence, "prompt.md"), prompt);
    const events = openSync(join(evidence, "events.jsonl"), "w", 0o600);
    const errors = openSync(join(evidence, "stderr.log"), "w", 0o600);
    const start = Date.now();
    let child;
    try {
      child = spawnSync("codex", [...flags, "-o", join(evidence, "answer.md"), "-"], {
        cwd,
        input: prompt,
        stdio: ["pipe", events, errors],
        timeout: timeoutSeconds * 1000,
      });
    } finally {
      closeSync(events);
      closeSync(errors);
    }
    const promptSha256 = createHash("sha256").update(prompt).digest("hex");
    writeFileSync(
      join(evidence, "trial.json"),
      JSON.stringify(
        {
          id,
          round,
          promptSha256,
          durationMs: Date.now() - start,
          exitCode: child.status,
          signal: child.signal,
          error: child.error?.code ?? null,
        },
        null,
        2,
      ),
    );
    if (child.status !== 0) process.exitCode = 1;
    console.log(`${id} ${round}: ${child.error?.code ?? child.status} (${Math.round((Date.now() - start) / 1000)}s)`);
  }
}
