import React, { useEffect, useState } from 'react';
import Cookies from 'js-cookie';
import { toast } from 'react-toastify';
import { authStore, isAuthModalOpen } from '~/lib/auth/appwrite';
import type { ProviderInfo } from '~/types/model';

export type StudioStartMode = 'hub' | 'build' | 'cli';

type Props = {
  mode: StudioStartMode;
  onModeChange: (mode: StudioStartMode) => void;
  onUpload: () => void;
  provider?: ProviderInfo;
  apiKeys: Record<string, string>;
  onApiKeyChange: (providerName: string, key: string) => void;
  onOpenSettings: () => void;
  /** Rendered under Build here once keys are ready / while building. */
  buildComposer?: React.ReactNode;
};

function requireAuth(): boolean {
  const current = authStore.get();
  if (current.user) return true;
  toast.info('Sign in on thefortz.me to continue.');
  if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'thefortz-open-login' }, '*');
  } else {
    isAuthModalOpen.set(true);
  }
  return false;
}

/** Base URL the user saved for this provider, used to verify custom endpoints. */
function readProviderBaseUrl(providerName: string): string {
  try {
    const raw = Cookies.get('providers');
    const parsed = raw ? JSON.parse(raw) : null;
    const baseUrl = parsed?.[providerName]?.baseUrl;
    return typeof baseUrl === 'string' ? baseUrl : '';
  } catch {
    return '';
  }
}

function TerminalLine({ children, delay = 0 }: { children: React.ReactNode; delay?: number }) {
  return (
    <div
      className="studio-cli-line"
      style={{ animationDelay: `${delay}ms` }}
    >
      {children}
    </div>
  );
}

