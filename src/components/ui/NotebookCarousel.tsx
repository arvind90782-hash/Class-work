import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export interface CarouselCardItem {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  imageSrc: string;
  onSelect: () => void;
  onSecondaryAction?: () => void;
  secondaryLabel?: string;
}

interface NotebookCarouselProps {
  items: CarouselCardItem[];
  activeWidth?: number;
  inactiveWidth?: number;
  cardHeight?: number;
  gap?: number;
  borderRadius?: number;
  peekLeft?: number;
  animationMs?: number;
  initialActiveId?: string;
  onActiveChange?: (item: CarouselCardItem, index: number) => void;
}

// Evaluates CSS cubic-bezier(0.22, 1, 0.36, 1) cleanly on [0, 1] for 60fps rAF settling
function solveCubicBezierOut(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const inv = 1 - clamped;
  let s = clamped;
  for (let i = 0; i < 4; i++) {
    const invS = 1 - s;
    const x = 3 * invS * invS * s * 0.22 + 3 * invS * s * s * 0.36 + s * s * s;
    const dx =
      3 * invS * invS * 0.22 + 6 * invS * s * (0.36 - 0.22) + 3 * s * s * (1 - 0.36);
    if (Math.abs(dx) < 1e-5) break;
    s = Math.max(0, Math.min(1, s - (x - clamped) / dx));
  }
  const invS = 1 - s;
  const y = 3 * invS * invS * s * 1 + 3 * invS * s * s * 1 + s * s * s;
  return inv === 0 ? 1 : y;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function NotebookCarousel({
  items,
  activeWidth = 240,
  inactiveWidth = 145,
  cardHeight = 218,
  gap = 10,
  borderRadius = 24,
  animationMs = 380,
  initialActiveId,
  onActiveChange,
}: NotebookCarouselProps) {
  const count = items.length;
  const maxIndex = Math.max(0, count - 1);

  const initialIdx = initialActiveId
    ? clamp(items.findIndex((i) => i.id === initialActiveId), 0, maxIndex)
    : 0;

  const [virtualPos, setVirtualPos] = useState<number>(initialIdx);
  const [containerWidth, setContainerWidth] = useState<number>(0);
  const virtualPosRef = useRef<number>(initialIdx);
  const rafRef = useRef<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const dragStateRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    startPos: number;
    lastX: number;
    lastTime: number;
    velocityPxPerMs: number;
    lockedAxis: 'none' | 'x' | 'y';
    moved: boolean;
  }>({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    startPos: 0,
    lastX: 0,
    lastTime: 0,
    velocityPxPerMs: 0,
    lockedAxis: 'none',
    moved: false,
  });

  const lastReportedActiveRef = useRef<number>(initialIdx);

  // Track real container width so desktop fills 100% width with ZERO right-side gap
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => setContainerWidth(el.clientWidth || 0);
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  const commitPos = useCallback(
    (nextPos: number) => {
      virtualPosRef.current = nextPos;
      setVirtualPos(nextPos);
      if (count > 0 && onActiveChange) {
        const activeIdx = clamp(Math.round(nextPos), 0, count - 1);
        if (activeIdx !== lastReportedActiveRef.current) {
          lastReportedActiveRef.current = activeIdx;
          onActiveChange(items[activeIdx], activeIdx);
        }
      }
    },
    [count, items, onActiveChange]
  );

  const stopAnim = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const animateToTarget = useCallback(
    (targetPos: number) => {
      stopAnim();
      const clampedTarget = clamp(targetPos, 0, maxIndex);
      const from = virtualPosRef.current;
      if (Math.abs(clampedTarget - from) < 0.002) {
        commitPos(Math.round(clampedTarget));
        return;
      }
      const startTime = performance.now();
      const tick = (now: number) => {
        const rawT = Math.min(1, (now - startTime) / animationMs);
        const eased = solveCubicBezierOut(rawT);
        commitPos(lerp(from, clampedTarget, eased));
        if (rawT < 1) {
          rafRef.current = requestAnimationFrame(tick);
        } else {
          rafRef.current = null;
          commitPos(Math.round(clampedTarget));
        }
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [animationMs, commitPos, maxIndex, stopAnim]
  );

  useEffect(() => () => stopAnim(), [stopAnim]);

  useEffect(() => {
    if (virtualPosRef.current > maxIndex) {
      commitPos(maxIndex);
    }
  }, [maxIndex, commitPos]);

  if (count === 0) return null;

  // Compute responsive card widths:
  // - Wide desktop where all cards fit -> expand cards smoothly to fill 100% width (no right-side gap!)
  // - Narrow / mobile -> keep crisp swipeable active/inactive widths with bounded scroll
  const minTotalRowWidth = count > 0 ? activeWidth + (count - 1) * inactiveWidth + (count - 1) * gap : 0;
  const fillFullRow = containerWidth > 0 && containerWidth >= minTotalRowWidth;

  let effActiveW = activeWidth;
  let effInactiveW = inactiveWidth;

  if (fillFullRow && count > 1) {
    const usable = containerWidth - (count - 1) * gap;
    // Active card is ~1.58x wider than inactive cards; sums EXACTLY to containerWidth
    const ratio = 1.58;
    effInactiveW = usable / (ratio + (count - 1));
    effActiveW = usable - effInactiveW * (count - 1);
  } else if (fillFullRow && count === 1) {
    effActiveW = containerWidth;
    effInactiveW = containerWidth;
  }

  const effStep = effInactiveW + gap;
  const totalTrackWidth =
    count > 0 ? effActiveW + (count - 1) * effInactiveW + (count - 1) * gap : 0;
  const maxScrollPx = Math.max(0, totalTrackWidth - containerWidth);

  const widthForIndex = (idx: number) => {
    const dist = Math.abs(idx - virtualPos);
    const activeFactor = Math.max(0, 1 - dist);
    return lerp(effInactiveW, effActiveW, activeFactor);
  };

  // Compute exact sequential x positions of every card in [0, count - 1]
  const widths = items.map((_, i) => widthForIndex(i));
  const rawXs: number[] = [];
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    rawXs.push(cursor);
    cursor += widths[i] + gap;
  }

  // Bounded scroll offset: keeps cards flush left at start, flush right at end — never leaves empty right space!
  let scrollOffset = 0;
  if (!fillFullRow && containerWidth > 0 && maxScrollPx > 0) {
    const progress = maxIndex > 0 ? clamp(virtualPos, 0, maxIndex) / maxIndex : 0;
    // Center the active card gently while clamping strictly within [0, maxScrollPx]
    const activeIdxF = clamp(virtualPos, 0, maxIndex);
    const activeCenterX =
      lerp(rawXs[Math.floor(activeIdxF)] ?? 0, rawXs[Math.ceil(activeIdxF)] ?? 0, activeIdxF - Math.floor(activeIdxF)) +
      effActiveW / 2;
    const idealOffset = activeCenterX - containerWidth / 2;
    scrollOffset = clamp(lerp(idealOffset, progress * maxScrollPx, 0.3), 0, maxScrollPx);
  }

  // Gentle rubber-band overscroll when dragging past start or end
  const overscrollPx =
    virtualPos < 0 ? virtualPos * effStep * 0.35 : virtualPos > maxIndex ? (virtualPos - maxIndex) * effStep * 0.35 : 0;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    stopAnim();
    dragStateRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startPos: virtualPosRef.current,
      lastX: e.clientX,
      lastTime: performance.now(),
      velocityPxPerMs: 0,
      lockedAxis: 'none',
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const ds = dragStateRef.current;
    if (!ds.active || e.pointerId !== ds.pointerId) return;
    const dx = e.clientX - ds.startX;
    const dy = e.clientY - ds.startY;

    if (ds.lockedAxis === 'none') {
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
        if (Math.abs(dy) > Math.abs(dx) * 1.15) {
          ds.lockedAxis = 'y';
          ds.active = false;
          return;
        }
        ds.lockedAxis = 'x';
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      } else {
        return;
      }
    }

    if (ds.lockedAxis !== 'x') return;
    if (Math.abs(dx) > 8) ds.moved = true;

    const now = performance.now();
    const dt = Math.max(8, now - ds.lastTime);
    const instantVel = (e.clientX - ds.lastX) / dt;
    ds.velocityPxPerMs = ds.velocityPxPerMs * 0.55 + instantVel * 0.45;
    ds.lastX = e.clientX;
    ds.lastTime = now;

    // Bounded drag with smooth rubber-band resistance at 0 and maxIndex
    let rawNext = ds.startPos - dx / effStep;
    if (rawNext < 0) rawNext = rawNext * 0.25;
    else if (rawNext > maxIndex) rawNext = maxIndex + (rawNext - maxIndex) * 0.25;
    commitPos(rawNext);
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const ds = dragStateRef.current;
    if (!ds.active || e.pointerId !== ds.pointerId) return;
    ds.active = false;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    if (ds.lockedAxis === 'x') {
      const momentumShift = -(ds.velocityPxPerMs * 140) / effStep;
      const projected = virtualPosRef.current + clamp(momentumShift, -0.65, 0.65);
      animateToTarget(Math.round(projected));
    }
  };

  const activeIndex = clamp(Math.round(virtualPos), 0, maxIndex);
  const canGoPrev = activeIndex > 0;
  const canGoNext = activeIndex < maxIndex;

  return (
    <div className="space-y-3 select-none">
      <div
        ref={containerRef}
        role="region"
        aria-label="Class 5E Notebooks Carousel"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        className="relative w-full overflow-hidden touch-pan-y cursor-grab active:cursor-grabbing"
        style={{ height: `${cardHeight + 8}px` }}
      >
        {items.map((item, idx) => {
          const w = widths[idx];
          const x = rawXs[idx] - scrollOffset - overscrollPx;
          const dist = Math.abs(idx - virtualPos);
          const isFocused = dist < 0.35;

          return (
            <div
              key={item.id}
              onClick={() => {
                if (dragStateRef.current.moved) return;
                if (isFocused) {
                  item.onSelect();
                } else {
                  animateToTarget(idx);
                }
              }}
              role="button"
              tabIndex={isFocused ? 0 : -1}
              aria-label={`${item.title}${item.badge ? ` (${item.badge})` : ''}`}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault();
                  item.onSelect();
                } else if (ev.key === 'ArrowRight' && idx < maxIndex) {
                  ev.preventDefault();
                  animateToTarget(idx + 1);
                } else if (ev.key === 'ArrowLeft' && idx > 0) {
                  ev.preventDefault();
                  animateToTarget(idx - 1);
                }
              }}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: `${w}px`,
                height: `${cardHeight}px`,
                transform: `translate3d(${x}px, 0, 0)`,
                borderRadius: `${borderRadius}px`,
                willChange: 'transform, width',
              }}
              className="overflow-hidden bg-[#1E1414] border-[1.5px] border-[#1E1414] shadow-[2.5px_2.5px_0px_#1E1414] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#603132]"
            >
              <img
                src={item.imageSrc}
                alt={item.title}
                draggable={false}
                className="w-full h-full object-cover pointer-events-none"
                style={{
                  transform: isFocused ? 'scale(1.03)' : 'scale(1)',
                  transition: 'transform 380ms cubic-bezier(0.22, 1, 0.36, 1)',
                }}
              />

              {/* Subtle bottom gradient for clean text legibility */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-black/75 via-black/30 to-transparent"
              />

              {/* Top-left subtle badge */}
              {item.badge ? (
                <span className="pointer-events-none absolute top-3 left-3 px-2.5 py-0.5 rounded-full bg-black/45 backdrop-blur-sm text-[10px] font-bold tracking-wide text-white border border-white/25">
                  {item.badge}
                </span>
              ) : null}

              {/* Bottom-left minimal title */}
              <div className="absolute inset-x-3 bottom-3 flex items-end justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-display font-bold text-white leading-tight drop-shadow-sm truncate text-[15px]">
                    {item.title}
                  </p>
                  {isFocused && item.subtitle ? (
                    <p className="text-[11px] font-medium text-white/85 truncate mt-0.5">
                      {item.subtitle}
                    </p>
                  ) : null}
                </div>
                {isFocused && item.onSecondaryAction ? (
                  <button
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      item.onSecondaryAction?.();
                    }}
                    className="shrink-0 px-2.5 py-1 rounded-full bg-white/95 text-[#1E1414] text-[10px] font-bold border border-[#1E1414] hover:bg-[#FBF6EA] transition-colors"
                  >
                    {item.secondaryLabel || 'Open'}
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      {/* Bounded indicator dots + clean Prev/Next buttons */}
      {count > 1 ? (
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-1.5" aria-label="Notebook slides">
            {items.map((item, idx) => {
              const active = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => animateToTarget(idx)}
                  aria-label={`Show ${item.title}`}
                  aria-current={active ? 'true' : undefined}
                  className={`h-2 rounded-full transition-all duration-300 ${
                    active
                      ? 'w-6 bg-[#603132]'
                      : 'w-2 bg-[#D7CFC5] hover:bg-[#A6958B]'
                  }`}
                />
              );
            })}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!canGoPrev}
              onClick={() => animateToTarget(activeIndex - 1)}
              aria-label="Previous subject"
              className="w-7 h-7 rounded-full border-[1.5px] border-[#1E1414] bg-white inline-flex items-center justify-center text-[#1E1414] disabled:opacity-30 disabled:cursor-not-allowed hover:bg-[#FBF6EA]"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={!canGoNext}
              onClick={() => animateToTarget(activeIndex + 1)}
              aria-label="Next subject"
              className="w-7 h-7 rounded-full border-[1.5px] border-[#1E1414] bg-white inline-flex items-center justify-center text-[#1E1414] disabled:opacity-30 disabled:cursor-not-allowed hover:bg-[#FBF6EA]"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
