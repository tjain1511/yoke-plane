import type { SshOpened } from '@yoke/contracts';

const DEFAULT_PORT = 22;

const destination = ({ username, server }: SshOpened) => `${username}@${server.host}`;
const portOption = ({ server }: SshOpened) =>
  server.port === DEFAULT_PORT ? '' : `-p ${String(server.port)} `;

export const shellCommand = (opened: SshOpened): string => `ssh ${portOption(opened)}${destination(opened)}`;

/** Makes a port of the machine one of this computer. */
export const forwardCommand = (opened: SshOpened, port: number): string => {
  const both = `${String(port)}:localhost:${String(port)}`;
  return `ssh -N -L ${both} ${portOption(opened)}${destination(opened)}`;
};

/** Makes the editor connect by itself and open the directory of the session. */
export function editorLink(opened: SshOpened): string {
  const { server, directory } = opened;
  const port = server.port === DEFAULT_PORT ? '' : `:${String(server.port)}`;
  const path = (directory ?? '').split('/').map(encodeURIComponent).join('/');
  return `vscode://vscode-remote/ssh-remote+${destination(opened)}${port}${path}?windowId=_blank`;
}
