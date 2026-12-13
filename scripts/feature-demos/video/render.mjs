#!/usr/bin/env node
// Cuts a paced, narrated demo recording into the MP4 that gets published (record-feature-demo).
//
//   node scripts/feature-demos/video/render.mjs --video take.webm --timeline take.timeline.json --out take.mp4
//
// The timeline comes from pacing.mjs (startTimeline/stopTimeline): step captions, waits and the spoken
// clip for each caption (narrate.py). The cut is H.264 with AAC sound: 1920x1080 for a desktop
// recording, 1080x1920 for a phone, with the captions in a band at the bottom center under the screen.
// Install once with `npm ci` in this folder. Remotion renders in a headless Chrome: it uses
// Playwright's headless shell when one is installed, else --browser or REMOTION_BROWSER, else it
// downloads its own on first use.
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { bundle } from '@remotion/bundler';
import { getVideoMetadata, renderMedia, selectComposition } from '@remotion/renderer';
import { checkVoice, cutProps, playwrightShell } from './cut.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));

export async function render({ video, timeline, out, browser, quiet }) {
  const plan = JSON.parse(readFileSync(timeline, 'utf-8'));
  const meta = await getVideoMetadata(video);
  const seconds = meta.durationInSeconds ?? plan.stopMs / 1000;
  const width = meta.width || plan.size?.width;
  const height = meta.height || plan.size?.height;
  const publicDir = mkdtempSync(join(tmpdir(), 'feature-demo-cut-'));
  let serveUrl;
  try {
    const screen = 'screen' + extname(video).toLowerCase();
    copyFileSync(video, join(publicDir, screen));
    const props = cutProps(plan, { seconds, width, height, video: screen });
    for (const voice of props.voices) {
      const sound = readFileSync(voice.file);
      checkVoice(voice, sound);
      writeFileSync(join(publicDir, voice.src), sound);
      delete voice.file;
    }
    serveUrl = await bundle({ entryPoint: join(HERE, 'src', 'index.ts'), publicDir });
    const browserExecutable = browser ?? process.env.REMOTION_BROWSER ?? playwrightShell() ?? null;
    const composition = await selectComposition({
      serveUrl,
      id: 'FeatureDemo',
      inputProps: props,
      browserExecutable,
    });
    let shown = -1;
    await renderMedia({
      composition,
      serveUrl,
      codec: 'h264',
      audioCodec: 'aac',
      crf: 20,
      outputLocation: out,
      inputProps: props,
      browserExecutable,
      overwrite: true,
      onProgress: ({ progress }) => {
        const step = Math.floor(progress * 10);
        if (!quiet && step > shown) {
          shown = step;
          process.stderr.write(`render ${basename(out)} ${step * 10}%\n`);
        }
      },
    });
    return {
      out,
      seconds: composition.durationInFrames / composition.fps,
      width: composition.width,
      height: composition.height,
      voices: props.voices.length,
      chapters: props.cues
        .filter((cue) => cue.step > 0)
        .map((cue) => ({ step: cue.step, start: +cue.start.toFixed(2) })),
    };
  } finally {
    rmSync(publicDir, { recursive: true, force: true });
    if (serveUrl) rmSync(serveUrl, { recursive: true, force: true });
  }
}

const invoked = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href;
if (invoked && invoked.toLowerCase() === import.meta.url.toLowerCase()) {
  const { values } = parseArgs({
    options: {
      video: { type: 'string' },
      timeline: { type: 'string' },
      out: { type: 'string' },
      browser: { type: 'string' },
      quiet: { type: 'boolean', default: false },
    },
  });
  if (!values.video || !values.timeline || !values.out) {
    console.error(
      'Usage: node render.mjs --video take.webm --timeline take.timeline.json --out take.mp4',
    );
    process.exit(2);
  }
  render(values).then(
    (result) => console.log(JSON.stringify(result)),
    (error) => {
      console.error(error?.stack ?? String(error));
      process.exit(1);
    },
  );
}
