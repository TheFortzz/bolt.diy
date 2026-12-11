import { useEffect, useRef, useState } from 'react';
import type { StudioStartMode } from './StudioStartHub';

/**
 * "Build here" dropdown that sits at the top-right corner of the sidebar,
 * outside it. It is the persistent way back to the three start paths after
 * the start cards have scrolled away or a panel was closed.
 */

type Props = {
  mode: StudioStartMode;
  sidebarOpen: boolean;
  onSelect: (mode: Exclude<StudioStartMode, 'hub'>) => void;
  onUpload: () => void;
};

export function StudioModeMenu({ mode, sidebarOpen, onSelect, onUpload }: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div
      ref={wrapRef}
      className="studio-mode-menu"
      style={{ left: sidebarOpen ? 258 : 64 }}
      data-mode={mode}
    >
      <button
        type="button"
        className="studio-mode-menu__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        title="Change how you ship a game"
      >
        <span className="i-ph:hammer text-base" aria-hidden="true" />
        <span className="studio-mode-menu__label">Build here</span>
        <span
          className={`i-ph:caret-down text-sm studio-mode-menu__caret${open ? ' is-open' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open ? (
        <div className="studio-mode-menu__panel" role="menu">
          <button
            type="button"
            role="menuitem"
            className="studio-mode-menu__item"
            onClick={() => {
              setOpen(false);
              onSelect('cli');
            }}
          >
            <span className="studio-mode-menu__icon studio-mode-menu__icon--cli">
              <span className="i-ph:terminal-window text-base" aria-hidden="true" />
            </span>
            <span>
              <span className="studio-mode-menu__title">Build with CLI</span>
              <span className="studio-mode-menu__hint">Install thefortz and publish from your terminal</span>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="studio-mode-menu__item"
            onClick={() => {
              setOpen(false);
              onUpload();
            }}
          >
            <span className="studio-mode-menu__icon studio-mode-menu__icon--upload">
              <span className="i-ph:cloud-arrow-up text-base" aria-hidden="true" />
            </span>
            <span>
              <span className="studio-mode-menu__title">Upload game</span>
              <span className="studio-mode-menu__hint">Drop a finished HTML5 build and publish it</span>
            </span>
          </button>
        </div>
      ) : null}

      <style>{`
.studio-mode-menu {
  position: fixed;
  top: 8px;
  z-index: 40;
  font-family: inherit;
  transition: left 200ms ease;
}
.studio-mode-menu__trigger {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  cursor: pointer;
  color: #ffffff;
  font-size: 0.78rem;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  border: 1px solid rgba(255, 255, 255, 0.4);
  border-radius: 12px;
  background: #5f21b7;
  box-shadow: 0 6px 18px rgba(15, 5, 40, 0.35);
  transition: transform 160ms ease, background 160ms ease, box-shadow 160ms ease;
}
.studio-mode-menu__trigger:hover {
  transform: translateY(-1px);
  background: #6f2bd2;
  box-shadow: 0 10px 24px rgba(15, 5, 40, 0.45);
}
.studio-mode-menu__caret { transition: transform 160ms ease; opacity: 0.85; }
.studio-mode-menu__caret.is-open { transform: rotate(180deg); }
.studio-mode-menu__panel {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  width: 274px;
  padding: 6px;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(24, 10, 44, 0.97);
  box-shadow: 0 18px 44px rgba(6, 2, 18, 0.6);
  backdrop-filter: blur(10px);
  animation: studioModeMenuIn 140ms ease;
}
.studio-mode-menu__item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  padding: 9px 10px;
  text-align: left;
  cursor: pointer;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: #f5f3ff;
  transition: background 140ms ease;
}
.studio-mode-menu__item:hover { background: rgba(168, 85, 247, 0.24); }
.studio-mode-menu__icon {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  color: #ffffff;
}
.studio-mode-menu__icon--cli { background: linear-gradient(145deg, #22d3ee, #6366f1); }
.studio-mode-menu__icon--upload { background: linear-gradient(145deg, #34d399, #059669); }
.studio-mode-menu__title { display: block; font-size: 0.8rem; font-weight: 700; }
.studio-mode-menu__hint {
  display: block;
  margin-top: 2px;
  font-size: 0.68rem;
  line-height: 1.35;
  color: rgba(233, 213, 255, 0.66);
}
@keyframes studioModeMenuIn {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: none; }
}
@media (max-width: 640px) {
  .studio-mode-menu__label { display: none; }
}
      `}</style>
    </div>
  );
}
