import type { Message } from 'ai';
import { useStore } from '@nanostores/react';
import React, { lazy, Suspense, type RefCallback, useEffect, useState } from 'react';
import { ClientOnly } from 'remix-utils/client-only';
import { Menu } from '~/components/sidebar/Menu.client';
import { IconButton } from '~/components/ui/IconButton';
import { classNames } from '~/utils/classNames';
import { MODEL_LIST, PROVIDER_LIST, initializeModelList, type StudioAgentMode } from '~/utils/constants';
import { Messages } from './Messages.client';
import { SendButton } from './SendButton.client';
import Cookies from 'js-cookie';
import * as Tooltip from '@radix-ui/react-tooltip';

import styles from './BaseChat.module.scss';
import { ExportChatButton } from '~/components/chat/chatExportAndImport/ExportChatButton';
import { toast } from 'react-toastify';

import { workbenchStore } from '~/lib/stores/workbench';
import useViewport from '~/lib/hooks';

import { isSidebarOpen, isGalleryOpen } from '~/lib/stores/sidebar';
import { authStore, isAuthModalOpen, checkAuthSession } from '~/lib/auth/appwrite';


import FilePreview from './FilePreview';
import { AiWorkingGif } from './AiWorkingGif';
import { ModelSelector } from '~/components/chat/ModelSelector';
import { SpeechRecognitionButton } from '~/components/chat/SpeechRecognition';
import type { IProviderSetting, ProviderInfo } from '~/types/model';
import { validationState } from '~/lib/runtime/build-validator';
import { harnessState, harnessIsBusy } from '~/lib/stores/harness';

import { StudioStartHub, StudioStartHubStyles, StudioKeyPopup, persistApiKeys, type StudioStartMode } from './StudioStartHub';
import { StudioAnalytics } from './StudioAnalytics';
import DotsBackground from './DotsBackground';

const Workbench = lazy(() =>
  import('~/components/workbench/Workbench.client').then((module) => ({ default: module.Workbench })),
);

/*
 * Dialogs are opened by the user, so they stay out of the start-up bundle.
 * Settings alone drags in every provider tab and its model catalogue.
 */
const SettingsWindow = lazy(() =>
  import('~/components/settings/SettingsWindow').then((module) => ({ default: module.SettingsWindow })),
);
const CommunityGalleryModal = lazy(() =>
  import('~/components/gallery/CommunityGalleryModal').then((module) => ({ default: module.CommunityGalleryModal })),
);
const AppwriteAuthModal = lazy(() =>
  import('~/components/auth/AppwriteAuthModal').then((module) => ({ default: module.AppwriteAuthModal })),
);
const GameImportModal = lazy(() =>
  import('./GameImportModal').then((module) => ({ default: module.GameImportModal })),
);

const TEXTAREA_MIN_HEIGHT = 70;

interface BaseChatProps {
  textareaRef?: React.RefObject<HTMLTextAreaElement> | undefined;
  messageRef?: RefCallback<HTMLDivElement> | undefined;
  scrollRef?: RefCallback<HTMLDivElement> | undefined;
  showChat?: boolean;
  chatStarted?: boolean;
  isStreaming?: boolean;
  messages?: Message[];
  description?: string;
  enhancingPrompt?: boolean;
  promptEnhanced?: boolean;
  input?: string;
  model?: string;
  setModel?: (model: string) => void;
  provider?: ProviderInfo;
  setProvider?: (provider: ProviderInfo) => void;
  providerList?: ProviderInfo[];
  handleStop?: () => void;
  sendMessage?: (event: React.UIEvent, messageInput?: string) => void;
  handleInputChange?: (event: React.ChangeEvent<HTMLTextAreaElement>) => void;
  enhancePrompt?: () => void;
  importChat?: (description: string, messages: Message[]) => Promise<void>;
  exportChat?: () => void;
  uploadedFiles?: File[];
  setUploadedFiles?: (files: File[]) => void;
  imageDataList?: string[];
  setImageDataList?: (dataList: string[]) => void;
  agentMode?: StudioAgentMode;
  setAgentMode?: (mode: StudioAgentMode) => void;
  onApprovePlan?: () => void;
  onCancelPlan?: () => void;
  onClarificationSubmit?: (answer: string) => void;
}

