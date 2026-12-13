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
/** JSON with every non-ASCII character escaped, safe for a stdin read in any code page. */
export declare function asciiJson(value: unknown): string;
