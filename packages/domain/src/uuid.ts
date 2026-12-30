/**
 * UUIDv7: 48-bit Unix milliseconds, then random bits. Rows keyed by it sort by creation time.
 * `random` is injected so the package stays free of IO.
 */
export function uuidv7(nowMs: number, random: (bytes: number) => Uint8Array): string {
  const b = new Uint8Array(16);
  b.set(random(10), 6);
  let ms = BigInt(Math.floor(nowMs));
  for (let i = 5; i >= 0; i--) {
    b[i] = Number(ms & 0xffn);
    ms >>= 8n;
  }
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x70;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
