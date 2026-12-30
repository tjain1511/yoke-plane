import { describe, expect, it } from 'vitest';
import { ConfigError, databaseEnv, loadEnv, port, serviceEnv } from './env.ts';

const schema = serviceEnv.extend({ ...databaseEnv.shape, PORT: port.default(8080) });

describe('loadEnv', () => {
  it('coerces values, applies defaults and treats empty strings as unset', () => {
    const env = { DATABASE_URL: 'postgres://u:p@db:5432/yoke', PORT: '9000', LOG_LEVEL: '' };
    expect(loadEnv(schema, env)).toEqual({
      DATABASE_URL: 'postgres://u:p@db:5432/yoke',
      PORT: 9000,
      LOG_LEVEL: 'info',
      HOST: '0.0.0.0',
    });
  });

  it('names every invalid variable without revealing its value', () => {
    const load = () => loadEnv(schema, { DATABASE_URL: 'mysql://u:hunter2@db/yoke', PORT: '70000' });
    expect(load).toThrow(ConfigError);
    expect(load).toThrow(/DATABASE_URL[^]*PORT/);
    expect(load).not.toThrow(/hunter2/);
  });
});
