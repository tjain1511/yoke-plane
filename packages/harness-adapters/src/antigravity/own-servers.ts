import type { MachineServer } from '@yoke/contracts';
import type { OwnServers, TurnContext } from '../adapter.ts';
import { harnessHome } from '../cli/home.ts';
import { asLastSeen, planServers, readRecord, type ServerPlan, writeRecord } from '../cli/machine-servers.ts';
import { pluginServers } from '../cli/plugins.ts';
import { ANTIGRAVITY } from './permissions.ts';
import { repositoryServersOf } from './repository.ts';

/** Decides which servers of the repository the turn uses, and writes that down for when it runs. */
export async function planTurn(turn: TurnContext): Promise<ServerPlan> {
  const home = harnessHome(turn, ANTIGRAVITY);
  const plugins = pluginServers(turn, ANTIGRAVITY).map(({ key }) => key);
  const plan = turn.servers
    ? planServers(await repositoryServersOf(turn), turn.servers, plugins)
    : { servers: [], used: [] };
  const { reported } = await readRecord(home);
  await writeRecord(home, { planned: plan.servers, reported, plugins });
  return plan;
}

export const planned = async (turn: TurnContext): Promise<MachineServer[]> =>
  turn.servers ? (await readRecord(harnessHome(turn, ANTIGRAVITY))).planned : [];

/** Those of the repository. What a person adds to the CLI in a terminal is not used yet. */
export const ownServers: OwnServers = {
  shellEnv: () => ({}),
  list: async (place, use) => {
    const { reported, plugins } = await readRecord(harnessHome(place, ANTIGRAVITY));
    return asLastSeen(planServers(await repositoryServersOf(place), use, plugins).servers, reported);
  },
  remove: () => Promise.resolve(false),
};
