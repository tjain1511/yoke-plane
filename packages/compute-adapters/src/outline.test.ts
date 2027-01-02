import { MachineOutline } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { machineOutline } from './outline.ts';

const projectId = '0193f3a0-0000-4000-8000-0000000000b1';
const GIB = 1024;

describe('what a configuration says about machines', () => {
  it.each([
    ['daytona', {}, { vcpus: { min: 2 }, memoryMib: { min: 2 * GIB } }],
    [
      'daytona',
      {
        ...{ region: 'eu', cpu: 2, cpuMax: 16, diskMaxMib: 64 * GIB },
        ...{ memoryMib: 4 * GIB, memoryMaxMib: 32 * GIB },
      },
      {
        region: 'eu',
        vcpus: { min: 4, max: 32 },
        memoryMib: { min: 4 * GIB, max: 32 * GIB },
        diskMib: { max: 64 * GIB },
      },
    ],
    [
      'aws-ec2',
      { region: 'eu-west-1' },
      { region: 'eu-west-1', instanceType: 't3.small', diskMib: { min: 16 * GIB, max: 16 * GIB } },
    ],
    [
      'aws-ec2',
      { region: 'eu-west-1', instanceType: 'm7i.large', volumeGib: 100 },
      { region: 'eu-west-1', instanceType: 'm7i.large', diskMib: { min: 100 * GIB, max: 100 * GIB } },
    ],
    ['railway', { projectId }, {}],
    [
      'railway',
      { projectId, region: 'eu-west', cpu: 4, memoryMib: 8 * GIB },
      { region: 'eu-west', vcpus: { min: 4, max: 4 }, memoryMib: { min: 8 * GIB, max: 8 * GIB } },
    ],
    ['local', {}, {}],
    // Nothing that is wrong gets in the way of a list.
    ['railway', { cpu: 'many' }, {}],
  ] as const)('%s: %j', (kind, config, outline) => {
    expect(JSON.parse(JSON.stringify(machineOutline(kind, config)))).toEqual(outline);
    expect(MachineOutline.strict().parse(machineOutline(kind, config))).toBeDefined();
  });
});