export function StudioStartHub({
  mode,
  onModeChange,
  onUpload,
  provider,
  apiKeys,
  onApiKeyChange,
  onOpenSettings,
  buildComposer,
}: Props) {
  const [cliError, setCliError] = useState('');
  const [copied, setCopied] = useState<'login' | 'push' | ''>('');
  const [showHelp, setShowHelp] = useState(false);
  const [draftKey, setDraftKey] = useState('');
  const [revealKey, setRevealKey] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [keyError, setKeyError] = useState('');

  const providerName = provider?.name || '';
  const needsOwnKey = Boolean(provider && !['Ollama', 'LMStudio'].includes(provider.name));
  const hasKey = !needsOwnKey || Boolean(apiKeys[providerName]);

  useEffect(() => {
    setDraftKey(providerName ? apiKeys[providerName] || '' : '');
    setKeyError('');
  }, [providerName, apiKeys]);

  const flash = (which: typeof copied) => {
    setCopied(which);
    window.setTimeout(() => setCopied(''), 1400);
  };

  const copyText = async (text: string, which: typeof copied) => {
    try {
      await navigator.clipboard.writeText(text);
      flash(which);
    } catch {
      setCliError('Clipboard blocked — select and copy manually.');
    }
  };

  const pasteKey = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) {
        setDraftKey(text.trim());
        setKeyError('');
      }
    } catch {
      toast.info('Clipboard blocked — paste with Ctrl/Cmd + V.');
    }
  };

  const saveApiKey = async () => {
    if (!providerName) {
      toast.info('Pick a provider in Settings first.');
      onOpenSettings();
      return;
    }

    const cleaned = draftKey.trim();

    if (!cleaned) {
      toast.error('Paste your API key first.');
      return;
    }

    setVerifying(true);
    setKeyError('');

    try {
      const response = await fetch('/api/verify-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: providerName,
          key: cleaned,
          baseUrl: readProviderBaseUrl(providerName),
        }),
      });

      const result = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };

      if (!response.ok || !result.ok) {
        const message = result.error || `${providerName} could not confirm this key.`;
        setKeyError(message);
        toast.error(message);
        return;
      }

      onApiKeyChange(providerName, cleaned);
      setRevealKey(false);
      toast.success(`${providerName} key verified — the prompt is unlocked.`);
    } catch {
      const message = 'Could not reach the key check. Check your connection and try again.';
      setKeyError(message);
      toast.error(message);
    } finally {
      setVerifying(false);
    }
  };

  if (mode === 'build') {
    /* Key verified: the card is gone and only the prompt stays, centred. */
    if (hasKey) {
      return (
        <div className="studio-build-ready">
          <div className="studio-build-ready__row">
            <span className="studio-build-ready__dot" aria-hidden="true" />
            <span className="studio-build-ready__name">{providerName || 'Your AI'} connected</span>
            <button
              type="button"
              className="studio-build-ready__swap"
              onClick={() => onApiKeyChange(providerName, '')}
            >
              Use a different key
            </button>
          </div>
          {buildComposer}
        </div>
      );
    }

    return (
      <div className="studio-build-wrap">
        <div className="studio-key-card">
          <div className="studio-key-card__glow" aria-hidden="true" />

          <div className="studio-key-card__head">
            <div className="studio-key-card__badge" aria-hidden="true">
              <span className="i-ph:key-bold text-xl" />
            </div>
            <div className="studio-key-card__copy">
              <div className="studio-key-card__title">Connect your AI</div>
              <div className="studio-key-card__sub">
                {providerName
                  ? `Paste your ${providerName} key. The Studio checks it with ${providerName} before the prompt unlocks.`
                  : 'Choose a provider, then paste its key to unlock the build prompt.'}
              </div>
            </div>
            {provider?.getApiKeyLink ? (
              <a
                className="studio-key-card__link"
                href={provider.getApiKeyLink}
                target="_blank"
                rel="noreferrer"
              >
                Get key
                <span className="i-ph:arrow-up-right" aria-hidden="true" />
              </a>
            ) : null}
          </div>

          {!providerName ? (
            <button type="button" className="studio-key-card__submit" onClick={onOpenSettings}>
              Choose provider in Settings
            </button>
          ) : (
            <>
              <div className={`studio-key-field${keyError ? ' is-error' : ''}`}>
                <span className="i-ph:lock-key text-lg studio-key-field__lead" aria-hidden="true" />
                <input
                  type={revealKey ? 'text' : 'password'}
                  value={draftKey}
                  onChange={(event) => {
                    setDraftKey(event.target.value);
                    if (keyError) setKeyError('');
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !verifying) void saveApiKey();
                  }}
                  placeholder={`sk-…  ${providerName} API key`}
                  className="studio-key-field__input"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={`${providerName} API key`}
                  disabled={verifying}
                />
                <button
                  type="button"
                  className="studio-key-field__action"
                  onClick={() => setRevealKey((value) => !value)}
                  title={revealKey ? 'Hide key' : 'Show key'}
                >
                  <span className={revealKey ? 'i-ph:eye-slash' : 'i-ph:eye'} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="studio-key-field__action studio-key-field__action--text"
                  onClick={() => void pasteKey()}
                  title="Paste from clipboard"
                >
                  paste
                </button>
              </div>

              {keyError ? (
                <div className="studio-key-card__error" role="alert">
                  <span className="i-ph:warning-circle text-base" aria-hidden="true" />
                  <span>{keyError}</span>
                </div>
              ) : null}

              <div className="studio-key-card__actions">
                <button
                  type="button"
                  className="studio-key-card__submit"
                  onClick={() => void saveApiKey()}
                  disabled={verifying || !draftKey.trim()}
                >
                  {verifying ? (
                    <>
                      <span className="i-svg-spinners:90-ring-with-bg animate-spin" aria-hidden="true" />
                      Checking key…
                    </>
                  ) : (
                    <>
                      Save &amp; verify
                      <span className="i-ph:arrow-right" aria-hidden="true" />
                    </>
                  )}
                </button>
                <button type="button" className="studio-key-card__ghost" onClick={onOpenSettings}>
                  Providers
                </button>
              </div>
            </>
          )}

          <div className="studio-key-card__foot">
            <span className="i-ph:shield-check" aria-hidden="true" />
            Verified once, then stored only in this browser.
          </div>
        </div>

        <button type="button" className="studio-build-wrap__back" onClick={() => onModeChange('hub')}>
          ← All options
        </button>
      </div>
    );
  }

  if (mode === 'cli') {
    return (
      <div className="studio-cli-shell">
        <div className="studio-cli-glow" aria-hidden="true" />
        <div className="studio-cli-chrome">
          <div className="studio-cli-dots">
            <span /><span /><span />
          </div>
          <div className="studio-cli-title">thefortz — terminal deploy</div>
          <button type="button" className="studio-start-back studio-cli-back" onClick={() => onModeChange('hub')}>
            ← Back
          </button>
        </div>

        <div className="studio-cli-body">
          <TerminalLine delay={40}>
            <span className="studio-cli-prompt">fortz@studio</span>
            <span className="studio-cli-dim">:~$</span> deploy --from-terminal
          </TerminalLine>
          <TerminalLine delay={180}>
            <span className="studio-cli-ok">✔</span> One browser sign-in — no tokens to copy. Keys stay on thefortz.me.
          </TerminalLine>

          <TerminalLine delay={300}>
            <span className="studio-cli-dim"># 1) install the TheFortz CLI (one command)</span>
          </TerminalLine>
          <div className="studio-cli-commands">
            {(
              [
                {
                  key: 'push' as const,
                  label: 'install',
                  cmd: 'npm i -g thefortz && echo "Installed — run: thefortz"',
                },
              ]
            ).map((row, index) => (
              <TerminalLine key={row.key} delay={360 + index * 120}>
                <div className="studio-cli-cmd">
                  <div>
                    <span className="studio-cli-prompt">$</span> <code>{row.cmd}</code>
                  </div>
                  <button type="button" onClick={() => void copyText(row.cmd, row.key)}>
                    {copied === row.key ? '✓' : 'copy'}
                  </button>
                </div>
              </TerminalLine>
            ))}
          </div>

          {cliError ? <div className="studio-cli-error">{cliError}</div> : null}

          <TerminalLine delay={640}>
            <button
              type="button"
              className="studio-cli-generate"
              onClick={() => setShowHelp((value) => !value)}
            >
              {showHelp ? 'Hide instructions' : 'How to use the CLI'}
            </button>
          </TerminalLine>

          {showHelp ? (
            <div className="studio-cli-help">
              <ol className="studio-cli-help__list">
                <li>Run the install command above once — it installs the <code>thefortz</code> CLI globally (the forked TheFortz build of opencode).</li>
                <li><code>thefortz login</code> — opens thefortz.me in your browser to sign in (first time only). No token to copy.</li>
                <li><code>thefortz publish</code> — zips this folder (root <code>index.html</code>) and publishes it, with a name/genre wizard. Or <code>thefortz publish path/to/game.html</code>.</li>
                <li>Optionally set <code>--title "My Game"</code> / <code>--slug "my-game"</code>, or add a <code>thefortz.json</code>.</li>
                <li>New games go to review; publishing the same slug again updates the live build. Limit 25 MB.</li>
              </ol>
            </div>
          ) : null}

          <TerminalLine delay={820}>
            <span className="studio-cli-dim">
              Root <code>index.html</code> required · 25 MB zip · preview @username/slug
            </span>
          </TerminalLine>
          <span className="studio-cli-cursor" aria-hidden="true" />
        </div>
      </div>
    );
  }

  return (
    <div className="studio-start-hub">
      <div className="studio-start-grid">
        <button
          type="button"
          className="studio-start-card studio-start-card--upload"
          aria-label="Upload game"
          title="Upload game"
          onClick={() => {
            if (!requireAuth()) return;
            onUpload();
          }}
        >
          <img
            src="/studio-cards/upload-game.webp"
            alt="Upload game"
            width={512}
            height={512}
            draggable={false}
            loading="eager"
            decoding="async"
          />
        </button>

        <button
          type="button"
          className="studio-start-card studio-start-card--build"
          aria-label="Build here"
          title="Build here"
          onClick={() => {
            if (!requireAuth()) return;
            onModeChange('build');
          }}
        >
          <img
            src="/studio-cards/build-here.webp"
            alt="Build here"
            width={512}
            height={512}
            draggable={false}
            loading="eager"
            decoding="async"
          />
        </button>

        <button
          type="button"
          className="studio-start-card studio-start-card--cli"
          aria-label="Build with CLI"
          title="Build with CLI"
          onClick={() => onModeChange('cli')}
        >
          <img
            src="/studio-cards/cli.webp"
            alt="Build with the CLI"
            width={512}
            height={512}
            draggable={false}
            loading="eager"
            decoding="async"
          />
        </button>
      </div>
    </div>
  );
}

