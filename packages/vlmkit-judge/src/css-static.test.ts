import assert from "node:assert/strict";
import { describe, it } from "vite-plus/test";
import type { CssCheckFinding } from "./css-check.ts";
import { locateLine, mergeStaticFindings, staticRule, type SheetSpan, type StaticWarning } from "./css-static.ts";

const sheets: SheetSpan[] = [
  { sheet: "intact.css", firstFileLine: 1, lines: 5 },
  { sheet: "<style> in page.html", firstFileLine: 9, lines: 10 },
];

describe("css-static: veriss's findings in check css", () => {
  it("which veriss codes check css reports, and as which rule", () => {
    assert.equal(staticRule("W_CSS_COLOR_INVALID"), "static-css");
    assert.equal(staticRule("W_HTML_RESTRUCTURED"), "static-css");
    assert.equal(staticRule("W_CSS_MEDIA_NEVER"), "static-css");
    assert.equal(staticRule("W_LAYOUT_DECLARATION_INERT"), "inert-declaration");
    // A shorthand and its longhand in one rule is how hand-written CSS overrides one side: not reported.
    assert.equal(staticRule("W_CSS_SHORTHAND_CONFLICT"), null);
    // Layout and accessibility are other gates' questions.
    assert.equal(staticRule("E_LAYOUT_PAGE_OVERFLOW"), null);
    assert.equal(staticRule("W_A11Y_HEADING_ORDER"), null);
    assert.equal(staticRule("UNKNOWN_W_CSS_COLOR_INVALID"), null);
  });

  it("a line of the joined CSS is put back in its sheet", () => {
    assert.equal(locateLine(0, sheets), null);
    assert.deepEqual(locateLine(3, sheets), { sheet: "intact.css", line: 3 });
    // Joined with one newline: line 6 is the second sheet's first line, which sits at line 9 of page.html.
    assert.deepEqual(locateLine(6, sheets), { sheet: "<style> in page.html", line: 9 });
    assert.deepEqual(locateLine(13, sheets), { sheet: "<style> in page.html", line: 16 });
    assert.equal(locateLine(99, sheets), null);
  });

  const w = (over: Partial<StaticWarning>): StaticWarning => ({
    code: "W_CSS_COLOR_INVALID",
    message: ".button { color: #12345 }: not a valid color",
    selector: ".button",
    property: "color",
    line: 13,
    ...over,
  });
  const own = (over: Partial<CssCheckFinding>): CssCheckFinding => ({
    rule: "dropped-declaration",
    severity: "suspect",
    selector: ".button",
    property: "color",
    sheet: "<style> in page.html",
    line: 16,
    message: ".button `color: #12345` is ignored",
    ...over,
  });

  it("a veriss finding on a declaration the browser also judged is one finding, the browser's, saying both agree", () => {
    const out = mergeStaticFindings([own({})], [w({})], sheets);
    assert.equal(out.length, 1);
    assert.equal(out[0]!.rule, "dropped-declaration");
    assert.match(out[0]!.message, /veriss agrees \(W_CSS_COLOR_INVALID\)/);
  });

  it("lists each agreeing code once and leaves the original finding untouched", () => {
    const finding = own({});
    const second = w({ code: "W_CSS_VALUE_INVALID" });
    const out = mergeStaticFindings([finding], [w({}), second, w({}), w({ code: "W_A11Y_HEADING_ORDER" })], sheets);
    assert.deepEqual(finding, own({}));
    assert.deepEqual(out, [
      {
        ...finding,
        message: finding.message + " — veriss agrees (W_CSS_COLOR_INVALID, W_CSS_VALUE_INVALID)",
      },
    ]);
  });

  it("keeps distinct lines, properties and warning codes, dropping repeated declarations", () => {
    const out = mergeStaticFindings(
      [],
      [w({}), w({}), w({ line: 14 }), w({ property: "background" }), w({ code: "W_CSS_VALUE_INVALID" })],
      sheets,
    );
    assert.deepEqual(
      out.map((f) => [f.line, f.selector, f.property]),
      [
        [16, ".button", "color"],
        [17, ".button", "color"],
        [16, ".button", "background"],
        [16, ".button", "color"],
      ],
    );
    assert.match(out[3]!.message, /^\[W_CSS_VALUE_INVALID\]/);
  });

  it("keeps the boundary between the selector and property in a declaration key", () => {
    const warnings = [w({ selector: ".a", property: "border-color" }), w({ selector: ".aborder-", property: "color" })];
    assert.equal(mergeStaticFindings([], warnings, sheets).length, 2);
  });

  it("has a location fallback without inventing a line, selector or property", () => {
    const out = mergeStaticFindings([], [{ code: "W_CSS_MEDIA_NEVER", message: "unreachable" }], sheets);
    assert.deepEqual(out, [
      {
        rule: "static-css",
        severity: "warn",
        sheet: "stylesheet",
        message: "[W_CSS_MEDIA_NEVER] unreachable (stylesheet) — veriss, judged at every width from 320 to 1920px",
      },
    ]);
  });

  it("two rules on one (minified) line are two declarations: neither absorbs the other", () => {
    const inert = (selector: string) =>
      w({ code: "W_LAYOUT_DECLARATION_INERT", selector, property: "top", message: `${selector}: top has no effect` });
    assert.equal(mergeStaticFindings([], [inert(".a"), inert(".b")], sheets).length, 2);
    // A browser finding on .a does not take .b's warning as agreement.
    const out = mergeStaticFindings(
      [own({ rule: "inert-declaration", selector: ".a", property: "top" })],
      [inert(".b")],
      sheets,
    );
    assert.equal(out.length, 2);
    assert.doesNotMatch(out[0]!.message, /veriss agrees/);
  });

  it("a veriss finding of its own is static-css (warn), located in its sheet, with its code", () => {
    const [f] = mergeStaticFindings(
      [],
      [
        w({
          code: "W_CSS_MEDIA_NEVER",
          property: undefined,
          selector: undefined,
          message: "@media … matches no viewport",
          line: 2,
        }),
      ],
      sheets,
    );
    assert.equal(f!.rule, "static-css");
    assert.equal(f!.severity, "warn");
    assert.equal(f!.sheet, "intact.css");
    assert.equal(f!.line, 2);
    assert.match(f!.message, /^\[W_CSS_MEDIA_NEVER\] @media/);
    assert.match(f!.message, /\(intact\.css:2\)/);
  });

  it("veriss's inert declarations join the browser's inert-declaration, once per declaration", () => {
    const inertOwn = own({
      rule: "inert-declaration",
      severity: "warn",
      property: "top",
      selector: ".note",
      message: ".note `top: 4px` does nothing",
    });
    const inertStatic = w({
      code: "W_LAYOUT_DECLARATION_INERT",
      property: "top",
      selector: ".note",
      message: ".note: top has no effect",
    });
    assert.equal(mergeStaticFindings([inertOwn], [inertStatic], sheets).length, 1);
    const [f] = mergeStaticFindings(
      [],
      [w({ code: "W_LAYOUT_DECLARATION_INERT", property: "right", message: "input: right: 0 has no effect" })],
      sheets,
    );
    assert.equal(f!.rule, "inert-declaration");
    assert.equal(f!.severity, "warn");
    // The same declaration on several elements is reported once.
    assert.equal(
      mergeStaticFindings(
        [],
        [w({ code: "W_LAYOUT_DECLARATION_INERT" }), w({ code: "W_LAYOUT_DECLARATION_INERT", message: "another box" })],
        sheets,
      ).length,
      1,
    );
  });
});
