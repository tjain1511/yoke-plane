/** The ways a value may be written without being meant to be hidden. */
export function encodings(value: string): Record<string, string> {
  const escaped = JSON.stringify(value).slice(1, -1);
  const bytes = Buffer.from(value);
  const found: Record<string, string> = {
    plain: value,
    'JSON string': escaped,
    'JSON in a JSON string': JSON.stringify(escaped).slice(1, -1),
    'URL component': encodeURIComponent(value),
    'form field': new URLSearchParams({ v: value }).toString().slice(2),
    hex: bytes.toString('hex'),
  };
  // Inside a longer text, such as `user:value`, base64 depends on where the value begins. The first
  // and last characters also depend on what is around it, so they are left out.
  for (const before of [0, 1, 2]) {
    const padded = Buffer.concat([Buffer.alloc(before), bytes]);
    const whole = padded.subarray(before === 0 ? 0 : 3, padded.length - (padded.length % 3));
    found[`base64 at ${String(before)}`] = whole.toString('base64');
    found[`base64url at ${String(before)}`] = whole.toString('base64url');
  }
  return found;
}

/** Which of these secrets a text holds, and in which form. Never says the secret itself. */
export function findLeaks(text: string, secrets: Readonly<Record<string, string>>): string[] {
  return Object.entries(secrets).flatMap(([name, value]) => {
    if (value.length < 12) throw new Error(`${name} is too short to be told from other text`);
    return Object.entries(encodings(value))
      .filter(([, form]) => text.includes(form))
      .map(([how]) => `${name} (${how})`);
  });
}
