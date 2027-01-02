import { type ConnectorView, UpdateConnector } from '@yoke/contracts';
import { toast } from '@yoke/ui';
import { useUpdateConnector } from '../../api/queries.ts';
import { RenameDialog } from '../settings/rename-dialog.tsx';
import { useOrg } from '../shell/org-context.ts';

const NAME_LIMIT = UpdateConnector.shape.displayName.unwrap().maxLength ?? undefined;

export interface RenameConnectorDialogProps {
  connector: Pick<ConnectorView, 'id' | 'name' | 'displayName' | 'harnesses'>;
  onClose: () => void;
  onFocusBack?: () => void;
}

/** Open while it is rendered. Changes what people see; the short name that agents use stays. */
export function RenameConnectorDialog({ connector, onClose, onFocusBack }: RenameConnectorDialogProps) {
  const { id, name, displayName, harnesses } = connector;
  const { slug } = useOrg();
  const rename = useUpdateConnector(slug, id);
  const code = <code className="font-mono text-xs wrap-anywhere">{harnesses ? name : `${name}__…`}</code>;
  return (
    <RenameDialog
      name={displayName}
      limit={NAME_LIMIT}
      isPending={rename.isPending}
      error={rename.error}
      onEdit={rename.reset}
      onClose={onClose}
      onFocusBack={onFocusBack}
      onRename={(next) => {
        rename.mutate(
          { displayName: next },
          {
            onSuccess: () => {
              toast({ variant: 'success', title: `${displayName} is now called ${next}` });
              onClose();
            },
          },
        );
      }}
    >
      Everybody who uses it sees the new name, also in past chats. Sign-ins, rules and sessions stay as they
      are. Agents still {harnesses ? 'know it as' : 'call its tools'} {code}, so running work is not
      interrupted.
    </RenameDialog>
  );
}
