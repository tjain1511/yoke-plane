import {
  AbsoluteFill,
  Composition,
  Img,
  interpolate,
  registerRoot,
  staticFile,
  useCurrentFrame,
} from 'remotion';

function Sessions() {
  const frame = useCurrentFrame();
  const scale = interpolate(frame, [0, 119], [1, 1.045]);
  return (
    <AbsoluteFill
      style={{
        background: 'radial-gradient(ellipse at top, #354456, #0a101a)',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Img
        src={staticFile('sessions.png')}
        style={{
          width: 1560,
          borderRadius: 16,
          boxShadow: '0 24px 64px #0008',
          transform: `scale(${scale})`,
        }}
      />
    </AbsoluteFill>
  );
}

registerRoot(() => (
  <Composition
    id="Sessions"
    component={Sessions}
    width={1920}
    height={1080}
    fps={30}
    durationInFrames={120}
  />
));
