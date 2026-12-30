import { AddSshKey, Id, type SshKey, type SshKeyList } from '@yoke/contracts';
import { addSshKey, listSshKeys, listUserOrganizations, removeSshKey } from '@yoke/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { readPublicKey } from '../access/ssh/keys.ts';
import { auditUserAction } from '../audit.ts';
import { signedIn } from '../auth/authenticate.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { parse } from '../http/validation.ts';

const MAX_KEYS = 20;

/** The SSH keys of the person who is signed in. An API token cannot give itself a way in. */
export function registerSshKeyRoutes(app: FastifyInstance, { db, clock }: ApiDependencies): void {
  /** A key opens the sessions of a person in all their organizations, so each of them has it on record. */
  const audit = async (userId: string, action: 'ssh_key.added' | 'ssh_key.removed', key: SshKey) => {
    for (const { id: organizationId } of await listUserOrganizations(db, userId)) {
      await auditUserAction(db, clock, {
        organizationId,
        userId,
        action,
        target: { type: 'ssh_key', id: key.id },
        detail: { name: key.name, type: key.type, fingerprint: key.fingerprint },
      });
    }
  };

  app.get('/me/ssh-keys', async (request): Promise<SshKeyList> => {
    return { items: await listSshKeys(db, signedIn(request).user.id) };
  });

  app.post('/me/ssh-keys', async (request, reply): Promise<SshKey> => {
    const userId = signedIn(request).user.id;
    const input = parse(AddSshKey, request.body);
    const { comment, ...key } = readPublicKey(input.publicKey);
    if ((await listSshKeys(db, userId)).length >= MAX_KEYS) {
      throw new ApiError('conflict', `you have ${String(MAX_KEYS)} keys; remove one first`);
    }
    const name = input.name ?? (comment.trim().slice(0, 80) || key.type);
    const added = await addSshKey(db, { userId, name, ...key, now: clock.now() });
    if (!added) throw new ApiError('conflict', 'you have this key already');
    await audit(userId, 'ssh_key.added', added);
    reply.code(201);
    return added;
  });

  /** Cuts whoever is logged in with it. */
  app.delete('/me/ssh-keys/:keyId', async (request, reply) => {
    const userId = signedIn(request).user.id;
    const { keyId } = parse(z.object({ keyId: Id }), request.params);
    const removed = await removeSshKey(db, { userId, keyId, now: clock.now() });
    if (!removed) throw notFound('SSH key');
    await audit(userId, 'ssh_key.removed', removed);
    return reply.code(204).send();
  });
}
