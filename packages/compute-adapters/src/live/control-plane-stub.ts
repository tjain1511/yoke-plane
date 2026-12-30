// The control-plane stub as a program, for the live tests: it runs inside the machine, next to the
// runtime, so that nothing outside has to reach this computer. Usage: node stub.mjs <directory> <port>
// It appends every received frame to <directory>/frames.jsonl and follows <directory>/commands.jsonl.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeControlPlane } from '@yoke/testing/control-plane';

export type StubCommand = { do: 'turn'; turnId: string; input: string } | { do: 'drop' };

const [, , directory, port] = process.argv;
if (directory === undefined || port === undefined) throw new Error('missing arguments');
const plane = await FakeControlPlane.start({ port: Number(port) });

let recorded = 0;
let followed = 0;
setInterval(() => {
  for (const entry of plane.received.slice(recorded)) {
    appendFileSync(join(directory, 'frames.jsonl'), `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
    recorded++;
  }
  const lines = readFileSync(join(directory, 'commands.jsonl'), 'utf8').split('\n').slice(0, -1);
  for (const line of lines.slice(followed)) {
    followed++;
    const command = JSON.parse(line) as StubCommand;
    if (command.do === 'turn') plane.startTurn(command.turnId, command.input);
    else plane.drop();
  }
}, 20);
