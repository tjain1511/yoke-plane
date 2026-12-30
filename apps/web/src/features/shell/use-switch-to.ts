import { useNavigate } from '@tanstack/react-router';
import { toast } from '@yoke/ui';
import { errorMessage } from '../../api/api-error.ts';
import { useSwitchOrganization } from '../../api/queries.ts';
import { useOrg } from './org-context.ts';

/** Opens another organization of the person. */
export function useSwitchTo() {
  const { slug: current } = useOrg();
  const navigate = useNavigate();
  const switching = useSwitchOrganization();
  return (slug: string) => {
    if (slug === current || switching.isPending) return;
    // Not with callbacks of the mutation: they are lost when a dialog that asks for this closes.
    switching.mutateAsync(slug).then(
      () => navigate({ to: '/o/$orgSlug/sessions', params: { orgSlug: slug } }),
      (error: unknown) => {
        toast({
          title: 'The organization was not switched',
          description: errorMessage(error),
          variant: 'destructive',
        });
      },
    );
  };
}
