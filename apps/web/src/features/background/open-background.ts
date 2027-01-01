import type { Activity } from '@yoke/contracts';
import { createContext, useContext } from 'react';

/** Shows an activity beside the conversation. Null: there is no place for it. */
export type OpenBackground = ((activity: Pick<Activity, 'turnId' | 'id'>) => void) | null;
export const OpenBackgroundContext = createContext<OpenBackground>(null);
export const useOpenBackground = (): OpenBackground => useContext(OpenBackgroundContext);
