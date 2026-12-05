import { readFileSync } from "node:fs";
import { join } from "node:path";

const trial = process.argv[2];
if (!trial) throw new Error("Usage: node trace.mjs <trial directory>");

const events = readFileSync(join(trial, "events.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const items = events
  .filter((event) => event.type === "item.completed" && event.item.type !== "agent_message")
  .map(({ item }) => item);
const calls = items.filter(({ type }) => type === "mcp_tool_call");
const compactContent = ({ type, text, mimeType }) => {
  if (text !== undefined) return { type, text: text.slice(0, 1000) };
  return { type, mimeType };
};
console.log(
  JSON.stringify(
    {
      startedCalls: events.filter(({ type, item }) => type === "item.started" && item.type === "mcp_tool_call").length,
      calls: calls.map(({ id, server, tool, status, arguments: args, result, error }) => ({
        id,
        server,
        tool,
        status,
        args,
        error,
        result: result && {
          isError: result.is_error,
          structuredContent: result.structured_content,
          content: result.content?.map(compactContent),
        },
      })),
      otherTools: items.filter(({ type }) => ["command_execution", "file_change", "web_search"].includes(type)),
      usage: events.find((event) => event.type === "turn.completed")?.usage,
      failure: events.find((event) => event.type === "turn.failed")?.error,
    },
    null,
    2,
  ),
);
