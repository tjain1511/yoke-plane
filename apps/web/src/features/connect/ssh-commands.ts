import type { SshOpened } from '@yoke/contracts';

/** Where to log in, and as whom: a one-time name, or for a key the ID of the session. */
export type SshWay = Pick<SshOpened, 'server' | 'username' | 'directory'>;

const DEFAULT_PORT = 22;

const destination = ({ username, server }: SshWay) => `${username}@${server.host}`;
const portOption = ({ server }: SshWay) => (server.port === DEFAULT_PORT ? '' : `-p ${String(server.port)} `);

export const shellCommand = (way: SshWay): string => `ssh ${portOption(way)}${destination(way)}`;

/** Makes a port of the machine one of this computer. */
export const forwardCommand = (way: SshWay, port: number): string => {
  const both = `${String(port)}:localhost:${String(port)}`;
  return `ssh -N -L ${both} ${portOption(way)}${destination(way)}`;
};

/** Makes the editor connect by itself and open the directory of the session. */
export function editorLink(way: SshWay): string {
  const { server, directory } = way;
  const port = server.port === DEFAULT_PORT ? '' : `:${String(server.port)}`;
  const path = (directory ?? '').split('/').map(encodeURIComponent).join('/');
  return `vscode://vscode-remote/ssh-remote+${destination(way)}${port}${path}?windowId=_blank`;
}
