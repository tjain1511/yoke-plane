import type { Artifact } from '@yoke/contracts';

// One file for each kind of preview. All of it is here, because the demo loads nothing.

const PAGE = `<!doctype html>
<html lang="en">
<title>Quoting in CSV</title>
<meta name="viewport" content="width=device-width">
<style>
  :root { color-scheme: light dark; font: 15px/1.5 system-ui, sans-serif; }
  body { margin: 0 auto; max-width: 40rem; padding: 1.5rem; }
  button { font: inherit; padding: 0.4rem 0.8rem; }
  output { display: block; margin-top: 1rem; padding: 0.75rem; border: 1px solid; border-radius: 0.5rem;
    font-family: ui-monospace, monospace; }
</style>
<main>
<h1>Quoting in CSV</h1>
<p>A field gets quotes when it has a separator, a quote or a new line.</p>
<label>Field <input id="field" value='one, "two"'></label>
<button id="copy">Copy</button>
<output id="shown" for="field"></output>
</main>
<script>
  const [field, shown] = [document.getElementById('field'), document.getElementById('shown')];
  const show = () => {
    const text = field.value;
    shown.textContent = /[",]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
  };
  field.addEventListener('input', show);
  document.getElementById('copy').addEventListener('click', () => navigator.clipboard.writeText(shown.textContent));
  show();
</script>
</html>
`;

const NOTEBOOK = JSON.stringify(
  {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: { language_info: { name: 'python' } },
    cells: [
      { cell_type: 'markdown', source: ['# Rows per day\n', '\n', 'How large the report **gets**.'] },
      {
        ...{ cell_type: 'code', execution_count: 1, source: 'rows = load("report.csv")\nprint(len(rows))' },
        outputs: [{ output_type: 'stream', name: 'stdout', text: ['9000\n'] }],
      },
      {
        ...{ cell_type: 'code', execution_count: 2, source: 'rows.plot(kind="bar")' },
        outputs: [
          {
            output_type: 'display_data',
            data: {
              'image/svg+xml': `<svg xmlns="http://www.w3.org/2000/svg" width="280" height="120" fill="#0f766e">
                <rect x="20" y="60" width="50" height="50"/><rect x="90" y="30" width="50" height="80"/>
                <rect x="160" y="45" width="50" height="65"/></svg>`,
            },
          },
        ],
      },
      {
        ...{ cell_type: 'code', execution_count: 3, source: 'rows["price"]' },
        outputs: [
          {
            ...{ output_type: 'error', ename: 'KeyError', evalue: "'price'" },
            traceback: ["\u001b[31mKeyError\u001b[0m: \u001b[1m'price'\u001b[0m"],
          },
        ],
      },
    ],
  },
  null,
  1,
);

const LOG = [
  '\x1b[1m RUN \x1b[0m \x1b[36m/workspace/web\x1b[0m',
  '',
  ' \x1b[32m✓\x1b[0m quotes a field with a separator \x1b[2m2 ms\x1b[0m',
  ' \x1b[32m✓\x1b[0m keeps empty fields empty \x1b[2m1 ms\x1b[0m',
  ' \x1b[33m↓\x1b[0m writes a million rows \x1b[2mskipped\x1b[0m',
  ' \x1b[31m✗ sorts by date\x1b[0m',
  '   \x1b[31mexpected 2026-01-02, got 2026-01-01\x1b[0m',
  '',
  ' Tests  \x1b[31m1 failed\x1b[0m, \x1b[32m2 passed\x1b[0m, \x1b[33m1 skipped\x1b[0m',
  '',
].join('\n');

const SETTINGS = `report:
  formats: [json, csv]
  columns:
    - { key: date, title: Date }
    - { key: name, title: Name }
  limit: 100000
`;

