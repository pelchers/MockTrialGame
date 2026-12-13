// Types for pacing.mjs, so TypeScript recorders (Playwright specs) can import it.
import type { Locator, Page } from '@playwright/test';
import type { Narrator } from './narration.mjs';

export declare const PACE: {
  before: number;
  after: number;
  final: number;
  beat: number;
  slowMo: number;
  typeDelay: number;
  lead: number;
  tail: number;
};
export declare function caption(
  page: Page,
  text: string,
  index: number,
  total?: number,
): Promise<void>;
export declare function clearCaption(page: Page): Promise<void>;
export declare function pacedStep(
  page: Page,
  steps: string[],
  total?: number,
): (text: string, action: () => Promise<void>) => Promise<void>;
export declare function typeVisibly(locator: Locator, text: string): Promise<void>;
export declare function waitingFor<T>(page: Page, text: string, work: () => Promise<T>): Promise<T>;
export declare function beat(page: Page): Promise<void>;
export interface SpokenLine {
  file: string;
  seconds: number;
  /** Milliseconds from the start of the screen recording. */
  start: number;
}
export interface TimelineStep {
  index: number;
  total?: number;
  text: string;
  start: number;
  end: number;
  voice: SpokenLine | null;
}
export interface Timeline {
  version: 1;
  title?: string;
  role?: string;
  size?: { width: number; height: number };
  startedAt: string;
  stopMs: number;
  intro?: { text: string; start: number; end: number; voice: SpokenLine | null };
  steps: TimelineStep[];
  notes: { text: string; start: number; end: number | null }[];
  stepsEnd?: number;
  voice: { engine: string; model: string; voice: string } | null;
}
export declare function startTimeline(
  page: Page,
  options?: {
    narrator?: Narrator;
    title?: string;
    role?: string;
    size?: { width: number; height: number };
    /** Starts the names of this take's voice files, for example role-slug. */
    key?: string;
  },
): unknown;
export declare function stopTimeline(page: Page): Timeline;
export declare function opening(page: Page, text?: string): Promise<void>;
/** Words a narrated demo must not say (spoken.json), each with what to say instead. */
export declare function spokenTells(text: string): { id: string; word: string; say: string }[];
