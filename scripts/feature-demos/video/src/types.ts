// Props for the narrated cut. render.mjs builds them from a recording's timeline (pacing.mjs); every
// time is in seconds on the screen recording's clock.

export interface Cue {
  /** Small line over the caption: the role for the opening, "Step 2 of 5", or "Done". */
  label: string;
  text: string;
  start: number;
  end: number;
  /** 1-based step number, 0 for the opening and the closing hold. */
  step: number;
}

export interface Note {
  /** "Waiting: ..." while a step waits on background work; the band counts the seconds. */
  text: string;
  start: number;
  end: number;
}

export interface Voice {
  /** File name in the render's public folder. */
  src: string;
  start: number;
  seconds: number;
}

export interface FeatureDemoProps extends Record<string, unknown> {
  video: string;
  videoWidth: number;
  videoHeight: number;
  seconds: number;
  fps: number;
  role: string;
  title: string;
  total: number;
  cues: Cue[];
  notes: Note[];
  voices: Voice[];
}

/** Landscape recordings render at 1920x1080, phone recordings at 1080x1920, with the band below the screen. */
export function layout(props: Pick<FeatureDemoProps, 'videoWidth' | 'videoHeight'>) {
  const portrait = props.videoHeight > props.videoWidth;
  const width = portrait ? 1080 : 1920;
  const height = portrait ? 1920 : 1080;
  const band = portrait ? 330 : 190;
  const pad = portrait ? 44 : 28;
  const stageWidth = width - pad * 2;
  const stageHeight = height - band - pad;
  const scale = Math.min(stageWidth / props.videoWidth, stageHeight / props.videoHeight);
  return {
    portrait,
    width,
    height,
    band,
    pad,
    screenWidth: Math.round(props.videoWidth * scale),
    screenHeight: Math.round(props.videoHeight * scale),
  };
}
