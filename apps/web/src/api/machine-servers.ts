import { MachineServersView, type PutRepositoryServers, type RemoveMachineServer } from '@yoke/contracts';
import { z } from 'zod';
import type { Send } from './client.ts';

const Ignored = z.unknown();
const id = encodeURIComponent;
const session = (org: string, sessionId: string) => `/api/v1/orgs/${id(org)}/sessions/${id(sessionId)}`;

/** MCP servers of the harness's own configuration on the machine. Part of the client in `client.ts`. */
export function machineServersApi(send: Send) {
  return {
    machineServers: (org: string, sessionId: string, signal?: AbortSignal) =>
      send('GET', `${session(org, sessionId)}/machine-servers`, { schema: MachineServersView, signal }),
    removeMachineServer: (org: string, sessionId: string, body: RemoveMachineServer) =>
      send('POST', `${session(org, sessionId)}/machine-servers/remove`, { schema: Ignored, body }),
    putRepositoryServers: (org: string, sessionId: string, body: PutRepositoryServers) =>
      send('PUT', `${session(org, sessionId)}/repository-servers`, { schema: Ignored, body }),
  };
}
