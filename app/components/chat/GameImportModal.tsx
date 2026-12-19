import React, { useEffect, useRef, useState } from 'react';
import { useStore } from '@nanostores/react';
import { toast } from 'react-toastify';
import { prepareHtml5GameImport, type Html5GameImport } from '~/lib/runtime/html5-game-import';
import { harnessIsBusy, harnessState } from '~/lib/stores/harness';
import { validationState } from '~/lib/runtime/build-validator';
import { workbenchStore } from '~/lib/stores/workbench';
import { analyzeFortzProjectFiles, fortzDiag, summarizeFortzFiles } from '~/lib/runtime/studio-diagnostics';

interface GameImportModalProps {
  open: boolean;
  onClose: () => void;
}

export function GameImportModal({ open, onClose }: GameImportModalProps) {
  const zipInput = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const [selection, setSelection] = useState<Html5GameImport>();
  const [validationError, setValidationError] = useState('');
  const [validating, setValidating] = useState(false);
  const [importing, setImporting] = useState(false);
  const harness = useStore(harnessState);
  const buildBusy = harnessIsBusy(harness.phase);

  useEffect(() => {
    if (!open) {
      setSelection(undefined);
      setValidationError('');
    }
  }, [open]);

  if (!open) return null;

  const handleSelection = async (files: File[]) => {
    setSelection(undefined);
    setValidationError('');

    if (!files.length) return;

    setValidating(true);

    fortzDiag('upload:modal-picked', {
      picked: files.map((file) => ({
        name: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
        size: file.size,
        type: file.type,
      })),
    });

    try {
      const prepared = await prepareHtml5GameImport(files);
      setSelection(prepared);
      fortzDiag('upload:modal-prepared', {
        entryPoint: prepared.entryPoint,
        totalBytes: prepared.totalBytes,
        analysis: analyzeFortzProjectFiles(prepared.files),
      });
    } catch (error) {
      fortzDiag('upload:modal-failed', { message: (error as Error).message || String(error) });
      setValidationError((error as Error).message || 'This upload is not a supported HTML5 game.');
    } finally {
      setValidating(false);
      if (zipInput.current) zipInput.current.value = '';
      if (filesInput.current) filesInput.current.value = '';
    }
  };

  const handleContinue = async () => {
    if (!selection || importing || buildBusy) return;

    setImporting(true);

    fortzDiag('upload:modal-import-start', {
      fileCount: selection.files.length,
      files: summarizeFortzFiles(selection.files),
    });

    try {
      await workbenchStore.importHtml5Game(selection.files);
      await new Promise<void>((resolve) => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          window.clearTimeout(timeout);
          resolve();
        };
        const timeout = window.setTimeout(finish, 10_000);
        window.dispatchEvent(new CustomEvent('thefortz-html5-game-imported', { detail: { onCheckpointed: finish } }));
      });
      validationState.set({ status: 'idle', detail: 'Uploaded game is running in the Game preview.' });
      toast.success('HTML5 game imported and opened in Game preview.');
      setSelection(undefined);
      onClose();
    } catch (error) {
      setValidationError((error as Error).message || 'The game could not be copied into the workspace.');
    } finally {
      setImporting(false);
    }
  };

  const sizeLabel = selection
    ? selection.totalBytes < 1024 * 1024
      ? `${Math.max(1, Math.round(selection.totalBytes / 1024))} KB`
      : `${(selection.totalBytes / (1024 * 1024)).toFixed(1)} MB`
    : '';

  const pickCard =
    'group flex min-h-[184px] flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-[#ff7a1a]/45 bg-[#0a1329] px-4 py-5 text-base font-black text-white transition hover:-translate-y-0.5 hover:border-[#ff9a3c] hover:bg-[#111d3a] disabled:translate-y-0 disabled:opacity-45';

  return (
    <div
      className="fixed inset-0 z-[1000] grid place-items-center bg-[#04081a]/80 p-4 backdrop-blur-md"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !importing) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="game-import-title"
        className="w-full max-w-2xl overflow-hidden rounded-3xl border border-white/15 bg-[#0e1830] text-white shadow-[0_40px_120px_rgba(0,0,0,.7)]"
      >
        {/* Header: dark bar, one orange badge as the accent */}
        <div className="flex items-start gap-4 border-b border-white/10 bg-[#0a1329] px-5 py-5 sm:px-7">
          <div className="grid h-16 w-16 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(150deg,#ff9d45,#ee550f)] shadow-[0_12px_26px_rgba(238,85,15,.38)]">
            <span className="i-ph:upload-simple-bold text-3xl text-white" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="mb-1 text-[11px] font-black uppercase tracking-[.24em] text-[#ffb37a]">
              HTML5 · Game import
            </div>
            <h2 id="game-import-title" className="text-2xl font-black leading-tight tracking-tight text-white">
              Import an HTML5 game
            </h2>
            <p className="mt-1.5 text-sm leading-6 text-[#b9c8e8]">
              Choose a ZIP or the game files. Any{' '}
              <code className="rounded-md border border-[#ff7a1a]/40 bg-[#ff7a1a]/15 px-1.5 py-0.5 font-bold text-[#ffc795]">
                .html
              </code>{' '}
              page works — we make it{' '}
              <code className="rounded-md border border-[#ff7a1a]/40 bg-[#ff7a1a]/15 px-1.5 py-0.5 font-bold text-[#ffc795]">
                index.html
              </code>{' '}
              for the Game iframe.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={importing}
            aria-label="Close upload dialog"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-white/15 bg-white/5 text-[#b9c8e8] transition hover:border-white/30 hover:bg-white/10 hover:text-white disabled:opacity-40"
          >
            <span className="i-ph:x-bold text-lg" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-5 sm:px-7">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => zipInput.current?.click()}
              disabled={validating || importing}
              className={pickCard}
            >
              <span className="grid h-20 w-20 place-items-center rounded-2xl bg-[linear-gradient(150deg,#ff9d45,#ee550f)] text-white shadow-[0_12px_26px_rgba(238,85,15,.35)] transition group-hover:scale-105">
                <span className="i-ph:file-zip-bold text-[2.4rem]" />
              </span>
              <span>Choose a ZIP</span>
              <span className="text-center text-xs font-semibold text-[#93a7cc]">Finds the first HTML page inside</span>
            </button>
            <button
              type="button"
              onClick={() => filesInput.current?.click()}
              disabled={validating || importing}
              className={pickCard}
            >
              <span className="grid h-20 w-20 place-items-center rounded-2xl bg-[linear-gradient(150deg,#ffb15c,#f26214)] text-white shadow-[0_12px_26px_rgba(238,85,15,.35)] transition group-hover:scale-105">
                <span className="i-ph:folder-open-bold text-[2.4rem]" />
              </span>
              <span>Choose game files</span>
              <span className="text-center text-xs font-semibold text-[#93a7cc]">Select any .html page and its assets</span>
            </button>
          </div>

          <input
            ref={zipInput}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(event) => void handleSelection(Array.from(event.target.files || []))}
          />
          <input
            ref={filesInput}
            type="file"
            multiple
            className="hidden"
            onChange={(event) => void handleSelection(Array.from(event.target.files || []))}
          />

          {validating && (
            <div
              className="flex items-center gap-3 rounded-xl border border-white/12 bg-white/5 px-4 py-3 text-sm font-bold text-[#dbe6ff]"
              role="status"
            >
              <span className="i-svg-spinners:90-ring-with-bg text-xl text-[#ffb37a]" />
              Checking browser compatibility and entry files…
            </div>
          )}

          {selection && !validating && (
            <div className="flex items-start gap-3 rounded-xl border border-[#4ade80]/40 bg-[#4ade80]/10 px-4 py-4">
              <span className="i-ph:check-circle-fill mt-0.5 text-2xl text-[#6ee7a0]" />
              <div className="min-w-0 text-sm">
                <div className="text-base font-black text-white">HTML5 game accepted</div>
                <div className="mt-1 text-xs font-semibold text-[#b9c8e8]">
                  {selection.entryPoint} · {selection.files.length} files · {sizeLabel}
                </div>
                <div className="mt-1 text-xs font-semibold text-[#b9c8e8]">This replaces the current workspace files.</div>
              </div>
            </div>
          )}

          {validationError && (
            <div
              className="rounded-xl border border-[#f87171]/45 bg-[#ef4444]/12 px-4 py-3 text-sm font-semibold leading-6 text-[#fecaca]"
              role="alert"
            >
              <span className="i-ph:warning-circle mr-2 align-[-2px] text-lg" />
              {validationError}
            </div>
          )}

          {buildBusy && (
            <div className="rounded-xl border border-[#ff7a1a]/40 bg-[#ff7a1a]/10 px-4 py-3 text-xs font-semibold leading-5 text-[#ffd0a8]">
              Stop the active build before replacing its workspace.
            </div>
          )}

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-white/10 pt-3 text-[11px] font-semibold text-[#8ea2c8]">
            <span className="flex items-center gap-1.5">
              <span className="i-ph:check-bold text-[#4ade80]" aria-hidden="true" /> ZIP or loose files
            </span>
            <span className="flex items-center gap-1.5">
              <span className="i-ph:check-bold text-[#4ade80]" aria-hidden="true" /> At least one .html file
            </span>
            <span className="flex items-center gap-1.5">
              <span className="i-ph:check-bold text-[#4ade80]" aria-hidden="true" /> Assets stay next to the page
            </span>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-white/10 bg-[#0a1329] px-5 py-4 sm:px-7">
          <button
            type="button"
            onClick={onClose}
            disabled={importing}
            className="rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:border-white/30 hover:bg-white/10 disabled:opacity-50"
            style={{ color: '#ffffff' }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleContinue()}
            disabled={!selection || validating || importing || buildBusy}
            className="flex items-center gap-2 rounded-xl border border-blue-200/70 bg-[linear-gradient(135deg,#2563eb,#1d4ed8)] px-6 py-2.5 text-sm font-black text-white shadow-[0_10px_24px_rgba(37,99,235,.4)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
            style={{ background: 'linear-gradient(135deg, #2563eb, #1d4ed8)', color: '#ffffff' }}
          >
            {importing ? <span className="i-svg-spinners:90-ring-with-bg" /> : <span className="i-ph:arrow-right-bold" />}
            {importing ? 'Opening Game…' : 'Import & run game'}
          </button>
        </div>
      </section>
    </div>
  );
}
