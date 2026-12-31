import { Link } from '@tanstack/react-router';

/** To the page where people add and remove their SSH keys. */
export function KeysLink({ org }: { org: string }) {
  return (
    <Link
      to="/o/$orgSlug/settings/ssh-keys"
      params={{ orgSlug: org }}
      className="rounded-sm underline underline-offset-4"
    >
      Settings → SSH keys
    </Link>
  );
}
