import { FileDiff, FolderTree, KeyRound, LayoutList, type LucideIcon } from 'lucide-react';
import type { Place, View } from '../workspace/workspace-search.ts';

/** The commits are a part of the changes, and an artifact of the overview. Both have an address of their own. */
export type PanelTab = Exclude<View, 'history' | 'outputs'>;

export const PANEL_TABS: readonly { tab: PanelTab; name: string; icon: LucideIcon }[] = [
  { tab: 'overview', name: 'Overview', icon: LayoutList },
  { tab: 'files', name: 'Files', icon: FolderTree },
  { tab: 'changes', name: 'Changes', icon: FileDiff },
  { tab: 'access', name: 'Access', icon: KeyRound },
];

export const tabOf = (view: View): PanelTab =>
  view === 'history' ? 'changes' : view === 'outputs' ? 'overview' : view;

/** Whether it shows something to read, which needs more room than a list of a few lines. */
export const isForReading = ({ view, artifact }: Place) =>
  view === 'files' || view === 'changes' || view === 'history' || artifact !== undefined;
