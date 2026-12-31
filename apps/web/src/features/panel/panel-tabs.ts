import { FileDiff, FolderTree, KeyRound, LayoutList, type LucideIcon, Package } from 'lucide-react';
import type { Place, View } from '../workspace/workspace-search.ts';

/** The commits are a part of the changes, and have an address of their own. */
export type PanelTab = Exclude<View, 'history'>;

export const PANEL_TABS: readonly { tab: PanelTab; name: string; icon: LucideIcon }[] = [
  { tab: 'overview', name: 'Overview', icon: LayoutList },
  { tab: 'files', name: 'Files', icon: FolderTree },
  { tab: 'changes', name: 'Changes', icon: FileDiff },
  { tab: 'outputs', name: 'Outputs', icon: Package },
  { tab: 'access', name: 'Access', icon: KeyRound },
];

export const tabOf = (view: View): PanelTab => (view === 'history' ? 'changes' : view);

/** Whether it shows something to read, which needs more room than a list of a few lines. */
export const isForReading = ({ view, artifact }: Place) =>
  view === 'files' || view === 'changes' || view === 'history' || artifact !== undefined;
