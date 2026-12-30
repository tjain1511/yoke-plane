import { z } from 'zod';

/** Returned by /healthz and /readyz of every service. `status` is `ok` only when every check is. */
export const HealthResponse = z.object({
  service: z.string().min(1),
  status: z.enum(['ok', 'unavailable']),
  checks: z.record(z.string(), z.enum(['ok', 'failed'])),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export function healthResponse(service: string, checks: Record<string, boolean> = {}): HealthResponse {
  const results = Object.entries(checks);
  return {
    service,
    status: results.every(([, passed]) => passed) ? 'ok' : 'unavailable',
    checks: Object.fromEntries(results.map(([name, passed]) => [name, passed ? 'ok' : 'failed'])),
  };
}
