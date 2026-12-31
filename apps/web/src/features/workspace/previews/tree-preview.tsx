import { JsonView } from '@yoke/ui';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useMemo } from 'react';
import { LoadingRows, Quiet } from '../parts.tsx';
import { Scrolled } from './scroll-area.tsx';

type Read = { ok: true; value: unknown } | { ok: false };

const readJson = (text: string): Read => {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
};

/** What JSON and YAML say, as a tree. `source` is shown below when the text cannot be read as one. */
export function TreePreview({ path, text, source }: { path: string; text: string; source: ReactNode }) {
  const isYaml = /\.ya?ml$/i.test(path);
  // Only for who opens one: nobody else has to load it.
  const yaml = useQuery({
    queryKey: ['yaml'],
    queryFn: () => import('./yaml.ts'),
    enabled: isYaml,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const reader = yaml.data;
  const read = useMemo<Read | null>(
    () => (isYaml ? (reader ? reader.readYaml(text) : null) : readJson(text)),
    [isYaml, reader, text],
  );
  if (read === null && !yaml.isError) return <LoadingRows label="Reading the file" rows={8} />;
  if (!read?.ok) {
    return (
      <>
        <Quiet>This cannot be read as {isYaml ? 'YAML' : 'JSON'}. Here is its text.</Quiet>
        {source}
      </>
    );
  }
  return (
    <Scrolled path={path} className="p-3">
      <JsonView value={read.value} title={isYaml ? 'YAML' : 'JSON'} openDepth={2} />
    </Scrolled>
  );
}
