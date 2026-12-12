// Types for pacing.mjs, so TypeScript recorders (Playwright specs) can import it.
import type { Locator, Page } from '@playwright/test';

export declare const PACE: {
  before: number;
  after: number;
  final: number;
  beat: number;
  slowMo: number;
  typeDelay: number;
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
