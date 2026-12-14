export function ScoreSparkline({
  scores,
  width = 92,
  height = 28,
  label = 'Score trend',
  fluid = false,
}: Readonly<{
  scores: number[];
  width?: number;
  height?: number;
  label?: string;
  /** Stretch to the width of the container instead of a fixed pixel width. */
  fluid?: boolean;
}>) {
  if (scores.length < 2) {
    return <span className="text-caption text-on-surface-muted">—</span>;
  }
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  const range = max - min || 1;
  const points = scores
    .map((score, index) => {
      const x = (index / (scores.length - 1)) * width;
      const y = height - ((score - min) / range) * (height - 4) - 2;
      return `${x},${y}`;
    })
    .join(' ');
  return (
    <svg
      width={fluid ? '100%' : width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio={fluid ? 'none' : undefined}
      role="img"
      aria-label={`${label} from ${scores[0]} to ${scores.at(-1)}`}
    >
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        vectorEffect={fluid ? 'non-scaling-stroke' : undefined}
        className="text-primary"
      />
    </svg>
  );
}
