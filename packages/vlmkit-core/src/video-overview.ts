import type { VideoTranscript } from "@mizchi/vlmkit-judge/frames.ts";
import { frameAt, type FrameRow, type ProbedFrame } from "./video-frames.ts";

export interface VideoOverviewOptions {
  whisper?: { model: string; language?: string };
}

export const DEFAULT_OVERVIEW_FRAMES = 24;
export const OVERVIEW_EDGE = 640;

/** Fit within a square without enlarging small sources or rounding an edge down to zero. */
export function fitVideoEdge(edge: number): string {
  const scale = `min(1,${edge}/max(iw,ih))`;
  return `scale=w='max(1,round(iw*${scale}))':h='max(1,round(ih*${scale}))':flags=area`;
}

/** Reserve half the budget for time coverage, then select at most one strong cut per time bucket. */
export function overviewFrames(
  rows: readonly FrameRow[],
  decoded: readonly ProbedFrame[],
  sceneMetadata: string,
  limit: number,
): { atMs: number[]; scenes: Set<number> } {
  const first = rows[0]!.atMs;
  const last = rows.at(-1)!.atMs;
  const uniform = limit === 1 ? 1 : Math.max(2, Math.ceil(limit / 2));
  const sampled = new Set<number>();
  for (let i = 0; i < uniform; i++) {
    sampled.add(rows[frameAt(rows, first + ((last - first) * i) / Math.max(1, uniform - 1))]!.atMs);
  }

  const buckets = limit - uniform;
  const cuts = new Map<number, { atMs: number; score: number }>();
  if (buckets > 0 && last > first && sceneMetadata) {
    const timeOf = new Map(
      rows.filter((row) => row.field !== 1).map((row) => [decoded[row.decoded!]!.ticks, row.atMs]),
    );
    for (const match of sceneMetadata.matchAll(
      /^frame:\s*\d+\s+pts:\s*(-?\d+)\s+pts_time:[^\n]*\n\s*lavfi\.scd\.score=([\d.]+)/gm,
    )) {
      const atMs = timeOf.get(Number(match[1]));
      if (atMs === undefined) continue;
      const score = Number(match[2]);
      const bucket = Math.min(buckets - 1, Math.floor(((atMs - first) / (last - first)) * buckets));
      if (score > (cuts.get(bucket)?.score ?? 0)) cuts.set(bucket, { atMs, score });
    }
  }
  const scenes = new Set([...cuts.values()].map((cut) => cut.atMs));
  return { atMs: [...new Set([...sampled, ...scenes])].sort((a, b) => a - b), scenes };
}

export function pickAudioStream(probeJson: string): number | undefined {
  const { streams = [] } = JSON.parse(probeJson) as {
    streams?: { index: number; codec_type: string; disposition?: { default?: number } }[];
  };
  const audio = streams.filter((stream) => stream.codec_type === "audio");
  return (audio.find((stream) => stream.disposition?.default === 1) ?? audio[0])?.index;
}

export function readWhisperTranscript(text: string, stream: number, offsetMs: number): VideoTranscript {
  const { result, transcription } = JSON.parse(text) as {
    result?: { language?: string };
    transcription?: { offsets?: { from: number; to: number }; text?: string }[];
  };
  if (typeof result?.language !== "string" || !result.language || !Array.isArray(transcription)) {
    throw new Error("whisper-cli output is missing its language or transcription segments");
  }
  const segments = transcription.map((segment) => {
    const range = segment?.offsets;
    if (
      !range ||
      !Number.isSafeInteger(range.from) ||
      range.from < 0 ||
      !Number.isSafeInteger(range.to) ||
      range.to < range.from ||
      typeof segment.text !== "string"
    ) {
      throw new Error("whisper-cli output has an invalid timed segment");
    }
    return { startMs: range.from + offsetMs, endMs: range.to + offsetMs, text: segment.text.trim() };
  });
  return { status: "transcribed", engine: "whisper.cpp", stream, language: result.language, segments };
}
