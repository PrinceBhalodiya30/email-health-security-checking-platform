'use client';

import { useId, useState } from 'react';
import { Minus, TrendingDown, TrendingUp } from 'lucide-react';

export interface ScoreTrendPoint {
  score: number;
  dateLabel?: string;
}

function TrendDeltaBadge({
  delta,
  suffix = '',
}: Readonly<{ delta: number; suffix?: string }>) {
  if (delta > 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-pass-container px-2.5 py-0.5 text-caption font-semibold tabular-nums text-on-pass-container">
        <TrendingUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>
          +{delta}
          {suffix}
        </span>
      </span>
    );
  }
  if (delta < 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-error-container px-2.5 py-0.5 text-caption font-semibold tabular-nums text-on-error-container">
        <TrendingDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>
          {delta}
          {suffix}
        </span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-surface-muted px-2.5 py-0.5 text-caption font-medium tabular-nums text-on-surface-muted">
      <Minus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{suffix ? 'No change' : '0'}</span>
    </span>
  );
}

/**
 * Clean, text-first table-cell trend indicator with optional click-to-inspect
 * action for selecting the domain in the overview trend chart.
 */
export function ScoreSparkline({
  scores,
  label = 'Score trend',
  onInspect,
}: Readonly<{
  scores: number[];
  width?: number;
  height?: number;
  label?: string;
  fluid?: boolean;
  onInspect?: () => void;
}>) {
  if (scores.length === 0) {
    return <span className="text-caption text-on-surface-muted">—</span>;
  }

  if (scores.length === 1) {
    const content = (
      <span
        className="text-caption text-on-surface-muted"
        title={`1 scan recorded (${scores[0]}/100)`}
      >
        First scan
      </span>
    );
    if (!onInspect) return content;
    return (
      <button
        type="button"
        onClick={onInspect}
        className="text-left underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 rounded"
        title={`View ${scores[0]}/100 in Score trend`}
      >
        {content}
      </button>
    );
  }

  const first = scores[0];
  const last = scores[scores.length - 1];
  const delta = last - first;
  const deltaText =
    delta > 0 ? `+${delta} pts` : delta < 0 ? `${delta} pts` : 'No change';
  const summaryTitle = `${first} → ${last} (${deltaText} across ${scores.length} scans)`;

  const toneClass =
    delta > 0
      ? 'text-pass font-semibold'
      : delta < 0
        ? 'text-error font-semibold'
        : 'text-on-surface-subtle font-medium';

  const Icon = delta > 0 ? TrendingUp : delta < 0 ? TrendingDown : Minus;

  const inner = (
    <span
      className="inline-flex items-center gap-1.5 text-caption tabular-nums"
      title={summaryTitle}
      aria-label={`${label}: ${summaryTitle}`}
    >
      <span className={`inline-flex items-center gap-1 ${toneClass}`}>
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{deltaText}</span>
      </span>
      <span className="text-on-surface-muted">· {scores.length} scans</span>
    </span>
  );

  if (!onInspect) {
    return inner;
  }

  return (
    <button
      type="button"
      onClick={onInspect}
      className="group inline-flex items-center rounded px-1 py-0.5 -mx-1 text-left transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
      title={`${summaryTitle} — click to inspect`}
    >
      {inner}
    </button>
  );
}

/**
 * Full-card 0-100 score trend chart with reference gridlines, area fill,
 * interactive point inspection, and optional scan date labels.
 */
