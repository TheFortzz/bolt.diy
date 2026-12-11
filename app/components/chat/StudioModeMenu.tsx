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
  border: 1.5px solid rgba(255, 255, 255, 0.7);
  border-radius: 0;
  /* Exactly the Games-tab backdrop: #1730b8 + 31% magenta. */
  background-color: #1730b8;
  background-image: linear-gradient(rgb(255 0 182 / 31%), rgb(255 0 182 / 31%));
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.75);
  transition: transform 160ms ease, filter 160ms ease;
}
.studio-mode-menu__trigger:hover {
  transform: translateY(-1px);
  filter: brightness(1.12);
}
.studio-mode-menu__caret { transition: transform 160ms ease; opacity: 0.85; }
.studio-mode-menu__caret.is-open { transform: rotate(180deg); }
/* No box: the panel is just readable text over the page. */
.studio-mode-menu__panel {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  width: 300px;
  padding: 4px 0;
  border: 0;
  background: transparent;
  box-shadow: none;
  backdrop-filter: none;
  animation: studioModeMenuIn 140ms ease;
}
.studio-mode-menu__item {
  display: block;
  width: 100%;
  padding: 8px 2px;
  text-align: left;
  cursor: pointer;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: #ffffff;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.85);
}
.studio-mode-menu__item:hover .studio-mode-menu__title {
  color: #ffd6f6;
  text-decoration: underline;
  text-underline-offset: 3px;
}
/* Text only — the icon chips are gone. */
.studio-mode-menu__icon { display: none; }
.studio-mode-menu__title { display: block; font-size: 0.86rem; font-weight: 800; letter-spacing: 0.02em; }
.studio-mode-menu__hint {
  display: block;
  margin-top: 2px;
  font-size: 0.7rem;
  line-height: 1.4;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.82);
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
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
