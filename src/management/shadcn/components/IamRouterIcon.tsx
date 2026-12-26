import { useId } from 'react';

export interface IamRouterIconProps {
  readonly className?: string;
  readonly size?: number;
}

/** IAMRouter Louver Slats mark (assets/brand/iamrouter-mark.svg). Decorative: always place it next
 * to the product name. It has no tile, so it suits light and dark surfaces. */
export function IamRouterIcon({ className, size = 28 }: IamRouterIconProps) {
  // Gradient IDs are document-wide, so every rendered mark needs its own.
  const id = useId();
  const blue = `${id}-blue`;
  const gold = `${id}-gold`;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id={blue} x1="8" y1="10" x2="48" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3B82F6" />
          <stop offset="55%" stopColor="#2563EB" />
          <stop offset="100%" stopColor="#1D4ED8" />
        </linearGradient>
        <linearGradient id={gold} x1="16" y1="26" x2="56" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FBBF24" />
          <stop offset="55%" stopColor="#F59E0B" />
          <stop offset="100%" stopColor="#D97706" />
        </linearGradient>
      </defs>
      <g transform="rotate(-45 32 32)">
        <rect x="13.8" y="11.2" width="36.4" height="10.4" rx="5.2" fill={`url(#${blue})`} />
        <rect x="6" y="26.8" width="23.4" height="10.4" rx="5.2" fill={`url(#${blue})`} />
        <rect x="34.6" y="26.8" width="23.4" height="10.4" rx="5.2" fill={`url(#${gold})`} />
        <rect x="13.8" y="42.4" width="36.4" height="10.4" rx="5.2" fill={`url(#${gold})`} />
      </g>
    </svg>
  );
}
