/*
 * @ts-nocheck
 * Preventing TS checks with files presented in the video for a better presentation.
 */
import { useStore } from '@nanostores/react';
import type { Message } from 'ai';
import { useChat } from 'ai/react';
import { useAnimate } from 'framer-motion';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cssTransition, toast, ToastContainer } from 'react-toastify';
import { useMessageParser, usePromptEnhancer, useShortcuts, useSnapScroll } from '~/lib/hooks';
import { chatId, dbPromise, description, useChatHistory } from '~/lib/persistence';
import {
  applyProjectSnapshot,
  checkpointBusy,
  getLatestCheckpoint,
  saveCheckpoint,
} from '~/lib/persistence/checkpoints';
import { getWebContainer } from '~/lib/webcontainer';
import { runActivityStep, startActivity } from '~/lib/stores/activity';
import { generatedAssets } from '~/lib/stores/generated-assets';
import { chatStore } from '~/lib/stores/chat';
import { workbenchStore } from '~/lib/stores/workbench';
import {
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
  PROMPT_COOKIE_KEY,
  PROVIDER_LIST,
  type StudioAgentMode,
} from '~/utils/constants';
import { cubicEasingFn } from '~/utils/easings';
import { createScopedLogger, renderLogger } from '~/utils/logger';
import { BaseChat } from './BaseChat';
import Cookies from 'js-cookie';
import { debounce } from '~/utils/debounce';
import { useSettings } from '~/lib/hooks/useSettings';
import type { ProviderInfo } from '~/types/model';
import { authStore, isAuthModalOpen } from '~/lib/auth/appwrite';
import { finalizeAssistantMessage } from '~/lib/hooks/useMessageParser';
import { validationState } from '~/lib/runtime/build-validator';
import { verifyGameBuild } from '~/lib/runtime/game-build-pipeline';
import { compileSystemContext } from '~/lib/runtime/system-context';
import { useCognitiveHarness } from '~/lib/hooks/useCognitiveHarness';
import { shouldUseBuildPlanner } from '~/lib/runtime/request-intent';
import { executionPolicy } from '~/lib/harness/execution-policy';
import { harnessIsBusy, harnessState, transitionHarness } from '~/lib/stores/harness';
import { runClineAgent } from '~/lib/runtime/cline-bridge';
import { isEnvironmentFatalRuntimeError } from '~/lib/runtime/build-retry-guards';
import { analyzeFortzProjectFiles, fortzDiag, summarizeFortzFiles } from '~/lib/runtime/studio-diagnostics';

const toastAnimation = cssTransition({
  enter: 'animated fadeInRight',
  exit: 'animated fadeOutRight',
});

const logger = createScopedLogger('Chat');
const MAX_AUTOMATIC_STREAM_RECOVERIES = 3;

function snapshotTextWorkspace(maxCharacters = 7_500_000) {
  const files: Record<string, string> = {};
  let totalCharacters = 0;

  for (const [absolutePath, entry] of Object.entries(workbenchStore.files.get())) {
    if (entry?.type !== 'file' || entry.isBinary || typeof entry.content !== 'string') continue;
    const path = absolutePath.replace(/^\/home\/project\//, '').replace(/^\.?\//, '');
    if (
      !path ||
      path === '..' ||
      path.includes('../') ||
      path.startsWith('/') ||
      /(?:^|\/)(?:\.env(?:\..*)?|\.git|node_modules|.*(?:secret|credential|private[-_]?key))/i.test(path) ||
      Object.keys(files).length >= 500
    )
      continue;
    const remaining = maxCharacters - totalCharacters;
    if (remaining <= 0) break;
    const content = entry.content.slice(0, Math.min(200_000, remaining));
    files[path] = content;
    totalCharacters += content.length;
  }

  return files;
}

function safeRuntimeDiagnostic(value: string) {
  return value
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{12,})\b/gi, '[redacted]')
    .replace(/([?&](?:api[_-]?key|token|secret)=)[^&\s]+/gi, '$1[redacted]')
    .slice(0, 1600);
}

export function Chat() {
  renderLogger.trace('Chat');

  const { ready, initialMessages, storeMessageHistory, importChat, exportChat } = useChatHistory();
  const title = useStore(description);

  return (
    <>
      {ready && (
        <ChatImpl
          description={title}
          initialMessages={initialMessages}
          exportChat={exportChat}
          storeMessageHistory={storeMessageHistory}
          importChat={importChat}
        />
      )}
      <ToastContainer
        closeButton={({ closeToast }) => {
          return (
            <button className="Toastify__close-button" onClick={closeToast}>
              <div className="i-ph:x text-lg" />
            </button>
          );
        }}
        icon={({ type }) => {
          /**
           * @todo Handle more types if we need them. This may require extra color palettes.
           */
          switch (type) {
            case 'success': {
              return <div className="i-ph:check-bold text-bolt-elements-icon-success text-2xl" />;
            }
            case 'error': {
              return <div className="i-ph:warning-circle-bold text-bolt-elements-icon-error text-2xl" />;
            }
          }

          return undefined;
        }}
        position="bottom-right"
        pauseOnFocusLoss
        transition={toastAnimation}
      />
    </>
  );
}

