import React, { useEffect, useMemo, useState } from 'react';
import Cookies from 'js-cookie';
import { toast } from 'react-toastify';
import { useStore } from '@nanostores/react';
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
  const auth = useStore(authStore);
  const [cliError, setCliError] = useState('');
  const [copied, setCopied] = useState<'login' | 'push' | 'agent' | ''>('');
  const [draftKey, setDraftKey] = useState('');

  const providerName = provider?.name || '';
  const needsOwnKey = Boolean(provider && !['Ollama', 'LMStudio'].includes(provider.name));
  const hasKey = !needsOwnKey || Boolean(apiKeys[providerName]);

  useEffect(() => {
    setDraftKey(providerName ? apiKeys[providerName] || '' : '');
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

  const agentPrompt = useMemo(
    () =>
      [
        'You are working inside a browser-game project that must be deployed to TheFortz (https://thefortz.me).',
        '',
        'Goal: deploy the current folder as a playable HTML5 game on TheFortz from the terminal.',
        '',
        'Do this, in order:',
        '1. Make sure the project root contains a playable index.html (required). If it is missing, stop and tell me.',
        '2. If not already authenticated, run: npx thefortz login',
        '   - This opens https://thefortz.me/cli-auth in my browser. I sign in and click',
        '     "Authorize Terminal CLI"; the token is sent back to the terminal automatically.',
        '   - If the browser does not open (SSH/headless), open the printed URL manually.',
        '3. Deploy with: npx thefortz push',
        '   - The CLI auto-detects the game title/slug from the folder name if there is no',
        '     thefortz.json. To set them explicitly: npx thefortz push --title "My Game" --slug "my-game".',
        '   - New games go to review; pushing again to the same slug updates the live build.',
        '',
        'Rules:',
        '- Never paste Appwrite API keys or any secret into the project or the chat.',
        '- Keep the tfz_ token private (it lives in ~/.thefortzrc.json).',
        '- Zip limit is 25 MB; trim large assets if the push is rejected.',
        '',
        'When the push succeeds, report the returned preview URL (https://thefortz.me/@you/slug).',
      ].join('\n'),
    [],
  );

  const saveApiKey = () => {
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
    onApiKeyChange(providerName, cleaned);
    toast.success(`${providerName} API key saved for this browser.`);
  };

  if (mode === 'build') {
    return (
      <div className="studio-start-panel">
        <div className="studio-start-panel__bar">
          <button type="button" className="studio-start-back" onClick={() => onModeChange('hub')}>
            ← Back
          </button>
          <div>
            <div className="studio-start-panel__title">Build here</div>
            <div className="studio-start-panel__sub">Connect your AI key, then describe the game.</div>
          </div>
        </div>

        <div className="studio-build-api">
          <div className="studio-build-api__label">
            {providerName ? `${providerName} API key` : 'AI provider'}
            {hasKey ? <span className="studio-pill ok">Ready</span> : <span className="studio-pill warn">Required</span>}
          </div>
          {!providerName ? (
            <button type="button" className="studio-primary-btn" onClick={onOpenSettings}>
              Choose provider in Settings
            </button>
          ) : (
            <div className="studio-build-api__row">
              <input
                type="password"
                value={draftKey}
                onChange={(event) => setDraftKey(event.target.value)}
                placeholder={hasKey ? '••••••••  (paste to replace)' : `Paste ${providerName} API key`}
                className="studio-build-api__input"
                autoComplete="off"
                spellCheck={false}
              />
              <button type="button" className="studio-primary-btn" onClick={saveApiKey}>
                Save key
              </button>
              <button type="button" className="studio-ghost-btn" onClick={onOpenSettings}>
                Providers
              </button>
            </div>
          )}
          {provider?.getApiKeyLink ? (
            <a className="studio-build-api__link" href={provider.getApiKeyLink} target="_blank" rel="noreferrer">
              Get {providerName} API key →
            </a>
          ) : null}
        </div>

        {hasKey ? buildComposer : (
          <div className="studio-build-locked">
            Paste and save your API key above — then the build prompt unlocks.
          </div>
        )}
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
            <span className="studio-cli-dim"># 1) quick terminal commands</span>
          </TerminalLine>
          <div className="studio-cli-commands">
            {(
              [
                { key: 'login' as const, label: 'login', cmd: 'npx thefortz login' },
                { key: 'push' as const, label: 'push', cmd: 'npx thefortz push' },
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
            <span className="studio-cli-dim"># 2) copy prompt for AI coding agents</span>
          </TerminalLine>
          <div className="studio-cli-agent">
            <div className="studio-cli-agent__head">
              <span className="studio-cli-agent__title">Cursor · Claude Code · Codex</span>
              {auth.user ? (
                <span className="studio-cli-user">@{auth.user.name || 'creator'}</span>
              ) : (
                <span className="studio-cli-user muted">Sign in on thefortz.me</span>
              )}
            </div>
            <pre className="studio-cli-agent__prompt">{agentPrompt}</pre>
            <button
              type="button"
              className="studio-cli-generate"
              onClick={() => void copyText(agentPrompt, 'agent')}
            >
              {copied === 'agent' ? 'Copied ✓' : 'Copy Agent Prompt'}
            </button>
          </div>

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
      <div className="studio-start-hub__intro">
        <h2>How do you want to ship?</h2>
        <p>Pick a path — no empty prompt box. Upload a finished game, build with AI here, or deploy from your own terminal.</p>
      </div>

      <div className="studio-start-grid">
        <button
          type="button"
          className="studio-start-card studio-start-card--upload"
          onClick={() => {
            if (!requireAuth()) return;
            onUpload();
          }}
        >
          <div className="studio-start-card__icon" aria-hidden="true">
            <span className="i-ph:cloud-arrow-up text-2xl" />
          </div>
          <div className="studio-start-card__title">Upload game</div>
          <div className="studio-start-card__body">
            Drop an HTML5 folder or zip with root <code>index.html</code>. Opens straight in the Game preview.
          </div>
        </button>

        <button
          type="button"
          className="studio-start-card studio-start-card--build"
          onClick={() => {
            if (!requireAuth()) return;
            onModeChange('build');
          }}
        >
          <div className="studio-start-card__icon" aria-hidden="true">
            <span className="i-ph:magic-wand text-2xl" />
          </div>
          <div className="studio-start-card__title">Build here</div>
          <div className="studio-start-card__body">
            Paste your provider API key first, then prompt the Studio agent to generate and verify a playable game.
          </div>
        </button>

        <button
          type="button"
          className="studio-start-card studio-start-card--cli"
          onClick={() => onModeChange('cli')}
        >
          <div className="studio-start-card__icon" aria-hidden="true">
            <span className="i-ph:terminal-window text-2xl" />
          </div>
          <div className="studio-start-card__title">CLI installation</div>
          <div className="studio-start-card__body">
            Sign in once in your browser, then deploy with <code>npx thefortz push</code> — or copy an agent prompt.
          </div>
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
.studio-start-hub__intro { margin: 0 0 14px; text-align: center; }
.studio-start-hub__intro h2 {
  margin: 0; font-size: 1.15rem; font-weight: 800; letter-spacing: 0.02em; color: #f5f3ff;
}
.studio-start-hub__intro p {
  margin: 6px auto 0; max-width: 36rem; font-size: 0.82rem; line-height: 1.45; color: rgba(233,213,255,0.72);
}
.studio-start-grid {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px;
}
@media (max-width: 820px) {
  .studio-start-grid { grid-template-columns: 1fr; }
}
.studio-start-card {
  position: relative; overflow: hidden; text-align: left; cursor: pointer;
  border-radius: 18px; padding: 18px 16px 16px;
  border: 1px solid rgba(192,132,252,0.35);
  background: linear-gradient(165deg, rgba(49,22,90,0.92), rgba(24,10,48,0.96));
  box-shadow: 0 14px 34px rgba(8,4,20,0.45);
  transition: transform 180ms ease, box-shadow 180ms ease, border-color 180ms ease;
  color: #f5f3ff;
}
.studio-start-card:hover {
  transform: translateY(-3px);
  border-color: rgba(216,180,254,0.7);
  box-shadow: 0 18px 40px rgba(88,28,135,0.45), 0 0 28px rgba(168,85,247,0.25);
}
.studio-start-card__icon {
  width: 42px; height: 42px; border-radius: 12px; display: grid; place-items: center;
  margin-bottom: 12px; border: 1px solid rgba(255,255,255,0.14);
}
.studio-start-card--upload .studio-start-card__icon { background: linear-gradient(145deg,#34d399,#059669); }
.studio-start-card--build .studio-start-card__icon { background: linear-gradient(145deg,#c084fc,#7c3aed); }
.studio-start-card--cli .studio-start-card__icon { background: linear-gradient(145deg,#22d3ee,#6366f1); }
.studio-start-card__title { font-size: 0.98rem; font-weight: 800; letter-spacing: 0.03em; }
.studio-start-card__body { margin-top: 6px; font-size: 0.78rem; line-height: 1.45; color: rgba(233,213,255,0.78); }
.studio-start-card__body code { color: #e9d5ff; font-size: 0.74rem; }

.studio-start-panel, .studio-cli-shell {
  width: 100%; border-radius: 18px; overflow: hidden;
  border: 1px solid rgba(192,132,252,0.4);
  background: linear-gradient(165deg, rgba(42,18,78,0.96), rgba(18,8,40,0.98));
  box-shadow: 0 16px 40px rgba(8,4,20,0.5);
}
.studio-start-panel { padding: 14px 14px 16px; }
.studio-start-panel__bar { display: flex; align-items: flex-start; gap: 12px; margin-bottom: 12px; }
.studio-start-panel__title { font-weight: 800; color: #f8fafc; font-size: 0.95rem; }
.studio-start-panel__sub { font-size: 0.75rem; color: rgba(233,213,255,0.7); margin-top: 2px; }
.studio-start-back {
  border: 1px solid rgba(192,132,252,0.35); background: rgba(255,255,255,0.04);
  color: #e9d5ff; border-radius: 10px; padding: 6px 10px; font-size: 0.75rem; cursor: pointer;
}
.studio-build-api {
  border-radius: 14px; padding: 12px; margin-bottom: 12px;
  border: 1px solid rgba(168,85,247,0.35); background: rgba(88,28,135,0.22);
}
.studio-build-api__label {
  display: flex; align-items: center; gap: 8px; font-size: 0.78rem; font-weight: 700; color: #f3e8ff; margin-bottom: 8px;
}
.studio-pill {
  font-size: 0.65rem; letter-spacing: 0.06em; text-transform: uppercase; padding: 2px 7px; border-radius: 999px;
}
.studio-pill.ok { background: rgba(52,211,153,0.2); color: #6ee7b7; border: 1px solid rgba(52,211,153,0.45); }
.studio-pill.warn { background: rgba(251,191,36,0.15); color: #fde68a; border: 1px solid rgba(251,191,36,0.4); }
.studio-build-api__row { display: flex; flex-wrap: wrap; gap: 8px; }
.studio-build-api__input {
  flex: 1 1 220px; min-height: 40px; border-radius: 10px; padding: 0 12px;
  border: 1px solid rgba(192,132,252,0.4); background: rgba(8,4,20,0.65); color: #f5f3ff; font-size: 0.82rem;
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
.studio-build-api__link { display: inline-block; margin-top: 8px; font-size: 0.74rem; color: #c4b5fd; }
.studio-build-locked {
  border-radius: 12px; padding: 16px; text-align: center; font-size: 0.8rem; color: rgba(233,213,255,0.75);
  border: 1px dashed rgba(192,132,252,0.35); background: rgba(0,0,0,0.2);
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
.studio-cli-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 10px 0 12px; }
.studio-cli-user { font-size: 0.72rem; color: #a5b4fc; }
.studio-cli-user.muted { color: rgba(233,213,255,0.45); }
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
.studio-cli-agent {
  margin: 8px 0 12px; padding: 12px; border-radius: 12px;
  background: rgba(0,0,0,0.4); border: 1px solid rgba(139,92,246,0.4);
  display: flex; flex-direction: column; gap: 10px;
}
.studio-cli-agent__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.studio-cli-agent__title {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.7rem; letter-spacing: 0.06em; color: #c4b5fd; font-weight: 700;
}
.studio-cli-agent__prompt {
  margin: 0; max-height: 160px; overflow: auto; padding: 10px 12px; border-radius: 10px;
  background: rgba(0,0,0,0.5); border: 1px solid rgba(167,139,250,0.35);
  color: #ddd6fe; font-size: 0.7rem; line-height: 1.5; white-space: pre-wrap; word-break: break-word;
}
.studio-cli-agent .studio-cli-generate { align-self: flex-start; }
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
