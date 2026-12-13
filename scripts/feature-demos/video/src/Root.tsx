// Registers the narrated cut. render.mjs passes the props; the size and length come from them.
import { Composition, type CalculateMetadataFunction } from 'remotion';
import { FeatureDemo } from './FeatureDemo';
import { layout, type FeatureDemoProps } from './types';

const calculateMetadata: CalculateMetadataFunction<FeatureDemoProps> = ({ props }) => {
  const box = layout(props);
  return {
    width: box.width,
    height: box.height,
    fps: props.fps,
    durationInFrames: Math.max(1, Math.floor(props.seconds * props.fps)),
  };
};

const sample: FeatureDemoProps = {
  video: 'screen.webm',
  videoWidth: 1440,
  videoHeight: 900,
  seconds: 10,
  fps: 30,
  role: 'owner',
  title: 'Sample',
  total: 2,
  cues: [],
  notes: [],
  voices: [],
};

export function RemotionRoot() {
  return (
    <Composition
      id="FeatureDemo"
      component={FeatureDemo}
      width={1920}
      height={1080}
      fps={30}
      durationInFrames={300}
      defaultProps={sample}
      calculateMetadata={calculateMetadata}
    />
  );
}
