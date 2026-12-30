import { databaseEnv, loadEnv } from '@yoke/config';
import { z } from 'zod';
import { createDb } from '../client.ts';
import { seed } from '../seed.ts';

// DATABASE_URL is the owner's. YOKE_ENV is required, so development data can only reach a database that was named as a development one.
const { DATABASE_URL } = loadEnv(databaseEnv.extend({ YOKE_ENV: z.literal('development') }));

const db = createDb({
  connectionString: DATABASE_URL,
  applicationName: 'yoke-seed',
  onIdleError: (error) => {
    console.error(error.message);
  },
});
try {
  await seed(db);
  console.log('development data is in place');
} finally {
  await db.destroy();
}
