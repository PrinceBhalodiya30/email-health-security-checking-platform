import { cn } from "@/lib/utils/cn";

export type PillTone = "neutral" | "info" | "success" | "warning" | "danger";

const TONE: Record<PillTone, string> = {
  neutral: "bg-surface-muted text-on-surface-subtle",
  info: "bg-info-container text-on-info-container",
  success: "bg-pass-container text-on-pass-container",
  warning: "bg-warn-container text-on-warn-container",
  danger: "bg-error-container text-on-error-container",
};

export function StatusPill({
  tone,
  children,
}: Readonly<{ tone: PillTone; children: React.ReactNode }>) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-caption font-semibold",
        TONE[tone],
      )}
    >
      {children}
    </span>
  );
}
