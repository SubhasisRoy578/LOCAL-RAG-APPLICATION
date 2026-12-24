import { useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { UploadIcon } from '@/components/icons';
import { Button } from '@/components/ui/Button';
import { ACCEPTED_EXTENSIONS } from '@/lib/files';

interface UploadZoneProps {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
}

export function UploadZone({ onFiles, disabled = false }: UploadZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (disabled) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) onFiles(files);
  };

  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        if (!disabled) setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
      className={`rounded-2xl border-2 border-dashed p-7 text-center transition-[border-color,background-color,box-shadow] duration-150 sm:p-9 ${
        disabled
          ? 'border-slate-200 bg-slate-50/70'
          : isDragging
            ? 'border-indigo-400 bg-indigo-50/70 shadow-[0_0_0_4px_rgba(99,102,241,0.12)]'
            : 'border-slate-300/90 bg-[color-mix(in_srgb,var(--surface)_70%,transparent)] hover:border-indigo-300 hover:bg-indigo-50/30'
      }`}
    >
      <div
        className={`mx-auto flex h-12 w-12 items-center justify-center rounded-2xl transition-transform duration-150 ${
          disabled
            ? 'bg-slate-100 text-slate-400'
            : isDragging
              ? 'scale-105 bg-indigo-600 text-white shadow-lg shadow-indigo-500/25'
              : 'bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-md shadow-indigo-500/20'
        }`}
      >
        <UploadIcon className="h-5 w-5" />
      </div>
      <p className="mt-4 text-sm font-semibold text-slate-900">
        {disabled ? 'Select a workspace first' : 'Drag files here, or choose files'}
      </p>
      <p className="mt-1 text-[13px] text-slate-500">
        PDF, TXT and Markdown files. Maximum 25 MB each.
      </p>
      <div className="mt-4">
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
        >
          <UploadIcon className="h-4 w-4" />
          Choose files
        </Button>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPTED_EXTENSIONS}
          className="sr-only"
          aria-label="Choose document files"
          tabIndex={-1}
          disabled={disabled}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            if (files.length > 0) onFiles(files);
            event.target.value = '';
          }}
        />
      </div>
    </div>
  );
}
