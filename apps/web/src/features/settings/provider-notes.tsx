import type { ComputeKind } from '@yoke/contracts';
import { Alert, CodeBlock, CollapsibleCard } from '@yoke/ui';
import type { ReactNode } from 'react';

/** What the EC2 adapter calls. Also in docs/development/setup.md. */
const EC2_ACTIONS = [
  'RunInstances',
  'StartInstances',
  'StopInstances',
  'TerminateInstances',
  'CreateTags',
  'DeleteVolume',
  'DeleteNetworkInterface',
  'CreateSecurityGroup',
  'DeleteSecurityGroup',
  'AuthorizeSecurityGroupIngress',
  'RevokeSecurityGroupIngress',
  'DescribeInstances',
  'DescribeInstanceTypes',
  'DescribeImages',
  'DescribeVolumes',
  'DescribeNetworkInterfaces',
  'DescribeSecurityGroups',
  'DescribeSubnets',
  'DescribeVpcs',
];

const REACHABLE =
  'Machines connect to this platform over the internet. They cannot reach one that runs on your own computer.';

const NOTES: Partial<Record<ComputeKind, { points: string[]; more?: ReactNode }>> = {
  daytona: { points: [REACHABLE] },
  'aws-ec2': {
    points: [
      'Use an IAM user of its own that can do nothing but the EC2 actions below.',
      'Machines need a public address. The worker opens port 22 to its own address, and only while it needs it.',
      'The free plan excludes larger types such as t3.medium. The validation does not notice: AWS refuses the first machine.',
      REACHABLE,
    ],
    more: (
      <CollapsibleCard summary="EC2 actions to allow">
        <CodeBlock title="IAM actions" code={EC2_ACTIONS.map((action) => `ec2:${action}`).join('\n')} />
      </CollapsibleCard>
    ),
  },
  railway: {
    points: [
      'Use a workspace token and an empty project.',
      'Machines cannot be paused. An idle one is destroyed with its disk; the conversation is kept.',
      'The trial plan allows 2 CPU and 1907 MiB for a machine, and 10 machines at once.',
      REACHABLE,
    ],
  },
};

/** What somebody has to prepare at the provider, or should know before choosing it. */
export function ProviderNotes({ kind }: { kind: ComputeKind }) {
  const notes = NOTES[kind];
  if (!notes) return null;
  return (
    <div className="grid grid-cols-1 gap-3">
      <Alert title="Before you start">
        <ul className="grid list-disc gap-1 pl-4">
          {notes.points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
      </Alert>
      {notes.more}
    </div>
  );
}
