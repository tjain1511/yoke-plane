import { createContext, useContext } from 'react';
import type { Go } from './use-place.ts';

/** Leads from the conversation and its details into the workspace. Null where there is none. */
export const OpenWorkspaceContext = createContext<Go | null>(null);
export const useOpenWorkspace = () => useContext(OpenWorkspaceContext);
