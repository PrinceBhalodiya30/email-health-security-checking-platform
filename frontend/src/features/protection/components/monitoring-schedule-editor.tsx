"use client";

import { Select } from "@/components/ui/field";

export interface ScheduleDraft {
  intervalHours: number;
}

const INTERVAL_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 6, label: "Every 6 hours" },
  { value: 12, label: "Every 12 hours" },
  { value: 24, label: "Every 24 hours" },
  { value: 72, label: "Every 3 days" },
  { value: 168, label: "Weekly (7 days)" },
];

export function defaultScheduleDraft(): ScheduleDraft {
  return { intervalHours: 24 };
}

export function scheduleDraftFromStatus(status: {
  intervalHours?: number | null;
}): ScheduleDraft {
  return { intervalHours: status.intervalHours ?? 24 };
}

export function toSchedulePayload(draft: ScheduleDraft) {
  return { intervalHours: draft.intervalHours };
}

export function describeSchedule(status: {
  intervalHours?: number | null;
}): string {
  const label = INTERVAL_OPTIONS.find(
    (o) => o.value === (status.intervalHours ?? 24),
  )?.label;
  return label ?? `Every ${status.intervalHours ?? 24}h`;
}

export function MonitoringScheduleEditor({
  draft,
  onChange,
  disabled,
  intervalLabel,
}: Readonly<{
  draft: ScheduleDraft;
  onChange: (next: ScheduleDraft) => void;
  disabled: boolean;
  /** Keeps the accessible name of the select stable per screen. */
  intervalLabel: string;
}>) {
  return (
    <Select
      aria-label={intervalLabel}
      value={draft.intervalHours}
      onChange={(e) => onChange({ intervalHours: Number(e.target.value) })}
      disabled={disabled}
      className="w-auto rounded-lg border border-outline bg-surface px-2.5 py-1.5 text-caption font-medium text-on-surface"
    >
      {INTERVAL_OPTIONS.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </Select>
  );
}
