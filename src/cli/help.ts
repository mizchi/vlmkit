// Keep everyday calls independent of plugin discovery, configuration and browser I/O.
interface Task {
  command: string;
  operands: string;
  goal: string;
  effect: string;
}

const tasks: Task[] = [
  {
    command: "check integrity",
    operands: "<html-or-url>",
    goal: "Find broken layout on a page",
    effect: "Read the verdict and locations. By default, each run appends to .vlmkit/run-ledger.jsonl.",
  },
  {
    command: "snapshot",
    operands: "<html-or-url>",
    goal: "Compare a page with its baseline",
    effect:
      "The first run saves a baseline. Repeat to compare. Output defaults to test-results/snapshots/.\nDifferences alone exit 0. Runs are logged to .vlmkit/run-ledger.jsonl.",
  },
  {
    command: "diff png",
    operands: "<baseline.png> <current.png>",
    goal: "Compare two saved screenshots",
    effect: "Read the changed pixel count. Heatmaps go to test-results/png-diff/ by default.",
  },
];

function usage(task: Task): string {
  return `vlmkit ${task.command} ${task.operands}`;
}

export function rootHelp(): string {
  return [
    "vlmkit — frontend verification",
    "",
    ...tasks.map((task) => `${task.goal}\n  ${usage(task)}`),
    "",
    "Use -h in place of the inputs for a short description and output paths.",
    "Advanced: run `vlmkit help` for the command index.",
    "Run `vlmkit <command> --help` for subcommands, options, and examples.",
  ].join("\n");
}

export function taskHelp(tokens: string[]): string | undefined {
  if (tokens.at(-1) !== "-h") return;
  const task = tasks.find(({ command }) => {
    const words = command.split(" ");
    return tokens.length === words.length + 1 && words.every((word, i) => tokens[i] === word);
  });
  if (!task) return;
  return [usage(task), task.effect, `Advanced: vlmkit ${task.command} --help`].join("\n");
}

// The public index is opt-in. Its test compares the names against both dispatch tables.
export const advancedHelp = `Advanced — built-in commands

Inspect and improve a page
  check         Run a specific gate or let check auto choose
  inspect       Explore behavior and page structure
  scan          Inventory components, styles and breakpoints
  stress        Exercise responsive and cross-browser variants
  build         Generate a component, page or gallery
  contract      Extract, validate or scaffold a UI contract
  verify        Check markup or a flow
  heal          Repair a selector or markup

Compare and review
  diff          Compare HTML, images, runs or components
  snapshot      Capture a baseline and compare later runs
  baseline      Inspect and approve baselines
  manifest      Edit approval manifests
  migration     Compare a migration against its reference
  workflow      Manage stateful capture and verification
  watch         Rerun checks on file changes

Automate
  batch         Run checks across pages
  diff-pr       Apply per-route thresholds in CI
  gates         Run configured checks
  rules         List gates and tunable rules
  bench         Measure gate cost or run a CSS benchmark
  report        Summarize CSS challenge results
  record        Record a browser session
  export        Convert a trace to a Playwright test
  act           Run a browser agent with postconditions
  markup-loop   Iterate on markup
  skill         Manage project playbooks
  api           Start or query the HTTP server
  mcp           Start the MCP server

Run \`vlmkit <command> --help\` for details or \`vlmkit --help\` for everyday tasks.`;
