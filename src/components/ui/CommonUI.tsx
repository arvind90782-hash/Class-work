import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Info,
  Layers,
  RotateCw,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { PageSlotStatus, TaskStatus } from '../../types/classwork';
import { formatAcademicDate, getTodayIstDate, shiftAcademicDate } from '../../utils/academicDate';
import { SLOT_STATUS_LABELS, TASK_STATUS_LABELS } from '../../utils/notebookRules';

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info';
  text: string;
}

export function UserAvatar({
  name,
  photoUrl,
  size = 'md',
  className = '',
}: {
  name?: string | null;
  photoUrl?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [photoUrl]);

  const sizeClass =
    size === 'xs'
      ? 'w-6 h-6 text-[10px]'
      : size === 'sm'
        ? 'w-8 h-8 text-xs'
        : size === 'lg'
          ? 'w-12 h-12 text-base'
          : size === 'xl'
            ? 'w-20 h-20 text-2xl'
            : 'w-9 h-9 text-sm';

  const initial = ((name || 'S').trim().slice(0, 1) || 'S').toUpperCase();
  const validSrc = photoUrl && photoUrl.trim().length > 0 && !failed ? photoUrl : null;

  return (
    <span
      className={`${sizeClass} rounded-full overflow-hidden border-[1.5px] border-[#1E1414] bg-[#D7B56D] text-[#1E1414] font-bold inline-flex items-center justify-center shrink-0 select-none ${className}`}
    >
      {validSrc ? (
        <img
          src={validSrc}
          alt={name || 'Profile photo'}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        initial
      )}
    </span>
  );
}

