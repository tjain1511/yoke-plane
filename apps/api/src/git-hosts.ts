import type { GitHostKind } from '@yoke/contracts';
import { createGitHub, createGitLab, type GitHost, type GitHostApp } from '@yoke/git-hosts';
import type { ApiConfig } from './config.ts';

export type GitHostConfig = Pick<
  ApiConfig,
  'YOKE_GITHUB_URL' | 'YOKE_GITHUB_API_URL' | 'YOKE_GITLAB_URL' | 'YOKE_GITLAB_API_URL'
>;

/** The one place that says which implementation serves a kind of host, and where it is. */
const HOSTS: Record<GitHostKind, (config: GitHostConfig) => GitHost> = {
  github: ({ YOKE_GITHUB_URL: webUrl, YOKE_GITHUB_API_URL: given }) => {
    const apiUrl = given ?? (webUrl === undefined ? undefined : `${webUrl.replace(/\/+$/, '')}/api/v3`);
    return createGitHub({
      ...(webUrl !== undefined && { webUrl }),
      ...(apiUrl !== undefined && { apiUrl }),
    });
  },
  gitlab: ({ YOKE_GITLAB_URL: webUrl, YOKE_GITLAB_API_URL: apiUrl }) =>
    createGitLab({ ...(webUrl !== undefined && { webUrl }), ...(apiUrl !== undefined && { apiUrl }) }),
};
export const gitHostOf = (config: GitHostConfig, kind: GitHostKind): GitHost => HOSTS[kind](config);

/** The App of the installation, which serves organizations without one of their own. */
const APPS: Record<GitHostKind, (config: ApiConfig) => GitHostApp | undefined> = {
  github: (config) => {
    const { YOKE_GITHUB_APP_SLUG: slug, YOKE_GITHUB_APP_CLIENT_ID: clientId } = config;
    const clientSecret = config.YOKE_GITHUB_APP_CLIENT_SECRET;
    if (slug === undefined || clientId === undefined || clientSecret === undefined) return undefined;
    return { slug, clientId, clientSecret };
  },
  gitlab: () => undefined,
};
export const installationApp = (config: ApiConfig, kind: GitHostKind) => APPS[kind](config);
