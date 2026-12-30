import type { SshKey } from './keys.ts';

/** Seconds since 1970 at which the machine ends itself. */
export const BACKSTOP_FILE = '/etc/yoke/backstop';

const SCRIPT = `#!/bin/sh
# Ends this machine once the platform should have done so long ago. EC2 terminates it, because it was
# launched with that shutdown behaviour. An unreadable deadline counts as past.
deadline=$(cat ${BACKSTOP_FILE} 2>/dev/null)
[ "$(date +%s)" -lt "\${deadline:-0}" ] || exec shutdown -h now
`;
const SERVICE = `[Unit]
Description=End this machine if the platform has forgotten it

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/yoke-backstop
`;
const TIMER = `[Unit]
Description=Check the deadline of this machine

[Timer]
OnBootSec=60
OnUnitActiveSec=60
AccuracySec=5

[Install]
WantedBy=timers.target
`;

/**
 * What cloud-init does at the first boot. Everything in the machine can read this, now and later, so
 * it holds no secret of the platform. The host key is one only towards the network between the worker
 * and the machine.
 */
export function userData(input: { hostKey: SshKey; loginKey: string; backstopAt: number }): string {
  const { hostKey, loginKey, backstopAt } = input;
  const file = (path: string, content: string, permissions = '0644') => ({
    path,
    content,
    permissions,
    owner: 'root:root',
  });
  const config = {
    ssh_deletekeys: true,
    ssh_keys: { ed25519_private: hostKey.privateKey, ed25519_public: hostKey.publicKey },
    ssh_authorized_keys: [loginKey],
    disable_root: true,
    ssh_pwauth: false,
    write_files: [
      file(BACKSTOP_FILE, `${String(backstopAt)}\n`),
      file('/usr/local/sbin/yoke-backstop', SCRIPT, '0755'),
      file('/etc/systemd/system/yoke-backstop.service', SERVICE),
      file('/etc/systemd/system/yoke-backstop.timer', TIMER),
    ],
    runcmd: [START_BACKSTOP],
  };
  // JSON is valid YAML.
  return `#cloud-config\n${JSON.stringify(config)}\n`;
}

/** Also part of the bootstrap, which therefore fails on a machine that would never end itself. */
export const START_BACKSTOP = 'systemctl daemon-reload && systemctl enable --now yoke-backstop.timer';
