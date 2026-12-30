import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface StsKeys {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
}

/** The one call of AWS STS that the product makes, on a localhost port. Checks no signatures. */
export interface FakeSts {
  url: string;
  /** The parameters of every request, with the access key that signed it. */
  requests: Record<string, string>[];
  /** Every set of keys that was given out. */
  issued: StsKeys[];
  /** Refuses with this error code of AWS while it is set. */
  refuseWith: string | null;
  /** The time that expirations count from. */
  now: () => Date;
  close: () => Promise<void>;
}

export async function startFakeSts(): Promise<FakeSts> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const input = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));
      const [, signedBy = ''] = /Credential=([^/]+)\//.exec(request.headers.authorization ?? '') ?? [];
      sts.requests.push({ ...input, signedBy });
      const answer = (status: number, xml: string) => {
        response.writeHead(status, { 'content-type': 'text/xml' }).end(xml);
      };
      if (sts.refuseWith !== null) {
        // AWS names the caller in its messages. Users must see none of it.
        const message = `User: arn:aws:iam::111122223333:user/${signedBy} is not authorized`;
        answer(
          403,
          `<ErrorResponse><Error><Type>Sender</Type><Code>${sts.refuseWith}</Code><Message>${message}</Message></Error><RequestId>synthetic</RequestId></ErrorResponse>`,
        );
        return;
      }
      const keys: StsKeys = {
        accessKeyId: `ASIA${randomBytes(8).toString('hex').toUpperCase()}`,
        secretAccessKey: `synthetic-secret-${randomBytes(12).toString('hex')}`,
        sessionToken: `synthetic-session-${randomBytes(24).toString('hex')}`,
      };
      sts.issued.push(keys);
      const seconds = Number(input['DurationSeconds']);
      const expiration = new Date(sts.now().getTime() + seconds * 1000).toISOString();
      answer(
        200,
        `<AssumeRoleResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><AssumeRoleResult><Credentials><AccessKeyId>${keys.accessKeyId}</AccessKeyId><SecretAccessKey>${keys.secretAccessKey}</SecretAccessKey><SessionToken>${keys.sessionToken}</SessionToken><Expiration>${expiration}</Expiration></Credentials></AssumeRoleResult><ResponseMetadata><RequestId>synthetic</RequestId></ResponseMetadata></AssumeRoleResponse>`,
      );
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const sts: FakeSts = {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    requests: [],
    issued: [],
    refuseWith: null,
    now: () => new Date(),
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
  return sts;
}
