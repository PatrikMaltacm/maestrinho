import type { ReactNode } from 'react';

type TooltipSide = 'top' | 'bottom' | 'left' | 'right';

interface IconTooltipProps {
  label: string;
  side?: TooltipSide;
  children: ReactNode;
}

const POSITION_CLASS: Record<TooltipSide, string> = {
  top: 'bottom-full left-1/2 mb-1.5 -translate-x-1/2',
  bottom: 'top-full left-1/2 mt-1.5 -translate-x-1/2',
  left: 'right-full top-1/2 mr-1.5 -translate-y-1/2',
  right: 'left-full top-1/2 ml-1.5 -translate-y-1/2',
};

export function IconTooltip({
  label,
  side = 'bottom',
  children,
}: IconTooltipProps) {
  return (
    <span className="group/tip relative inline-flex shrink-0">
      {children}
      <span
        role="tooltip"
        aria-hidden="true"
        className={`pointer-events-none absolute z-50 whitespace-nowrap rounded-md border border-white/10 bg-zinc-900/95 px-2 py-1 text-[10px] font-medium text-zinc-200 opacity-0 shadow-lg backdrop-blur-xs transition-opacity duration-150 group-hover/tip:opacity-100 group-focus-within/tip:opacity-100 ${POSITION_CLASS[side]}`}
      >
        {label}
      </span>
    </span>
  );
}
