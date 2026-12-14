'use client';

import { FilterX } from 'lucide-react';
import { Button } from './button';

export function ClearFiltersButton({
  onClick,
}: Readonly<{
  onClick: () => void;
}>) {
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={onClick}
      className="gap-1.5 border border-outline-subtle bg-surface-subtle/60 px-3 text-caption font-medium text-on-surface-subtle hover:border-outline hover:bg-surface-subtle hover:text-on-surface"
    >
      <FilterX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>Clear filters</span>
    </Button>
  );
}
