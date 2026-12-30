import { fileURLToPath } from 'node:url';
import { databaseEnv, loadEnv } from '@yoke/config';
import { z } from 'zod';
import { createDb } from '../client.ts';
import { ensurePartitions, setLoginPassword } from '../maintenance.ts';
import { migrate } from '../migrate.ts';

// DATABASE_URL is the owner's. YOKE_APP_DB_PASSWORD lets the apps' own role, yoke_app, log in; leave
// it out where the operator manages that role's login.
const env = loadEnv(databaseEnv.extend({ YOKE_APP_DB_PASSWORD: z.string().optional() }));
// The same relative path holds from src/cli and from the bundled dist/cli.
const directory = fileURLToPath(new URL('../../migrations', import.meta.url));

const applied = await migrate({ connectionString: env.DATABASE_URL, directory });
console.log(applied.length > 0 ? `applied: ${applied.join(', ')}` : 'already up to date');

const db = createDb({
  connectionString: env.DATABASE_URL,
  applicationName: 'yoke-migrate',
  onIdleError: (error) => {
    console.error(error.message);
  },
});
try {
  const partitions = await ensurePartitions(db);
  if (partitions.length > 0) console.log(`created partitions: ${partitions.join(', ')}`);
  if (env.YOKE_APP_DB_PASSWORD) await setLoginPassword(db, 'yoke_app', env.YOKE_APP_DB_PASSWORD);
} finally {
  await db.destroy();
}
