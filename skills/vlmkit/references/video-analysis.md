# Video analysis

Start with a sparse visual overview and timed speech. Save the original video timestamps so the user can jump back to each finding or ask for a closer look.

## Build the overview

- Prefer existing timed captions for YouTube. Use `yt-dlp --skip-download --write-subs --sub-langs ja 'URL'` for authored captions, or `--write-auto-subs` for automatic captions. Keep the caption source visible in the report.
- Run `vlmkit scan video rec.mp4 --overview` for small, evenly spaced previews and scene-change candidates. Use `vlmkit snapshot strip --manifest rec.mp4.overview/frames.json --out overview.png` to see them together. If the installed `scan video --help` lacks `--overview`, use `--at` with a few times across the recording and pass the resulting manifest to `snapshot strip`.
- When captions are unavailable and local processing is preferred, add `--whisper-model /path/to/ggml-small.bin --language ja` to `--overview`. This uses `whisper-cli` and writes `source.video.transcript.segments` on the frame clock with `startMs`, `endMs`, and `text`. Omit `--language` to detect it automatically. With an older CLI, run `whisper-cli` separately and map its timestamps as described below.

## Find candidate moments without speech

For gameplay with little dialogue, start with local signals. `scan video --overview` gives a quick sheet of large visual changes and regular samples. If the sheet misses the type of event you want, add a signal that responds to it.

| Look for | Local signal |
|---|---|
| Scene, menu, or results screen change | `scdet` at reduced resolution. A flash can also score highly. |
| Sustained motion or a change to a health bar, score, or overlay | Sample at 2–4 fps and score consecutive frames with `signalstats` (`YDIF`, mean absolute luma change). Crop to the HUD at source resolution before scaling if camera movement dominates. |
| Hits, alarms, or other sounds | Compare short audio windows to the surrounding background level. Music can produce peaks too. |

```sh
# Cuts at reduced resolution, retaining the input sampling rate.
ffmpeg -loglevel error -i rec.mp4 -an -vf 'scale=320:-2,scdet=t=10,metadata=print:key=lavfi.scd.time:file=cuts.txt' -f null -
# Visual activity sampled at 4 fps.
ffmpeg -loglevel error -i rec.mp4 -an -vf 'fps=4,scale=320:-2,signalstats,metadata=print:key=lavfi.signalstats.YDIF:file=motion.txt' -f null -
# Peak and average audio levels per 100 ms when an audio track exists.
ffmpeg -loglevel error -i rec.mp4 -vn -af 'aresample=16000,asetnsamples=n=1600:p=0,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level+RMS_level,ametadata=print:file=audio-level.txt' -f null -
```

Keep the strongest candidates across the recording, merge nearby peaks, and give priority to runs where several cues agree or the target HUD changes. Save the source time and reason for each candidate. Review a few frames around each time with `scan video --at` and `snapshot strip`. If you need semantic labels, a small vision model can read those frames before you send any video. Raise the sampling rate for brief flashes or hits you could miss at 4 fps, and inspect motion at the source frame rate only in the promising spans. [FFmpeg `scdet`](https://ffmpeg.org/ffmpeg-filters.html#scdet) · [FFmpeg `signalstats`](https://ffmpeg.org/ffmpeg-filters.html#signalstats) · [FFmpeg `astats`](https://ffmpeg.org/ffmpeg-filters.html#astats)

In the Bloodborne debut trailer, `scdet` at 10 returned three transitions around the opening and closing logos. The 100 ms audio measurement surfaced a dark fade into the city at 00:36.90, and the 4 fps frame difference surfaced a foreground lantern crossing at 00:52.00. Check the thumbnails before relying on a single signal. [Trailer at 00:35](https://www.youtube.com/watch?v=G203e1HhixY&t=35s)

## Get timed speech from OpenRouter

Send audio to `/api/v1/audio/transcriptions` when using hosted speech recognition. In the December 2026 Japanese sample, `openai/whisper-large-v3-turbo` was a low-cost first pass with useful timestamps. `x-ai/grok-stt-2.0` is an option for a second reading of a short, unclear span. Keep the benchmark scoped to its sample and check the current provider's output and price. [Six-model benchmark](https://gist.github.com/mizchi/c2042afb2598523ac8189c31eb6583ae)

Request `response_format: "verbose_json"` and `timestamp_granularities: ["segment", "word"]`. Read `segments` for phrase ranges and `words` for finer search anchors. Check both arrays before using them. Granularity varies by provider, and a Japanese `words` entry can be a single character or a long fragment. Check for missing, repeated, or out-of-bounds data. Timestamps generated as text by a chat model are estimates. [OpenRouter STT API](https://openrouter.ai/docs/guides/overview/multimodal/stt#verbose-transcripts-timestamps-and-speakers)

## Choose a span to inspect

1. Convert STT seconds to the original video clock before joining speech with frames. For a clip sent on its own, add the clip's original start time. For concatenated clips, apply `source time = source clip start + returned time - clip start in concatenated audio` for each clip. Split ranges at cut boundaries so they do not span removed footage. Convert to milliseconds before matching `frames.json`.
2. Use a term, caption range, or visible change as an anchor. Leave time before and after it for context. For example, Whisper placed **LLVM IR** at 23:33.68 in the source and Grok at 23:33.78. Both point to the **23:28–23:49** review window. Their agreement measures model-to-model difference only. For silent action, use scene-change candidates or visual sampling to choose the window.
3. Decode just that span with `vlmkit scan video rec.mp4 --from 23:28 --to 23:49 --out detail`. Use the original-quality recording for this pass if the overview used a smaller proxy. For motion measurements, run `vlmkit inspect motion detail/frames.json` with `--track x,y,w,h` for the target box. Pass `--start` and `--end` in source-clock milliseconds if you need a smaller measurement window. Use a higher-capability video model on the short clip when the question needs semantic interpretation.

Check a timed anchor against the source recording before making frame-accurate claims. For a shareable result, include the source-time range, a representative frame, the relevant transcript or summary, and what to inspect next.

## Clean up temporary video

Download input videos into a task-specific temporary directory. Save deliverables such as the report, timestamped frames, and transcripts outside it. Check that the report opens with its referenced files, then delete the task's temporary video downloads and working video transcodes as soon as they are no longer needed. Keep the source URL and timestamps so a later deep dive can fetch only the needed material. Preserve user-supplied video files and any clips the user asked to keep.
