import type { SshOpened } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { editorLink, forwardCommand, shellCommand } from './ssh-commands.ts';

const opened = (port: number, directory: string | null) =>
  ({
    username: 'y-abc',
    directory,
    server: { host: 'ssh.example.test', port, hostKey: { type: 'ssh-ed25519', fingerprint: 'SHA256:x' } },
  }) as SshOpened;

it('makes commands and a link that work as they are', () => {
  const other = opened(2222, '/home/yoke/work/a b');
  expect(shellCommand(other)).toBe('ssh -p 2222 y-abc@ssh.example.test');
  expect(forwardCommand(other, 5173)).toBe(
    'ssh -N -L 5173:localhost:5173 -p 2222 y-abc@ssh.example.test',
  );
  expect(editorLink(other)).toBe(
    'vscode://vscode-remote/ssh-remote+y-abc@ssh.example.test:2222/home/yoke/work/a%20b?windowId=_blank',
  );
  const usual = opened(22, null);
  expect(shellCommand(usual)).toBe('ssh y-abc@ssh.example.test');
  expect(editorLink(usual)).toBe('vscode://vscode-remote/ssh-remote+y-abc@ssh.example.test?windowId=_blank');
});
