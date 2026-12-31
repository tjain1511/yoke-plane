import { createContext, useContext } from 'react';
import type { FileLink } from './file-links.ts';
import type { Go } from './use-place.ts';

/** Leads from the conversation and its details into the workspace. Null where there is none. */
export const OpenWorkspaceContext = createContext<Go | null>(null);
export const useOpenWorkspace = () => useContext(OpenWorkspaceContext);

/** Opens what a link in a text names. `from` is the folder of a file that has the link, else null. */
export type OpenFileLink = (link: FileLink, from: string | null) => Promise<void>;
/** Null where no session is, and so no file. */
export const FileLinkContext = createContext<OpenFileLink | null>(null);
/** The folder of the file whose text is shown. Null: the text is not from a file. */
export const TextFolderContext = createContext<string | null>(null);
