import React, { useEffect, useState } from 'react';
import Cookies from 'js-cookie';
import { toast } from 'react-toastify';
import { authStore, isAuthModalOpen } from '~/lib/auth/appwrite';
import type { ProviderInfo } from '~/types/model';

/** Groq wordmark (inline so it always paints, no extra request). */
function GroqMark() {
  return (
    <svg
      viewBox="0 0 1981.58 562.32"
      className="fkey__groq"
      fill="currentColor"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path d="M1378.01.31h-.04c-109.6 0-198.78 89.18-198.78 198.78s89.18 198.78 198.78 198.78 198.78-89.18 198.78-198.81C1576.56 89.66 1487.4.5 1378.01.31m93.33 198.78c0 51.49-41.88 93.36-93.36 93.36s-93.36-41.88-93.36-93.36 41.88-93.36 93.36-93.36 93.36 41.87 93.36 93.36M908.86 180.75c.43-11.74 1.43-23.13 3.67-34.68l.05-.23c2.83-13.62 7.15-26.73 12.81-38.99 11.8-25.1 29.21-47.21 50.41-64.03 20.78-16.39 45.11-28.6 70.38-35.33 12.4-3.45 25.23-5.67 38.18-6.6 28.63-2.05 56.94 1.15 83.9 11.24 9.98 3.74 19.95 8.47 29.26 13.87l15.78 9.17-50.61 88.04-15.8-8.8c-10.95-6.1-22.78-9.84-35.16-11.11-12.97-1.17-26.36 0-38.93 3.43-11.9 3.18-23.24 8.94-32.86 16.64-9 7.25-16.26 16.51-20.96 26.71-5.08 11.01-6.98 23.13-6.98 35.17v199.17H908.85V180.75ZM873.03 187.44c-1.25-50.37-21.77-97.51-57.79-132.72C779.25 19.54 731.74.1 681.47 0h-1.63C574.85 0 488.97 85.15 488.05 190.59c-.45 51.35 19.07 99.82 54.95 136.49 35.9 36.68 83.86 57.12 135.2 57.57h58.51V282.78h-55.55c-24.09.33-46.84-8.87-64.06-25.73-17.24-16.87-26.88-39.48-27.14-63.68-.55-49.87 39.38-90.9 89.04-91.5h2.39c49.58 0 90.14 40.58 90.42 90.37v177.83c0 49.22-40.06 89.74-89.31 90.37-23.59-.18-45.76-9.55-62.43-26.43l-12.93-13.07-.05.05-51.98 91.8c34.69 31.66 79.12 49.17 126.28 49.52h2.59c50.55-.72 97.97-20.94 133.54-56.97 35.54-36.02 55.27-83.78 55.53-134.6V187.46H873v-.02ZM1790.21.29c-51.34 0-99.58 20.01-135.85 56.38-36.21 36.3-56.11 84.53-56.01 135.76 0 105.86 86.07 191.97 191.87 191.97h54.41V282.67h-54.41c-49.74 0-90.19-40.48-90.19-90.24s40.45-90.24 90.19-90.24c22.6 0 44.23 8.44 60.92 23.76 16.11 14.8 28.77 34.62 28.77 56.46v367.66h101.67V192.43c0-105.94-85.85-192.14-191.37-192.14M165.98 342.21H0L272.4 1.5l-68.75 220.11H369.6L97.23 562.32z" />
    </svg>
  );
}

/** Where a creator gets each key. Every link opens in a new tab. */
const KEY_PROVIDERS = [
  {
    name: 'Gemini',
    hint: 'Google AI Studio',
    href: 'https://aistudio.google.com/app/apikey',
    image: 'https://img.icons8.com/emoji/96/gemini-ai.png',
  },
  {
    name: 'Claude',
    hint: 'Anthropic console',
    href: 'https://console.anthropic.com/settings/keys',
    image: 'https://img.icons8.com/fluency/96/claude-ai.png',
  },
  {
    name: 'OpenAI',
    hint: 'platform.openai.com',
    href: 'https://platform.openai.com/api-keys',
    image: 'https://img.icons8.com/ios/50/chatgpt.png',
  },
  {
    name: 'Groq',
    hint: 'console.groq.com',
    href: 'https://console.groq.com/keys',
    image: '',
  },
] as const;