interface ChatProps {
  initialMessages: Message[];
  storeMessageHistory: (messages: Message[]) => Promise<void>;
  importChat: (description: string, messages: Message[]) => Promise<void>;
  exportChat: () => void;
  description?: string;
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export const ChatImpl = memo(
  ({ description, initialMessages, storeMessageHistory, importChat, exportChat }: ChatProps) => {
    useShortcuts();

    useEffect(() => {
      const handleStudioGameLoad = (event: MessageEvent) => {
        if (event.source !== window.parent || !event.data || event.data.type !== 'thefortz-studio-load-game') return;
        const game = event.data.game;
        if (!game || typeof game.id !== 'string' || !game.files || typeof game.files !== 'object') return;

        fortzDiag('upload:received-from-site', {
          id: game.id,
          freshUpload: event.data.freshUpload === true,
          title: game.title,
          genre: game.genre,
          origin: event.origin,
          files: summarizeFortzFiles(game.files),
        });

        void (async () => {
          try {
            const mimeByExtension: Record<string, string> = {
              css: 'text/css', html: 'text/html', htm: 'text/html', js: 'text/javascript', json: 'application/json',
              mjs: 'text/javascript', svg: 'image/svg+xml', txt: 'text/plain',
            };
            const files = Object.entries(game.files as Record<string, unknown>)
              .map(([rawPath, value]) => {
                const path = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
                let content = typeof value === 'string'
                  ? value
                  : value && typeof value === 'object' && typeof (value as any).content === 'string'
                    ? (value as any).content
                    : null;
                if (!path || !content || path.split('/').some((part) => part === '..')) return null;

                // Binary files travel as data URLs (the Studio upload box encodes
                // images/audio that way). Encoding the raw string would corrupt
                // them — decode base64 data URLs into real bytes instead.
                const dataUrl = /^data:[^,]*;base64,([\s\S]+)$/.exec(content);
                const bytes = dataUrl ? base64ToBytes(dataUrl[1]) : new TextEncoder().encode(content);

                const extension = path.split('.').pop()?.toLowerCase() || '';
                return { path, bytes, mimeType: mimeByExtension[extension] || 'application/octet-stream' };
              })
              .filter(Boolean) as Array<{ path: string; bytes: Uint8Array; mimeType: string }>;

            if (!files.length) throw new Error('This game has no editable text files.');
            if (!files.some((file) => file.path.toLowerCase() === 'index.html')) {
              const entry = files.find((file) => /\.html?$/i.test(file.path));
              if (entry) files.unshift({ ...entry, path: 'index.html' });
            }
            if (!files.some((file) => file.path.toLowerCase() === 'index.html')) {
              throw new Error("The game's HTML entry file could not be found.");
            }

            fortzDiag('upload:decoded-for-studio', {
              fileCount: files.length,
              files: summarizeFortzFiles(files),
              analysis: analyzeFortzProjectFiles(files),
            });

            /*
             * Only a game the user explicitly opened from their PUBLISHED
             * library is an "editing" target (publish then updates it).
             * Fresh uploads carry a temp id ("upload-…") and must start a
             * NEW submission instead — clear any stale editing target.
             */
            const isFreshUpload = event.data.freshUpload === true || /^upload-/.test(String(game.id || ''));
            if (isFreshUpload) {
              localStorage.removeItem('thefortz:studio-editing-game');
            } else {
              localStorage.setItem('thefortz:studio-editing-game', JSON.stringify({
                id: game.id,
                title: String(game.title || 'Untitled Game'),
                genre: String(game.genre || 'ACTION'),
                description: String(game.description || ''),
                thumbnailUrl: String(game.thumbnailUrl || ''),
              }));
            }
            window.dispatchEvent(new Event('thefortz-studio-editing-changed'));
            await workbenchStore.importHtml5Game(files);
            fortzDiag('upload:imported-into-studio', {
              id: game.id,
              freshUpload: isFreshUpload,
              files: summarizeFortzFiles(files),
            });
            toast.success(`Loaded “${String(game.title || 'game')}” into the Studio editor.`);
            if (window.parent && window.parent !== window) {
              window.parent.postMessage({ type: 'thefortz-studio-game-loaded', ok: true }, '*');
            }
          } catch (error) {
            fortzDiag('upload:failed', {
              id: game?.id,
              message: error instanceof Error ? error.message : String(error),
            });
            toast.error(error instanceof Error ? error.message : 'Could not load the game into Studio.');
            if (window.parent && window.parent !== window) {
              window.parent.postMessage({ type: 'thefortz-studio-game-loaded', ok: false }, '*');
            }
          }
        })();
      };

      window.addEventListener('message', handleStudioGameLoad);
      return () => window.removeEventListener('message', handleStudioGameLoad);
    }, []);

    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const [chatStarted, setChatStarted] = useState(initialMessages.length > 0);
    const [uploadedFiles, setUploadedFiles] = useState<File[]>([]); // Move here
    const [imageDataList, setImageDataList] = useState<string[]>([]); // Move here
    const [agentMode, setAgentMode] = useState<StudioAgentMode>('auto');
    const agentEngine = 'cline' as const;
    const [clineRunning, setClineRunning] = useState(false);
    const clineControllerRef = useRef<AbortController>();
    const lastAgentModeRef = useRef<StudioAgentMode>('auto');
    const repairAttemptsRef = useRef(0);
    const streamRecoveryAttemptsRef = useRef(0);
    const streamRecoveryTimerRef = useRef<ReturnType<typeof setTimeout>>();
    const appendRef = useRef<(message: any, options?: any) => Promise<unknown>>();
    const lastUserPromptRef = useRef('');
    const { activeProviders } = useSettings();

    const [model, setModel] = useState(DEFAULT_MODEL);

    useEffect(() => {
      const savedModel = Cookies.get('selectedModel');
      const normalizedModel = !savedModel ||
        savedModel === 'fortz-ai' ||
        savedModel === 'gpt-6-luna' ||
        savedModel === 'gpt-oss-120b' ||
        savedModel === 'claude-3-5-sonnet-latest' ||
        savedModel === 'gpt-4.1-mini'
        ? DEFAULT_MODEL
        : savedModel;
      setModel(normalizedModel);
      if (normalizedModel !== savedModel) {
        Cookies.set('selectedModel', DEFAULT_MODEL);
      }
    }, []);

    const [provider, setProvider] = useState(DEFAULT_PROVIDER);
    useEffect(() => {
      const savedProvider = Cookies.get('selectedProvider');
      setProvider(
        savedProvider && savedProvider !== 'Anthropic'
          ? PROVIDER_LIST.find((p) => p.name === savedProvider) || DEFAULT_PROVIDER
          : DEFAULT_PROVIDER,
      );
    }, []);

    const { showChat } = useStore(chatStore);
    const currentChatId = useStore(chatId);
    const harness = useStore(harnessState);
    const harnessBusy = harnessIsBusy(harness.phase);

    const [animationScope, animate] = useAnimate();

    const [apiKeys, setApiKeys] = useState<Record<string, string>>({});

    const scrollToBottomRef = useRef<((smooth?: boolean) => void) | null>(null);
    const historySaveTimerRef = useRef<ReturnType<typeof setTimeout>>();
    const latestMessagesRef = useRef<Message[]>(initialMessages);
    const storeMessageHistoryRef = useRef(storeMessageHistory);
    storeMessageHistoryRef.current = storeMessageHistory;

    const persistMessages = useCallback((nextMessages: Message[], immediate = false) => {
      latestMessagesRef.current = nextMessages;

      if (immediate) {
        if (historySaveTimerRef.current) {
          clearTimeout(historySaveTimerRef.current);
          historySaveTimerRef.current = undefined;
        }

        return storeMessageHistoryRef.current(nextMessages);
      }

      if (!historySaveTimerRef.current) {
        historySaveTimerRef.current = setTimeout(() => {
          historySaveTimerRef.current = undefined;
          void storeMessageHistoryRef
            .current(latestMessagesRef.current)
            .catch((error) => console.warn('Auto save error:', error));
        }, 1000);
      }

      return Promise.resolve();
    }, []);

    useEffect(
      () => () => {
        if (streamRecoveryTimerRef.current) {
          clearTimeout(streamRecoveryTimerRef.current);
          streamRecoveryTimerRef.current = undefined;
        }

        if (historySaveTimerRef.current) {
          clearTimeout(historySaveTimerRef.current);
          historySaveTimerRef.current = undefined;
          void storeMessageHistoryRef
            .current(latestMessagesRef.current)
            .catch((error) => console.warn('Final chat save error:', error));
        }
      },
      [],
    );

    const { messages, isLoading, input, handleInputChange, setInput, stop, append, setMessages } = useChat({
      api: '/api/chat',
      body: {
        apiKeys,
      },
      onError: (error) => {
        logger.error('Request failed\n\n', error);
        void persistMessages(latestMessagesRef.current, true).catch((saveError) =>
          console.warn('Error chat save failed:', saveError),
        );
        workbenchStore.finishPendingActions();

        const currentHarness = harnessState.get();
        const errorMessage = error?.message || String(error);
        const isRecoverableNetworkError =
          /network|quic|protocol|connection|fetch|load failed|net::err|abort(?:ed|error)?|timed out|worker exceeded resource limits|\b(?:1102|429|500|502|503|504|520|521|522|524)\b/i.test(
            errorMessage,
          );
        const approvedBlueprint = currentHarness.blueprint;
        const executionToken = currentHarness.executionToken;

        if (
          ['editing', 'verifying'].includes(currentHarness.phase) &&
          approvedBlueprint &&
          executionToken &&
          isRecoverableNetworkError &&
          streamRecoveryAttemptsRef.current < MAX_AUTOMATIC_STREAM_RECOVERIES &&
          !chatStore.get().aborted &&
          !streamRecoveryTimerRef.current
        ) {
          const attempt = ++streamRecoveryAttemptsRef.current;
          const detail = `Connection interrupted; resuming your game build (${attempt}/${MAX_AUTOMATIC_STREAM_RECOVERIES})…`;
          executionPolicy.allowRepair();
          transitionHarness('editing', { detail });
          validationState.set({ status: 'checking', detail });
          toast.info(`${detail} Completed files are being kept.`, { autoClose: 4500 });

          streamRecoveryTimerRef.current = setTimeout(
            () => {
              streamRecoveryTimerRef.current = undefined;

              if (chatStore.get().aborted || harnessState.get().phase !== 'editing') {
                return;
              }

              const filesByPath = new Map<string, any>();
              const approvedPaths = new Set([
                ...approvedBlueprint.manifest.map((file) => file.path),
                ...approvedBlueprint.fileOperations.map((file) => file.path),
              ]);

              for (const [rawPath, file] of Object.entries(workbenchStore.files.get())) {
                const cleanPath = rawPath.replace(/^\/home\/project\//, '').replace(/^\.?\//, '');
                if (approvedPaths.has(cleanPath) && file?.type === 'file' && typeof file.content === 'string') {
                  filesByPath.set(cleanPath, file);
                }
              }

              const workspaceSources: Record<string, string> = {};
              let sourceCharacters = 0;
              for (const operation of approvedBlueprint.fileOperations) {
                const file = filesByPath.get(operation.path);
                if (!file) continue;

                const content = file.content as string;
                const excerpt =
                  content.length > 200000
                    ? `${content.slice(0, 160000)}\n/* middle omitted while recovering stream */\n${content.slice(-39800)}`
                    : content;
                const remaining = 300000 - sourceCharacters;
                if (remaining <= 0) break;

                workspaceSources[operation.path] = excerpt.slice(0, Math.min(200000, remaining));
                sourceCharacters += workspaceSources[operation.path].length;
              }

              const artifactId = workbenchStore.firstArtifact?.id || `game-${approvedBlueprint.workspaceId}`;
              const recoveryPrompt = [
                `[Model: ${model}]`,
                `[Provider: ${provider.name}]`,
                '[Studio Mode: BUILD]',
                `[Automatic stream recovery ${attempt}/${MAX_AUTOMATIC_STREAM_RECOVERIES}]`,
                'The previous streaming connection dropped before the approved build finished. Continue the same full-game build; do not restart from scratch.',
                'Inspect the current workspace source snapshot: completed modules must be preserved, and any partial module must be completed or repaired. Implement every remaining approved system and planned file before finishing.',
                `Reuse artifact id="${artifactId}". Output complete, syntactically valid approved file actions and close the artifact.`,
              ].join('\n\n');

              const appendRecovery = appendRef.current;
              if (!appendRecovery) {
                return;
              }

              void appendRecovery(
                {
                  role: 'user',
                  content: recoveryPrompt,
                  annotations: [{ type: 'harness-execution', planId: approvedBlueprint.id }],
                },
                {
                  body: {
                    approvedBlueprint,
                    executionToken,
                    systemContext: compileSystemContext(
                      workbenchStore.files.get(),
                      generatedAssets.get(),
                      validationState.get(),
                      { importedGame: workbenchStore.isImportedHtml5Game.get() },
                    ),
                    workspaceSources,
                  },
                },
              ).catch((resumeError) => logger.error('Automatic build stream recovery failed:', resumeError));
            },
            3000,
          );

          return;
        }

        validationState.set({ status: 'failed', detail: `AI request failed: ${errorMessage}` });

        if (currentHarness.phase === 'editing' || currentHarness.phase === 'verifying') {
          executionPolicy.revoke();
          transitionHarness('failed', { detail: `AI request failed: ${errorMessage}` });
        }

        toast.error('There was an error processing your request: ' + (errorMessage || 'No details were returned'));
      },
      onFinish: async (message) => {
        logger.debug('Finished streaming');
        const activeHarness = harnessState.get();
        const managedBlueprint = activeHarness.blueprint || executionPolicy.plan || undefined;
        const lastUserMessage = [...messages].reverse().find((entry) => entry.role === 'user');
        const hasChatOnlyAnnotation =
          message.annotations?.some(
            (annotation: any) =>
              typeof annotation === 'object' &&
              annotation !== null &&
              'type' in annotation &&
              annotation.type === 'studio-chat-only',
          ) ||
          lastUserMessage?.annotations?.some(
            (annotation: any) =>
              typeof annotation === 'object' &&
              annotation !== null &&
              'type' in annotation &&
              annotation.type === 'studio-chat-only',
          );
        const mode = managedBlueprint ? 'build' : lastAgentModeRef.current;
        const isConversationOnly = mode === 'chat' || Boolean(hasChatOnlyAnnotation);
        const completedMessage = isConversationOnly
          ? {
              ...message,
              annotations: [...(message.annotations || []), { type: 'studio-chat-only' }],
            }
          : message;

        if (!isConversationOnly) {
          finalizeAssistantMessage(completedMessage);
        }
        scrollToBottomRef.current?.(true);

        const finalMessages = messages.some((entry) => entry.id === message.id)
          ? messages.map((entry) => (entry.id === message.id ? completedMessage : entry))
          : [...messages, completedMessage];
        const historySave = persistMessages(finalMessages, true);
        void historySave.catch((error) => console.warn('Final save error:', error));

        if (isConversationOnly) {
          setMessages((previous) => previous.map((entry) => (entry.id === message.id ? completedMessage : entry)));
          workbenchStore.finishPendingActions();

          return;
        }

        const content = typeof completedMessage.content === 'string' ? completedMessage.content : '';
        const builtFiles =
          content.includes('boltArtifact') ||
          content.includes('boltAction') ||
          Boolean(workbenchStore.artifacts.get()[message.id]) ||
          Boolean(workbenchStore.firstArtifact);

        if (managedBlueprint) {
          transitionHarness('verifying', { detail: 'Checking the approved build…' });
        }

        if (mode === 'plan' && !builtFiles && !managedBlueprint) {
          workbenchStore.finishPendingActions();
          toast.info('📋 Plan ready — ask FortzAI to build it, or send again in Build mode.', {
            autoClose: 5500,
            position: 'top-right',
          });

          return;
        }

        if (!builtFiles) {
          workbenchStore.finishPendingActions();

          if (managedBlueprint) {
            const detail = 'Editor did not return the approved game files. No build was verified.';
            executionPolicy.revoke();
            transitionHarness('failed', { detail });
            validationState.set({ status: 'failed', detail });
          }

          if (repairAttemptsRef.current > 0) {
            startActivity(
              message.id,
              'repair:missing',
              'No corrected files returned',
              'No corrected files returned',
              'retrying',
            );
            validationState.set({ status: 'failed', detail: 'Automatic repair did not return any corrected files.' });
          }

          return;
        }

        const userPrompt = lastUserPromptRef.current;
        const result = await verifyGameBuild(message.id, {
          userPrompt,
          model,
          provider: provider.name,
          apiKeys,
          approvedBlueprint: managedBlueprint,
        });
        workbenchStore.finishPendingActions();

        if (!result.ok) {
          /*
           * The harness already retries the build internally many times, so the
           * outer repair loop only gets a couple of chances: stacking a 10x
           * outer loop on top of the inner retries is what made a stuck build
           * look like an infinite loop.
           */
          const environmentFatal = isEnvironmentFatalRuntimeError(result.error);

          if (
            !environmentFatal &&
            repairAttemptsRef.current < 2 &&
            !result.error?.includes('runtime verification needs')
          ) {
            repairAttemptsRef.current++;
            executionPolicy.allowRepair();
            if (managedBlueprint) {
              try {
                transitionHarness('editing', {
                  detail: `Auto-repairing build (${repairAttemptsRef.current}/2)…`,
                });
              } catch (e) {
                console.warn('transitionHarness to editing failed:', e);
              }
            }
            validationState.set({
              status: 'checking',
              detail: `Auto-repairing build (${repairAttemptsRef.current}/2)…`,
            });
            toast.info(
              `Build issue detected — diagnosing and repairing approved files (${repairAttemptsRef.current}/2)…`,
              {
                autoClose: 5000,
              },
            );

            try {
              const rawFiles = workbenchStore.files.get();
              const workspaceSources: Record<string, string> = {};
              const maxRepairContextChars = 300000;
              const maxRepairFileChars = 200000;
              let repairContextChars = 0;
              const authorizedPaths = new Set([
                ...(managedBlueprint?.manifest.map((f) => f.path) || []),
                ...(managedBlueprint?.fileOperations.map((f) => f.path) || []),
              ]);
              const sourceEntries = Object.entries(rawFiles)
                .map(
                  ([rawPath, file]) => [rawPath.replace(/^\/home\/project\//, '').replace(/^\.?\//, ''), file] as const,
                )
                .filter(
                  ([path, file]) =>
                    file?.type === 'file' &&
                    typeof file.content === 'string' &&
                    (!managedBlueprint || authorizedPaths.has(path)),
                )
                .sort(([left], [right]) => {
                  const leftHasError = result.error?.includes(left) ? 1 : 0;
                  const rightHasError = result.error?.includes(right) ? 1 : 0;
                  return rightHasError - leftHasError;
                });

              for (const [path, dirent] of sourceEntries) {
                if (dirent?.type !== 'file' || typeof dirent.content !== 'string') continue;

                const remaining = maxRepairContextChars - repairContextChars;
                if (remaining <= 0) break;

                const source = dirent.content.slice(0, Math.min(maxRepairFileChars, remaining));
                workspaceSources[path] = source;
                repairContextChars += source.length;
              }

              const artifactId =
                workbenchStore.firstArtifact?.id ||
                (managedBlueprint ? `game-${managedBlueprint.workspaceId}` : 'default_project');
              const token = activeHarness.executionToken || harnessState.get().executionToken;
              await append(
                {
                  role: 'user',
                  content: `[Model: ${model}]\n\n[Provider: ${provider.name}]\n\n[Studio Mode: BUILD]\n\n[Internal Repair Prompt - Attempt ${repairAttemptsRef.current}/2]\n\nAutomatic build verification found this issue:\n${result.error?.slice(-1800)}\n\nCRITICAL REPAIR INSTRUCTIONS:\n1. Diagnose the reported file, line, and root cause using the supplied current workspace sources; do not guess or default to game.js.\n2. Repair every affected approved module, preserving working files and existing gameplay. If a file is truncated, output its complete repaired contents. Only use paths already approved by the blueprint.\n3. YOUR RESPONSE MUST START IMMEDIATELY ON LINE 1 WITH:\n<boltArtifact id="${artifactId}" title="Repair">\n<boltAction type="file" filePath="exact-file-path">\n<complete repaired file code>\n</boltAction>\n</boltArtifact>\nNEVER output any text, markdown code blocks, thoughts, design plans, or code outside <boltAction>. Do not replace the multi-file architecture with a smaller demo. A smaller rewrite is allowed only when it keeps every existing feature.\n4. Preserve the diagnostics contract in its existing module and verify the actual game initialization/render loop. Output file actions directly without an explanatory preamble.`,
                  annotations: managedBlueprint
                    ? [{ type: 'harness-execution', planId: managedBlueprint.id }]
                    : undefined,
                },
                managedBlueprint && token
                  ? {
                      body: {
                        approvedBlueprint: managedBlueprint,
                        executionToken: token,
                        workspaceSources,
                      },
                    }
                  : { body: { chatOnly: true } },
              );
              return;
            } catch (error) {
              if (managedBlueprint) {
                executionPolicy.revoke();
                try {
                  transitionHarness('failed', { detail: `Automatic repair failed: ${(error as Error).message}` });
                } catch {
                  // ignore
                }
              }
              validationState.set({ status: 'failed', detail: `Automatic repair failed: ${(error as Error).message}` });
            }
          }

          if (managedBlueprint) {
            executionPolicy.revoke();
            try {
              transitionHarness('failed', { detail: result.error || 'Build validation failed.' });
            } catch {
              // ignore
            }
          }

          validationState.set({ status: 'failed', detail: result.error || 'Build validation failed' });

          return;
        }

        repairAttemptsRef.current = 0;
        streamRecoveryAttemptsRef.current = 0;
        validationState.set({ status: 'checking', detail: 'Saving working checkpoint…' });

        try {
          await runActivityStep(
            message.id,
            'checkpoint:save',
            'Saving working checkpoint',
            async () => {
              await historySave;

              const database = await dbPromise;
              const projectId =
                chatId.get() ||
                workbenchStore.firstArtifact?.id ||
                workbenchStore.artifactIdList[0] ||
                'default_project';

              await saveCheckpoint(database, await getWebContainer(), projectId, message.id);
            },
            'Working checkpoint saved',
          );
        } catch (error) {
          logger.warn('Non-fatal checkpoint save warning:', error);
        } finally {
          validationState.set({ status: 'passed', detail: 'Build verified' });
        }

        if (managedBlueprint) {
          executionPolicy.revoke();
          try {
            transitionHarness('verified', { detail: 'Build checks passed and a working checkpoint was saved.' });
          } catch {
            // ignore
          }
        }

        if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
          window.parent.postMessage(
            {
              type: 'thefortz-build-finished',
              mode,
              builtFiles,
              title: 'FortzAI build',
            },
            '*',
          );
        }

        workbenchStore.showWorkbench.set(true);
        workbenchStore.currentView.set('preview');
        window.dispatchEvent(new CustomEvent('fortz-play-while-building'));

        toast.success('🎮 Build verified — open Game to play!', {
          autoClose: 6000,
          position: 'top-right',
        });

        if (typeof window !== 'undefined' && 'Notification' in window) {
          try {
            if (Notification.permission === 'granted') {
              new Notification('FortzAI', { body: 'Your game build is ready to play!' });
            } else if (Notification.permission === 'default') {
              Notification.requestPermission().then((perm) => {
                if (perm === 'granted') {
                  new Notification('FortzAI', { body: 'Your game build is ready to play!' });
                }
              });
            }
          } catch (e) {}
        }
      },
      initialMessages,
      initialInput: Cookies.get(PROMPT_COOKIE_KEY) || '',
    });
    appendRef.current = append;
    latestMessagesRef.current = messages;

    const harnessWorkspaceIdRef = useRef<string>();

    if (!harnessWorkspaceIdRef.current) {
      harnessWorkspaceIdRef.current =
        chatId.get() || workbenchStore.firstArtifact?.id || `workspace-${crypto.randomUUID()}`;
    }

    const { requestPlan, approvePlan, cancelPlan, hasPendingClarification } = useCognitiveHarness({
      model,
      provider: provider.name,
      apiKeys,
      workspaceId: harnessWorkspaceIdRef.current,
      agentEngine,
      providerBaseUrl: (() => {
        try {
          const settings = JSON.parse(Cookies.get('providers') || '{}');
          return settings?.[provider.name]?.baseUrl || '';
        } catch {
          return '';
        }
      })(),
      conversationHistory: messages
        .filter((entry) => entry.role === 'user' || entry.role === 'assistant')
        .map((entry) => ({
          role: entry.role as 'user' | 'assistant',
          content: typeof entry.content === 'string' ? entry.content.slice(0, 12000) : '',
        }))
        .slice(-12),
      setMessages,
      append,
      onAgentProgress: () => scrollToBottomRef.current?.(false),
    });

    useEffect(() => {
      const handleImportedGame = (event: Event) => {
        const onCheckpointed = (event as CustomEvent<{ onCheckpointed?: () => void }>).detail?.onCheckpointed;
        const importedMessage: Message = {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: 'Uploaded HTML5 game opened in the Game iframe.',
        };
        const nextMessages = [...latestMessagesRef.current, importedMessage];
        latestMessagesRef.current = nextMessages;
        setMessages(nextMessages);
        void persistMessages(nextMessages, true).then(async () => {
          await workbenchStore.saveAllFiles();
          const database = await dbPromise;
          const projectId = currentChatId || workbenchStore.firstArtifact?.id || 'default_project';
          await saveCheckpoint(database, await getWebContainer(), projectId, importedMessage.id);
        }).catch((error) => console.warn('Could not checkpoint the imported game:', error)).finally(() => {
          onCheckpointed?.();
        });
      };

      window.addEventListener('thefortz-html5-game-imported', handleImportedGame);
      return () => window.removeEventListener('thefortz-html5-game-imported', handleImportedGame);
    }, [currentChatId, persistMessages, setMessages]);

    const pendingRuntimeErrorsRef = useRef<string[]>([]);

    useEffect(() => {
      pendingRuntimeErrorsRef.current = [];
    }, [currentChatId]);

    useEffect(() => {
      const handleRuntimeError = (event: Event) => {
        const message = String((event as CustomEvent<{ message?: string }>).detail?.message || '').trim();
        if (!message) return;
        const diagnostic = safeRuntimeDiagnostic(message);
        const pending = pendingRuntimeErrorsRef.current;
        if (!pending.includes(diagnostic) && pending.length < 3) pending.push(diagnostic);
      };

      window.addEventListener('fortz-runtime-game-error', handleRuntimeError);
      return () => window.removeEventListener('fortz-runtime-game-error', handleRuntimeError);
    }, []);

    const { enhancingPrompt, promptEnhanced, enhancePrompt, resetEnhancer } = usePromptEnhancer();
    const { parsedMessages, parseMessages } = useMessageParser();

    const TEXTAREA_MAX_HEIGHT = chatStarted ? 400 : 200;

    useEffect(() => {
      chatStore.setKey('started', initialMessages.length > 0);
    }, []);

    useEffect(() => {
      executionPolicy.registerHistory(
        initialMessages.filter((message) => message.role === 'assistant').map((message) => message.id),
      );
    }, [initialMessages]);

    useEffect(() => {
      parseMessages(messages, isLoading);

      if (!isLoading && messages.length > initialMessages.length) {
        void persistMessages(messages).catch((error) => console.warn('Auto save error:', error));
      }
    }, [messages, isLoading, parseMessages, persistMessages, initialMessages.length]);

    useEffect(() => {
      if (!initialMessages.length) {
        return;
      }

      let cancelled = false;
      const restoreVerifiedFiles = async () => {
        const database = await dbPromise;
        const projectId = chatId.get() || workbenchStore.firstArtifact?.id || 'default_project';

        const checkpoint = await getLatestCheckpoint(database, projectId);

        if (!checkpoint || initialMessages[initialMessages.length - 1]?.id !== checkpoint.messageId) {
          return;
        }

        await workbenchStore.waitForExecutionQueue();

        if (cancelled) {
          return;
        }

        const wc = await getWebContainer();
        await applyProjectSnapshot(wc, checkpoint.files);

        if (!cancelled) {
          workbenchStore.showRestoredCheckpoint(checkpoint.files);
        }
      };

      void restoreVerifiedFiles().catch((error) => console.warn('Could not reload working checkpoint:', error));

      return () => {
        cancelled = true;
      };
    }, [initialMessages]);

    const scrollTextArea = () => {
      const textarea = textareaRef.current;

      if (textarea) {
        textarea.scrollTop = textarea.scrollHeight;
      }
    };

    const abort = () => {
      clineControllerRef.current?.abort();
      clineControllerRef.current = undefined;
      setClineRunning(false);
      cancelPlan();
      stop();
      chatStore.setKey('aborted', true);
      workbenchStore.abortAllActions();
      workbenchStore.finishPendingActions();
    };

    useEffect(() => {
      const textarea = textareaRef.current;

      if (textarea) {
        textarea.style.height = 'auto';

        const scrollHeight = textarea.scrollHeight;

        textarea.style.height = `${Math.min(scrollHeight, TEXTAREA_MAX_HEIGHT)}px`;
        textarea.style.overflowY = scrollHeight > TEXTAREA_MAX_HEIGHT ? 'auto' : 'hidden';
      }
    }, [input, textareaRef]);

    const runAnimation = async () => {
      if (chatStarted) {
        return;
      }

      await Promise.all([
        animate('#examples', { opacity: 0, display: 'none' }, { duration: 0.1 }),
        animate('#intro', { opacity: 0, flex: 1 }, { duration: 0.2, ease: cubicEasingFn }),
      ]);

      chatStore.setKey('started', true);

      setChatStarted(true);
    };

    const sendMessage = async (_event: React.UIEvent, messageInput?: string) => {
      const _input = messageInput || input;

      if (
        !_input.trim() ||
        isLoading ||
        clineRunning ||
        validationState.get().status === 'checking' ||
        checkpointBusy.get() !== 'idle' ||
        harnessIsBusy(harnessState.get().phase)
      ) {
        return;
      }

      const pendingRuntimeErrors = pendingRuntimeErrorsRef.current.splice(0);
      const promptWithRuntimeContext = pendingRuntimeErrors.length
        ? `${_input}\n\n[Preview diagnostic captured before this prompt; it was not auto-repaired. Treat it as context only and follow the user's request. Do not modify game files unless this prompt asks for code changes.]\n${pendingRuntimeErrors.map((error) => `- ${error}`).join('\n')}`
        : _input;
      lastUserPromptRef.current = promptWithRuntimeContext;
      repairAttemptsRef.current = 0;
      const hasExistingProject = Object.keys(workbenchStore.files.get()).length > 0;
      const shouldPlan = hasPendingClarification() || shouldUseBuildPlanner(_input, agentMode, hasExistingProject);
      lastAgentModeRef.current = shouldPlan ? agentMode : 'chat';

      const auth = authStore.get();

      if (!auth.user) {
        if (typeof window !== 'undefined') {
          if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'thefortz-open-login' }, '*');
          } else {
            window.dispatchEvent(new CustomEvent('thefortz-open-login'));
          }
        }

        return;
      }

      chatStore.setKey('aborted', false);
      void runAnimation();

      if (shouldPlan) {
        const fileModifications = workbenchStore.getFileModifcations();
        void requestPlan(promptWithRuntimeContext, imageDataList);

        if (fileModifications !== undefined) {
          workbenchStore.resetAllFileModifications();
        }
      } else {
        const conversationalMessage: Message = {
          id: crypto.randomUUID(),
          role: 'user',
          content: _input,
          annotations: [{ type: 'studio-chat-only' }],
          ...(imageDataList.length
            ? {
                experimental_attachments: imageDataList.map((url) => ({
                  url,
                  contentType: /^data:(image\/[^;]+);/i.exec(url)?.[1] || 'image/png',
                })),
              }
            : {}),
        };

        const assistantId = crypto.randomUUID();
        const assistantMessage: Message = {
          id: assistantId,
          role: 'assistant',
          content: 'Connecting to Cline…',
          annotations: [{ type: 'studio-chat-only' }, { type: 'cline-agent' }],
        };
        setMessages((previous) => [...previous, conversationalMessage, assistantMessage]);

        const controller = new AbortController();
        clineControllerRef.current = controller;
        setClineRunning(true);
        let answer = '';
        let usageInfo = '';
        let progress = 'Inspecting project…';

        const updateClineReply = (content: string) => {
          setMessages((previous) =>
            previous.map((entry) => (entry.id === assistantId ? { ...entry, content } : entry)),
          );
        };

        void runClineAgent(
          {
            prompt: promptWithRuntimeContext,
            files: snapshotTextWorkspace(),
            readOnly: true,
            history: messages
              .filter(
                (entry) => (entry.role === 'user' || entry.role === 'assistant') && typeof entry.content === 'string',
              )
              .slice(-12)
              .map((entry) => ({
                role: entry.role as 'user' | 'assistant',
                content: String(entry.content).slice(0, 12000),
              })),
            previewErrors:
              validationState.get().status === 'failed'
                ? [
                    {
                      message: validationState
                        .get()
                        .detail.replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{12,})\b/gi, '[redacted]')
                        .replace(/([?&](?:api[_-]?key|token|secret)=)[^&\s]+/gi, '$1[redacted]')
                        .slice(-2000),
                    },
                  ]
                : [],
            provider: provider.name,
            model,
            apiKey: apiKeys[provider.name],
            baseUrl: (() => {
              try {
                return JSON.parse(Cookies.get('providers') || '{}')?.[provider.name]?.baseUrl || '';
              } catch {
                return '';
              }
            })(),
            systemContext: compileSystemContext(
              workbenchStore.files.get(),
              generatedAssets.get(),
              validationState.get(),
              { importedGame: workbenchStore.isImportedHtml5Game.get() },
            ),
          },
          {
            signal: controller.signal,
            onEvent: (event) => {
              if (event.type === 'status') {
                progress = String(event.payload?.message || 'Cline is working…').slice(0, 200);
                if (!answer) updateClineReply(progress);
              } else if (event.type === 'reasoning') {
                progress = 'Planning the next step…';
                if (!answer) updateClineReply(progress);
              } else if (event.type === 'tool_start') {
                const call = event.payload || {};
                progress = `${call.tool || 'Cline tool'}${call.input?.path ? ` · ${call.input.path}` : ''}…`;
                if (!answer) updateClineReply(progress);
              } else if (event.type === 'text') {
                answer += String(event.payload?.chunk || '');
                updateClineReply(answer);
              } else if (event.type === 'error') {
                progress = `Cline reported an error: ${String(event.payload?.error || 'unknown error')}`;
                if (!answer) updateClineReply(progress);
              } else if (event.type === 'usage') {
                const usage = event.payload || {};
                usageInfo = `Tokens · ${Number(usage.inputTokens) || 0} in / ${Number(usage.outputTokens) || 0} out`;
              }
            },
          },
        )
          .then((result) => {
            const finalText = answer || String(result.payload?.summary || 'Cline completed the response.');
            const finalAnswer = usageInfo ? `${finalText}\n\n_${usageInfo}_` : finalText;
            updateClineReply(finalAnswer);
            void persistMessages(
              [...messages, conversationalMessage, { ...assistantMessage, content: finalAnswer }],
              true,
            ).catch((error) => console.warn('Cline chat save error:', error));
          })
          .catch((error: unknown) => {
            if ((error as Error)?.name !== 'AbortError') {
              const detail = error instanceof Error ? error.message : 'Cline Agent request failed.';
              updateClineReply(`Cline could not complete this request.\n\n${detail}`);
            }
          })
          .finally(() => {
            if (clineControllerRef.current === controller) clineControllerRef.current = undefined;
            setClineRunning(false);
          });
      }

