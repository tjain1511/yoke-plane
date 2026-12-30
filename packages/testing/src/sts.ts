import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface StsKeys {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
}

/** The calls of AWS STS that the product makes, on a localhost port. Checks no signatures. */
export interface FakeSts {
  url: string;
  /** The parameters of every request, with the access key that signed it. */
  requests: Record<string, string>[];
  /** Every set of keys that was given out. */
  issued: StsKeys[];
  /** Checks an identity token as AWS does with a provider it knows. Without it every one is taken. */
  trust: ((token: string) => Promise<boolean>) | null;
  /** Refuses with this error code of AWS while it is set. */
  refuseWith: string | null;
  /** The time that expirations count from. */
  now: () => Date;
  close: () => Promise<void>;
}

const refusal = (code: string, message: string): string =>
  `<ErrorResponse><Error><Type>Sender</Type><Code>${code}</Code><Message>${message}</Message></Error><RequestId>synthetic</RequestId></ErrorResponse>`;

export async function startFakeSts(): Promise<FakeSts> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => void answerIt());
    const answerIt = async () => {
      const input = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));
      const [, signedBy = ''] = /Credential=([^/]+)\//.exec(request.headers.authorization ?? '') ?? [];
      sts.requests.push({ ...input, signedBy });
      const answer = (status: number, xml: string) => {
        response.writeHead(status, { 'content-type': 'text/xml' }).end(xml);
      };
      const action = input['Action'] ?? '';
      const token = input['WebIdentityToken'];
      if (token !== undefined && sts.trust && !(await sts.trust(token))) {
        answer(400, refusal('InvalidIdentityToken', 'No OpenIDConnect provider found in your account'));
        return;
      }
      if (sts.refuseWith !== null) {
        // AWS names the caller in its messages. Users must see none of it.
        const message = `User: arn:aws:iam::111122223333:user/${signedBy} is not authorized`;
        answer(403, refusal(sts.refuseWith, message));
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
        `<${action}Response xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><${action}Result><Credentials><AccessKeyId>${keys.accessKeyId}</AccessKeyId><SecretAccessKey>${keys.secretAccessKey}</SecretAccessKey><SessionToken>${keys.sessionToken}</SessionToken><Expiration>${expiration}</Expiration></Credentials></${action}Result><ResponseMetadata><RequestId>synthetic</RequestId></ResponseMetadata></${action}Response>`,
      );
    };
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const sts: FakeSts = {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    requests: [],
    issued: [],
    trust: null,
    refuseWith: null,
    now: () => new Date(),
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
  return sts;
}
