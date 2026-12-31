import {
  type CreatePlugin,
  FoundPlugins,
  page,
  PluginFileView,
  PluginList,
  PluginUpdate,
  type PluginUpload,
  PluginVersionView,
  PluginView,
  type RefreshPlugin,
  SessionPluginView,
  type SkillGitSource,
  type UpdatePlugin,
} from '@yoke/contracts';
import { z } from 'zod';
import type { Send } from './client.ts';

const Ignored = z.unknown();
const VersionPage = page(PluginVersionView);
const SessionPluginPage = page(SessionPluginView);

/** Plugins and which of them a session has. Part of the client in `client.ts`. */
export function pluginsApi(send: Send) {
  const id = encodeURIComponent;
  const orgPath = (org: string) => `/api/v1/orgs/${id(org)}`;
  const plugins = (org: string) => `${orgPath(org)}/plugins`;
  const plugin = (org: string, pluginId: string) => `${plugins(org)}/${id(pluginId)}`;
  const ofSession = (org: string, sessionId: string) => `${orgPath(org)}/sessions/${id(sessionId)}/plugins`;

  return {
    plugins: (org: string, signal?: AbortSignal) => send('GET', plugins(org), { schema: PluginList, signal }),
    plugin: (org: string, pluginId: string, signal?: AbortSignal) =>
      send('GET', plugin(org, pluginId), { schema: PluginView, signal }),
    pluginFile: (org: string, pluginId: string, path: string, signal?: AbortSignal) =>
      send('GET', `${plugin(org, pluginId)}/file?path=${id(path)}`, { schema: PluginFileView, signal }),
    createPlugin: (org: string, body: CreatePlugin, idempotencyKey: string) =>
      send('POST', plugins(org), { schema: PluginView, body, idempotencyKey }),
    updatePlugin: (org: string, pluginId: string, body: UpdatePlugin) =>
      send('PATCH', plugin(org, pluginId), { schema: PluginView, body }),
    /** What its repository has now, and what is different. Changes nothing. */
    lookAtPlugin: (org: string, pluginId: string) =>
      send('POST', `${plugin(org, pluginId)}/look`, { schema: PluginUpdate }),
    refreshPlugin: (org: string, pluginId: string, body: RefreshPlugin) =>
      send('POST', `${plugin(org, pluginId)}/refresh`, { schema: PluginView, body }),
    removePlugin: (org: string, pluginId: string) =>
      send('DELETE', plugin(org, pluginId), { schema: Ignored }),
    pluginVersions: (org: string, pluginId: string, signal?: AbortSignal) =>
      send('GET', `${plugin(org, pluginId)}/versions`, { schema: VersionPage, signal }),

    /** What is in a repository. Stores nothing. */
    lookForPlugins: (org: string, body: SkillGitSource) =>
      send('POST', `${plugins(org)}/look`, { schema: FoundPlugins, body }),
    /** What is in an upload. Stores nothing. */
    readPlugins: (org: string, body: PluginUpload) =>
      send('POST', `${plugins(org)}/read`, { schema: FoundPlugins, body }),

    sessionPlugins: (org: string, sessionId: string, signal?: AbortSignal) =>
      send('GET', ofSession(org, sessionId), { schema: SessionPluginPage, signal }),
    putSessionPlugins: (org: string, sessionId: string, pluginIds: string[]) =>
      send('PUT', ofSession(org, sessionId), { schema: SessionPluginPage, body: { pluginIds } }),
  };
}