export const BaseChat = React.forwardRef<HTMLDivElement, BaseChatProps>(
  (
    {
      textareaRef,
      messageRef,
      scrollRef,
      showChat = true,
      chatStarted = false,
      isStreaming = false,
      model,
      setModel,
      provider,
      setProvider,
      providerList,
      input = '',
      enhancingPrompt,
      handleInputChange,
      promptEnhanced,
      enhancePrompt,
      sendMessage,
      handleStop,
      importChat,
      exportChat,
      uploadedFiles = [],
      setUploadedFiles,
      imageDataList = [],
      setImageDataList,
      messages,
      agentMode = 'auto',
      setAgentMode,
      onApprovePlan,
      onCancelPlan,
      onClarificationSubmit,
    },
    ref,
  ) => {
    const TEXTAREA_MAX_HEIGHT = chatStarted ? 400 : 200;
    const validation = useStore(validationState);
    const harness = useStore(harnessState);
    const isVerifying = validation.status === 'checking';
    const isAgentBusy = harnessIsBusy(harness.phase);
    const canStopAgent = isStreaming || ['planning', 'preparing-assets', 'editing'].includes(harness.phase);
    // "AI working" banner: visible after planning ends until the run settles.
    const showWorkingGif = ['preparing-assets', 'editing', 'verifying'].includes(harness.phase);
    // Cookies only exist client-side. Start from the same empty value during
    // SSR and hydrate them in the effect below to avoid React #418 mismatches.
    const [apiKeys, setApiKeys] = useState<Record<string, string>>({});
    const [modelList, setModelList] = useState(MODEL_LIST);
    const [isListening, setIsListening] = useState(false);
    const [recognition, setRecognition] = useState<any>(null);
    const [transcript, setTranscript] = useState('');
    const [isSettingsOpen, setIsSettingsOpen] = useState(false);

    // Use safe SSR defaults; real values are hydrated client-side via useEffect
    const [sidebarOpen, setSidebarOpen] = useState(true);
    const [galleryOpen, setGalleryOpen] = useState(false);
    const [gameImportOpen, setGameImportOpen] = useState(false);
    const [keyPopupOpen, setKeyPopupOpen] = useState(false);
    const [startMode, setStartMode] = useState<StudioStartMode>('hub');
    const [showWorkbench, setShowWorkbench] = useState(false);
    const [auth, setAuth] = useState<{ user: any }>({ user: null });
    const isSmallViewport = useViewport(768);

    useEffect(() => {
      // Subscribe to nanostores after hydration to avoid SSR mismatch (#418/#425)
      setSidebarOpen(isSidebarOpen.get());
      setGalleryOpen(isGalleryOpen.get());
      setShowWorkbench(workbenchStore.showWorkbench.get());
      setAuth(authStore.get());

      const unsubSidebar = isSidebarOpen.subscribe((v) => setSidebarOpen(v));
      const unsubGallery = isGalleryOpen.subscribe((v) => setGalleryOpen(v));
      const unsubWorkbench = workbenchStore.showWorkbench.subscribe((v) => setShowWorkbench(v));
      const unsubAuth = authStore.subscribe((v) => setAuth(v));

      // Kick off auth session check (client-only)
      checkAuthSession();

      return () => {
        unsubSidebar();
        unsubGallery();
        unsubWorkbench();
        unsubAuth();
      };
    }, []);

    // Sidebar buttons (Dashboard / Upload / Build Here / CLI) drive the start hub.
    useEffect(() => {
      const onStart = (event: Event) => {
        const mode = (event as CustomEvent<string>).detail;

        if (mode === 'upload') {
          setStartMode('hub');
          setGameImportOpen(true);

          return;
        }

        if (mode === 'hub' || mode === 'build' || mode === 'cli' || mode === 'analytics') {
          setStartMode(mode as StudioStartMode);
        }
      };

      window.addEventListener('thefortz-studio-start', onStart);

      return () => window.removeEventListener('thefortz-studio-start', onStart);
    }, []);

    const FORTZ_PROMPT_COST = 10;

    // Safe initializer: never read localStorage during SSR
    const [fortzBalance, setFortzBalance] = useState<number>(100);

    // Read persisted balance from localStorage after client hydration
    useEffect(() => {
      const saved = localStorage.getItem('thefortz_fortz_balance');

      if (saved !== null) {
        const parsed = parseInt(saved, 10);

        if (!isNaN(parsed)) {
          setFortzBalance(parsed);
        }
      } else {
        localStorage.setItem('thefortz_fortz_balance', '100');
      }
    }, []);

    // Update balance when Appwrite user profile changes
    useEffect(() => {
      if (auth.user?.prefs?.fortz_balance !== undefined) {
        const userBal = auth.user.prefs.fortz_balance;

        if (typeof userBal === 'number') {
          setFortzBalance(userBal);
          localStorage.setItem('thefortz_fortz_balance', String(userBal));
        }
      }
    }, [auth.user]);

    /*
     * Parent bridge: thefortz.me can ask the Studio to open its own game
     * import box (the Lobby's upload icon navigates here first, then signals
     * this). Only a bare modal toggle — nothing sensitive — so a loose origin
     * check is sufficient.
     */
    useEffect(() => {
      const onMessage = (event: MessageEvent) => {
        if (event.data?.type === 'fortz-open-upload') {
          setGameImportOpen(true);
        }
      };

      window.addEventListener('message', onMessage);
      return () => window.removeEventListener('message', onMessage);
    }, []);

    useEffect(() => {
      console.log(transcript);
    }, [transcript]);

    useEffect(() => {
      // Load API keys from cookies on component mount
      try {
        const storedApiKeys = Cookies.get('apiKeys');

        if (storedApiKeys) {
          const parsedKeys = JSON.parse(storedApiKeys);

          if (typeof parsedKeys === 'object' && parsedKeys !== null) {
            setApiKeys(parsedKeys);
          }
        }
      } catch (error) {
        console.error('Error loading API keys from cookies:', error);

        // Clear invalid cookie data
        Cookies.remove('apiKeys');
      }

      const onKeysUpdated = (event: Event) => {
        const detail = (event as CustomEvent<Record<string, string>>).detail;
        if (detail && typeof detail === 'object') {
          setApiKeys(detail);
        }
      };
      window.addEventListener('thefortz-api-keys-updated', onKeysUpdated);

      let providerSettings: Record<string, IProviderSetting> | undefined = undefined;

      try {
        const savedProviderSettings = Cookies.get('providers');

        if (savedProviderSettings) {
          const parsedProviderSettings = JSON.parse(savedProviderSettings);

          if (typeof parsedProviderSettings === 'object' && parsedProviderSettings !== null) {
            providerSettings = parsedProviderSettings;
          }
        }
      } catch (error) {
        console.error('Error loading Provider Settings from cookies:', error);

        // Clear invalid cookie data
        Cookies.remove('providers');
      }

      initializeModelList(providerSettings).then((modelList) => {
        setModelList(modelList);
      });

      if (typeof window !== 'undefined' && ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window)) {
        const SpeechRecognitionAPI = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        const recognitionInstance = new SpeechRecognitionAPI();
        recognitionInstance.continuous = true;
        recognitionInstance.interimResults = true;

        recognitionInstance.onresult = (event: any) => {
          const transcript = Array.from(event.results)
            .map((result: any) => result[0])
            .map((result: any) => result.transcript)
            .join('');

          setTranscript(transcript);

          if (handleInputChange) {
            const syntheticEvent = {
              target: { value: transcript },
            } as React.ChangeEvent<HTMLTextAreaElement>;
            handleInputChange(syntheticEvent);
          }
        };

        recognitionInstance.onerror = (event: any) => {
          console.error('Speech recognition error:', event.error);
          setIsListening(false);
        };

        setRecognition(recognitionInstance);
      }

      return () => {
        window.removeEventListener('thefortz-api-keys-updated', onKeysUpdated);
      };
    }, []);

    const startListening = () => {
      if (recognition) {
        recognition.start();
        setIsListening(true);
      }
    };

    const stopListening = () => {
      if (recognition) {
        recognition.stop();
        setIsListening(false);
      }
    };

    const handleSendMessage = (event: React.UIEvent, messageInput?: string) => {
      const text = messageInput || input;

      if (!text || !text.trim()) {
        return;
      }

      const currentAuth = authStore.get();

      if (!currentAuth.user) {
        toast.info('🔒 Please sign in on thefortz.me to start building your game!');

        if (typeof window !== 'undefined') {
          if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'thefortz-open-login' }, '*');
          } else {
            window.dispatchEvent(new CustomEvent('thefortz-open-login'));
          }
        }

        return;
      }

      // Own-AI gate: the built-in model was removed. Users must connect their
      // own AI (provider API key) before any chat can be sent.
      const needsOwnKey = provider && !['Ollama', 'LMStudio'].includes(provider.name);

      if (needsOwnKey && !apiKeys[provider.name]) {
        // Popup key box instead of a dead end: the prompt unlocks as soon as
        // the key is saved.
        setKeyPopupOpen(true);
        return;
      }

      if (fortzBalance < FORTZ_PROMPT_COST) {
        toast.error('⚠️ Insufficient balance to send prompt (requires 10F).');
        return;
      }

      // Deduct Fortz prompt cost
      const newBalance = Math.max(0, fortzBalance - FORTZ_PROMPT_COST);
      setFortzBalance(newBalance);

      if (typeof window !== 'undefined') {
        localStorage.setItem('thefortz_fortz_balance', String(newBalance));

        try {
          const rawAuth = localStorage.getItem('fortz_auth_v2');

          if (rawAuth) {
            const authObj = JSON.parse(rawAuth);
            authObj.fortz = newBalance;
            localStorage.setItem('fortz_auth_v2', JSON.stringify(authObj));
            window.dispatchEvent(new CustomEvent('fortz-auth-updated'));
          }
        } catch (e) {}
        window.dispatchEvent(new CustomEvent('thefortz-balance-updated', { detail: { balance: newBalance } }));

        if (window.parent && window.parent !== window) {
          window.parent.postMessage(
            { type: 'thefortz-balance-deducted', cost: FORTZ_PROMPT_COST, balance: newBalance },
            '*',
          );
        }
      }

      toast.info(`🪙 -${FORTZ_PROMPT_COST} Fortz • Balance: ${newBalance} Fortz`, { autoClose: 3500 });

      if (sendMessage) {
        sendMessage(event, messageInput);

        if (recognition) {
          recognition.abort(); // Stop current recognition
          setTranscript(''); // Clear transcript
          setIsListening(false);

          // Clear the input by triggering handleInputChange with empty value
          if (handleInputChange) {
            const syntheticEvent = {
              target: { value: '' },
            } as React.ChangeEvent<HTMLTextAreaElement>;
            handleInputChange(syntheticEvent);
          }
        }
      }
    };

    const handleSelectTemplate = (templatePrompt: string, reference?: { dataUrl: string; file: File }) => {
      if (reference && imageDataList.length >= 4) {
        toast.error('You can attach up to four reference images. Remove one to use this game image.');
        return;
      }

      setStartMode('build');

      if (handleInputChange) {
        const syntheticEvent = {
          target: { value: templatePrompt },
        } as React.ChangeEvent<HTMLTextAreaElement>;
        handleInputChange(syntheticEvent);
      }

      if (reference) {
        setUploadedFiles?.([...uploadedFiles, reference.file]);
        setImageDataList?.([...imageDataList, reference.dataUrl]);
      }

      if (textareaRef?.current) {
        textareaRef.current.focus();
        textareaRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    };

    const handleApiKeyChange = (providerName: string, key: string) => {
      const next = { ...apiKeys, [providerName]: key };
      setApiKeys(next);
      persistApiKeys(next);
    };

    const handleFileUpload = () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';

      input.onchange = async (e) => {
        const file = (e.target as HTMLInputElement).files?.[0];

        if (file) {
          const reader = new FileReader();

          reader.onload = (e) => {
            const base64Image = e.target?.result as string;
            setUploadedFiles?.([...uploadedFiles, file]);
            setImageDataList?.([...imageDataList, base64Image]);
          };
          reader.readAsDataURL(file);
        }
      };

      input.click();
    };

    const handlePaste = async (e: React.ClipboardEvent) => {
      const items = e.clipboardData?.items;

      if (!items) {
        return;
      }

      for (const item of items) {
        if (item.type.startsWith('image/')) {
          e.preventDefault();

          const file = item.getAsFile();

          if (file) {
            const reader = new FileReader();

            reader.onload = (e) => {
              const base64Image = e.target?.result as string;
              setUploadedFiles?.([...uploadedFiles, file]);
              setImageDataList?.([...imageDataList, base64Image]);
            };
            reader.readAsDataURL(file);
          }

          break;
        }
      }
    };

    const isWorkbenchActive = showWorkbench && !isSmallViewport;
    const sidebarWidth = sidebarOpen ? 232 : 54;
    const chatCompactWidth = 420;

    const baseChat = (
      <div
        ref={ref}
        className={classNames(styles.BaseChat, 'relative flex h-full w-full overflow-hidden')}
        data-chat-visible="true"
        style={
          {
            '--sidebar-width': `${sidebarWidth}px`,
            '--chat-compact-width': `${chatCompactWidth}px`,
            '--workbench-inner-width': isSmallViewport
              ? '100%'
              : `calc(100% - ${sidebarWidth}px - ${chatCompactWidth}px - 1.1rem)`,
            '--workbench-left': isSmallViewport ? '0px' : `${sidebarWidth + chatCompactWidth + 6}px`,
          } as React.CSSProperties
        }
      >
        <ClientOnly>{() => <Menu />}</ClientOnly>
        <div
          className={classNames(
            'flex flex-row overflow-hidden w-full h-full transition-[padding] duration-200 ease-in-out',
            sidebarOpen ? 'pl-[200px]' : 'pl-[54px]',
          )}
        >
          <div
            className={classNames(
              styles.Chat,
              'z-chat flex flex-col h-full min-h-0 relative transition-[width,max-width] duration-200 ease-in-out',
              isWorkbenchActive
                ? 'w-[420px] max-w-[420px] min-w-[420px] flex-shrink-0 border-r border-purple-500/20 overflow-hidden'
                : chatStarted
                  ? 'w-full flex-grow overflow-hidden'
                  : 'w-full flex-grow overflow-y-auto',
            )}
          >
            <div
              className={classNames('pt-2 px-2 sm:px-4 flex-1 flex flex-col min-h-0 overflow-hidden', {
                'h-full': isWorkbenchActive || chatStarted || startMode === 'analytics',
                'justify-end': isWorkbenchActive && !chatStarted,
                'justify-center items-center my-auto pb-6 sm:pb-10':
                  !chatStarted && !isWorkbenchActive && startMode !== 'analytics',
              })}
            >
              <ClientOnly>
                {() => {
                  return chatStarted ? (
                    <Messages
                      ref={messageRef}
                      className={classNames(
                        'flex flex-col w-full flex-1 min-h-0 overflow-y-auto pb-4 mx-auto z-1',
                        isWorkbenchActive ? 'max-w-full px-1' : 'max-w-[52rem]',
                      )}
                      messages={messages}
                      isStreaming={isStreaming}
                      onApprovePlan={onApprovePlan}
                      onCancelPlan={onCancelPlan}
                      onClarificationSubmit={onClarificationSubmit}
                    />
                  ) : null;
                }}
              </ClientOnly>

              {isWorkbenchActive && (!chatStarted || !messages?.length) && (
                <div className="flex flex-1 flex-col items-center justify-center px-6 text-center text-purple-200">
                  <div className="mb-3 grid h-12 w-12 place-items-center rounded-2xl border border-purple-500/30 bg-purple-900/40 text-purple-300">
                    <span className="i-ph:chat-circle-dots text-2xl text-purple-300" aria-hidden="true" />
                  </div>
                  <h2 className="text-base font-semibold text-purple-100">Chat with your game agent</h2>
                  <p className="mt-1 max-w-xs text-xs leading-5 text-purple-300/70">
                    Describe a game or ask for a change. Your workspace stays open while you chat.
                  </p>
                </div>
              )}

              {!chatStarted && !isWorkbenchActive && (
                <div
                  className="w-full mx-auto px-2 sm:px-0 mb-2.5"
                  style={{
                    // The start hub and analytics fill the whole area right of the sidebar.
                    maxWidth: startMode === 'hub' || startMode === 'analytics' ? '100%' : '52rem',
                    height: startMode === 'analytics' ? '100%' : undefined,
                    minHeight: 0,
                    position: 'relative',
                    zIndex: 1,
                    // A clear gap between the sidebar and the analytics workspace.
                    paddingLeft: startMode === 'analytics' ? 18 : undefined,
                  }}
                >
                  {startMode === 'hub' ? <DotsBackground /> : null}
                  <StudioStartHubStyles />
                  {startMode === 'analytics' ? <StudioAnalytics /> : (
                  <StudioStartHub
                    mode={startMode}
                    onModeChange={setStartMode}
                    onUpload={() => setGameImportOpen(true)}
                    provider={provider}
                    apiKeys={apiKeys}
                    onApiKeyChange={handleApiKeyChange}
                    onOpenSettings={() => setIsSettingsOpen(true)}
                    buildComposer={
                      startMode === 'build' || startMode === 'hub' ? (
                        <div className="mt-1">
                          <FilePreview
                            files={uploadedFiles}
                            imageDataList={imageDataList}
                            onRemove={(index) => {
                              setUploadedFiles?.(uploadedFiles.filter((_, i) => i !== index));
                              setImageDataList?.(imageDataList.filter((_, i) => i !== index));
                            }}
                          />
                          <AiWorkingGif visible={showWorkingGif} className="mb-2" />
                          <div className={classNames(styles.Composer, 'group/inputbox relative')}>
                            <textarea
                              ref={textareaRef}
                              className={classNames(
                                'w-full pl-4 pt-3.5 pb-2 pr-16 focus:outline-none resize-none text-purple-50 placeholder-purple-200/45 bg-transparent text-sm sm:text-[14px]',
                                'transition-all duration-200',
                              )}
                              onKeyDown={(event) => {
                                if (event.nativeEvent.isComposing) return;
                                if (event.key === 'Enter') {
                                  if (event.shiftKey) return;
                                  event.preventDefault();
                                  if (isStreaming || isVerifying || isAgentBusy) return;
                                  handleSendMessage?.(event);
                                }
                              }}
                              value={input}
                              onChange={(event) => handleInputChange?.(event)}
                              onPaste={handlePaste}
                              style={{
                                minHeight: TEXTAREA_MIN_HEIGHT,
                                maxHeight: TEXTAREA_MAX_HEIGHT,
                              }}
                              placeholder="Describe the game you want to build…"
                              aria-label="Message the game agent"
                              translate="no"
                            />
                            <ClientOnly>
                              {() => (
                                <SendButton
                                  show={input.length > 0 || canStopAgent || uploadedFiles.length > 0}
                                  isStreaming={canStopAgent}
                                  disabled={
                                    (isVerifying && !canStopAgent) ||
                                    ((!providerList || providerList.length === 0) && !canStopAgent)
                                  }
                                  onClick={(event) => {
                                    if (canStopAgent) {
                                      handleStop?.();
                                      return;
                                    }
                                    if (input.length > 0 || uploadedFiles.length > 0) {
                                      handleSendMessage?.(event);
                                    }
                                  }}
                                />
                              )}
                            </ClientOnly>
                            <div className={styles.ComposerToolbar}>
                              <div className="flex gap-1 items-center flex-wrap min-w-0">
                                <IconButton
                                  title="Upload file"
                                  className="transition-all text-sky-100/85 hover:text-white hover:bg-white/10"
                                  onClick={() => handleFileUpload()}
                                >
                                  <div className="i-ph:paperclip text-xl"></div>
                                </IconButton>
                                <IconButton
                                  title="Configure AI & Providers"
                                  className="transition-all text-sky-100/85 hover:text-white hover:bg-white/10"
                                  onClick={() => setIsSettingsOpen(true)}
                                >
                                  <div className="i-ph:gear-six text-xl text-sky-100/85 group-hover:text-white" />
                                </IconButton>
                                <div
                                  className={styles.ModelBadge}
                                  title={`Active model: ${model || 'none — connect your own AI in Settings'}`}
                                >
                                  <span className="i-ph:cpu" aria-hidden="true" />
                                  <span>{model || 'Connect your AI'}</span>
                                </div>
                              </div>
                              <div className="flex items-center gap-2 text-xs text-sky-100/85 select-none">
                                <span
                                  style={{ borderRadius: 0 }}
                                  className="px-2 py-0.5 font-mono font-bold bg-amber-300/10 border border-amber-200/30 text-amber-200 flex items-center gap-1.5"
                                  title="10 FortzCoins per prompt"
                                >
                                  <img src="/fortz-coin.png" alt="FortzCoin" className="w-4 h-4 object-contain" />
                                  <span>10</span>
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      ) : null
                    }
                  />
                  )}
                </div>
              )}

              {(chatStarted || isWorkbenchActive) && (
              <div
                className={classNames(
                  'sticky bottom-0 relative w-full mx-auto z-prompt mb-0 px-2 sm:px-0 transition-all duration-300 flex-shrink-0',
                  {
                    'mt-auto': isWorkbenchActive && !chatStarted,
                  },
                )}
                style={{
                  maxWidth: isWorkbenchActive ? '100%' : '52rem',
                }}
              >
                <FilePreview
                  files={uploadedFiles}
                  imageDataList={imageDataList}
                  onRemove={(index) => {
                    setUploadedFiles?.(uploadedFiles.filter((_, i) => i !== index));
                    setImageDataList?.(imageDataList.filter((_, i) => i !== index));
                  }}
                />

                <AiWorkingGif visible={showWorkingGif} className="mb-2" />

                <div className={classNames(styles.Composer, 'group/inputbox relative')}>
                  <textarea
                    ref={textareaRef}
                    className={classNames(
                      'w-full pl-4 pt-3.5 pb-2 pr-16 focus:outline-none resize-none text-purple-50 placeholder-purple-200/45 bg-transparent text-sm sm:text-[14px]',
                      'transition-all duration-200',
                    )}
                    onDragEnter={(e) => {
                      e.preventDefault();
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                    }}
                    onDragLeave={(e) => {
                      e.preventDefault();
                    }}
                    onDrop={(e) => {
                      e.preventDefault();

                      const files = Array.from(e.dataTransfer.files);
                      files.forEach((file) => {
                        if (file.type.startsWith('image/')) {
                          const reader = new FileReader();

                          reader.onload = (e) => {
                            const base64Image = e.target?.result as string;
                            setUploadedFiles?.([...uploadedFiles, file]);
                            setImageDataList?.([...imageDataList, base64Image]);
                          };
                          reader.readAsDataURL(file);
                        }
                      });
                    }}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) {
                        return;
                      }

                      if (event.key === 'Enter') {
                        if (event.shiftKey) {
                          return;
                        }

                        event.preventDefault();

                        if (isStreaming || isVerifying || isAgentBusy) {
                          return;
                        }

                        handleSendMessage?.(event);
                      }
                    }}
                    value={input}
                    onChange={(event) => {
                      handleInputChange?.(event);
                    }}
                    onPaste={handlePaste}
                    style={{
                      minHeight: chatStarted ? 56 : TEXTAREA_MIN_HEIGHT,
                      maxHeight: TEXTAREA_MAX_HEIGHT,
                    }}
                    placeholder={
                      chatStarted
                        ? 'Ask for a change, a new level, or a fix…'
                        : 'Describe the game you want to build…'
                    }
                    aria-label="Message the game agent"
                    translate="no"
                  />
                  <ClientOnly>
                    {() => (
                      <SendButton
                        show={input.length > 0 || canStopAgent || uploadedFiles.length > 0}
                        isStreaming={canStopAgent}
                        disabled={
                          (isVerifying && !canStopAgent) ||
                          ((!providerList || providerList.length === 0) && !canStopAgent)
                        }
                        onClick={(event) => {
                          if (canStopAgent) {
                            handleStop?.();
                            return;
                          }

                          if (input.length > 0 || uploadedFiles.length > 0) {
                            handleSendMessage?.(event);
                          }
                        }}
                      />
                    )}
                  </ClientOnly>

                  <div className={styles.ComposerToolbar}>
                    <div className="flex gap-1 items-center flex-wrap min-w-0">
                      <IconButton
                        title="Upload file"
                        className="transition-all text-sky-100/85 hover:text-white hover:bg-white/10"
                        onClick={() => handleFileUpload()}
                      >
                        <div className="i-ph:paperclip text-xl"></div>
                      </IconButton>
                      <IconButton
                        title="Enhance prompt"
                        disabled={input.length === 0 || enhancingPrompt}
                        className={classNames(
                          'transition-all text-sky-100/85 hover:text-white hover:bg-white/10',
                          enhancingPrompt ? 'opacity-100' : '',
                          promptEnhanced ? 'text-sky-50 pr-1.5' : '',
                          promptEnhanced ? 'enabled:hover:bg-white/10' : '',
                        )}
                        onClick={() => enhancePrompt?.()}
                      >
                        {enhancingPrompt ? (
                          <>
                            <div className="i-svg-spinners:90-ring-with-bg text-fuchsia-300 text-xl animate-spin"></div>
                            <div className="ml-1.5 text-purple-100">Enhancing prompt...</div>
                          </>
                        ) : (
                          <>
                            <div className="i-bolt:stars text-xl text-fuchsia-300"></div>
                            {promptEnhanced && <div className="ml-1.5 text-purple-100">Prompt enhanced</div>}
                          </>
                        )}
                      </IconButton>

                      <SpeechRecognitionButton
                        isListening={isListening}
                        onStart={startListening}
                        onStop={stopListening}
                        disabled={isStreaming}
                      />
                      {chatStarted && <ClientOnly>{() => <ExportChatButton exportChat={exportChat} />}</ClientOnly>}

                      {/* Configure AI icon button */}
                      <IconButton
                        title="Configure AI & Providers"
                        className="transition-all text-sky-100/85 hover:text-white hover:bg-white/10"
                        onClick={() => setIsSettingsOpen(true)}
                      >
                        <div className="i-ph:gear-six text-xl text-sky-100/85 group-hover:text-white" />
                      </IconButton>

                      <div
                        className={styles.ModelBadge}
                        title={`Active model: ${model || 'none — connect your own AI in Settings'}`}
                      >
                        <span className="i-ph:cpu" aria-hidden="true" />
                        <span>{model || 'Connect your AI'}</span>
                      </div>
                      {!chatStarted && (
                        <button
                          onClick={() => {
                            const currentAuth = authStore.get();
                            if (!currentAuth.user) {
                              isAuthModalOpen.set(true);
                              return;
                            }
                            setGameImportOpen(true);
                          }}
                          className="flex items-center gap-2 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-emerald-400 shadow-[0_0_12px_rgba(34,197,94,0.42)] group-hover:bg-emerald-400"
                        >
                          <img src="/images/upload-cloud-icon.png" alt="" className="h-4 w-4 object-contain" />
                          <span>Upload</span>
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-xs text-sky-100/85 select-none">
                      <span
                        style={{ borderRadius: 0 }}
                        className="px-2 py-0.5 font-mono font-bold bg-amber-300/10 border border-amber-200/30 text-amber-200 flex items-center gap-1.5"
                        title="10 FortzCoins per prompt"
                      >
                        <img src="/fortz-coin.png" alt="FortzCoin" className="w-4 h-4 object-contain" />
                        <span>10</span>
                      </span>
                      {input.length > 3 && (
                        <>
                          <span className="text-sky-200/50">•</span>
                          <span className="text-[11px] text-sky-100/80">
                            <kbd className="kdb px-1.5 py-0.5 rounded-none bg-black/20 border border-sky-200/25 text-sky-50 font-mono">
                              Shift
                            </kbd>{' '}
                            +{' '}
                            <kbd className="kdb px-1.5 py-0.5 rounded-none bg-black/20 border border-sky-200/25 text-sky-50 font-mono">
                              Return
                            </kbd>{' '}
                            for new line
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
              )}
            </div>
          </div>
          <ClientOnly>
            {() =>
              showWorkbench ? (
                <Suspense
                  fallback={
                    <div className={styles.WorkspaceLoading} role="status" aria-live="polite">
                      <div className="grid h-12 w-12 place-items-center rounded-2xl border border-purple-500/30 bg-purple-950/60 text-purple-300 shadow-sm">
                        <span className="i-svg-spinners:90-ring-with-bg text-2xl" aria-hidden="true" />
                      </div>
                      <span className="text-purple-200">Opening your workspace…</span>
                    </div>
                  }
                >
                  <Workbench chatStarted={chatStarted} isStreaming={isStreaming} />
                </Suspense>
              ) : null
            }
          </ClientOnly>
        </div>
        <Suspense fallback={null}>
          <AppwriteAuthModal />
          <SettingsWindow
            open={isSettingsOpen}
            initialTab="providers"
            onClose={() => setIsSettingsOpen(false)}
            providerSelection={
              <ModelSelector
                key={provider?.name + ':' + modelList.length}
                model={model}
                setModel={setModel}
                modelList={modelList}
                provider={provider}
                setProvider={setProvider}
                providerList={providerList || PROVIDER_LIST}
                apiKeys={apiKeys}
              />
            }
          />
          <CommunityGalleryModal
            open={galleryOpen}
            onClose={() => isGalleryOpen.set(false)}
            onSelectPrompt={(prompt) => {
              handleSelectTemplate(prompt);
            }}
          />
          <GameImportModal open={gameImportOpen} onClose={() => setGameImportOpen(false)} />

          {/* Popup key box after Send when no AI key is saved yet. */}
          {keyPopupOpen && (!provider || !apiKeys[provider.name]) ? (
            <StudioKeyPopup
              provider={provider}
              apiKeys={apiKeys}
              onApiKeyChange={handleApiKeyChange}
              onOpenSettings={() => {
                setKeyPopupOpen(false);
                setIsSettingsOpen(true);
              }}
              onClose={() => setKeyPopupOpen(false)}
            />
          ) : null}
        </Suspense>
      </div>
    );

    return <Tooltip.Provider delayDuration={200}>{baseChat}</Tooltip.Provider>;
  },
);
