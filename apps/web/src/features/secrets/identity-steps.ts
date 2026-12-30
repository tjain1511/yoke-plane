import type { SecretSourceView } from '@yoke/contracts';

export interface SetupStep {
  title: string;
  hint: string;
  code: string;
}

/** For a shell, which takes everything between single quotes as it is. */
const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** How the other side comes to trust this source and no other. Empty when it stores a credential. */
export function setupSteps({ config, identity }: Pick<SecretSourceView, 'config' | 'identity'>): SetupStep[] {
  if (!identity || (config.kind !== 'aws_role' && config.kind !== 'vault')) return [];
  const { issuer, subject, audience } = identity;
  if (config.kind === 'aws_role') {
    const [, partition = 'aws', , , account = ''] = config.roleArn.split(':');
    const provider = issuer.replace(/^https?:\/\//, '');
    const policy = {
      Version: '2012-10-17',
      Statement: [
        {
          Effect: 'Allow',
          Principal: { Federated: `arn:${partition}:iam::${account}:oidc-provider/${provider}` },
          Action: ['sts:AssumeRoleWithWebIdentity', ...(config.sessionTags ? ['sts:TagSession'] : [])],
          Condition: { StringEquals: { [`${provider}:aud`]: audience, [`${provider}:sub`]: subject } },
        },
      ],
    };
    return [
      {
        title: 'Add the identity provider',
        hint: 'Once for each AWS account, however many connections use it.',
        code: `aws iam create-open-id-connect-provider --url ${quoted(issuer)} --client-id-list ${quoted(audience)}`,
      },
      {
        title: 'Trust policy of the role',
        hint: 'Only this connection may assume the role. Give the role no more rights than sessions need.',
        code: JSON.stringify(policy, null, 2),
      },
    ];
  }
  const { authMount, role = '', tokenPolicies, tokenSeconds } = config;
  return [
    {
      title: 'Turn on the JWT method',
      hint: 'Once for each mount, however many connections use it.',
      code: [
        `vault auth enable -path=${quoted(authMount)} jwt`,
        `vault write ${quoted(`auth/${authMount}/config`)} oidc_discovery_url=${quoted(issuer)} bound_issuer=${quoted(issuer)}`,
      ].join('\n'),
    },
    {
      title: 'Add the role',
      hint: 'Only this connection may sign in to it. Replace the policy with one that allows what sessions need.',
      code: [
        `vault write ${quoted(`auth/${authMount}/role/${role}`)}`,
        '  role_type=jwt user_claim=session_id',
        `  bound_audiences=${quoted(audience)}`,
        `  bound_subject=${quoted(subject)}`,
        `  token_policies=${quoted(tokenPolicies.join(',') || 'your-policy')} token_ttl=${String(tokenSeconds)}s`,
      ].join(' \\\n'),
    },
  ];
}