/** Two seconds of a square that moves. */
const CLIP = `data:video/webm;base64,${[
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAALGEU2bdLpNu4tTq4QVSalmU6yBoU',
  '27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggETTbuMU6uEHFO7a1OsggKw7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECfQAAAAAAAFlSua8iuAQAAAAAAAD/XgQFzxYgAAAAA',
  'AAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAvrwgDgkLCBoLqBWpqBAlWwhFW5gQESVMNn0HNzzWPAi2PFiA',
  'AAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMi4wMDAwMDAw',
  'MDAAH0O2dUFC54EAo9SBAACA8AUAnQEqoABaAABHCIWFiIWEiAICAnWqA/gCBpoT4Iaqk13EOqpNdxDqqTXcQ6qk13',
  'EOqpNdxBgA/vwp0f+IZ6PUyXf/omv6Jr+ia/+huACjmIEAyAARAgABEBAAGAAYWC/0AAiAgQAAAKOYgQGQABECAAEQ',
  'EAAYABhYL/QACICBAAAAo5iBAlgAEQIAARAQABgAGFgv9AAIgIEAAACjmIEDIAARAgABEBAAGAAYWC/0AAiAgQAAAK',
  'OYgQPoABECAAEQEAAYABhYL/QACICBAAAAo5iBBLAAEQIAARAQABgAGFgv9AAIgIEAAACjl4EFeADxAQABEBAUYABh',
  'YL/QACICBAAAo5iBBkAAEQIAARAQABgAGFgv9AAIgIEAAACjmIEHCAARAgABEBAAGAAYWC/0AAiAgQAAABxTu2uRu4',
  '+zgQC3iveBAfGCAWjwgQM=',
].join('')}`;

/** A tone, as the simplest file that has one. */
function tone(): string {
  const [rate, count] = [8_000, 8_000];
  const bytes = new DataView(new ArrayBuffer(44 + count));
  const text = (at: number, value: string) => {
    for (let index = 0; index < value.length; index++) bytes.setUint8(at + index, value.charCodeAt(index));
  };
  text(0, 'RIFF');
  bytes.setUint32(4, 36 + count, true);
  text(8, 'WAVEfmt ');
  bytes.setUint32(16, 16, true);
  bytes.setUint16(20, 1, true);
  bytes.setUint16(22, 1, true);
  bytes.setUint32(24, rate, true);
  bytes.setUint32(28, rate, true);
  bytes.setUint16(32, 1, true);
  bytes.setUint16(34, 8, true);
  text(36, 'data');
  bytes.setUint32(40, count, true);
  for (let at = 0; at < count; at++) {
    bytes.setUint8(44 + at, 128 + Math.round(40 * Math.sin((2 * Math.PI * 440 * at) / rate)));
  }
  const all = Array.from(new Uint8Array(bytes.buffer), (byte) => String.fromCharCode(byte)).join('');
  return `data:audio/wav;base64,${btoa(all)}`;
}

type DemoPreview = Pick<Artifact, 'title' | 'path' | 'fileKind' | 'mediaType'> &
  ({ text: string } | { url: string; bytes: number });
const text = { fileKind: 'text', mediaType: 'text/plain' } as const;
const binary = { fileKind: 'binary' } as const;

export const DEMO_PREVIEWS: readonly DemoPreview[] = [
  { ...text, mediaType: 'text/html', title: 'Quoting, to try out', path: 'outputs/quoting.html', text: PAGE },
  { ...text, title: 'Rows per day', path: 'outputs/rows.ipynb', text: NOTEBOOK },
  { ...text, title: 'Run of the tests', path: 'outputs/tests.log', text: LOG },
  { ...text, title: 'Settings of the report', path: 'outputs/report.yaml', text: SETTINGS },
  {
    ...{ ...binary, mediaType: 'video/webm', title: 'The new report', path: 'outputs/report.webm' },
    ...{ url: CLIP, bytes: 758 },
  },
  {
    ...{ ...binary, mediaType: 'audio/wav', title: 'Sound when it is done', path: 'outputs/done.wav' },
    ...{ url: tone(), bytes: 8_044 },
  },
  {
    ...{ ...binary, title: 'Letter to the team', path: 'outputs/letter.docx' },
    mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ...{ url: 'data:,', bytes: 18_430 },
  },
];
