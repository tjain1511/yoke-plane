import {
  AbsoluteFill,
  Composition,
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
const frames = 210;

function Sessions() {
  const frame = useCurrentFrame();
  const shot = shots[Math.floor(frame / frames)];
  const scale = interpolate(frame % frames, [0, frames - 1], [1, 1.024]);
  return (
    <AbsoluteFill
      style={{
        background: 'radial-gradient(ellipse at top, #354456, #0a101a)',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 34,
        fontFamily: 'Arial, sans-serif',
        fontSize: 34,
        color: 'white',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
        <strong>{shot.agent}</strong>
        <span style={{ color: '#cad7e7' }}>{shot.model}</span>
        <span style={{ color: '#8ddfce' }}>on {shot.compute}</span>
      </div>
      <Img
        src={staticFile(shot.file + '.png')}
        style={{
          width: 1480,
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
    durationInFrames={frames * shots.length}
  />
));
