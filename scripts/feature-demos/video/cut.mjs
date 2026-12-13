// Pure helpers for render.mjs, with no Remotion import, so `node --test` checks them without an install.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const FPS = 30;

/** The newest headless shell Playwright installed, so the render needs no second browser download. */
export function playwrightShell() {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'ms-playwright'),
    join(homedir(), 'Library', 'Caches', 'ms-playwright'),
    join(homedir(), '.cache', 'ms-playwright'),
  ].filter(Boolean);
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const shells = readdirSync(root)
      .filter((name) => /^chromium_headless_shell-\d+$/.test(name))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const shell of shells) {
      for (const [dir, exe] of [
        ['chrome-headless-shell-win64', 'chrome-headless-shell.exe'],
        ['chrome-headless-shell-linux64', 'chrome-headless-shell'],
        ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'],
        ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'],
      ]) {
        const path = join(root, shell, dir, exe);
        if (existsSync(path)) return path;
      }
    }
  }
  return undefined;
}

const roleLabel = (role) => role.replace(/-/g, ' ');

/** Builds the composition's props from a timeline, on the screen recording's clock in seconds. */
export function cutProps(
  timeline,
  { seconds, width, height, video, voiceName = (i) => `voice-${i}.wav` },
) {
  if (timeline.version !== 1) throw new Error('Expected a version 1 timeline from pacing.mjs');
  if (!timeline.steps?.length) throw new Error('The timeline has no steps');
  // The timeline starts when screencast.start() resolves, which is the recording's first frame to
  // within about 0.1 s (measured on five takes, 2026-12-12: each tap showed on screen 0.05 to 0.3 s
  // after its timeline time). The two clocks part at the end instead, where stop() can add or drop a
  // few seconds, so a length difference says nothing about the start and is not corrected for.
  const at = (ms) => Math.max(0, Math.min(seconds, ms / 1000));
  const title = timeline.title ?? '';
  const steps = timeline.steps;
  const stepsEnd = at(timeline.stepsEnd ?? steps.at(-1).end);
  const cues = [];
  if (timeline.intro)
    cues.push({ label: '', step: 0, text: title, start: 0, end: at(steps[0].start) });
  steps.forEach((step, i) => {
    cues.push({
      label: `Step ${step.index} of ${step.total ?? steps.length}`,
      step: step.index,
      text: step.text,
      start: at(step.start),
      end: i + 1 < steps.length ? at(steps[i + 1].start) : stepsEnd,
    });
  });
  if (stepsEnd < seconds)
    cues.push({ label: 'Done', step: 0, text: title, start: stepsEnd, end: seconds + 1 });
  const lines = [timeline.intro, ...steps].filter((item) => item?.voice);
  const voices = lines.map((item, i) => ({
    src: voiceName(i + 1),
    file: item.voice.file,
    start: at(item.voice.start),
    seconds: item.voice.seconds,
  }));
  const notes = (timeline.notes ?? []).map((note) => ({
    text: note.text,
    start: at(note.start),
    end: at(note.end ?? timeline.stepsEnd ?? timeline.stopMs),
  }));
  return {
    video,
    videoWidth: width,
    videoHeight: height,
    seconds,
    fps: FPS,
    role: roleLabel(timeline.role ?? ''),
    title,
    total: steps[0].total ?? steps.length,
    cues,
    notes,
    voices,
  };
}

/** Seconds of sound in a PCM WAV file (narrate.py writes 16-bit mono), read from its header. */
export function wavSeconds(buffer) {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE')
    throw new Error('Not a WAV file');
  let byteRate = 0;
  for (let at = 12; at + 8 <= buffer.length;) {
    const id = buffer.toString('ascii', at, at + 4);
    const size = buffer.readUInt32LE(at + 4);
    if (id === 'fmt ') byteRate = buffer.readUInt32LE(at + 16);
    if (id === 'data') {
      if (!byteRate) break;
      return Math.min(size, buffer.length - at - 8) / byteRate;
    }
    at += 8 + size + (size % 2);
  }
  throw new Error('WAV file without a format or data chunk');
}

/**
 * Refuses a voice file that is not the line the take recorded: a later take or another tool wrote over
 * it, and the cut would play the wrong words under the captions.
 */
export function checkVoice(voice, buffer) {
  const seconds = wavSeconds(buffer);
  if (Math.abs(seconds - voice.seconds) > 0.05)
    throw new Error(
      `${voice.file} holds ${seconds.toFixed(2)} s of sound, not the ${voice.seconds} s line the take ` +
        'recorded. It was overwritten; record the take again.',
    );
}
