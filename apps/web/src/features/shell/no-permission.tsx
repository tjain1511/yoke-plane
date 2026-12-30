import { Link } from '@tanstack/react-router';
import { Button, EmptyState } from '@yoke/ui';
import { Lock } from 'lucide-react';
import { useOrg } from './org-context.ts';

/** `need` completes "You need …", for example "the admin role to read the audit log". */
export function NoPermission({ need }: { need: string }) {
  const { slug, organization } = useOrg();
  return (
    <EmptyState
      headingAs="h1"
      icon={Lock}
      title="You don't have permission"
      description={`You need ${need}. Your role in ${organization.name} is ${organization.role}.`}
      action={
        <Button asChild variant="outline">
          <Link to="/o/$orgSlug/sessions" params={{ orgSlug: slug }}>
            Go to sessions
          </Link>
        </Button>
      }
    />
  );
}
