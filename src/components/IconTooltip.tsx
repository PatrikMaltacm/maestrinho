import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

type TooltipSide = 'top' | 'bottom' | 'left' | 'right';

interface IconTooltipProps {
  label: string;
  side?: TooltipSide;
  children: ReactNode;
}

interface TooltipCoords {
  top: number;
  left: number;
  transform: string;
}

const VIEWPORT_MARGIN = 8;
const TOOLTIP_OFFSET = 6;

function clamp(value: number, min: number, max: number): number {
  if (max < min) {
    return min;
  }
  return Math.min(Math.max(value, min), max);
}

function computeCoords(
  rect: DOMRect,
  side: TooltipSide,
  label: string,
): TooltipCoords {
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  const estHalfWidth = Math.min(140, Math.max(36, label.length * 3.4));
  const estHalfHeight = 14;

  switch (side) {
    case 'top':
      return {
        top: clamp(
          rect.top - TOOLTIP_OFFSET,
          VIEWPORT_MARGIN + estHalfHeight * 2,
          vh - VIEWPORT_MARGIN,
        ),
        left: clamp(
          rect.left + rect.width / 2,
          VIEWPORT_MARGIN + estHalfWidth,
          vw - VIEWPORT_MARGIN - estHalfWidth,
        ),
        transform: 'translate(-50%, -100%)',
      };
    case 'right':
      return {
        top: clamp(
          rect.top + rect.height / 2,
          VIEWPORT_MARGIN + estHalfHeight,
          vh - VIEWPORT_MARGIN - estHalfHeight,
        ),
        left: clamp(
          rect.right + TOOLTIP_OFFSET,
          VIEWPORT_MARGIN,
          vw - VIEWPORT_MARGIN - estHalfWidth * 2,
        ),
        transform: 'translateY(-50%)',
      };
    case 'left':
      return {
        top: clamp(
          rect.top + rect.height / 2,
          VIEWPORT_MARGIN + estHalfHeight,
          vh - VIEWPORT_MARGIN - estHalfHeight,
        ),
        left: clamp(
          rect.left - TOOLTIP_OFFSET,
          VIEWPORT_MARGIN + estHalfWidth * 2,
          vw - VIEWPORT_MARGIN,
        ),
        transform: 'translate(-100%, -50%)',
      };
    case 'bottom':
    default:
      return {
        top: clamp(
          rect.bottom + TOOLTIP_OFFSET,
          VIEWPORT_MARGIN,
          vh - VIEWPORT_MARGIN - estHalfHeight * 2,
        ),
        left: clamp(
          rect.left + rect.width / 2,
          VIEWPORT_MARGIN + estHalfWidth,
          vw - VIEWPORT_MARGIN - estHalfWidth,
        ),
        transform: 'translateX(-50%)',
      };
  }
}

export function IconTooltip({
  label,
  side = 'bottom',
  children,
}: IconTooltipProps) {
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const [coords, setCoords] = useState<TooltipCoords | null>(null);

  const show = () => {
    const el = wrapperRef.current;
    if (!el) {
      return;
    }
    setCoords(computeCoords(el.getBoundingClientRect(), side, label));
  };

  const hide = () => {
    setCoords(null);
  };

  useEffect(() => {
    if (!coords) {
      return;
    }
    const handleDismiss = () => setCoords(null);
    window.addEventListener('scroll', handleDismiss, {
      capture: true,
      passive: true,
    });
    window.addEventListener('resize', handleDismiss);
    return () => {
      window.removeEventListener('scroll', handleDismiss, { capture: true });
      window.removeEventListener('resize', handleDismiss);
    };
  }, [coords]);

  return (
    <span
      ref={wrapperRef}
      onPointerEnter={show}
      onPointerLeave={hide}
      onFocusCapture={show}
      onBlurCapture={hide}
      className="relative inline-flex shrink-0"
    >
      {children}
      {coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <span
            aria-hidden="true"
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              transform: coords.transform,
            }}
            className="pointer-events-none z-[100] whitespace-nowrap rounded-md border border-white/10 bg-zinc-900/95 px-2 py-1 text-[10px] font-medium text-zinc-200 shadow-lg backdrop-blur-xs"
          >
            {label}
          </span>,
          document.body,
        )}
    </span>
  );
}
