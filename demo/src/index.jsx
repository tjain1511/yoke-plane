import {
  AbsoluteFill,
  Composition,
  Easing,
  Img,
  interpolate,
  registerRoot,
  staticFile,
  useCurrentFrame,
} from 'remotion';

const shots = [
  { file: 'fix', agent: 'Codex', model: 'GPT-5.5', compute: 'AWS EC2' },
  { file: 'review', agent: 'Claude Code', model: 'Opus', compute: 'Daytona' },
];
const fps = 60;
const frames = 7 * fps;

function Sessions() {
  const frame = useCurrentFrame();
  const shot = shots[Math.floor(frame / frames)];
  const time = frame % frames;
  const reveal = interpolate(time, [0, 32, frames - 48, frames - 18], [0, 1, 1, 0], {
    extrapolateRight: 'clamp',
    easing: Easing.inOut(Easing.cubic),
  });

  return (
    <AbsoluteFill>
      {/* Keep the browser pixels aligned to the output grid. Only the editorial caption moves. */}
      <Img src={staticFile(shot.file + '.png')} />
      <div
        style={{
          position: 'absolute',
          left: 66,
          bottom: 540,
          paddingLeft: 42,
          borderLeft: '7px solid #87dac9',
          fontFamily: 'Arial, sans-serif',
          color: 'white',
          lineHeight: 1.35,
          fontSize: 56,
          opacity: reveal,
          transform: `translateY(${(1 - reveal) * 48}px)`,
        }}
      >
        <strong>{shot.agent}</strong>
        <div style={{ color: '#ced7e1' }}>{shot.model}</div>
        <div style={{ color: '#87dac9' }}>on {shot.compute}</div>
      </div>
    </AbsoluteFill>
  );
}

registerRoot(() => (
  <Composition
    id="Sessions"
    component={Sessions}
    width={3840}
    height={2160}
    fps={fps}
    durationInFrames={frames * shots.length}
  />
));
