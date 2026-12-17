export interface IamRouterIconProps {
  readonly className?: string;
  readonly size?: number;
}

/** Canonical IAMRouter Option A ("Simple Flat Route-Key Mark") brand icon. */
export function IamRouterIcon({ className, size = 28 }: IamRouterIconProps) {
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
      <rect width="64" height="64" rx="14" fill="#0F172A" />
      <path
        d="M22 18.5C26.5 18.5 30.2 19.9 32.5 21.4C33.3 21.9 33.8 22.8 33.8 23.8V30.4C33.8 38.4 28.6 43.3 22 46C15.4 43.3 10.2 38.4 10.2 30.4V23.8C10.2 22.8 10.7 21.9 11.5 21.4C13.8 19.9 17.5 18.5 22 18.5Z"
        stroke="#FFFFFF"
        strokeWidth="3.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M33.8 32H43.5" stroke="#FFFFFF" strokeWidth="3.6" strokeLinecap="round" />
      <path
        d="M43.5 32L52.5 23M47.2 23H52.5V28.3"
        stroke="#FFFFFF"
        strokeWidth="3.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M43.5 32L52.5 41M47.2 41H52.5V35.7"
        stroke="#FFFFFF"
        strokeWidth="3.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="43.5" cy="32" r="3.6" fill="#38BDF8" />
    </svg>
  );
}
