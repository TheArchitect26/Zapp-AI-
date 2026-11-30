interface ZappLogoProps {
  size?: number;
  showWordmark?: boolean;
  className?: string;
}

export function ZappLogo({ size = 28, showWordmark = true, className = '' }: ZappLogoProps) {
  return (
    <div className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect
          width="36"
          height="36"
          rx="9"
          className="fill-zinc-900 dark:fill-zinc-100"
        />
        <path
          d="M10.5 11H25.5L15.2 21.5H25.5V25H10.5L20.8 14.5H10.5V11Z"
          className="fill-white dark:fill-zinc-950"
        />
        <path
          d="M22.5 7.5L25.5 11L21 11L22.5 7.5Z"
          className="fill-blue-500"
        />
      </svg>
      {showWordmark && (
        <span className="font-display text-[17px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 whitespace-nowrap shrink-0">
          Zapp AI
        </span>
      )}
    </div>
  );
}
