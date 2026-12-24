import React, { useCallback, useEffect, useRef, useState } from 'react';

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
  // P1=(0.22, 1), P2=(0.36, 1): fast initial curve + silky long settle
  const inv = 1 - clamped;
  // Approximate t -> x via 4 Newton steps, then evaluate y(s)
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

function wrapIndex(idx: number, count: number): number {
  if (count <= 0) return 0;
  return ((idx % count) + count) % count;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function NotebookCarousel({
  items,
  activeWidth = 240,
  inactiveWidth = 145,
  cardHeight = 218,
  gap = 9,
  borderRadius = 24,
  peekLeft = 36,
  animationMs = 390,
  initialActiveId,
  onActiveChange,
}: NotebookCarouselProps) {
  const count = items.length;
  const canLoop = count >= 3;

  const initialIdx = initialActiveId
    ? Math.max(0, items.findIndex((i) => i.id === initialActiveId))
    : 0;

  const [virtualPos, setVirtualPos] = useState<number>(initialIdx);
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

  const commitPos = useCallback(
    (nextPos: number) => {
      virtualPosRef.current = nextPos;
      setVirtualPos(nextPos);
      if (count > 0 && onActiveChange) {
        const activeIdx = wrapIndex(Math.round(nextPos), count);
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
      const clampedTarget = canLoop ? targetPos : Math.max(0, Math.min(count - 1, targetPos));
      const from = virtualPosRef.current;
      if (Math.abs(clampedTarget - from) < 0.002) {
        const clean = canLoop ? wrapIndex(Math.round(clampedTarget), count) : Math.round(clampedTarget);
        commitPos(clean);
        return;
      }
      const startTime = performance.now();
      const tick = (now: number) => {
        const rawT = Math.min(1, (now - startTime) / animationMs);
        const eased = solveCubicBezierOut(rawT);
        const current = lerp(from, clampedTarget, eased);
        commitPos(current);
        if (rawT < 1) {
          rafRef.current = requestAnimationFrame(tick);
        } else {
          rafRef.current = null;
          const settled = canLoop ? wrapIndex(Math.round(clampedTarget), count) : Math.round(clampedTarget);
          commitPos(settled);
        }
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [animationMs, canLoop, commitPos, count, stopAnim]
  );

  useEffect(() => () => stopAnim(), [stopAnim]);

  if (count === 0) return null;

  const stepDistance = inactiveWidth + gap;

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
          // ignore pointer capture issues on synthetic pointers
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

    let rawNext = ds.startPos - dx / stepDistance;
    if (!canLoop) {
      // Subtle rubber-band drag resistance past edges
      if (rawNext < 0) rawNext = rawNext * 0.28;
      else if (rawNext > count - 1) rawNext = count - 1 + (rawNext - (count - 1)) * 0.28;
    }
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
      // Natural swipe momentum projection -> snap to nearest card
      const momentumShift = -(ds.velocityPxPerMs * 145) / stepDistance;
      const projected = virtualPosRef.current + Math.max(-0.65, Math.min(0.65, momentumShift));
      const nearest = Math.round(projected);
      animateToTarget(nearest);
    }
  };

  // Compute slots continuously around Math.floor(virtualPos) for exact edge-to-edge positioning
  const baseIdx = Math.floor(virtualPos);
  const frac = virtualPos - baseIdx; // [0, 1)

  const slotsToRender = canLoop
    ? [-2, -1, 0, 1, 2, 3]
    : Array.from({ length: count }, (_, idx) => idx - baseIdx);

  const widthForSlot = (rel: number) => {
    const dist = Math.abs(rel - frac);
    const activeFactor = Math.max(0, 1 - dist);
    return lerp(inactiveWidth, activeWidth, activeFactor);
  };

  const xByRel = new Map<number, number>();
  const x0 = peekLeft - frac * stepDistance;
  xByRel.set(0, x0);
  // Forward slots
  for (let r = 1; r <= 4; r++) {
    const prevX = xByRel.get(r - 1);
    if (prevX !== undefined) {
      xByRel.set(r, prevX + widthForSlot(r - 1) + gap);
    }
  }
  // Backward slots
  for (let r = -1; r >= -3; r--) {
    const nextX = xByRel.get(r + 1);
    if (nextX !== undefined) {
      xByRel.set(r, nextX - gap - widthForSlot(r));
    }
  }

  const normalizedActiveIdx = wrapIndex(Math.round(virtualPos), count);

  return (
    <div className="space-y-2.5 select-none">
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
        {slotsToRender.map((rel) => {
          const itemIndex = canLoop ? wrapIndex(baseIdx + rel, count) : baseIdx + rel;
          if (itemIndex < 0 || itemIndex >= count) return null;
          const item = items[itemIndex];
          const w = widthForSlot(rel);
          const x = xByRel.get(rel) ?? 0;
          const dist = Math.abs(rel - frac);
          const isFocused = dist < 0.35;

          return (
            <div
              key={`${canLoop ? rel : item.id}-${itemIndex}`}
              onClick={() => {
                if (dragStateRef.current.moved) return;
                if (isFocused) {
                  item.onSelect();
                } else {
                  animateToTarget(baseIdx + rel);
                }
              }}
              role="button"
              tabIndex={isFocused ? 0 : -1}
              aria-label={`${item.title}${item.badge ? ` (${item.badge})` : ''}`}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault();
                  item.onSelect();
                } else if (ev.key === 'ArrowRight') {
                  ev.preventDefault();
                  animateToTarget(Math.round(virtualPosRef.current) + 1);
                } else if (ev.key === 'ArrowLeft') {
                  ev.preventDefault();
                  animateToTarget(Math.round(virtualPosRef.current) - 1);
                }
              }}
              className="absolute top-1 left-0 overflow-hidden will-change-transform bg-[#FFFDF9] border-[1.5px] border-[#1E1414]"
              style={{
                width: `${w}px`,
                height: `${cardHeight}px`,
                transform: `translate3d(${x}px, 0, 0)`,
                borderRadius: `${borderRadius}px`,
                boxShadow: isFocused ? '3px 3px 0px #1E1414' : '2px 2px 0px rgba(30,20,20,0.45)',
                zIndex: isFocused ? 20 : 10,
              }}
            >
              <img
                src={item.imageSrc}
                alt={item.title}
                draggable={false}
                className="w-full h-full object-cover pointer-events-none select-none"
              />
              {/* Subtle bottom gradient for crisp white title legibility */}
              <div
                aria-hidden="true"
                className="absolute inset-0 pointer-events-none"
                style={{
                  background:
                    'linear-gradient(180deg, rgba(20,12,12,0.04) 0%, rgba(20,12,12,0.12) 48%, rgba(16,8,8,0.82) 100%)',
                }}
              />

              {/* Subtle status badge top-left when focused */}
              {item.badge ? (
                <span
                  className="absolute top-3 left-3 inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold tracking-tight bg-[#FFFDF9]/92 text-[#1E1414] border border-[#1E1414] transition-opacity duration-200"
                  style={{ opacity: Math.max(0.75, 1 - dist * 0.4) }}
                >
                  {item.badge}
                </span>
              ) : null}

              {/* Minimal white title at bottom-left */}
              <div className="absolute bottom-3.5 left-3.5 right-3.5 flex items-end justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-display text-white font-bold text-[15px] leading-tight truncate drop-shadow-xs">
                    {item.title}
                  </p>
                  {isFocused && item.subtitle ? (
                    <p className="mt-0.5 text-[11px] font-medium text-white/85 truncate">
                      {item.subtitle}
                    </p>
                  ) : null}
                </div>
                {isFocused && item.onSecondaryAction && item.secondaryLabel ? (
                  <button
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      item.onSecondaryAction?.();
                    }}
                    className="shrink-0 rounded-full bg-[#FFFDF9] text-[#1E1414] border border-[#1E1414] px-2.5 py-1 text-[10px] font-bold active:scale-95"
                  >
                    {item.secondaryLabel}
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      {/* Minimal dot indicators */}
      {count > 1 ? (
        <div className="flex items-center justify-center gap-1.5" aria-hidden="true">
          {items.map((item, idx) => {
            const active = idx === normalizedActiveIdx;
            return (
              <button
                key={item.id}
                type="button"
                tabIndex={-1}
                onClick={() => animateToTarget(idx)}
                className="h-1.5 rounded-full transition-all duration-300"
                style={{
                  width: active ? '18px' : '6px',
                  backgroundColor: active ? 'var(--sangrah-primary, #603132)' : '#D5C9BF',
                  transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
                }}
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
