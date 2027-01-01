/**
 * For what the control plane reads on a machine with a command: a script for Node.js, which may be the one
 * that the runtime came with. A shell may say something before and after what it prints.
 */
const MARK = 'yoke-sign-ins';

/** What a script prints its answer with. */
export const PRINT = `(value) => console.log('<${MARK}>' + JSON.stringify(value) + '</${MARK}>')`;

/** `argument` is what the script gets as its first one. */
export const nodeCommand = (script: string, argument = ''): string => {
  const load = `eval(Buffer.from("${Buffer.from(script).toString('base64')}","base64").toString())`;
  return `PATH="$PATH:$(echo /opt/yoke/node-*/bin | tr ' ' ':')" node -e '${load}' ${argument}`.trim();
};

/** Undefined: there is no answer that can be read. */
export function printed(output: string): unknown {
  const [, text] = new RegExp(`<${MARK}>([\\s\\S]*?)</${MARK}>`).exec(output) ?? [];
  try {
    return text === undefined ? undefined : (JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
}
