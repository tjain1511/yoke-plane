import { useMemo } from 'react';
import { Quiet } from '../parts.tsx';
import { readTable } from './csv.ts';
import { Scrolled } from './scroll-area.tsx';

const ROWS = 500;
const COLUMNS = 100;

export function TablePreview({ path, text, complete }: { path: string; text: string; complete: boolean }) {
  const { header, rows, more } = useMemo(
    () => readTable(text, { path, limit: ROWS, complete }),
    [text, path, complete],
  );
  if (header.length === 0) return <Quiet>There are no rows in this file.</Quiet>;
  const columns = header.slice(0, COLUMNS);
  const cut = [
    ...(more ? [`the first ${rows.length.toLocaleString('en')} rows`] : []),
    ...(header.length > COLUMNS ? [`the first ${String(COLUMNS)} columns`] : []),
  ];
  return (
    <>
      <Scrolled path={path}>
        <table className="w-max min-w-full border-separate border-spacing-0 text-left text-xs">
          <thead>
            <tr>
              <th className="sticky top-0 border-b border-border bg-muted px-3 py-1.5">
                <span className="sr-only">Row</span>
              </th>
              {columns.map((name, index) => (
                <th
                  key={index}
                  scope="col"
                  className="sticky top-0 max-w-96 truncate border-b border-border bg-muted px-3 py-1.5 font-medium"
                >
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index} className="hover:bg-accent/50">
                <td className="border-b border-border px-3 py-1.5 text-right text-muted-foreground tabular-nums">
                  {index + 1}
                </td>
                {columns.map((_, column) => (
                  <td
                    key={column}
                    className="max-w-96 truncate border-b border-border px-3 py-1.5"
                    title={(row[column] ?? '').length > 50 ? row[column] : undefined}
                  >
                    {row[column]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </Scrolled>
      {cut.length > 0 && (
        <p className="shrink-0 border-t border-border bg-muted px-3 py-2 text-xs">
          Showing {cut.join(' and ')}.
        </p>
      )}
    </>
  );
}
