import type { ReactNode } from 'react';
import { cn } from '@/lib/utils/cn';

export interface ChartTableColumn {
  header: string;
}

/**
 * Wraps any chart in a <figure> with a caption and a screen-reader-only data table, so the
 * numbers behind a visual chart are available as text. Status must still be encoded with
 * labels or icons, not colour alone (the legend below the chart should name every series).
 */
export function ChartFrame({
  caption,
  children,
  tableCaption,
  columns,
  rows,
  className,
}: Readonly<{
  caption: string;
  children: ReactNode;
  /** Defaults to the figure caption. */
  tableCaption?: string;
  columns: string[];
  rows: ReadonlyArray<ReadonlyArray<string | number>>;
  className?: string;
}>) {
  return (
    <figure className={cn('m-0', className)}>
      <figcaption className="sr-only">{caption}</figcaption>
      {children}
      <table className="sr-only">
        <caption>{tableCaption ?? caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
