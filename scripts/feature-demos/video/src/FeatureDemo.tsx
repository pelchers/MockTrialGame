// The narrated cut of a feature demo (record-feature-demo). The screen recording fills the frame above
// a caption band; the band shows the current step at the bottom center with a step progress bar, and
// a counter while a step waits on background work. Each caption is spoken by the local voice
// (narrate.py). Every animation is a function of the frame, so renders are repeatable.
import { Audio } from '@remotion/media';
import {
  AbsoluteFill,
  interpolate,
  OffthreadVideo,
  Sequence,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { layout, type Cue, type FeatureDemoProps } from './types';

const FONT = '"Segoe UI", "Inter", "Helvetica Neue", Roboto, Arial, sans-serif';
const INK = '#f8fafc';
const MUTED = '#94a3b8';
const ACCENT = '#38bdf8';
const WAIT = '#fcd34d';

function captionSize(text: string, portrait: boolean) {
  const base = portrait ? 46 : 40;
  if (text.length > 130) return base - 10;
  if (text.length > 85) return base - 5;
  return base;
}

function CaptionLine({ cue, portrait, role }: { cue: Cue; portrait: boolean; role: string }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const start = cue.start * fps;
  const end = cue.end * fps;
  // Fade and rise in over 9 frames; fade out over the last 6 so the next caption takes its place.
  const enter = interpolate(frame, [start, start + 9], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const leave = interpolate(frame, [end - 6, end], [1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const roleName = role.replace(/-/g, ' ');
  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: portrait ? 14 : 10,
        padding: portrait ? '0 56px' : '0 260px',
        opacity: Math.min(enter, leave),
        transform: `translateY(${(1 - enter) * 12}px)`,
        textAlign: 'center',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 14,
          fontSize: portrait ? 24 : 20,
          fontWeight: 600,
          letterSpacing: '0.12em',
          textTransform: 'uppercase',
          color: MUTED,
        }}
      >
        <span
          style={{
            color: '#0f172a',
            background: ACCENT,
            borderRadius: 999,
            padding: portrait ? '4px 16px' : '3px 14px',
            letterSpacing: '0.06em',
          }}
        >
          {roleName}
        </span>
        {cue.label ? <span>{cue.label}</span> : null}
      </div>
      <div
        style={{
          color: cue.step === 0 && cue.label === 'Done' ? MUTED : INK,
          fontSize: captionSize(cue.text, portrait),
          fontWeight: 600,
          lineHeight: 1.25,
          maxWidth: portrait ? 980 : 1400,
        }}
      >
        {cue.text}
      </div>
    </div>
  );
}

function Progress({ cues, total, width }: { cues: Cue[]; total: number; width: number }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const now = frame / fps;
  const steps = cues.filter((cue) => cue.step > 0);
  if (!total || !steps.length) return null;
  const gap = 8;
  const each = (width - gap * (total - 1)) / total;
  return (
    <div style={{ display: 'flex', gap, width }}>
      {Array.from({ length: total }, (_, i) => {
        const cue = steps.find((item) => item.step === i + 1);
        const filled = cue
          ? interpolate(now, [cue.start, cue.end], [0, 1], {
              extrapolateLeft: 'clamp',
              extrapolateRight: 'clamp',
            })
          : 0;
        return (
          <div
            key={i}
            style={{
              width: each,
              height: 6,
              borderRadius: 3,
              background: '#334155',
              overflow: 'hidden',
            }}
          >
            <div style={{ width: `${filled * 100}%`, height: '100%', background: ACCENT }} />
          </div>
        );
      })}
    </div>
  );
}

function WaitingNote({ props, portrait }: { props: FeatureDemoProps; portrait: boolean }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const now = frame / fps;
  const note = props.notes.find((item) => now >= item.start && now < item.end);
  if (!note) return null;
  const seconds = Math.floor(now - note.start);
  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: portrait ? 34 : 20,
        textAlign: 'center',
        color: WAIT,
        fontSize: portrait ? 26 : 22,
        fontWeight: 500,
      }}
    >
      {`${note.text} (${seconds} s)`}
    </div>
  );
}

export function FeatureDemo(props: FeatureDemoProps) {
  const { fps } = useVideoConfig();
  const frame = useCurrentFrame();
  const now = frame / fps;
  const box = layout(props);
  const cue = props.cues.find((item) => now >= item.start && now < item.end);
  return (
    <AbsoluteFill
      style={{ background: 'linear-gradient(180deg, #0b1220 0%, #111827 100%)', fontFamily: FONT }}
    >
      <div
        style={{
          position: 'absolute',
          top: box.pad,
          left: (box.width - box.screenWidth) / 2,
          width: box.screenWidth,
          height: box.screenHeight,
          borderRadius: box.portrait ? 28 : 12,
          overflow: 'hidden',
          boxShadow: '0 18px 50px rgba(0,0,0,.45)',
          background: '#fff',
        }}
      >
        <OffthreadVideo
          src={staticFile(props.video)}
          muted
          style={{ width: '100%', height: '100%', objectFit: 'contain' }}
        />
      </div>
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: box.band,
        }}
      >
        <div
          style={{
            position: 'absolute',
            top: box.portrait ? 26 : 18,
            left: 0,
            right: 0,
            display: 'flex',
            justifyContent: 'center',
          }}
        >
          <Progress cues={props.cues} total={props.total} width={box.portrait ? 760 : 900} />
        </div>
        <div
          style={{
            position: 'absolute',
            top: box.portrait ? 40 : 28,
            left: 0,
            right: 0,
            bottom: box.portrait ? 70 : 44,
          }}
        >
          {cue ? (
            <CaptionLine
              key={`${cue.step}-${cue.start}`}
              cue={cue}
              portrait={box.portrait}
              role={props.role}
            />
          ) : null}
        </div>
        <WaitingNote props={props} portrait={box.portrait} />
      </div>
      {props.voices.map((voice) => (
        <Sequence key={voice.src} from={Math.round(voice.start * fps)} premountFor={fps}>
          <Audio src={staticFile(voice.src)} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
}