export function ScoreTrendChart({
  points,
  scores,
  label = 'Score trend',
}: Readonly<{
  points?: ScoreTrendPoint[];
  scores?: number[];
  label?: string;
}>) {
  const gradientId = useId();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const normalized: ScoreTrendPoint[] =
    points ?? (scores ?? []).map((score) => ({ score }));

  if (normalized.length === 0) {
    return (
      <p className="py-6 text-caption text-on-surface-muted">
        No completed scans yet.
      </p>
    );
  }

  if (normalized.length === 1) {
    const only = normalized[0];
    return (
      <div className="space-y-2 py-3">
        <div className="flex items-baseline gap-1.5">
          <span className="text-h2 font-bold tabular-nums text-on-surface">
            {only.score}
          </span>
          <span className="text-caption tabular-nums text-on-surface-muted">
            /100
          </span>
          {only.dateLabel && (
            <span className="ml-2 text-caption text-on-surface-muted">
              {only.dateLabel}
            </span>
          )}
        </div>
        <p className="text-caption text-on-surface-muted">
          1 scan recorded so far. Run another scan to track score changes over time.
        </p>
      </div>
    );
  }

  const first = normalized[0];
  const last = normalized[normalized.length - 1];
  const delta = last.score - first.score;

  const viewW = 380;
  const viewH = 128;
  const padLeft = 28;
  const padRight = 10;
  const padTop = 10;
  const padBottom = 14;
  const plotW = viewW - padLeft - padRight;
  const plotH = viewH - padTop - padBottom;

  const coords = normalized.map((pt, index) => {
    const score = Math.max(0, Math.min(100, pt.score));
    const x = padLeft + (index / (normalized.length - 1)) * plotW;
    const y = padTop + (1 - score / 100) * plotH;
    return { x, y, score, dateLabel: pt.dateLabel };
  });

  const linePoints = coords
    .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(' ');
  const baselineY = padTop + plotH;
  const areaPoints = [
    `${coords[0].x.toFixed(1)},${baselineY}`,
    ...coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`),
    `${coords[coords.length - 1].x.toFixed(1)},${baselineY}`,
  ].join(' ');

  const inspectedIndex =
    activeIndex !== null && activeIndex >= 0 && activeIndex < coords.length
      ? activeIndex
      : coords.length - 1;
  const inspected = coords[inspectedIndex];

  const yTicks = [100, 50, 0];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-1.5">
          <span className="text-h2 font-bold tabular-nums text-on-surface">
            {inspected.score}
          </span>
          <span className="text-caption tabular-nums text-on-surface-muted">
            /100
          </span>
          {(activeIndex !== null || inspected.dateLabel) && (
            <span className="ml-1 text-caption tabular-nums text-on-surface-muted">
              {inspected.dateLabel
                ? `· ${inspected.dateLabel}`
                : `(point ${inspectedIndex + 1} of ${coords.length})`}
            </span>
          )}
        </div>
        <TrendDeltaBadge delta={delta} suffix=" pts" />
      </div>

      <svg
        viewBox={`0 0 ${viewW} ${viewH}`}
        className="h-auto w-full overflow-visible"
        role="img"
        aria-label={`${label}: from ${first.score} to ${last.score} across ${normalized.length} points`}
        onMouseLeave={() => setActiveIndex(null)}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--color-primary)" stopOpacity="0.18" />
            <stop offset="100%" stopColor="var(--color-primary)" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {yTicks.map((tick) => {
          const y = padTop + (1 - tick / 100) * plotH;
          return (
            <g key={tick}>
              <line
                x1={padLeft}
                y1={y}
                x2={viewW - padRight}
                y2={y}
                className="stroke-outline-subtle"
                strokeWidth="1"
                strokeDasharray={tick === 50 ? '3 3' : undefined}
              />
              <text
                x={padLeft - 6}
                y={y + 4}
                textAnchor="end"
                className="fill-on-surface-muted text-[12px] tabular-nums"
              >
                {tick}
              </text>
            </g>
          );
        })}

        <g className="text-primary">
          <polygon points={areaPoints} fill={`url(#${gradientId})`} />
          <polyline
            points={linePoints}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          <line
            x1={inspected.x}
            y1={padTop}
            x2={inspected.x}
            y2={baselineY}
            stroke="currentColor"
            strokeOpacity="0.25"
            strokeWidth="1"
            strokeDasharray="2 2"
          />

          {coords.map((point, index) => {
            const isSelected = index === inspectedIndex;
            const ptLabel = point.dateLabel
              ? `${point.dateLabel}: ${point.score} out of 100`
              : `Point ${index + 1}: ${point.score} out of 100`;
            return (
              <g key={index}>
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={isSelected ? 5 : 3.5}
                  className="fill-primary stroke-surface transition-all"
                  strokeWidth="2"
                />
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={12}
                  fill="transparent"
                  className="cursor-pointer outline-none"
                  tabIndex={0}
                  role="button"
                  aria-label={ptLabel}
                  onMouseEnter={() => setActiveIndex(index)}
                  onFocus={() => setActiveIndex(index)}
                  onBlur={() => setActiveIndex(null)}
                />
              </g>
            );
          })}
        </g>
      </svg>

      <div className="flex items-center justify-between text-caption tabular-nums text-on-surface-muted">
        <span>
          Earliest: {first.score}/100
          {first.dateLabel ? ` (${first.dateLabel})` : ''}
        </span>
        <span>
          Latest: {last.score}/100
          {last.dateLabel ? ` (${last.dateLabel})` : ''}
        </span>
      </div>
    </div>
  );
}
