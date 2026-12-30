// Counts the lines on stdin that contain a stored login, and prints only the numbers.
import { createInterface } from 'node:readline';
import { secrets } from './logins.ts';

const matches = new Map(secrets.map(({ name }) => [name, 0]));
let lines = 0;
for await (const line of createInterface({ input: process.stdin })) {
  lines += 1;
  for (const { name, value } of secrets) {
    if (line.includes(value)) matches.set(name, (matches.get(name) ?? 0) + 1);
  }
}
const found = [...matches.values()].reduce((sum, count) => sum + count, 0);
console.log(`${String(found)} matches of ${String(secrets.length)} secrets in ${String(lines)} log lines`);
for (const [name, count] of matches) if (count > 0) console.log(`  ${name}: ${String(count)}`);
process.exitCode = found === 0 && lines > 0 ? 0 : 1;