      setInput('');
      Cookies.remove(PROMPT_COOKIE_KEY);
      setUploadedFiles([]);
      setImageDataList([]);
      resetEnhancer();
      textareaRef.current?.blur();
    };

    /**
     * Handles the change event for the textarea and updates the input state.
     * @param event - The change event from the textarea.
     */
    const onTextareaChange = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
      handleInputChange(event);
    };

    /**
     * Debounced function to cache the prompt in cookies.
     * Caches the trimmed value of the textarea input after a delay to optimize performance.
     */
    const debouncedCachePrompt = useCallback(
      debounce((event: React.ChangeEvent<HTMLTextAreaElement>) => {
        const trimmedValue = event.target.value.trim();
        Cookies.set(PROMPT_COOKIE_KEY, trimmedValue, { expires: 30 });
      }, 1000),
      [],
    );

    const [messageRef, scrollRef, scrollToBottom] = useSnapScroll(isLoading || clineRunning || harnessBusy);
    scrollToBottomRef.current = scrollToBottom;

    useEffect(() => {
      if (messages.length > 0) {
        scrollToBottom(true);
      }
    }, [messages.length, scrollToBottom]);

    useEffect(() => {
      const storedApiKeys = Cookies.get('apiKeys');

      if (storedApiKeys) {
        try {
          setApiKeys(JSON.parse(storedApiKeys));
        } catch {
          /* ignore bad cookie */
        }
      }

      const onKeysUpdated = (event: Event) => {
        const detail = (event as CustomEvent<Record<string, string>>).detail;
        if (detail && typeof detail === 'object') {
          setApiKeys(detail);
        }
      };

      window.addEventListener('thefortz-api-keys-updated', onKeysUpdated);
      return () => window.removeEventListener('thefortz-api-keys-updated', onKeysUpdated);
    }, []);

    const handleModelChange = (newModel: string) => {
      setModel(newModel);
      Cookies.set('selectedModel', newModel, { expires: 30 });
    };

    const handleProviderChange = (newProvider: ProviderInfo) => {
      setProvider(newProvider);
      Cookies.set('selectedProvider', newProvider.name, { expires: 30 });
    };

    const displayMessages = useMemo(() => {
      return messages.map((message, i) => {
        if (message.role === 'user') {
          return message;
        }

        const parsed = parsedMessages[i];

        // While streaming, keep showing prior parsed content rather than flashing empty/raw dumps.
        const raw = typeof message.content === 'string' ? message.content : '';
        const hasArtifactTags =
          raw.includes('<boltArtifact') ||
          raw.includes('[boltArtifact') ||
          raw.includes('<boltAction') ||
          raw.includes('[boltAction') ||
          raw.includes('__boltArtifact__');

        const content =
          typeof parsed === 'string' && parsed.length > 0
            ? parsed
            : hasArtifactTags
              ? parsed || `<div class="__boltArtifact__" data-message-id="${message.id}"></div>`
              : raw;

        return {
          ...message,
          content,
        };
      });
    }, [messages, parsedMessages]);

    return (
      <BaseChat
        ref={animationScope}
        textareaRef={textareaRef}
        input={input}
        showChat={showChat}
        chatStarted={chatStarted}
        isStreaming={isLoading || clineRunning || harnessBusy}
        enhancingPrompt={enhancingPrompt}
        promptEnhanced={promptEnhanced}
        sendMessage={sendMessage}
        model={model}
        setModel={handleModelChange}
        provider={provider}
        setProvider={handleProviderChange}
        providerList={activeProviders}
        messageRef={messageRef}
        scrollRef={scrollRef}
        handleInputChange={(e) => {
          onTextareaChange(e);
          debouncedCachePrompt(e);
        }}
        handleStop={abort}
        description={description}
        importChat={importChat}
        exportChat={exportChat}
        messages={displayMessages}
        enhancePrompt={() => {
          enhancePrompt(
            input,
            (input) => {
              setInput(input);
              scrollTextArea();
            },
            model,
            provider,
            apiKeys,
          );
        }}
        uploadedFiles={uploadedFiles}
        setUploadedFiles={setUploadedFiles}
        imageDataList={imageDataList}
        setImageDataList={setImageDataList}
        agentMode={agentMode}
        setAgentMode={setAgentMode}
        onApprovePlan={approvePlan}
        onCancelPlan={cancelPlan}
        onClarificationSubmit={(answer) => void sendMessage({} as React.UIEvent, answer)}
      />
    );
  },
);
