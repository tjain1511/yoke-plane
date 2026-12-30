import { describe, expect, it } from 'vitest';
import { HealthResponse, healthResponse } from './health.ts';

describe('healthResponse', () => {
  it('is ok when there is nothing to check', () => {
    expect(healthResponse('api')).toEqual({ service: 'api', status: 'ok', checks: {} });
  });

  it('is unavailable when any check fails, and matches the schema', () => {
    const response = healthResponse('api', { database: false, cache: true });
    expect(response).toEqual({
      service: 'api',
      status: 'unavailable',
      checks: { database: 'failed', cache: 'ok' },
    });
    expect(HealthResponse.parse(response)).toEqual(response);
  });
});
