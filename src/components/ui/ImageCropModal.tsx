import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, RotateCcw, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-react';

interface CropAspectOption {
  id: string;
  label: string;
  ratio: number; // width / height
}

const RECT_ASPECTS: CropAspectOption[] = [
  { id: 'a4-p', label: 'A4 Portrait', ratio: 210 / 297 },
  { id: '4-5', label: '4:5 Page', ratio: 4 / 5 },
  { id: 'square', label: '1:1 Square', ratio: 1 },
  { id: 'a4-l', label: 'A4 Landscape', ratio: 297 / 210 },
];

export interface ImageCropResult {
  file: File;
  previewUrl: string;
  width: number;
  height: number;
}

export function ImageCropModal({
  open,
  imageSrc,
  fileName = 'cropped.jpg',
  mode = 'circle',
  title,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  imageSrc: string | null;
  fileName?: string;
  mode?: 'circle' | 'rect';
  title?: string;
  onCancel: () => void;
  onConfirm: (result: ImageCropResult) => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [aspectId, setAspectId] = useState<string>('a4-p');
  const [natSize, setNatSize] = useState({ w: 0, h: 0 });
  const [saving, setSaving] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; ox: number; oy: number }>({
    active: false,
    startX: 0,
    startY: 0,
    ox: 0,
    oy: 0,
  });

  useEffect(() => {
    if (!open) return;
    setZoom(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
    setAspectId('a4-p');
  }, [open, imageSrc, mode]);

  if (!open || !imageSrc) return null;

  const isCircle = mode === 'circle';
  const activeAspect = isCircle
    ? 1
    : RECT_ASPECTS.find((a) => a.id === aspectId)?.ratio ?? 210 / 297;

  // Fixed crop viewport dimensions that fit cleanly on both mobile and desktop
  const maxStageW = 300;
  const maxStageH = 320;
  let cropW = maxStageW;
  let cropH = maxStageW / activeAspect;
  if (cropH > maxStageH) {
    cropH = maxStageH;
    cropW = maxStageH * activeAspect;
  }

  const rotated90 = rotation % 180 !== 0;
  const effW = rotated90 ? natSize.h : natSize.w;
  const effH = rotated90 ? natSize.w : natSize.h;
  const baseScale =
    effW > 0 && effH > 0 ? Math.max(cropW / effW, cropH / effH) : 1;
  const displayScale = baseScale * zoom;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      ox: offset.x,
      oy: offset.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    setOffset({
      x: dragRef.current.ox + (e.clientX - dragRef.current.startX),
      y: dragRef.current.oy + (e.clientY - dragRef.current.startY),
    });
  };

  const handlePointerUp = () => {
    dragRef.current.active = false;
  };

  const handleReset = () => {
    setZoom(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
  };

  const handleSave = async () => {
    const img = imgRef.current;
    if (!img || !natSize.w || !natSize.h) return;
    setSaving(true);
    try {
      const outW = isCircle ? 512 : Math.round(Math.min(1120, Math.max(640, cropW * 3)));
      const outH = isCircle ? 512 : Math.round(outW / activeAspect);
      const scaleOut = outW / cropW;

      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, outW, outH);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      ctx.translate(outW / 2 + offset.x * scaleOut, outH / 2 + offset.y * scaleOut);
      ctx.rotate((rotation * Math.PI) / 180);
      const drawW = natSize.w * displayScale * scaleOut;
      const drawH = natSize.h * displayScale * scaleOut;
      ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', isCircle ? 0.88 : 0.82)
      );
      canvas.width = 0;
      canvas.height = 0;
      if (!blob) return;

      const base = fileName.replace(/\.[^.]+$/, '');
      const croppedFile = new File([blob], `${base}-cropped.jpg`, {
        type: 'image/jpeg',
        lastModified: Date.now(),
      });
      const previewUrl = URL.createObjectURL(croppedFile);
      onConfirm({ file: croppedFile, previewUrl, width: outW, height: outH });
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title || (isCircle ? 'Crop profile photo' : 'Crop notebook page')}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-5"
    >
      <div className="w-full max-w-lg rounded-2xl border border-[#E8E0D5] bg-white shadow-2xl overflow-hidden flex flex-col max-h-[94vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#EFE8DD]">
          <div>
            <h3 className="font-display text-sm sm:text-base font-bold text-[#603132]">
              {title || (isCircle ? 'Crop & Zoom Profile Photo' : 'Crop Notebook Page')}
            </h3>
            <p className="text-[11px] text-[#7A6A64]">
              Drag to position · Slide to zoom · Rotate if needed
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close cropper"
            className="w-8 h-8 rounded-full inline-flex items-center justify-center border border-[#E8E0D5] text-[#603132] hover:bg-[#F5EFE6]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 overflow-y-auto space-y-4">
          {!isCircle ? (
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {RECT_ASPECTS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setAspectId(opt.id);
                    setOffset({ x: 0, y: 0 });
                  }}
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold border transition-colors ${
                    aspectId === opt.id
                      ? 'bg-[#603132] text-white border-[#603132]'
                      : 'bg-[#FAF8F5] text-[#4A3E3A] border-[#E8E0D5] hover:bg-[#F2ECE3]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          ) : null}

          <div className="flex flex-col sm:flex-row items-center justify-center gap-5">
            {/* Interactive Crop Area */}
            <div
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              style={{ width: `${cropW}px`, height: `${cropH}px` }}
              className={`relative overflow-hidden bg-[#1D1614] cursor-grab active:cursor-grabbing touch-none select-none shadow-inner border-2 border-[#603132]/40 shrink-0 ${
                isCircle ? 'rounded-full' : 'rounded-xl'
              }`}
            >
              <img
                ref={imgRef}
                src={imageSrc}
                alt="Crop preview"
                draggable={false}
                onLoad={(e) => {
                  const el = e.currentTarget;
                  setNatSize({ w: el.naturalWidth || 1000, h: el.naturalHeight || 1000 });
                }}
                style={{
                  position: 'absolute',
                  left: '50%',
                  top: '50%',
                  width: natSize.w ? `${natSize.w * displayScale}px` : '100%',
                  height: natSize.h ? `${natSize.h * displayScale}px` : 'auto',
                  maxWidth: 'none',
                  maxHeight: 'none',
                  transform: `translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px) rotate(${rotation}deg)`,
                  transformOrigin: 'center center',
                  pointerEvents: 'none',
                }}
              />

              {/* Subtle rule-of-thirds overlay */}
              {!isCircle ? (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 border border-white/50"
                >
                  <div className="absolute inset-x-0 top-1/3 border-t border-white/30" />
                  <div className="absolute inset-x-0 top-2/3 border-t border-white/30" />
                  <div className="absolute inset-y-0 left-1/3 border-l border-white/30" />
                  <div className="absolute inset-y-0 left-2/3 border-l border-white/30" />
                </div>
              ) : null}
            </div>

            {/* Live Circular Result Preview (for Profile Photo) */}
            {isCircle ? (
              <div className="flex flex-col items-center gap-2 shrink-0">
                <div className="relative w-20 h-20 rounded-full overflow-hidden border-2 border-[#D7B56D] bg-[#FAF8F5] shadow-md">
                  <img
                    src={imageSrc}
                    alt="Circle avatar preview"
                    draggable={false}
                    style={{
                      position: 'absolute',
                      left: '50%',
                      top: '50%',
                      width: natSize.w ? `${natSize.w * displayScale * (80 / cropW)}px` : '100%',
                      height: natSize.h ? `${natSize.h * displayScale * (80 / cropW)}px` : 'auto',
                      maxWidth: 'none',
                      maxHeight: 'none',
                      transform: `translate(-50%, -50%) translate(${offset.x * (80 / cropW)}px, ${offset.y * (80 / cropW)}px) rotate(${rotation}deg)`,
                      transformOrigin: 'center center',
                      pointerEvents: 'none',
                    }}
                  />
                </div>
                <span className="text-[10px] font-semibold text-[#6B5E58] text-center">
                  Circle Preview<br />(as shown everywhere)
                </span>
              </div>
            ) : null}
          </div>

          {/* Controls */}
          <div className="space-y-3 pt-1">
            <div className="flex items-center gap-3">
              <ZoomOut className="w-4 h-4 text-[#6B5E58] shrink-0" />
              <input
                type="range"
                min={1}
                max={3}
                step={0.02}
                value={zoom}
                onChange={(e) => setZoom(parseFloat(e.target.value))}
                aria-label="Zoom level"
                className="flex-1 accent-[#603132]"
              />
              <ZoomIn className="w-4 h-4 text-[#6B5E58] shrink-0" />
              <span className="text-[11px] font-mono tabular-nums text-[#603132] w-10 text-right">
                {Math.round(zoom * 100)}%
              </span>
            </div>

            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E8E0D5] bg-[#FAF8F5] text-xs font-semibold text-[#603132] hover:bg-[#F2ECE3]"
              >
                <RotateCw className="w-3.5 h-3.5" /> Rotate 90°
              </button>
              <button
                type="button"
                onClick={handleReset}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E8E0D5] bg-[#FAF8F5] text-xs font-semibold text-[#4A3E3A] hover:bg-[#F2ECE3]"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Reset
              </button>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-[#EFE8DD] bg-[#FAF8F5]">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[38px] px-4 rounded-xl border border-[#E8E0D5] bg-white text-xs font-semibold text-[#4A3E3A] hover:bg-[#F5EFE6]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || !natSize.w}
            onClick={() => void handleSave()}
            className="min-h-[38px] inline-flex items-center gap-1.5 px-5 rounded-xl bg-[#603132] text-white text-xs font-bold hover:bg-[#4C2526] disabled:opacity-50"
          >
            <Check className="w-4 h-4" />
            <span>{saving ? 'Applying…' : 'Apply Crop'}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
