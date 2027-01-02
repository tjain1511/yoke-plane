import { describe, expect, it } from 'vitest';
import { outlineText } from './providers.ts';

const GIB = 1024;

describe('the size of machines in a line', () => {
  it.each([
    [{}, ''],
    [{ vcpus: {} }, ''],
    [{ region: 'eu' }, 'eu'],
    [{ vcpus: { min: 2, max: 2 }, memoryMib: { min: 8 * GIB, max: 8 * GIB } }, '2 vCPU · 8 GiB'],
    [{ vcpus: { min: 2 }, memoryMib: { min: 2 * GIB } }, 'from 2 vCPU · from 2 GiB'],
    [
      { vcpus: { min: 2, max: 32 }, memoryMib: { min: 512, max: 4 * GIB } },
      '2 to 32 vCPU · 512 MiB to 4 GiB',
    ],
    [{ diskMib: { max: 64 * GIB } }, 'up to 64 GiB disk'],
    [
      { region: 'eu-west-1', instanceType: 't3.small', diskMib: { min: 16 * GIB, max: 16 * GIB } },
      't3.small · 16 GiB disk · eu-west-1',
    ],
  ])('%j', (outline, text) => {
    expect(outlineText(outline)).toBe(text);
  });
});
