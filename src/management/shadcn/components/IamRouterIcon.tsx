export interface IamRouterIconProps {
  readonly className?: string;
  readonly size?: number;
}

/** IAMRouter Handoff mark (assets/brand/iamrouter-mark-*.svg). Decorative: always place it next to
 * the product name. The theme tokens select the light or dark kit colours, and it has no DOM IDs. */
export function IamRouterIcon({ className, size = 28 }: IamRouterIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M32 64V98M96 30V64"
        stroke="var(--ds-mark-ink)"
        strokeWidth="14.8"
        strokeLinecap="round"
      />
      <circle cx="64" cy="64" r="8.5" fill="var(--ds-mark-dot)" />
    </svg>
  );
}
