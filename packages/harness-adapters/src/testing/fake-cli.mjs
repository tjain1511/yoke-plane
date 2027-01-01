// Stands in for a vendor CLI in tests: replays one recorded transcript and checks what it is sent.
// Usage: node fake-cli.mjs <transcript.json> <record.json> [the adapter's own arguments]
//
// Transcript steps, in order:
//   { "out": {…} }     prints a message          { "raw": "…" }     prints a line as it is
//   { "in": {…} }      waits for a message that contains at least these fields
//   { "signal": "…" }  waits for a signal        { "stderr": "…" }  writes to stderr
//   { "append": "path in HOME", "text": "…" }  adds to a file, as a CLI does to its own records
//   { "wait": ms }     lets time pass, as it did in the recording
//   { "quiet": ms }    lets time pass in which it must not be sent anything
//   { "hang": true }   ignores its input and signals from here on
//   { "exit": n }      exits; without it, exits with 0 when the input ends
//
// Beside the steps, `asides` gives results by method. Such a request may come at any time. One under the name
// of a command (`usage`) is what the program prints when it is run with that instead.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { setInterval, setTimeout } from 'node:timers';

const [transcriptFile, recordFile, ...args] = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('fake-cli 1.2.3 (test)');
  process.exit(0);
}

const { steps, asides = {} } = JSON.parse(readFileSync(transcriptFile, 'utf8'));
if (args[0] === 'usage') {
  if (asides.usage) console.log(JSON.stringify(asides.usage));
  process.exit(asides.usage ? 0 : 1);
}

const files = (dir) =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
    : [];
const home = process.env.HOME ?? '';
const record = {
  pid: process.pid,
  args,
  cwd: process.cwd(),
  repository: files(process.cwd())
    .map((path) => relative(process.cwd(), path))
    .filter((path) => !path.startsWith('.yoke')),
  path: process.env.PATH ?? '',
  // Names only, as a real secret would be here. `__CF…` is added by macOS.
  envNames: Object.keys(process.env)
    .filter((name) => !name.startsWith('__CF'))
    .sort(),
  files: Object.fromEntries(
    files(home).map((path) => [
      path.slice(home.length + 1),
      { mode: (statSync(path).mode & 0o777).toString(8), content: readFileSync(path, 'utf8') },
    ]),
  ),
  received: [],
  mismatch: null,
};
const save = () => {
  writeFileSync(recordFile, JSON.stringify(record));
};
save();

const contains = (actual, expected) =>
  typeof expected === 'object' && expected !== null
    ? typeof actual === 'object' &&
      actual !== null &&
      Object.entries(expected).every(([key, value]) => contains(actual[key], value))
    : actual === expected;

const input = [];
let ended = false;
let wake = () => undefined;
const signals = [];
createInterface({ input: process.stdin })
  .on('line', (line) => {
    const message = JSON.parse(line);
    record.received.push(message);
    save();
    if (message.method in asides) {
      console.log(JSON.stringify({ id: message.id, ...asides[message.method] }));
      return;
    }
    input.push(message);
    wake();
  })
  .on('close', () => {
    ended = true;
    wake();
  });
const change = () =>
  new Promise((resolve) => {
    wake = resolve;
  });

for (const step of steps) {
  if ('out' in step) console.log(JSON.stringify(step.out));
  else if ('raw' in step) console.log(step.raw);
  else if ('stderr' in step) console.error(step.stderr);
  else if ('append' in step) {
    const path = join(home, step.append);
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, step.text);
  } else if ('in' in step) {
    while (input.length === 0) {
      if (ended) process.exit(98);
      await change();
    }
    const message = input.shift();
    if (!contains(message, step.in)) {
      record.mismatch = { expected: step.in, actual: message };
      save();
      process.exit(97);
    }
  } else if ('signal' in step) {
    process.once(step.signal, () => {
      signals.push(step.signal);
      wake();
    });
    while (!signals.includes(step.signal)) await change();
  } else if ('wait' in step) {
    await new Promise((resolve) => setTimeout(resolve, step.wait));
  } else if ('quiet' in step) {
    await new Promise((resolve) => setTimeout(resolve, step.quiet));
    if (input.length > 0) {
      record.mismatch = { expected: 'nothing yet', actual: input[0] };
      save();
      process.exit(97);
    }
  } else if ('hang' in step) {
    process.on('SIGTERM', () => undefined);
    setInterval(() => undefined, 1_000);
    await new Promise(() => undefined);
  } else if ('exit' in step) process.exit(step.exit);
}
while (!ended) await change();
process.exit(0);
