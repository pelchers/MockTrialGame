// Types for narration.mjs, so TypeScript recorders (Playwright specs) can import it.
export interface Narrator {
  engine: string;
  model: string;
  voice: string;
  say(text: string, name?: string): Promise<{ file: string; seconds: number }>;
  close(): Promise<void>;
}
export declare function startNarrator(options: {
  out: string;
  voice?: string;
  python?: string;
}): Promise<Narrator>;