export type StudioStartMode = 'hub' | 'build' | 'cli' | 'analytics';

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

function isEmbeddedInSite(): boolean {
  return typeof window !== 'undefined' && Boolean(window.parent) && window.parent !== window;
}

function hasAuthUser(): boolean {
  return Boolean(authStore.get().user);
}

async function requireAuth(): Promise<boolean> {
  if (hasAuthUser()) return true;

  /*
   * thefortz.me sends the signed-in user right after this iframe loads. Wait
   * for that first sync so the first click on Upload or Build here does not
   * fail while the auth message is still on its way.
   */
  if (isEmbeddedInSite()) {
    try {
      window.parent.postMessage({ type: 'thefortz-auth-request' }, '*');
    } catch {}

    const deadline = Date.now() + 2000;

    while (Date.now() < deadline && !hasAuthUser()) {
      await new Promise((resolve) => window.setTimeout(resolve, 100));
    }

    if (hasAuthUser()) return true;
  }

  toast.info('Sign in on thefortz.me to continue.');

  if (isEmbeddedInSite()) {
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
  const [copied, setCopied] = useState('');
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

  const flash = (which: string) => {
    setCopied(which);
    window.setTimeout(() => setCopied(''), 1400);
  };

  const copyText = async (text: string, which: string) => {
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

      const result = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null;

      // A real rejection from the provider: keep the key out and show why.
      if (result && result.ok === false && result.error) {
        setKeyError(result.error);
        toast.error(result.error);
        return;
      }

      onApiKeyChange(providerName, cleaned);
      setRevealKey(false);

      // The check endpoint is missing or offline (a static deploy, for example).
      // Save the key anyway — the first prompt then confirms it with the provider.
      if (!result || !response.ok) {
        toast.success(`${providerName} key saved. The online check is offline, so the first prompt will confirm it.`);
        return;
      }

      toast.success(`${providerName} key verified — the prompt is unlocked.`);
    } catch {
      // Network down: still store the key so the Studio stays usable.
      onApiKeyChange(providerName, cleaned);
      setRevealKey(false);
      toast.success(`${providerName} key saved. We could not run the online check now.`);
    } finally {
      setVerifying(false);
    }
  };

  // Analytics is drawn by its own workspace component.
  if (mode === 'analytics') return null;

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
        <div className="fkey">
          <div className="fkey__head">
            <div className="fkey__badge" aria-hidden="true">
              <span className="i-ph:key-bold text-2xl" />
            </div>
            <div className="fkey__copy">
              <div className="fkey__kicker">Step 1 · Connect your AI</div>
              <div className="fkey__title">Paste your API key</div>
              <div className="fkey__sub">
                {providerName
                  ? `The Studio checks this key with ${providerName} before the prompt unlocks. It stays in this browser.`
                  : 'Pick a provider below, get a key, then paste it here.'}
              </div>
            </div>
            {provider?.getApiKeyLink ? (
              <a className="fkey__get" href={provider.getApiKeyLink} target="_blank" rel="noreferrer noopener">
                Get {providerName || 'a'} key
                <span className="i-ph:arrow-up-right" aria-hidden="true" />
              </a>
            ) : null}
          </div>

          {!providerName ? (
            <button type="button" className="fkey__submit" onClick={onOpenSettings}>
              Choose provider in Settings
            </button>
          ) : (
            <>
              <label className="fkey__label" htmlFor="studio-api-key">
                {providerName} API key
              </label>
              <div className={`fkey__field${keyError ? ' is-error' : ''}`}>
                <span className="i-ph:lock-key text-xl fkey__lead" aria-hidden="true" />
                <input
                  id="studio-api-key"
                  type={revealKey ? 'text' : 'password'}
                  value={draftKey}
                  onChange={(event) => {
                    setDraftKey(event.target.value);
                    if (keyError) setKeyError('');
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !verifying) void saveApiKey();
                  }}
                  placeholder="Paste your key here"
                  className="fkey__input"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={`${providerName} API key`}
                  disabled={verifying}
                />
                <button
                  type="button"
                  className="fkey__icon"
                  onClick={() => setRevealKey((value) => !value)}
                  title={revealKey ? 'Hide key' : 'Show key'}
                >
                  <span className={revealKey ? 'i-ph:eye-slash' : 'i-ph:eye'} aria-hidden="true" />
                </button>
                <button type="button" className="fkey__paste" onClick={() => void pasteKey()} title="Paste from clipboard">
                  Paste
                </button>
              </div>

              {keyError ? (
                <div className="fkey__error" role="alert">
                  <span className="i-ph:warning-circle text-base" aria-hidden="true" />
                  <span>{keyError}</span>
                </div>
              ) : null}

              <div className="fkey__actions">
                <button
                  type="button"
                  className="fkey__submit"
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
                <button type="button" className="fkey__ghost" onClick={onOpenSettings}>
                  Settings
                </button>
              </div>
            </>
          )}

          <div className="fkey__providers">
            <div className="fkey__providers-head">
              <span className="i-ph:lightning-fill" aria-hidden="true" />
              No key yet? Get one — opens in a new tab
            </div>
            <div className="fkey__providers-grid">
              {KEY_PROVIDERS.map((item) => (
                <a
                  key={item.name}
                  className="fkey__provider"
                  href={item.href}
                  target="_blank"
                  rel="noreferrer noopener"
                  title={`Get a ${item.name} API key`}
                >
                  <span className="fkey__provider-icon">
                    {item.image ? (
                      <img src={item.image} alt="" width={26} height={26} />
                    ) : (
                      <GroqMark />
                    )}
                  </span>
                  <span className="fkey__provider-name">
                    {item.name}
                    <span className="fkey__provider-hint">{item.hint}</span>
                  </span>
                  <span className="i-ph:arrow-up-right fkey__provider-arrow" aria-hidden="true" />
                </a>
              ))}
            </div>
          </div>

          <div className="fkey__foot">
            <span className="i-ph:shield-check" aria-hidden="true" />
            Checked once, then stored only in this browser.
          </div>
        </div>

        <button type="button" className="studio-build-wrap__back" onClick={() => onModeChange('hub')}>
          ← All options
        </button>
      </div>
    );
  }

  if (mode === 'cli') {
    const commands = [
      { key: 'install', label: 'Install once', cmd: 'npm i -g thefortz' },
      { key: 'login', label: 'Sign in — one browser click', cmd: 'thefortz login' },
      { key: 'publish', label: 'Publish this game', cmd: 'thefortz publish' },
    ];

    return (
      <div className="fcli">
        <div className="fcli__bar">
          <div className="fcli__dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <div className="fcli__bar-title">
            <span className="i-ph:terminal-window" aria-hidden="true" />
            thefortz — cli
          </div>
          <button type="button" className="fcli__back" onClick={() => onModeChange('hub')}>
            ← All options
          </button>
        </div>

        <div className="fcli__intro">
          <div className="fcli__badge" aria-hidden="true">
            <span className="i-ph:terminal-window text-2xl" />
          </div>
          <div className="fcli__intro-copy">
            <div className="fcli__kicker">Ship from your terminal</div>
            <h2 className="fcli__title">TheFortz CLI</h2>
            <p className="fcli__sub">Install once, sign in with one browser click, then publish your game folder.</p>
          </div>
        </div>

        <ol className="fcli__steps">
          {commands.map((row, index) => (
            <li key={row.key} className="fcli__step">
              <span className="fcli__num" aria-hidden="true">
                {index + 1}
              </span>
              <div className="fcli__step-body">
                <div className="fcli__step-label">{row.label}</div>
                <div className="fcli__cmd">
                  <span className="fcli__prompt" aria-hidden="true">
                    $
                  </span>
                  <code>{row.cmd}</code>
                  <button
                    type="button"
                    className={`fcli__copy${copied === row.key ? ' is-copied' : ''}`}
                    onClick={() => void copyText(row.cmd, row.key)}
                    title={`Copy ${row.cmd}`}
                    aria-label={copied === row.key ? 'Copied' : `Copy ${row.cmd}`}
                  >
                    {copied === row.key ? (
                      <span className="i-ph:check-bold" aria-hidden="true" />
                    ) : (
                      <span className="i-ph:copy" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ol>

        {cliError ? <div className="fcli__error">{cliError}</div> : null}

        <div className="fcli__more">
          <button
            type="button"
            className="fcli__toggle"
            onClick={() => setShowHelp((value) => !value)}
            aria-expanded={showHelp}
          >
            <span className={showHelp ? 'i-ph:caret-up' : 'i-ph:caret-down'} aria-hidden="true" />
            {showHelp ? 'Hide details' : 'How it works'}
          </button>

          {showHelp ? (
            <ul className="fcli__help">
              <li>
                <code>npm i -g thefortz</code> installs the CLI once.
              </li>
              <li>
                <code>thefortz login</code> opens thefortz.me to sign in. No token to copy.
              </li>
              <li>
                <code>thefortz publish</code> zips this folder (root <code>index.html</code>) and publishes it.
              </li>
              <li>
                Other targets: <code>thefortz publish path/to/game.html</code>, or add{' '}
                <code>--title &quot;My Game&quot; --slug &quot;my-game&quot;</code>.
              </li>
              <li>New games go to review. The same slug publishes an update. Limit 25 MB.</li>
            </ul>
          ) : null}
        </div>

        <div className="fcli__foot">
          <span className="i-ph:info" aria-hidden="true" />
          <span>
            Root <code>index.html</code> required · 25 MB zip · preview at @username/slug
          </span>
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
            void requireAuth().then((ok) => {
              if (ok) onUpload();
            });
          }}
        >
          <img
            src="/studio-cards/upload-game.webp"
            alt="Upload game"
            width={512}
            height={410}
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
            void requireAuth().then((ok) => {
              if (ok) onModeChange('build');
            });
          }}
        >
          <img
            src="/studio-cards/build-here.webp"
            alt="Build here"
            width={512}
            height={410}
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
            height={410}
            draggable={false}
            loading="eager"
            decoding="async"
          />
        </button>
      </div>

      {/* Prompt box: same composer as Build here, right under the three boxes
          and as wide as the row. */}
      {buildComposer ? <div className="studio-hub-composer">{buildComposer}</div> : null}
    </div>
  );
}

/**
 * Popup shown after Send when no AI key is saved yet. It holds the same key
 * form as the Build here card, so there is only one place to paste a key.
 */
export function StudioKeyPopup({
  provider,
  apiKeys,
  onApiKeyChange,
  onOpenSettings,
  onClose,
}: Omit<Props, 'mode' | 'onModeChange' | 'onUpload' | 'buildComposer'> & { onClose: () => void }) {
  return (
    <div className="studio-key-popup" role="presentation" onMouseDown={onClose}>
      <div
        className="studio-key-popup__panel"
        role="dialog"
        aria-modal="true"
        aria-label="Add your AI key"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button type="button" className="studio-key-popup__close" onClick={onClose} aria-label="Close">
          ×
        </button>
        <StudioStartHub
          mode="build"
          onModeChange={() => {}}
          onUpload={() => {}}
          provider={provider}
          apiKeys={apiKeys}
          onApiKeyChange={onApiKeyChange}
          onOpenSettings={onOpenSettings}
        />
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
/* Back to the earlier row size, styled like the Games-tab cards. */
/* 10% smaller than the previous row: 1041px → 937px, and a tighter gap. */
.studio-start-grid {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px;
  width: 100%; max-width: min(100%, 937px); margin: 0 auto;
}
/* The prompt box stays exactly as wide as the three cards above it. */
.studio-hub-composer { width: 100%; max-width: min(100%, 937px); margin: 16px auto 0; }
.studio-key-popup {
  position: fixed; inset: 0; z-index: 2147483000; display: grid; place-items: center;
  padding: 16px; background: rgba(4, 8, 26, 0.72); backdrop-filter: blur(6px);
}
.studio-key-popup__panel {
  position: relative; width: 100%; max-width: 620px; padding: 18px;
  background: linear-gradient(160deg, rgba(23, 48, 184, 0.98) 0%, rgba(12, 26, 104, 0.99) 100%);
  border: 2px solid rgba(255, 255, 255, 0.55);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.6);
}
.studio-key-popup__close {
  position: absolute; top: 6px; right: 8px; z-index: 2; border: 0; background: transparent;
  color: #ffffff; font-size: 22px; line-height: 1; cursor: pointer; padding: 2px 6px;
}
.studio-key-popup__close:hover { color: #fde047; }
@media (max-width: 820px) {
  .studio-start-grid { grid-template-columns: 1fr; max-width: 360px; }
}
.studio-start-card {
  position: relative; overflow: hidden; cursor: pointer; padding: 0; line-height: 0;
  aspect-ratio: 5 / 4; border-radius: 0;
  border: 2px solid #000000;
  border-top: 2.5px solid #000000;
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
  border-color: #000000;
  box-shadow: 0 3px 0 rgba(0, 0, 0, 0.35), 0 8px 18px rgba(0, 0, 0, 0.35),
    0 0 22px rgba(168, 85, 247, 0.55), 0 0 34px rgba(89, 169, 255, 0.35);
}
.studio-start-card:hover img { transform: scale(1.05); filter: brightness(1.08); }
.studio-start-card:active { transform: translateY(1px) scale(0.99); }
.studio-start-card:focus-visible { outline: 3px solid #ff9a3c; outline-offset: 3px; }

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

/* ── API-key box: dark studio panel, orange used as the accent ──────── */
.fkey {
  width: 100%; max-width: 660px; margin: 0 auto; padding: 20px; text-align: left;
  border-radius: 20px; border: 1px solid rgba(255, 255, 255, 0.14);
  background: linear-gradient(168deg, #141f3d 0%, #0d1730 100%);
  color: #ffffff; box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
}
.fkey__head { display: flex; align-items: flex-start; gap: 12px; margin-bottom: 16px; }
.fkey__badge {
  display: grid; place-items: center; width: 52px; height: 52px; flex: 0 0 52px;
  border-radius: 16px; background: linear-gradient(150deg, #ff9d45, #ee550f); color: #ffffff;
  box-shadow: 0 12px 26px rgba(238, 85, 15, 0.38);
}
.fkey__copy { flex: 1; min-width: 0; }
.fkey__kicker {
  font-size: 0.64rem; font-weight: 900; letter-spacing: 0.16em; text-transform: uppercase;
  color: #ffb37a;
}
.fkey__title { margin-top: 2px; font-size: 1.18rem; font-weight: 900; letter-spacing: 0.01em; color: #ffffff; }
.fkey__sub { margin-top: 4px; font-size: 0.78rem; line-height: 1.45; font-weight: 600; color: #b9c8e8; }
.fkey__get {
  display: inline-flex; align-items: center; gap: 4px; flex: 0 0 auto;
  padding: 7px 11px; border-radius: 11px; text-decoration: none;
  border: 1px solid rgba(255, 154, 60, 0.55); background: rgba(255, 122, 26, 0.16); color: #ffc795;
  font-size: 0.72rem; font-weight: 900;
}
.fkey__get:hover { background: rgba(255, 122, 26, 0.28); border-color: #ffb37a; color: #ffffff; }
.fkey__label {
  display: block; margin-bottom: 6px;
  font-size: 0.66rem; font-weight: 900; letter-spacing: 0.12em; text-transform: uppercase;
  color: #cbd8f2;
}
.fkey__field {
  display: flex; align-items: center; gap: 8px; min-height: 54px; padding: 0 8px 0 14px;
  border-radius: 14px; border: 1px solid rgba(255, 255, 255, 0.16); background: #070e20;
  transition: box-shadow 140ms ease, border-color 140ms ease, background 140ms ease;
}
.fkey__field:focus-within {
  border-color: rgba(255, 154, 60, 0.8);
  box-shadow: 0 0 0 3px rgba(255, 122, 26, 0.18);
  background: #050b18;
}
.fkey__field.is-error { border-color: rgba(248, 113, 113, 0.85); box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.16); }
.fkey__lead { color: #ffb37a; flex: 0 0 auto; }
.fkey__input {
  flex: 1; min-width: 0; height: 44px; border: 0; outline: 0; background: transparent;
  color: #ffffff; font-size: 0.86rem; letter-spacing: 0.02em;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.fkey__input::placeholder { color: #6b7ea6; }
.fkey__input:disabled { opacity: 0.6; }
.fkey__icon {
  flex: 0 0 auto; display: grid; place-items: center; width: 34px; height: 34px;
  border-radius: 10px; cursor: pointer;
  border: 1px solid rgba(255, 255, 255, 0.14); background: rgba(255, 255, 255, 0.06);
  color: #ffb37a; font-size: 0.95rem;
}
.fkey__icon:hover { background: rgba(255, 122, 26, 0.2); border-color: rgba(255, 154, 60, 0.55); color: #ffffff; }
.fkey__paste {
  height: 34px; padding: 0 12px; border-radius: 10px; cursor: pointer;
  border: 1px solid rgba(255, 255, 255, 0.14); background: rgba(255, 255, 255, 0.06);
  color: #ffb37a;
  font-size: 0.66rem; font-weight: 900; text-transform: uppercase; letter-spacing: 0.08em;
}
.fkey__paste:hover { background: rgba(255, 122, 26, 0.2); border-color: rgba(255, 154, 60, 0.55); color: #ffffff; }
.fkey__error {
  display: flex; align-items: flex-start; gap: 8px; margin-top: 10px; padding: 10px 12px;
  border-radius: 12px; border: 1px solid rgba(248, 113, 113, 0.45); background: rgba(239, 68, 68, 0.12);
  font-size: 0.76rem; font-weight: 700; line-height: 1.4; color: #fecaca;
}
.fkey__actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.fkey__submit {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  flex: 1 1 200px; min-height: 46px; padding: 0 18px; cursor: pointer;
  border-radius: 13px; border: 1px solid rgba(255, 179, 122, 0.6);
  background: linear-gradient(135deg, #ff9a3c, #ee550f); color: #ffffff;
  font-size: 0.84rem; font-weight: 900; letter-spacing: 0.02em;
  box-shadow: 0 10px 24px rgba(238, 85, 15, 0.32);
}
.fkey__submit:hover:not(:disabled) { filter: brightness(1.08); }
.fkey__submit:disabled { opacity: 0.45; cursor: not-allowed; box-shadow: none; }
.fkey__ghost {
  min-height: 46px; padding: 0 18px; cursor: pointer; border-radius: 13px;
  border: 1px solid rgba(255, 255, 255, 0.16); background: transparent;
  color: #dbe6ff; font-size: 0.8rem; font-weight: 800;
}
.fkey__ghost:hover { background: rgba(255, 255, 255, 0.08); border-color: rgba(255, 255, 255, 0.32); }
.fkey__providers { margin-top: 16px; padding-top: 14px; border-top: 1px solid rgba(255, 255, 255, 0.1); }
.fkey__providers-head {
  display: flex; align-items: center; gap: 6px; margin-bottom: 10px;
  font-size: 0.66rem; font-weight: 900; letter-spacing: 0.1em; text-transform: uppercase;
  color: #93a7cc;
}
.fkey__providers-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.fkey__provider {
  display: flex; align-items: center; gap: 10px; padding: 9px 10px;
  border-radius: 13px; text-decoration: none;
  background: #0a1329; border: 1px solid rgba(255, 255, 255, 0.1);
  transition: background 140ms ease, border-color 140ms ease, transform 140ms ease;
}
.fkey__provider:hover {
  background: #111d3a; border-color: rgba(255, 154, 60, 0.65); transform: translateY(-1px);
}
.fkey__provider-icon {
  display: grid; place-items: center; width: 40px; height: 40px; flex: 0 0 40px;
  border-radius: 11px; background: #ffffff;
}
.fkey__provider-icon img { width: 26px; height: 26px; object-fit: contain; }
.fkey__groq { height: 13px; width: auto; display: block; color: #ee550f; }
.fkey__provider-name {
  display: flex; flex-direction: column; min-width: 0; flex: 1;
  font-size: 0.8rem; font-weight: 900; color: #ffffff;
}
.fkey__provider:hover .fkey__provider-name { color: #ffc795; }
.fkey__provider-hint { font-size: 0.63rem; font-weight: 700; color: #93a7cc; }
.fkey__provider:hover .fkey__provider-hint { color: #b9c8e8; }
.fkey__provider-arrow { flex: 0 0 auto; color: #7f92b8; font-size: 0.9rem; }
.fkey__provider:hover .fkey__provider-arrow { color: #ffb37a; }
.fkey__foot {
  display: flex; align-items: center; gap: 6px; margin-top: 12px;
  font-size: 0.7rem; font-weight: 700; color: #8ea2c8;
}

/* ── CLI tab: terminal-window card, orange accents ───────────────────── */
.fcli {
  width: 100%; max-width: 680px; margin: 0 auto; text-align: left; overflow: hidden;
  border-radius: 20px; border: 1px solid rgba(255, 255, 255, 0.12);
  background: linear-gradient(180deg, #121d3a 0%, #0a1226 100%);
  box-shadow: 0 28px 70px rgba(0, 0, 0, 0.55);
}
.fcli__bar {
  display: flex; align-items: center; gap: 12px;
  padding: 10px 12px 10px 16px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.03);
}
.fcli__dots { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
.fcli__dots span { width: 10px; height: 10px; border-radius: 999px; background: #ff5f57; }
.fcli__dots span:nth-child(2) { background: #febc2e; }
.fcli__dots span:nth-child(3) { background: #28c840; }
.fcli__bar-title {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.7rem; font-weight: 600; letter-spacing: 0.04em; color: #8ea2c8;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.fcli__back {
  flex: 0 0 auto; cursor: pointer; border-radius: 10px; padding: 7px 11px;
  border: 1px solid rgba(255, 255, 255, 0.14); background: #17233f; color: #dfe9ff;
  font-size: 0.72rem; font-weight: 800;
  transition: border-color 140ms ease, color 140ms ease, background 140ms ease;
}
.fcli__back:hover { border-color: rgba(255, 154, 60, 0.7); background: #1d2b4c; color: #ffc795; }
.fcli__intro { display: flex; align-items: center; gap: 14px; padding: 20px 20px 16px; }
.fcli__badge {
  display: grid; place-items: center; width: 52px; height: 52px; flex: 0 0 52px;
  border-radius: 16px; background: linear-gradient(150deg, #ff9d45, #ee550f); color: #ffffff;
  box-shadow: 0 12px 26px rgba(238, 85, 15, 0.38);
}
.fcli__intro-copy { flex: 1; min-width: 0; }
.fcli__kicker {
  font-size: 0.62rem; font-weight: 900; letter-spacing: 0.16em; text-transform: uppercase; color: #ffb37a;
}
.fcli__title { margin: 2px 0 0; font-size: 1.2rem; font-weight: 900; letter-spacing: 0.01em; color: #ffffff; }
.fcli__sub { margin: 4px 0 0; font-size: 0.78rem; font-weight: 600; line-height: 1.45; color: #9fb3d9; }
.fcli__steps {
  list-style: none; margin: 0; padding: 0 20px 4px;
  display: flex; flex-direction: column; gap: 10px;
}
.fcli__step {
  display: flex; align-items: flex-start; gap: 12px;
  padding: 12px 12px 12px 14px; border-radius: 14px;
  background: rgba(255, 255, 255, 0.025); border: 1px solid rgba(255, 255, 255, 0.07);
}
.fcli__num {
  display: grid; place-items: center; width: 28px; height: 28px; flex: 0 0 28px;
  border-radius: 9px; background: linear-gradient(150deg, #ff9d45, #ee550f); color: #ffffff;
  font-size: 0.78rem; font-weight: 900;
}
.fcli__step-body { flex: 1; min-width: 0; }
.fcli__step-label {
  margin-bottom: 7px; font-size: 0.68rem; font-weight: 800;
  letter-spacing: 0.08em; text-transform: uppercase; color: #9fb3d9;
}
.fcli__cmd {
  display: flex; align-items: center; gap: 10px; padding: 8px 8px 8px 14px;
  border-radius: 11px; background: #050b1a; border: 1px solid rgba(255, 255, 255, 0.09);
}
.fcli__prompt {
  flex: 0 0 auto; color: #ff9d45; font-weight: 800;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.fcli__cmd code {
  flex: 1; min-width: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.84rem; color: #eef3ff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.fcli__copy {
  display: grid; place-items: center; width: 32px; height: 32px; flex: 0 0 32px;
  border-radius: 8px; cursor: pointer; border: 1px solid rgba(255, 255, 255, 0.12);
  background: #16213d; color: #ffb37a; font-size: 0.95rem;
  transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
}
.fcli__copy:hover { background: #1e2d50; border-color: rgba(255, 154, 60, 0.6); color: #ffffff; }
.fcli__copy.is-copied {
  background: rgba(40, 200, 100, 0.16); border-color: rgba(40, 200, 100, 0.55); color: #6ee7b7;
}
.fcli__error {
  margin: 10px 20px 0; padding: 9px 12px; border-radius: 11px;
  background: rgba(239, 68, 68, 0.12); border: 1px solid rgba(248, 113, 113, 0.45); color: #fecaca;
  font-size: 0.74rem; font-weight: 700;
}
.fcli__more { padding: 12px 20px 0; }
.fcli__toggle {
  display: inline-flex; align-items: center; gap: 6px; cursor: pointer;
  padding: 8px 12px; border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.1); background: transparent; color: #c9d6f2;
  font-size: 0.72rem; font-weight: 800;
  transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
}
.fcli__toggle:hover { background: rgba(255, 255, 255, 0.05); border-color: rgba(255, 154, 60, 0.55); color: #ffc795; }
.fcli__help {
  list-style: none; margin: 10px 0 0; padding: 14px 16px;
  border-radius: 14px; background: #070e20; border: 1px solid rgba(255, 255, 255, 0.08);
  display: flex; flex-direction: column; gap: 9px;
  font-size: 0.76rem; line-height: 1.55; color: #c9d6f2;
}
.fcli__help li { position: relative; padding-left: 16px; }
.fcli__help li::before {
  content: ''; position: absolute; left: 2px; top: 0.58em;
  width: 6px; height: 6px; border-radius: 999px; background: #ff9d45;
}
.fcli__help code {
  color: #ffd9bd; background: rgba(255, 122, 26, 0.14); border: 1px solid rgba(255, 154, 60, 0.35);
  border-radius: 6px; padding: 0 5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.72rem;
}
.fcli__foot {
  display: flex; align-items: center; gap: 6px;
  margin: 16px 20px 0; padding: 12px 0 16px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 0.7rem; font-weight: 600; color: #8ea2c8;
}
.fcli__foot code { color: #ffd9bd; }
.fcli__foot > [class*='i-ph'] { flex: 0 0 auto; color: #ffb37a; }

@media (max-width: 520px) {
  .fcli__intro { padding: 16px 16px 14px; }
  .fcli__steps { padding: 0 16px 4px; }
  .fcli__more { padding: 12px 16px 0; }
  .fcli__error { margin-left: 16px; margin-right: 16px; }
  .fcli__foot { margin-left: 16px; margin-right: 16px; }
  .fcli__cmd code { font-size: 0.78rem; }
  .fkey__providers-grid { grid-template-columns: 1fr; }
  .fkey__get { display: none; }
}
`}</style>
  );
}
