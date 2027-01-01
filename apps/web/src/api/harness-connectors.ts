import {
  ConnectorAddressCheck,
  ConnectorDetail,
  ConnectorHarnessSignInStart,
  type HarnessKind,
  type KeepMachineSignIn,
  KeptMachineSignIn,
  MachineSignIns,
} from '@yoke/contracts';
import { z } from 'zod';
import type { Send } from './client.ts';

const Ignored = z.unknown();
const id = encodeURIComponent;
const organization = (org: string) => `/api/v1/orgs/${id(org)}`;
const connector = (org: string, connectorId: string) => `${organization(org)}/connectors/${id(connectorId)}`;
const onMachine = (org: string, sessionId: string) =>
  `${organization(org)}/sessions/${id(sessionId)}/machine-sign-ins`;

/** Connectors that the program of a harness connects to. Part of the client in `client.ts`. */
export function harnessConnectorsApi(send: Send) {
  return {
    checkConnectorAddress: (org: string, url: string) =>
      send('POST', `${organization(org)}/connector-address-checks`, {
        schema: ConnectorAddressCheck,
        body: { url },
      }),
    startConnectorHarnessSignIn: (org: string, connectorId: string, harness: HarnessKind) =>
      send('POST', `${connector(org, connectorId)}/harness-sign-ins`, {
        schema: ConnectorHarnessSignInStart,
        body: { harness },
      }),
    finishConnectorHarnessSignIn: (
      org: string,
      connectorId: string,
      signInId: string,
      returnAddress: string,
    ) =>
      send('POST', `${connector(org, connectorId)}/harness-sign-ins/${id(signInId)}`, {
        schema: ConnectorDetail,
        body: { returnAddress },
      }),
    cancelConnectorHarnessSignIn: (org: string, connectorId: string, signInId: string) =>
      send('DELETE', `${connector(org, connectorId)}/harness-sign-ins/${id(signInId)}`, { schema: Ignored }),
    endConnectorHarnessSignIn: (org: string, connectorId: string, harness: HarnessKind) =>
      send('DELETE', `${connector(org, connectorId)}/harnesses/${id(harness)}/sign-in`, {
        schema: ConnectorDetail,
      }),
    machineSignIns: (org: string, sessionId: string, signal?: AbortSignal) =>
      send('GET', onMachine(org, sessionId), { schema: MachineSignIns, signal }),
    keepMachineSignIn: (org: string, sessionId: string, body: KeepMachineSignIn) =>
      send('POST', onMachine(org, sessionId), { schema: KeptMachineSignIn, body }),
  };
}
