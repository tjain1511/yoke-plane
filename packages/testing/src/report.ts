/**
 * Notes that a rollout gate takes while it runs, such as measured times. Printed only when asked for
 * with `YOKE_GATE_REPORT=1`; the assertions are in the tests.
 */
export function gateReport(gate: string): { add: (line: string) => void; print: () => void } {
  const lines: string[] = [];
  return {
    add: (line) => lines.push(line),
    print: () => {
      if (process.env['YOKE_GATE_REPORT'] === undefined || lines.length === 0) return;
      process.stdout.write(`\n${gate}\n${lines.map((line) => `  ${line}\n`).join('')}`);
    },
  };
}
