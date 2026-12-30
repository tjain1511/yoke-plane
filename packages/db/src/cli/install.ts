import { databaseEnv, loadEnv } from '@yoke/config';
import { Slug } from '@yoke/contracts';
import { z } from 'zod';
import { createDb } from '../client.ts';
import { prepareInstallation } from '../installation.ts';

// DATABASE_URL is the owner's. Safe to repeat: every start of the hosted stack runs this.
const env = loadEnv(
  databaseEnv.extend({
    OIDC_ISSUER: z.url({ protocol: /^https?$/ }),
    YOKE_ADMIN_ID: z.uuid(),
    YOKE_ADMIN_EMAIL: z.email(),
    YOKE_ORGANIZATION: Slug,
  }),
);

const db = createDb({
  connectionString: env.DATABASE_URL,
  applicationName: 'yoke-install',
  onIdleError: (error) => {
    console.error(error.message);
  },
});
try {
  const created = await prepareInstallation(db, {
    issuer: env.OIDC_ISSUER,
    adminId: env.YOKE_ADMIN_ID,
    adminEmail: env.YOKE_ADMIN_EMAIL,
    organization: { slug: env.YOKE_ORGANIZATION, name: env.YOKE_ORGANIZATION },
  });
  console.log(created ? `created the organization ${env.YOKE_ORGANIZATION}` : 'already installed');
} finally {
  await db.destroy();
}
