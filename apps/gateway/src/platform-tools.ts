import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { ArtifactTitle } from '@yoke/contracts';
import {
  createWorkspaceRequest,
  getMachine,
  getSession,
  listSettingLayers,
  type Trx,
  withTenant,
} from '@yoke/db';
import { resolveSettings } from '@yoke/domain';
import { z } from 'zod';
import { type Caller, inLogs, runningTurn } from './access.ts';
import { toolError } from './calls.ts';
import type { Gateway } from './dependencies.ts';

const REGISTER_ARTIFACT = 'register_artifact';
/** A large file goes to the control plane in many parts. */
const KEEP_MS = 90_000;
const MARGIN_MS = 3_000;

const Arguments = z.object({ path: z.string().trim().min(1).max(4_096), title: ArtifactTitle.optional() });

const registerArtifact: Tool = {
  name: REGISTER_ARTIFACT,
  title: 'Register an artifact',
  description:
    'Hands a finished file to the person you work for, for example a report, a chart, a document or an ' +
    'archive. A copy is kept with the session, where they can look at it and download it also after this ' +
    'machine is gone. Files in the directory that the variable YOKE_OUTPUTS names are kept at the end of ' +
    'the turn without this tool; use it for a file in another place of the workspace, or to give one a ' +
    'title. Do not use it for source code that belongs in the repository, and never for secrets.',
  inputSchema: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'The file, absolute or from the working directory. It has to be in the workspace.',
      },
      title: { type: 'string', description: 'A short name for it, for people. Without one, the file name.' },
    },
    required: ['path'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
};

/** Names of connector tools have two underscores after the connector, so none can be this one. */
export const isPlatformTool = (name: string): boolean => name === REGISTER_ARTIFACT;

/** Tools of the platform itself, which need no connector. */
export const platformTools = ({ db }: Gateway, caller: Caller): Promise<Tool[]> =>
  withTenant(db, caller, async (trx) => ((await keepsArtifacts(trx, caller)) ? [registerArtifact] : []));

async function keepsArtifacts(trx: Trx, caller: Caller): Promise<boolean> {
  const machine = await getMachine(trx, caller, caller.machineId);
  if (!machine || machine.workspace === null) return false;
  const session = await getSession(trx, caller, caller.sessionId);
  if (!session) return false;
  const whose = { projectId: session.projectId, userId: session.ownerUserId };
  const settings = resolveSettings(await listSettingLayers(trx, caller, whose));
  return settings['workspace.artifactsEnabled'].value;
}

export async function runPlatformTool(
  { db, clock, answers, log }: Gateway,
  caller: Caller,
  { args }: { args: Record<string, unknown> | undefined },
  signal: AbortSignal,
): Promise<CallToolResult> {
  const parsed = Arguments.safeParse(args);
  if (!parsed.success) return toolError('Give the path of a file, and a title of at most 200 characters.');
  const { path } = parsed.data;
  const title = parsed.data.title ?? (path.split('/').at(-1) ?? path).slice(0, 200);
  const id = await withTenant(db, caller, async (trx) => {
    if (!(await runningTurn(trx, caller)) || !(await keepsArtifacts(trx, caller))) return undefined;
    const now = clock.now();
    return createWorkspaceRequest(trx, caller, {
      ...{ sessionId: caller.sessionId, machineId: caller.machineId, now },
      task: { kind: 'keep', path, title, turnId: caller.turnId },
      expiresAt: new Date(now.getTime() + KEEP_MS),
    });
  });
  if (id === undefined) return toolError('Artifacts are not kept for this session.');
  const outcome = await answers.wait(db, caller, id, { limitMs: KEEP_MS + MARGIN_MS, signal });
  if (!outcome) return toolError('The file was not kept: the machine did not answer in time.');
  if (!outcome.ok) return toolError(`The file was not kept: ${outcome.error}.`);
  if (outcome.answer.kind !== 'keep') throw new Error('the machine answered something else');
  const { artifact } = outcome.answer;
  log.info({ ...inLogs(caller), artifactId: artifact.id, bytes: artifact.bytes }, 'artifact registered');
  const text = `Kept as “${artifact.title}” (${artifact.path}, ${String(artifact.bytes)} bytes).`;
  return { content: [{ type: 'text', text }] };
}
