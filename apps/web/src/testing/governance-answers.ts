import type { Me, Role } from '@yoke/contracts';
import { ME, projects } from '../demo/demo-data.ts';
import { createDemoGovernance, demoMembers } from '../demo/demo-governance.ts';
import { apiError, FakeServer, page, type RecordedCall } from './fake-server.ts';
import { renderApp } from './render-app.tsx';
import { answerSettings } from './settings-answers.ts';

const API = '/api/v1/orgs/acme';
const MEMBERS = demoMembers(Date.now());

/** The whole app on one of the pages, with the demo behind it unless a test answers itself. */
export function openGovernance(
  path: string,
  { role = 'admin', platformAdmin = false }: { role?: Role; platformAdmin?: boolean } = {},
) {
  const me: Me = {
    ...ME,
    platformAdmin,
    activeOrganizationSlug: 'acme',
    organizations: ME.organizations.map((organization) => ({ ...organization, role })),
  };
  const now = Date.now();
  const demo = createDemoGovernance(now, me);
  const answer = ({ route, query, body }: RecordedCall) => {
    const [method = '', path = ''] = route.split(' ');
    return (
      demo.route(method, new URL(`${path}?${query.toString()}`, 'http://test.invalid'), body) ??
      apiError(500, 'internal')
    );
  };
  const server = answerSettings(new FakeServer(me));
  for (const base of [`${API}/settings`, '/api/v1/platform/settings']) {
    for (const route of [
      `GET ${base}`,
      `PUT ${base}`,
      `POST ${base}/preview`,
      `GET ${base}/history`,
      `POST ${base}/rollback`,
      `POST ${base}/rollback/preview`,
    ]) {
      server.on(route, answer);
    }
  }
  for (const route of [
    `GET ${API}/usage`,
    `GET ${API}/members`,
    ...MEMBERS.flatMap(({ user }) => [`PATCH ${API}/members/${user.id}`, `DELETE ${API}/members/${user.id}`]),
    `GET ${API}/invitations`,
    `POST ${API}/invitations`,
  ]) {
    server.on(route, answer);
  }
  server.on(`GET ${API}/projects`, () => page(projects(now)));
  return { server, ...renderApp(`/o/acme/settings${path}`, server) };
}
