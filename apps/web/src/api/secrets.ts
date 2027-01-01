import {
  AwsAccountList,
  AwsRoleList,
  type CreateSecretBinding,
  type CreateSecretSource,
  MachineNetworkList,
  NetworkPeerList,
  type PutSecretSourceConfiguration,
  type PutSessionSecretBindings,
  SecretBindingList,
  SecretBindingView,
  SecretSourceList,
  SecretSourceView,
  SessionSecretBindingList,
  type UpdateSecretSource,
} from '@yoke/contracts';
import { z } from 'zod';
import type { Send } from './client.ts';

const Ignored = z.unknown();

/** What is left out has its default. */
export type NewSecretSource = z.input<typeof CreateSecretSource>;

/** Secret sources and what sessions get from them. Part of the client in `client.ts`. */
export function secretsApi(send: Send) {
  const id = encodeURIComponent;
  const orgPath = (org: string) => `/api/v1/orgs/${id(org)}`;
  const sources = (org: string) => `${orgPath(org)}/secret-sources`;
  const source = (org: string, sourceId: string) => `${sources(org)}/${id(sourceId)}`;
  const bindings = (org: string) => `${orgPath(org)}/secret-bindings`;
  const ofSession = (org: string, sessionId: string) =>
    `${orgPath(org)}/sessions/${id(sessionId)}/secret-bindings`;

  return {
    secretSources: (org: string, signal?: AbortSignal) =>
      send('GET', sources(org), { schema: SecretSourceList, signal }),
    secretSource: (org: string, sourceId: string, signal?: AbortSignal) =>
      send('GET', source(org, sourceId), { schema: SecretSourceView, signal }),
    createSecretSource: (org: string, body: NewSecretSource) =>
      send('POST', sources(org), { schema: SecretSourceView, body }),
    updateSecretSource: (org: string, sourceId: string, body: UpdateSecretSource) =>
      send('PATCH', source(org, sourceId), { schema: SecretSourceView, body }),
    configureSecretSource: (org: string, sourceId: string, body: PutSecretSourceConfiguration) =>
      send('PUT', `${source(org, sourceId)}/configuration`, { schema: SecretSourceView, body }),
    /** Answers when the source has. What it found wrong is in the view, not an error. */
    checkSecretSource: (org: string, sourceId: string) =>
      send('POST', `${source(org, sourceId)}/validate`, { schema: SecretSourceView }),
    removeSecretSource: (org: string, sourceId: string) =>
      send('DELETE', source(org, sourceId), { schema: Ignored }),

    /** Answers with a code that the person confirms at AWS. */
    startAwsSignIn: (org: string, sourceId: string) =>
      send('POST', `${source(org, sourceId)}/aws-sign-in`, { schema: SecretSourceView }),
    checkAwsSignIn: (org: string, sourceId: string, signal?: AbortSignal) =>
      send('POST', `${source(org, sourceId)}/aws-sign-in/check`, { schema: SecretSourceView, signal }),
    endAwsSignIn: (org: string, sourceId: string) =>
      send('DELETE', `${source(org, sourceId)}/aws-sign-in`, { schema: SecretSourceView }),
    awsAccounts: (org: string, sourceId: string, signal?: AbortSignal) =>
      send('GET', `${source(org, sourceId)}/aws-accounts`, { schema: AwsAccountList, signal }),
    awsRoles: (org: string, sourceId: string, accountId: string, signal?: AbortSignal) =>
      send('GET', `${source(org, sourceId)}/aws-accounts/${id(accountId)}/roles`, {
        schema: AwsRoleList,
        signal,
      }),

    networkPeers: (org: string, sourceId: string, signal?: AbortSignal) =>
      send('GET', `${source(org, sourceId)}/peers`, { schema: NetworkPeerList, signal }),
    sessionNetworks: (org: string, sessionId: string, signal?: AbortSignal) =>
      send('GET', `${orgPath(org)}/sessions/${id(sessionId)}/networks`, {
        schema: MachineNetworkList,
        signal,
      }),
    joinSessionNetworks: (org: string, sessionId: string) =>
      send('POST', `${orgPath(org)}/sessions/${id(sessionId)}/networks/join`, { schema: MachineNetworkList }),

    /** With a project: those that count for its sessions. */
    secretBindings: (org: string, projectId: string | undefined, signal?: AbortSignal) => {
      const query = projectId === undefined ? '' : `?projectId=${id(projectId)}`;
      return send('GET', `${bindings(org)}${query}`, { schema: SecretBindingList, signal });
    },
    createSecretBinding: (org: string, body: CreateSecretBinding) =>
      send('POST', bindings(org), { schema: SecretBindingView, body }),
    removeSecretBinding: (org: string, bindingId: string) =>
      send('DELETE', `${bindings(org)}/${id(bindingId)}`, { schema: Ignored }),

    sessionSecretBindings: (org: string, sessionId: string, signal?: AbortSignal) =>
      send('GET', ofSession(org, sessionId), { schema: SessionSecretBindingList, signal }),
    putSessionSecretBindings: (org: string, sessionId: string, body: PutSessionSecretBindings) =>
      send('PUT', ofSession(org, sessionId), { schema: SessionSecretBindingList, body }),
  };
}
