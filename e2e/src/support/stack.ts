import type { MachineStatus, TurnStatus } from '@yoke/contracts';
import pg from 'pg';
import { z } from 'zod';
import { DATABASE_URL } from './settings.ts';

// What a user cannot see. Reading only: every action of a test goes through the api.

const pool = new pg.Pool({
  connectionString: DATABASE_URL,
  options: '-c default_transaction_read_only=on',
  max: 2,
  // Lets the test process end without closing the pool.
  allowExitOnIdle: true,
});

export async function query<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
  return (await pool.query<T>(text, values)).rows;
}

export interface MachineRow {
  id: string;
  machine_key: string;
  generation: number;
  status: MachineStatus;
  status_changed_at: Date;
  working: boolean;
  created_at: Date;
  destroyed_at: Date | null;
  lifetime_deadline_at: Date;
  idle_deadline_at: Date;
  harness_session_ref: string | null;
}

/** Every generation of a session's machine, oldest first. */
export const machinesOf = (sessionId: string): Promise<MachineRow[]> =>
  query<MachineRow>('select * from session_vms where session_id = $1 order by generation', [sessionId]);

export interface TurnRow {
  id: string;
  status: TurnStatus;
  generation: number | null;
  error: string | null;
}

export async function turnRow(turnId: string): Promise<TurnRow> {
  const [row] = await query<TurnRow>('select * from turns where id = $1', [turnId]);
  if (!row) throw new Error('no such turn');
  return row;
}

/** The tables with a row that contains `text` in any column. */
export async function tablesContaining(text: string): Promise<string[]> {
  const tables = await query<{ name: string }>(
    `select oid::regclass::text as name from pg_class
     where relnamespace = 'public'::regnamespace and relkind in ('r', 'p') and not relispartition`,
  );
  if (tables.length < 10) throw new Error('found too few tables to search');
  const found: string[] = [];
  for (const { name } of tables) {
    const rows = await query(`select 1 from ${name} t where strpos(t::text, $1) > 0 limit 1`, [text]);
    if (rows.length > 0) found.push(name);
  }
  return found;
}

const LocalMachines = z.object({ items: z.array(z.object({ machineKey: z.string(), state: z.string() })) });

/** The machines that really exist: directories of the local provider and the state of their processes. */
export async function localMachines(): Promise<Map<string, string>> {
  const response = await fetch('http://worker:8081/debug/machines');
  const { items } = LocalMachines.parse(await response.json());
  return new Map(items.map(({ machineKey, state }) => [machineKey, state]));
}
