import { describe, expect, it } from 'vitest';
import { ControlFrame } from '@yoke/contracts';

describe('runtime handshake frames', () => {
  it('requires a resume token in welcome and accepts a rejection', () => {
    const welcome = {
      type: 'welcome',
      protocol: 1,
      sessionId: '0193f3a0-0000-7000-8000-000000000001',
      generation: 1,
    };
    expect(ControlFrame.safeParse(welcome).success).toBe(false);
    expect(ControlFrame.safeParse({ ...welcome, resumeToken: 'r'.repeat(32) }).success).toBe(true);
    expect(ControlFrame.safeParse({ type: 'rejected', reason: 'bad_token' }).success).toBe(true);
    expect(ControlFrame.safeParse({ type: 'rejected', reason: 'because' }).success).toBe(false);
  });
});