export function persistApiKeys(next: Record<string, string>) {
  try {
    Cookies.set('apiKeys', JSON.stringify(next), { expires: 365 });
  } catch {
    /* ignore quota / privacy mode */
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('thefortz-api-keys-updated', { detail: next }));
  }
}

export function StudioStartHubStyles() {
  return (
    <style>{`
.studio-start-hub { width: 100%; }
/* 40% wider than before (744 → 1041) and styled like the Games-tab cards. */
.studio-start-grid {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px;
  width: 100%; max-width: 1041px; margin: 0 auto;
}
@media (max-width: 820px) {
  .studio-start-grid { grid-template-columns: 1fr; max-width: 360px; }
}
.studio-start-card {
  position: relative; overflow: hidden; cursor: pointer; padding: 0; line-height: 0;
  aspect-ratio: 1 / 1; border-radius: 0;
  border: 2px solid rgba(255, 255, 255, 0.8);
  border-top: 2.5px solid #ffffff;
  border-bottom: 2px solid rgba(0, 0, 0, 0.45);
  background: #0a1230;
  box-shadow: 0 3px 0 rgba(0, 0, 0, 0.35), 0 6px 14px rgba(0, 0, 0, 0.35);
  transition: transform 200ms ease, box-shadow 200ms ease, border-color 200ms ease;
}
.studio-start-card img {
  display: block; width: 100%; height: 100%; object-fit: cover;
  transition: transform 320ms ease, filter 180ms ease;
}
.studio-start-card:hover {
  transform: translateY(-3px) scale(1.02);
  border-color: #ffffff;
  box-shadow: 0 3px 0 rgba(0, 0, 0, 0.35), 0 8px 18px rgba(0, 0, 0, 0.35),
    0 0 22px rgba(168, 85, 247, 0.55), 0 0 34px rgba(89, 169, 255, 0.35);
}
.studio-start-card:hover img { transform: scale(1.05); filter: brightness(1.08); }
.studio-start-card:active { transform: translateY(1px) scale(0.99); }
.studio-start-card:focus-visible { outline: 3px solid #ffffff; outline-offset: 3px; }

.studio-build-wrap { width: 100%; display: flex; flex-direction: column; align-items: center; gap: 12px; }
.studio-build-wrap__back {
  border: 0; background: transparent; color: rgba(255, 255, 255, 0.82);
  font-size: 0.76rem; font-weight: 700; cursor: pointer; padding: 4px 8px;
}
.studio-build-wrap__back:hover { color: #ffffff; text-decoration: underline; }

.studio-key-card {
  position: relative; overflow: hidden; width: 100%; padding: 20px;
  border-radius: 20px; border: 1px solid rgba(255, 255, 255, 0.28);
  background:
    radial-gradient(ellipse at 8% -10%, rgba(216, 180, 254, 0.32), transparent 55%),
    linear-gradient(160deg, rgba(47, 20, 82, 0.96) 0%, rgba(24, 10, 46, 0.98) 100%);
  box-shadow: 0 18px 46px rgba(8, 4, 20, 0.5);
}
.studio-key-card__glow {
  pointer-events: none; position: absolute; inset: -60% 40% auto -10%; height: 130%;
  background: radial-gradient(circle at 30% 40%, rgba(192, 132, 252, 0.4), transparent 62%);
  filter: blur(6px);
}
.studio-key-card__head {
  position: relative; z-index: 1; display: flex; align-items: flex-start; gap: 12px; margin-bottom: 16px;
}
.studio-key-card__badge {
  display: grid; place-items: center; width: 44px; height: 44px; flex: 0 0 44px;
  border-radius: 13px; color: #ffffff;
  background: linear-gradient(145deg, #c084fc, #7c3aed);
  box-shadow: 0 10px 24px rgba(124, 58, 237, 0.45);
}
.studio-key-card__copy { flex: 1; min-width: 0; }
.studio-key-card__title { font-size: 1rem; font-weight: 800; color: #ffffff; letter-spacing: 0.01em; }
.studio-key-card__sub {
  margin-top: 4px; font-size: 0.76rem; line-height: 1.45; color: rgba(233, 213, 255, 0.78);
}
.studio-key-card__link {
  display: inline-flex; align-items: center; gap: 4px; flex: 0 0 auto;
  font-size: 0.72rem; font-weight: 700; color: #d8b4fe; text-decoration: none;
  border: 1px solid rgba(216, 180, 254, 0.4); border-radius: 9px; padding: 5px 9px;
  background: rgba(255, 255, 255, 0.04);
}
.studio-key-card__link:hover { color: #ffffff; border-color: rgba(255, 255, 255, 0.7); }

.studio-key-field {
  position: relative; z-index: 1;
  display: flex; align-items: center; gap: 8px;
  padding: 0 8px 0 12px; min-height: 52px;
  border-radius: 14px; border: 1.5px solid rgba(192, 132, 252, 0.42);
  background: rgba(8, 4, 20, 0.62);
  transition: border-color 160ms ease, box-shadow 160ms ease, background 160ms ease;
}
.studio-key-field:focus-within {
  border-color: rgba(233, 213, 255, 0.85);
  box-shadow: 0 0 0 3px rgba(168, 85, 247, 0.25);
  background: rgba(10, 5, 24, 0.75);
}
.studio-key-field.is-error {
  border-color: rgba(248, 113, 113, 0.8);
  box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.18);
}
.studio-key-field__lead { color: rgba(216, 180, 254, 0.7); flex: 0 0 auto; }
.studio-key-field__input {
  flex: 1; min-width: 0; height: 44px; border: 0; outline: 0; background: transparent;
  color: #f5f3ff; font-size: 0.85rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.02em;
}
.studio-key-field__input::placeholder { color: rgba(216, 196, 255, 0.42); }
.studio-key-field__input:disabled { opacity: 0.6; }
.studio-key-field__action {
  flex: 0 0 auto; display: grid; place-items: center;
  width: 32px; height: 32px; border-radius: 9px; cursor: pointer;
  border: 1px solid rgba(192, 132, 252, 0.3);
  background: rgba(255, 255, 255, 0.05); color: #e9d5ff; font-size: 0.95rem;
  transition: background 140ms ease, color 140ms ease;
}
.studio-key-field__action:hover { background: rgba(168, 85, 247, 0.3); color: #ffffff; }
.studio-key-field__action--text {
  width: auto; padding: 0 10px; font-size: 0.68rem; font-weight: 800;
  text-transform: uppercase; letter-spacing: 0.08em;
}

.studio-key-card__error {
  position: relative; z-index: 1;
  display: flex; align-items: flex-start; gap: 8px; margin-top: 10px; padding: 9px 11px;
  border-radius: 11px; font-size: 0.75rem; line-height: 1.4;
  color: #fecaca; background: rgba(239, 68, 68, 0.16); border: 1px solid rgba(248, 113, 113, 0.45);
}
.studio-key-card__actions {
  position: relative; z-index: 1; display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px;
}
.studio-key-card__submit {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  flex: 1 1 190px; min-height: 44px; padding: 0 18px; cursor: pointer;
  border-radius: 12px; border: 1px solid rgba(233, 213, 255, 0.6);
  background: linear-gradient(135deg, #a855f7, #6366f1); color: #ffffff;
  font-size: 0.82rem; font-weight: 800; letter-spacing: 0.02em;
  box-shadow: 0 10px 24px rgba(99, 102, 241, 0.38);
  transition: filter 140ms ease, transform 140ms ease;
}
.studio-key-card__submit:hover:not(:disabled) { filter: brightness(1.08); transform: translateY(-1px); }
.studio-key-card__submit:disabled { opacity: 0.55; cursor: not-allowed; box-shadow: none; }
.studio-key-card__ghost {
  min-height: 44px; padding: 0 16px; cursor: pointer; border-radius: 12px;
  border: 1px solid rgba(192, 132, 252, 0.45); background: transparent;
  color: #e9d5ff; font-size: 0.78rem; font-weight: 700;
}
.studio-key-card__ghost:hover { background: rgba(168, 85, 247, 0.2); color: #ffffff; }
.studio-key-card__foot {
  position: relative; z-index: 1;
  display: flex; align-items: center; gap: 6px; margin-top: 12px;
  font-size: 0.7rem; color: rgba(233, 213, 255, 0.58);
}

.studio-build-ready { width: 100%; }
.studio-build-ready__row {
  display: flex; align-items: center; justify-content: center; gap: 8px;
  margin-bottom: 12px; font-size: 0.74rem; color: rgba(255, 255, 255, 0.9);
}
.studio-build-ready__dot {
  width: 8px; height: 8px; border-radius: 999px; background: #4ade80;
  box-shadow: 0 0 10px rgba(74, 222, 128, 0.9);
}
.studio-build-ready__name { font-weight: 700; }
.studio-build-ready__swap {
  border: 0; background: transparent; cursor: pointer; padding: 0 2px;
  color: #e9d5ff; font-size: 0.72rem; text-decoration: underline; text-underline-offset: 2px;
}
.studio-build-ready__swap:hover { color: #ffffff; }

.studio-start-panel, .studio-cli-shell {
  width: 100%; border-radius: 18px; overflow: hidden;
  border: 1px solid rgba(192, 132, 252, 0.4);
  background: linear-gradient(165deg, rgba(42,18,78,0.96), rgba(18,8,40,0.98));
  box-shadow: 0 16px 40px rgba(8,4,20,0.5);
}
.studio-start-back {
  border: 1px solid rgba(192,132,252,0.35); background: rgba(255,255,255,0.04);
  color: #e9d5ff; border-radius: 10px; padding: 6px 10px; font-size: 0.75rem; cursor: pointer;
}
.studio-primary-btn, .studio-ghost-btn, .studio-cli-generate {
  border-radius: 10px; padding: 0 14px; min-height: 40px; font-size: 0.78rem; font-weight: 700; cursor: pointer;
}
.studio-primary-btn, .studio-cli-generate {
  border: 1px solid rgba(216,180,254,0.55);
  background: linear-gradient(135deg, #a855f7, #6366f1); color: #fff;
  box-shadow: 0 8px 20px rgba(99,102,241,0.35);
}
.studio-ghost-btn {
  border: 1px solid rgba(192,132,252,0.35); background: transparent; color: #e9d5ff;
}

.studio-cli-shell {
  position: relative; min-height: 340px;
  background:
    radial-gradient(ellipse at 20% 0%, rgba(168,85,247,0.45), transparent 55%),
    radial-gradient(ellipse at 90% 100%, rgba(99,102,241,0.35), transparent 50%),
    linear-gradient(165deg, #3b1769 0%, #1a0a36 45%, #120624 100%) !important;
  box-shadow: 0 0 0 1px rgba(216,180,254,0.25), 0 22px 50px rgba(76,29,149,0.55), inset 0 0 60px rgba(124,58,237,0.18);
  animation: studioCliBorder 4.5s ease-in-out infinite;
}
.studio-cli-glow {
  pointer-events: none; position: absolute; inset: -30% -15% auto; height: 70%;
  background:
    radial-gradient(ellipse at 50% 0%, rgba(192,132,252,0.7), transparent 65%),
    radial-gradient(circle at 30% 40%, rgba(139,92,246,0.35), transparent 45%);
  animation: studioCliPulse 3.2s ease-in-out infinite;
}
.studio-cli-chrome {
  position: relative; z-index: 1; display: flex; align-items: center; gap: 10px;
  padding: 10px 12px; border-bottom: 1px solid rgba(192,132,252,0.25);
  background: linear-gradient(180deg, rgba(76,29,149,0.55), rgba(46,16,101,0.35));
}
.studio-cli-dots { display: flex; gap: 6px; }
.studio-cli-dots span {
  width: 10px; height: 10px; border-radius: 50%;
  background: #f87171; box-shadow: 14px 0 0 #fbbf24, 28px 0 0 #34d399;
  margin-right: 28px;
}
.studio-cli-title {
  flex: 1; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.72rem; color: rgba(233,213,255,0.85); letter-spacing: 0.04em;
}
.studio-cli-back { margin-left: auto; }
.studio-cli-body {
  position: relative; z-index: 1; padding: 14px 16px 18px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.78rem; color: #e9d5ff;
  background:
    linear-gradient(180deg, rgba(49,10,92,0.55), rgba(24,6,48,0.92)),
    repeating-linear-gradient(0deg, transparent, transparent 2px, rgba(255,255,255,0.015) 3px);
}
.studio-cli-line {
  opacity: 0; transform: translateY(6px);
  animation: studioCliIn 420ms ease forwards;
  margin-bottom: 8px;
}
.studio-cli-prompt { color: #c4b5fd; font-weight: 700; }
.studio-cli-dim { color: rgba(196,181,253,0.55); }
.studio-cli-ok { color: #6ee7b7; margin-right: 6px; }
.studio-cli-error {
  margin-bottom: 10px; padding: 8px 10px; border-radius: 10px;
  background: rgba(239,68,68,0.15); border: 1px solid rgba(248,113,113,0.4); color: #fecaca;
}
.studio-cli-token {
  display: flex; gap: 8px; align-items: stretch; margin-bottom: 12px; flex-wrap: wrap;
}
.studio-cli-token code {
  flex: 1 1 240px; padding: 10px 12px; border-radius: 10px; word-break: break-all;
  background: rgba(0,0,0,0.45); border: 1px solid rgba(167,139,250,0.45); color: #ddd6fe;
}
.studio-cli-token button, .studio-cli-cmd button {
  border-radius: 10px; border: 1px solid rgba(167,139,250,0.45);
  background: rgba(124,58,237,0.35); color: #f5f3ff; padding: 0 12px; cursor: pointer; font-size: 0.72rem;
}
.studio-cli-commands { display: flex; flex-direction: column; gap: 8px; margin: 8px 0 12px; }
.studio-cli-help {
  margin: 8px 0 12px; padding: 12px 14px; border-radius: 12px;
  background: rgba(0,0,0,0.4); border: 1px solid rgba(139,92,246,0.4);
}
.studio-cli-help__list {
  margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 8px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.72rem; line-height: 1.5; color: #ddd6fe;
}
.studio-cli-help__list code {
  color: #f5f3ff; background: rgba(124,58,237,0.3);
  border: 1px solid rgba(167,139,250,0.35); border-radius: 6px; padding: 0 5px;
}
.studio-cli-cmd {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 8px 10px; border-radius: 10px; background: rgba(0,0,0,0.35); border: 1px solid rgba(139,92,246,0.35);
}
.studio-cli-cmd code { color: #f5f3ff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; display: inline-block; }
.studio-cli-cursor {
  display: inline-block; width: 8px; height: 14px; margin-left: 2px; vertical-align: -2px;
  background: #c084fc; animation: studioCliBlink 1s steps(1) infinite;
  box-shadow: 0 0 12px rgba(192,132,252,0.8);
}
@keyframes studioCliIn { to { opacity: 1; transform: none; } }
@keyframes studioCliBlink { 50% { opacity: 0; } }
@keyframes studioCliPulse {
  0%, 100% { opacity: 0.5; transform: scale(1); }
  50% { opacity: 1; transform: scale(1.06); }
}
@keyframes studioCliBorder {
  0%, 100% { box-shadow: 0 0 0 1px rgba(216,180,254,0.25), 0 22px 50px rgba(76,29,149,0.55), inset 0 0 60px rgba(124,58,237,0.18); }
  50% { box-shadow: 0 0 0 1px rgba(233,213,255,0.55), 0 26px 60px rgba(124,58,237,0.7), inset 0 0 80px rgba(168,85,247,0.28); }
}
`}</style>
  );
}
