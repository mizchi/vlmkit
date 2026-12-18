import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { A11yNode } from "@mizchi/vlmkit-core/types.ts";
import type { ReasoningChain } from "@mizchi/vlmkit-ai/reasoning.ts";
import {
  DIM as D,
  RESET as R,
  GREEN as G,
  RED as RE,
  YELLOW as Y,
  BOLD as B,
} from "@mizchi/vlmkit-core/terminal-colors.ts";

const FIXTURES = join(import.meta.dirname, "..", "..", "fixtures", "react-sample");

export async function loadTree(file: string): Promise<A11yNode> {
  return JSON.parse(await readFile(join(FIXTURES, file), "utf-8"));
}

// Kitty graphics protocol
function kittyShow(pngBuffer: Buffer, cols = 40) {
  const b64 = pngBuffer.toString("base64");
  const chunkSize = 4096;
  for (let i = 0; i < b64.length; i += chunkSize) {
    const chunk = b64.slice(i, i + chunkSize);
    const isLast = i + chunkSize >= b64.length;
    if (i === 0) {
      process.stdout.write(`\x1b_Ga=T,f=100,c=${cols},m=${isLast ? 0 : 1};${chunk}\x1b\\`);
    } else {
      process.stdout.write(`\x1b_Gm=${isLast ? 0 : 1};${chunk}\x1b\\`);
    }
  }
  process.stdout.write("\n");
}

export async function showPng(path: string, caption?: string, cols = 40) {
  if (caption) console.log(caption);
  try {
    kittyShow(await readFile(path), cols);
  } catch {
    console.log(caption ? "  (no image)" : "  (image not available)");
  }
}

export function showFile(path: string, label: string) {
  return showPng(path, `    ${D}${label}${R}`, 36);
}

export function printChain(chain: ReasoningChain) {
  const color = chain.verdict === "realized" ? G : chain.verdict === "not-realized" ? RE : Y;
  console.log(`    Verdict: ${color}${B}${chain.verdict.toUpperCase()}${R}`);
  for (const m of chain.mappings) {
    console.log(`    ${m.realized ? G + "✓" : RE + "✗"}${R} ${m.expected}`);
    if (m.actual) console.log(`      ${D}↔ ${m.actual}${R}`);
  }
}
