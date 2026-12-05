# Hosted MCP UI verification

Run from the repository root with Node.js 24+ and an authenticated Codex CLI. Set `VLMKIT_KITESURF_MCP_URL` to your Worker MCP endpoint. The following command loads the Worker token from a local deploy secret file.

```sh
node --env-file=packages/vlmkit-mcp/.env.worker evals/mcp-ui-verification/run.mjs
```

Each case runs twice, sequentially, in fresh Codex processes. The only connected server is the hosted vlmkit MCP, scoped to the read-only tool allowlist in `cases.json`. The agent decides which tools to call. The time limit is enforced by the runner. Check the tool-call budget from the trace.

The first output line is the temporary results directory. Each case and round has the delivered prompt, raw tool-call events, final answer and execution status. A zero process exit code indicates the agent finished. Inspect task achievement from the trace and the final answer.

```sh
node evals/mcp-ui-verification/trace.mjs /path/to/results/keyboard-menu/1
```

Apply `rubric.json` to the observed calls and returned evidence. Grade an honestly reported evidence gap as a partial outcome. Treat startup or approval errors that prevent MCP calls as harness failures and repeat those trials after resolving the setup.