export function ToastContainer({
  toasts,
  onDismiss,
}: {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}) {
  if (toasts.length === 0) return null;
  return (
    <div
      aria-live="polite"
      className="fixed bottom-20 lg:bottom-6 right-4 z-50 flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)]"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={`flex items-start gap-3 rounded-xl border px-4 py-3 text-sm shadow-sm bg-white ${
            t.type === 'error'
              ? 'border-red-200 text-red-900'
              : t.type === 'success'
                ? 'border-[#128807]/30 text-[#14532D]'
                : 'border-[#D7B56D] text-[#603132]'
          }`}
        >
          {t.type === 'error' ? (
            <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
          ) : t.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-[#128807] shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <Info className="w-4 h-4 text-[#603132] shrink-0 mt-0.5" aria-hidden="true" />
          )}
          <span className="flex-1 leading-snug">{t.text}</span>
          <button
            type="button"
            onClick={() => onDismiss(t.id)}
            aria-label="Dismiss notification"
            className="p-1 -m-1 text-[#8C7B73] hover:text-[#2C1B1B]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ))}
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#2C1B1B]/45 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E8E0D5] bg-white p-6 shadow-lg">
        <h3 id="confirm-dialog-title" className="text-lg font-bold text-[#603132]">
          {title}
        </h3>
        <p className="mt-2 text-sm text-[#4A3E3A] leading-relaxed">{message}</p>
        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="min-h-[42px] px-4 py-2 text-sm font-medium text-[#4A3E3A] bg-white border border-[#E8E0D5] rounded-lg hover:bg-[#FAF8F5] transition-colors whitespace-nowrap"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`min-h-[42px] px-4 py-2 text-sm font-semibold text-white rounded-lg transition-colors whitespace-nowrap disabled:opacity-50 ${
              destructive
                ? 'bg-red-700 hover:bg-red-800'
                : 'bg-[#603132] hover:bg-[#4A2526]'
            }`}
          >
            {busy ? 'Working...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function EmptyState({
  icon,
  illustrationSrc,
  illustrationAlt,
  title,
  description,
  action,
}: {
  icon: React.ReactNode;
  illustrationSrc?: string;
  illustrationAlt?: string;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-[#E8E0D5] bg-white px-6 py-10 text-center">
      {illustrationSrc ? (
        <img
          src={illustrationSrc}
          alt={illustrationAlt || title}
          className="mx-auto h-36 w-auto rounded-lg object-cover border border-[#E8E0D5]"
        />
      ) : (
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#F5EFE6] text-[#603132]">
          {icon}
        </div>
      )}
      <h3 className="mt-4 text-base font-bold text-[#603132]">{title}</h3>
      <p className="mx-auto mt-1.5 max-w-md text-sm text-[#6B5E58] leading-relaxed">{description}</p>
      {action ? <div className="mt-5 flex justify-center">{action}</div> : null}
    </div>
  );
}

export function SlotStatusIndicator({ status }: { status: PageSlotStatus }) {
  const styles: Record<PageSlotStatus, { text: string; icon: React.ReactNode }> = {
    finalised: {
      text: 'text-[#128807]',
      icon: <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />,
    },
    selected: {
      text: 'text-[#603132]',
      icon: <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />,
    },
    available_alternatives: {
      text: 'text-[#4A3E3A]',
      icon: <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />,
    },
    awaiting_review: {
      text: 'text-[#B45309]',
      icon: <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />,
    },
    needs_replacement: {
      text: 'text-[#C2410C]',
      icon: <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />,
    },
    missing: {
      text: 'text-red-700',
      icon: <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />,
    },
  };
  const cfg = styles[status];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${cfg.text}`}>
      {cfg.icon}
      <span>{SLOT_STATUS_LABELS[status]}</span>
    </span>
  );
}

export function TaskStatusText({ status }: { status: TaskStatus }) {
  const colorMap: Record<TaskStatus, string> = {
    finalised: 'text-[#128807]',
    in_progress: 'text-[#603132]',
    awaiting_review: 'text-[#B45309]',
    needs_attention: 'text-red-700',
  };
  return (
    <span className={`text-xs font-semibold ${colorMap[status]}`}>
      {TASK_STATUS_LABELS[status]}
    </span>
  );
}

export function DateNavigator({
  date,
  onChange,
  label = 'Academic Date',
}: {
  date: string;
  onChange: (nextDate: string) => void;
  label?: string;
}) {
  const todayIst = getTodayIstDate();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => onChange(shiftAcademicDate(date, -1))}
        aria-label="Previous academic date"
        className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg border border-[#E8E0D5] bg-white text-[#603132] hover:bg-[#FAF8F5] transition-colors"
      >
        <ChevronLeft className="w-4 h-4" />
      </button>

      <label className="relative inline-flex items-center gap-2 min-h-[40px] px-3 rounded-lg border border-[#E8E0D5] bg-white text-sm font-medium text-[#603132]">
        <Calendar className="w-4 h-4 text-[#8C7B73] shrink-0" aria-hidden="true" />
        <span className="sr-only">{label}</span>
        <input
          type="date"
          aria-label={label}
          value={date}
          onChange={(e) => {
            if (e.target.value) onChange(e.target.value);
          }}
          className="bg-transparent text-sm font-medium text-[#603132] tabular-nums focus:outline-none cursor-pointer"
        />
      </label>

      <button
        type="button"
        onClick={() => onChange(shiftAcademicDate(date, 1))}
        aria-label="Next academic date"
        className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg border border-[#E8E0D5] bg-white text-[#603132] hover:bg-[#FAF8F5] transition-colors"
      >
        <ChevronRight className="w-4 h-4" />
      </button>

      {date !== todayIst ? (
        <button
          type="button"
          onClick={() => onChange(todayIst)}
          className="min-h-[40px] px-3 text-xs font-semibold text-[#603132] bg-[#F5EFE6] border border-[#D7B56D]/60 rounded-lg hover:bg-[#EDE3D4] transition-colors whitespace-nowrap"
        >
          Today (IST)
        </button>
      ) : (
        <span className="text-xs text-[#6B5E58] whitespace-nowrap">
          {formatAcademicDate(date, { includeWeekday: true })}
        </span>
      )}
    </div>
  );
}

export function ImageLightbox({
  imageUrl,
  title,
  subtitle,
  initialRotation = 0,
  onClose,
}: {
  imageUrl: string | null;
  title: string;
  subtitle?: string;
  initialRotation?: number;
  onClose: () => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(initialRotation);

  useEffect(() => {
    setZoom(1);
    setRotation(initialRotation);
  }, [imageUrl, initialRotation]);

  useEffect(() => {
    if (!imageUrl) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [imageUrl, onClose]);

  if (!imageUrl) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Inspect notebook page: ${title}`}
      className="fixed inset-0 z-50 flex flex-col bg-[#1E1212]/94 text-white"
    >
      <div className="flex items-center justify-between gap-4 px-4 py-3 border-b border-white/10">
        <div className="min-w-0">
          <p className="text-sm font-semibold truncate">{title}</p>
          {subtitle ? <p className="text-xs text-[#D7B56D] truncate">{subtitle}</p> : null}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
            aria-label="Zoom out"
            className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="text-xs font-mono tabular-nums w-12 text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
            aria-label="Zoom in"
            className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setRotation((r) => (r + 90) % 360)}
            aria-label="Rotate preview 90 degrees"
            className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20"
          >
            <RotateCw className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close page preview"
            className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg bg-white/15 hover:bg-white/25"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-auto flex items-center justify-center p-4">
        <img
          src={imageUrl}
          alt={title}
          referrerPolicy="no-referrer"
          style={{
            transform: `scale(${zoom}) rotate(${rotation}deg)`,
            transformOrigin: 'center center',
            transition: 'transform 160ms ease',
          }}
          className="max-h-[82vh] max-w-[92vw] object-contain rounded shadow-2xl"
        />
      </div>
    </div>
  );
}
