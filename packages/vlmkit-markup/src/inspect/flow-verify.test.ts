import assert from "node:assert";
import { test } from "vite-plus/test";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { runFlowVerify, type Flow } from "./flow-verify.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const FIXTURE = join(REPO_ROOT, "fixtures/auto-markup-proof/interactive/reference.html");

test("verify flow checks live form values and absolute scroll positions", { timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "vlmkit-flow-edit-"));
  try {
    const source = join(dir, "index.html");
    await writeFile(
      source,
      `<!doctype html><style>body{min-height:1800px} #panel{height:100px;overflow:auto}</style>
      <input id="field" value="old">
      <div id="panel"><div style="height:500px">Scrollable content</div></div>`,
    );
    const report = await runFlowVerify({
      source,
      flow: {
        steps: [
          {
            do: { action: "fill", selector: "#field", value: "日本語" },
            expect: [
              { assert: "value", selector: "#field", equals: "日本語" },
              { assert: "attr", selector: "#field", name: "value", equals: "old" },
            ],
          },
          {
            do: { action: "type", selector: "#field", text: "a" },
            expect: [{ assert: "value", selector: "#field", equals: "日本語a" }],
          },
          {
            do: { action: "scroll", selector: "#panel", top: 120 },
            expect: [{ assert: "scroll", selector: "#panel", top: 120 }],
          },
          { do: { action: "scroll", top: 300 }, expect: [{ assert: "scroll", top: 300 }] },
        ],
      },
    });
    assert.equal(report.done, true, JSON.stringify(report.steps));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test(
  "verify flow: opening a disclosure and pressing Enter on a switch reaches DONE",
  { timeout: 120_000 },
  async () => {
    const flow: Flow = {
      viewport: { width: 375, height: 700 },
      steps: [
        {
          label: "open shipping",
          do: { action: "click", selector: "#shipping-toggle" },
          expect: [
            { assert: "attr", selector: "#shipping-toggle", name: "aria-expanded", equals: "true" },
            { assert: "visible", selector: "#shipping-panel" },
          ],
          observe: { boxes: ["#shipping-panel", "#absent"], screenshot: true },
        },
        {
          label: "toggle marketing switch",
          do: { action: "press", selector: "#marketing-switch", key: "Enter" },
          expect: [
            { assert: "attr", selector: "#marketing-switch", name: "aria-checked", equals: "true" },
            { assert: "focused", selector: "#marketing-switch" },
          ],
        },
      ],
    };
    const report = await runFlowVerify({ source: FIXTURE, flow });
    assert.equal(report.done, true);
    assert.equal(report.passed, 2);
    assert.deepEqual(report.viewport, flow.viewport);
    assert.equal(report.steps[0]?.focused, "#shipping-toggle");
    assert.equal(report.steps[1]?.focused, "#marketing-switch");
    const boxes = report.steps[0]?.boxes;
    assert.ok(boxes?.[0]?.rect && boxes[0].rect.width > 0);
    assert.deepEqual(boxes?.[1], { selector: "#absent", rect: null });
    const png = Buffer.from(report.steps[0]?.screenshot ?? "", "base64");
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    assert.equal(png.readUInt32BE(16), 375);
    assert.equal(png.readUInt32BE(20), 700);
    assert.equal(report.steps[1]?.screenshot, undefined);
  },
);

test("verify flow: an unmet post-condition FAILS and stops at that step", { timeout: 120_000 }, async () => {
  const flow: Flow = {
    steps: [
      {
        label: "wrong expectation",
        do: { action: "click", selector: "#shipping-toggle" },
        expect: [{ assert: "attr", selector: "#shipping-toggle", name: "aria-expanded", equals: "false" }],
      },
      { label: "never reached", do: { action: "click", selector: "#marketing-switch" } },
    ],
  };
  const report = await runFlowVerify({ source: FIXTURE, flow });
  assert.equal(report.done, false);
  assert.equal(report.steps.length, 1); // stopped at the first failure
  assert.equal(report.steps[0]!.assertions[0]!.passed, false);
  assert.equal(report.steps[0]!.assertions[0]!.actual, "true"); // it actually expanded
});

test("verify flow: focused / text / count assertions", { timeout: 120_000 }, async () => {
  const flow: Flow = {
    steps: [
      {
        do: { action: "focus", selector: "#shipping-toggle" },
        expect: [{ assert: "focused", selector: "#shipping-toggle" }],
      },
      {
        do: { action: "wait", ms: 1 },
        expect: [
          { assert: "text", selector: "#shipping-toggle", contains: "Shipping" },
          { assert: "count", selector: '[role="tab"]', equals: 3 },
        ],
      },
      { do: { action: "focus", selector: ".footer-link" }, expect: [{ assert: "focused", selector: ".footer-link" }] },
    ],
  };
  const report = await runFlowVerify({ source: FIXTURE, flow });
  assert.equal(report.done, true);
  assert.equal(report.steps[2]?.focused, "a.footer-link");
  assert.equal(report.steps[2]?.assertions[0]?.actual, "a.footer-link");
});

test(
  "verify flow: force click reaches an aria-disabled control (does-nothing assertion)",
  { timeout: 120_000 },
  async () => {
    const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "flow-force-"));
    try {
      const page = join(dir, "page.html");
      await writeFile(
        page,
        `<!doctype html><body>
      <p id="counter">0</p>
      <button id="locked" aria-disabled="true">Locked</button>
      <script>
        document.getElementById("locked").addEventListener("click", (e) => {
          if (e.currentTarget.getAttribute("aria-disabled") === "true") return;
          document.getElementById("counter").textContent = "1";
        });
      </script></body>`,
      );
      // Without force, Playwright's actionability refuses aria-disabled clicks.
      const strict = await runFlowVerify({
        source: page,
        flow: {
          steps: [{ do: { action: "click", selector: "#locked" }, expect: [] }],
        },
      });
      assert.equal(strict.done, false);
      assert.ok(strict.steps[0]!.actionError);
      // With force, the click lands and the does-nothing post-condition holds.
      const forced = await runFlowVerify({
        source: page,
        flow: {
          steps: [
            {
              do: { action: "click", selector: "#locked", force: true },
              expect: [{ assert: "text", selector: "#counter", contains: "0" }],
            },
          ],
        },
      });
      assert.equal(forced.done, true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
