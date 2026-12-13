// The recorder's side of the local voice (record-feature-demo, 2026-12-12). startNarrator() starts
// narrate.py once per recording run and keeps the model loaded; say() returns the clip and its length,
// so a paced step can hold until its narration ends (pacing.mjs, startTimeline).
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./narrate.py', import.meta.url));

/**
 * JSON with every non-ASCII character as a \u escape. A Python that reads stdin in a Windows code page
 * turned a UTF-8 curly apostrophe into three characters, and the voice read them out.
 */
export function asciiJson(value) {
  return JSON.stringify(value).replace(
    /[\u0080-\uffff]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

/**
 * Starts the voice. `out` is the folder for the clips, `voice` a Kokoro voice (default af_heart).
 * Rejects with narrate.py's own message when the model or the voice is not installed.
 */
export async function startNarrator({ out, voice, python = process.env.PYTHON || 'python' }) {
  mkdirSync(out, { recursive: true });
  const args = ['-B', SCRIPT, ...(voice ? ['--voice', voice] : []), 'serve', '--out', out];
  const child = spawn(python, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const errors = [];
  child.stderr.on('data', (chunk) => errors.push(String(chunk)));
  const lines = createInterface({ input: child.stdout });
  const waiting = new Map();
  let ready;
  const started = new Promise((resolve, reject) => {
    ready = { resolve, reject };
  });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  child.on('error', (error) => ready.reject(error));
  void exited.then((code) => {
    const why = new Error(
      `The voice stopped (exit ${code}): ${errors.join('').trim().split('\n').slice(-3).join(' ')}`,
    );
    ready.reject(why);
    for (const pending of waiting.values()) pending.reject(why);
    waiting.clear();
  });
  lines.on('line', (line) => {
    const message = JSON.parse(line);
    if (message.ready) return ready.resolve(message);
    const pending = waiting.get(message.id);
    waiting.delete(message.id);
    if (!pending) return;
    if (message.error) pending.reject(new Error(message.error));
    else if (message.text !== pending.text)
      pending.reject(
        new Error(
          `The voice spoke ${JSON.stringify(message.text)}, not ${JSON.stringify(pending.text)}: ` +
            'the line changed on its way to narrate.py.',
        ),
      );
    else pending.resolve({ file: message.file, seconds: message.seconds });
  });
  const info = await started;
  let next = 0;
  return {
    engine: info.engine,
    model: info.model,
    voice: info.voice,
    /** Speaks one caption into `<out>/<name>.wav`. */
    say(text, name = `line-${String(next + 1).padStart(3, '0')}`) {
      const id = ++next;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject, text });
        child.stdin.write(asciiJson({ id, name: `${name}.wav`, text }) + '\n');
      });
    },
    async close() {
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 5000);
      await exited;
      clearTimeout(timer);
    },
  };
}
