import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  Bot,
  Brain,
  Briefcase,
  Calculator,
  History,
  ListTodo,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Minus,
  Plus,
  Send,
  ShoppingBag,
  Sparkles,
  Square,
  Volume2,
  WifiOff,
  X,
} from 'lucide-react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import {
  addPlanStepDefaults,
} from '../utils/aiPlanHelpers';
import {
  deleteUserChatSession,
  deleteUserMemoryItem,
  deleteUserPlanById,
  deleteUserTaskById,
  fetchAiAuthStatus,
  fetchUserChats,
  fetchUserMemory,
  fetchUserPlans,
  fetchUserTasks,
  koreVoicePlayer,
  KorePlaybackStatus,
  saveUserChat,
  saveUserMemoryItem,
  saveUserPlan,
  saveUserTask,
  signInAiAccount,
  signOutAiAccount,
  signUpAiAccount,
  streamAiChatMessage,
  transcribeRecordedAudioBlob,
} from '../services/aiAssistantService';
import type {
  AiAssistantConfig,
  AiAssistantUiState,
  AiAuthUser,
  AiChatSession,
  AiMemoryItem,
  AiMode,
  AiPlan,
  AiPlanDraft,
  AiTask,
  BusinessConfig,
  CategoryCard,
  ChatMessage,
  ChatMessageProduct,
  Product,
  ProductBrand,
  ProductCategory,
} from '../types';
import { AiMessageRichCards } from './ai/AiMessageRichCards';
import {
  AiAccountAuthCard,
  AiChatsPanel,
  AiMemoryAndAccountPanel,
  AiPlansPanel,
  AiTasksPanel,
} from './ai/AiWorkspacePanels';

interface FloatingAiChatProps {
  products: Product[];
  categories: ProductCategory[];
  brands: ProductBrand[];
  config: BusinessConfig;
  aiAssistantConfig: AiAssistantConfig;
  onViewProduct?: (product: Product) => void;
  onAddToCart?: (
    product: Product,
    quantity?: number,
    selectedColor?: string,
    selectedSize?: string,
    selectedQuality?: string,
    selectedVariant?: string
  ) => void;
  onSelectCategory?: (categoryId: string) => void;
  onOpenPlanner?: () => void;
  onNavigate?: (path: string) => void;
}

type WorkspaceTab = 'chat' | 'chats' | 'plans' | 'tasks' | 'memory';

function createWelcomeMessage(aiAssistantConfig: AiAssistantConfig): ChatMessage {
  return {
    id: `welcome-${Date.now()}`,
    sender: 'assistant',
    text:
      aiAssistantConfig.welcomeMessage ||
      `Assalam-o-Alaikum! Welcome to Zafar Sarwar Traders.\nI'm your ZST AI Shopping & Personal Voice Assistant (English • Urdu • Roman Urdu). Ask me about sanitaryware, faucets, prices, delivery fees, action plans, budgets, or everyday questions.`,
    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    mode: 'website',
    suggestedReplies: [
      'Show latest faucets & mixers',
      'Estimate Lahore delivery fee',
      'Build a budget renovation plan',
      'Find free productivity tools',
    ],
  };
}

export const FloatingAiChat: React.FC<FloatingAiChatProps> = ({
  products,
  config,
  aiAssistantConfig,
  onViewProduct,
  onAddToCart,
  onSelectCategory,
  onOpenPlanner,
  onNavigate,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(1);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('chat');

  // Conversation state
  const [messages, setMessages] = useState<ChatMessage[]>(() => [
    createWelcomeMessage(aiAssistantConfig),
  ]);
  const [input, setInput] = useState('');
  const [selectedMode, setSelectedMode] = useState<AiMode | 'auto'>('auto');
  const [preferredLanguage, setPreferredLanguage] = useState<'auto' | 'en' | 'ur' | 'roman'>('auto');
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [conversationSummary, setConversationSummary] = useState<string>('');

  // Assistant UI State Machine
  const [uiState, setUiState] = useState<AiAssistantUiState>(() =>
    typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'idle'
  );
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);

  // Voice & Kore TTS state
  const [koreState, setKoreState] = useState<{
    status: KorePlaybackStatus;
    messageId: string | null;
    engine: string | null;
  }>({ status: 'idle', messageId: null, engine: null });
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [isListening, setIsListening] = useState(false);

  // Multi-user isolated state (Strictly tied to verified user UID)
  const [authUser, setAuthUser] = useState<AiAuthUser | null>(null);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  const [savedChats, setSavedChats] = useState<AiChatSession[]>([]);
  const [memories, setMemories] = useState<AiMemoryItem[]>([]);
  const [savedPlans, setSavedPlans] = useState<AiPlan[]>([]);
  const [tasks, setTasks] = useState<AiTask[]>([]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const recognitionRef = useRef<any>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const lastSendTsRef = useRef<number>(0);
  const activeUidRef = useRef<string | null>(null);

  // Offline / Online listeners
  useEffect(() => {
    const onOnline = () => setUiState((prev) => (prev === 'offline' ? 'idle' : prev));
    const onOffline = () => setUiState('offline');
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Subscribe to Kore playback state
  useEffect(() => {
    return koreVoicePlayer.subscribe((snap) => {
      setKoreState(snap);
      if (snap.status === 'playing' || snap.status === 'loading') {
        setUiState((prev) => (prev === 'generating' || prev === 'processing' ? prev : 'speaking'));
      } else if (snap.status === 'idle') {
        setUiState((prev) => (prev === 'speaking' ? 'idle' : prev));
      }
    });
  }, []);

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  useEffect(() => {
    if (isOpen && activeTab === 'chat') {
      scrollToBottom();
    }
  }, [messages, isOpen, activeTab, scrollToBottom]);

  // Strict User Isolation Workspace Loader / Resetter
  const resetWorkspaceForUserSwitch = useCallback(
    (nextUser: AiAuthUser | null) => {
      const prevUid = activeUidRef.current;
      const nextUid = nextUser?.id || null;
      if (prevUid !== nextUid) {
        koreVoicePlayer.stop();
        if (streamAbortRef.current) {
          streamAbortRef.current.abort();
          streamAbortRef.current = null;
        }
        activeUidRef.current = nextUid;
        setActiveChatId(null);
        setConversationSummary('');
        setMessages([createWelcomeMessage(aiAssistantConfig)]);
        setSavedChats([]);
        setMemories([]);
        setSavedPlans([]);
        setTasks([]);
        setErrorBanner(null);
      }
    },
    [aiAssistantConfig]
  );

  const loadUserWorkspace = useCallback(async (user: AiAuthUser | null) => {
    if (!user) return;
    const [chatsRes, memRes, plansRes, tasksRes] = await Promise.all([
      fetchUserChats(),
      fetchUserMemory(),
      fetchUserPlans(),
      fetchUserTasks(),
    ]);
    if (activeUidRef.current === user.id) {
      setSavedChats(chatsRes);
      setMemories(memRes);
      setSavedPlans(plansRes);
      setTasks(tasksRes);
    }
  }, []);

  // Initialize Auth Status & Listen for Auth Changes
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const status = await fetchAiAuthStatus();
        if (!mounted) return;
        setAuthUser(status.user);
        resetWorkspaceForUserSwitch(status.user);
        if (status.user) {
          await loadUserWorkspace(status.user);
        }
      } catch {}
    })();

    let sub: any = null;
    if (isSupabaseConfigured) {
      const { data } = supabase.auth.onAuthStateChange(async () => {
        const status = await fetchAiAuthStatus();
        if (!mounted) return;
        setAuthUser(status.user);
        resetWorkspaceForUserSwitch(status.user);
        if (status.user) {
          await loadUserWorkspace(status.user);
        }
      });
      sub = data?.subscription;
    }

    return () => {
      mounted = false;
      sub?.unsubscribe?.();
    };
  }, [loadUserWorkspace, resetWorkspaceForUserSwitch]);

  // Stop Microphone Helper (never leave mic running while speaking)
  const stopListening = useCallback(() => {
    setIsListening(false);
    setUiState((prev) => (prev === 'listening' ? 'idle' : prev));
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {}
      recognitionRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {}
    }
  }, []);

  const startListening = async () => {
    setErrorBanner(null);
    // Stop Kore TTS playback before listening so assistant does not hear itself
    koreVoicePlayer.stop();

    if (isListening) {
      stopListening();
      return;
    }

    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (SpeechRecognition) {
      try {
        const recognition = new SpeechRecognition();
        recognition.lang = preferredLanguage === 'ur' ? 'ur-PK' : 'en-PK';
        recognition.interimResults = true;
        recognition.continuous = false;

        recognitionRef.current = recognition;
        setIsListening(true);
        setUiState('listening');

        let latestTranscript = '';

        recognition.onresult = (event: any) => {
          let combined = '';
          for (let i = 0; i < event.results.length; i++) {
            combined += event.results[i][0].transcript;
          }
          latestTranscript = combined.trim();
          setInput(latestTranscript);
        };

        recognition.onerror = (ev: any) => {
          setIsListening(false);
          setUiState('idle');
          if (ev?.error === 'not-allowed' || ev?.error === 'service-not-allowed') {
            setErrorBanner('Microphone permission was denied. You can enable mic access in your browser or type your question below.');
          } else if (ev?.error !== 'aborted' && ev?.error !== 'no-speech') {
            setErrorBanner(`Voice recognition unavailable (${ev?.error}). Please type your message.`);
          }
        };

        recognition.onend = () => {
          setIsListening(false);
          setUiState((prev) => (prev === 'listening' ? 'idle' : prev));
          if (latestTranscript.trim()) {
            handleSendMessage(latestTranscript.trim());
          }
        };

        recognition.start();
        return;
      } catch {}
    }

    // Fallback: record audio clip and transcribe server-side via Gemini 3.5 Transcribe
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setErrorBanner('Voice input is not supported on this browser. Please type your message below.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      recordedChunksRef.current = [];
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) recordedChunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setIsListening(false);
        const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size < 400) {
          setUiState('idle');
          return;
        }
        try {
          setUiState('processing');
          const text = await transcribeRecordedAudioBlob(
            blob,
            preferredLanguage === 'auto' ? undefined : preferredLanguage
          );
          if (text) {
            setInput(text);
            await handleSendMessage(text);
          } else {
            setUiState('idle');
          }
        } catch (err: any) {
          setUiState('error');
          setErrorBanner(err?.message || 'Could not transcribe voice recording.');
        }
      };

      setIsListening(true);
      setUiState('listening');
      recorder.start();
    } catch {
      setIsListening(false);
      setUiState('idle');
      setErrorBanner('Microphone access denied. Please type your message or allow microphone permission.');
    }
  };

  // Persist current conversation to authenticated user account ONLY
  const persistConversationIfSignedIn = async (
    updatedMessages: ChatMessage[],
    modeUsed?: string,
    summaryOverride?: string
  ) => {
    if (!authUser) return;
    const firstUserMsg = updatedMessages.find((m) => m.sender === 'user')?.text || 'Conversation';
    const existing = savedChats.find((c) => c.id === activeChatId);
    const title = existing?.title || firstUserMsg.slice(0, 48);
    const saved = await saveUserChat({
      id: activeChatId || undefined,
      title,
      mode: modeUsed || selectedMode,
      summary: typeof summaryOverride === 'string' ? summaryOverride : conversationSummary,
      messages: updatedMessages.filter((m) => !m.isStreaming),
    });
    if (saved) {
      setActiveChatId(saved.id);
      setSavedChats((prev) => {
        const rest = prev.filter((c) => c.id !== saved.id);
        return [saved, ...rest];
      });
    }
  };

  const handleSendMessage = async (
    overrideText?: string,
    options: { page?: number } = {}
  ) => {
    const rawText = typeof overrideText === 'string' ? overrideText : input;
    const trimmed = rawText.trim();
    if (!trimmed) return;

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setUiState('offline');
      setErrorBanner('You appear to be offline. Reconnect to chat with ZST AI.');
      return;
    }

    // Client-side rapid duplicate / double-submit guard
    const now = Date.now();
    if (!options.page && now - lastSendTsRef.current < 850) return;
    lastSendTsRef.current = now;

    if (isListening) stopListening();
    koreVoicePlayer.stop();
    setErrorBanner(null);
    setLastFailedPrompt(null);

    if (streamAbortRef.current) {
      streamAbortRef.current.abort();
    }
    const controller = new AbortController();
    streamAbortRef.current = controller;

    // Handle quick WhatsApp shortcut locally
    if (trimmed === 'Order on WhatsApp') {
      const cleanPhone = (config.whatsapp || config.phone || '+923108002863').replace(/[^0-9]/g, '');
      const whatsappLink = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(
        'Assalam-o-Alaikum Zafar Sarwar Traders, I would like assistance placing an order.'
      )}`;
      setMessages((prev) => [
        ...prev,
        {
          id: `u-${Date.now()}`,
          sender: 'user',
          text: trimmed,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
        {
          id: `a-${Date.now() + 1}`,
          sender: 'assistant',
          text: `You can message our team directly on WhatsApp (${config.phone || '+92 310 8002863'}): [Open WhatsApp Consultation](${whatsappLink})`,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          verifiedLinks: [{ title: 'WhatsApp Showroom Support', url: whatsappLink, tier: 'official' }],
        },
      ]);
      if (!overrideText) setInput('');
      return;
    }

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      sender: 'user',
      text: trimmed,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    const botPlaceholderId = `a-${Date.now() + 1}`;
    const placeholderMsg: ChatMessage = {
      id: botPlaceholderId,
      sender: 'assistant',
      text: '',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      isStreaming: true,
    };

    const historySnapshot = messages
      .filter((m) => !m.id.startsWith('welcome-') && m.text.trim().length > 0)
      .slice(-40)
      .map((m) => ({
        sender: (m.sender === 'user' ? 'user' : 'bot') as 'user' | 'bot',
        text: m.text,
      }));

    if (!overrideText) setInput('');
    setActiveTab('chat');
    setMessages((prev) => [...prev, userMsg, placeholderMsg]);
    setUiState('processing');

    try {
      let accumulatedText = '';
      const finalData = await streamAiChatMessage({
        message: trimmed,
        history: historySnapshot,
        conversationSummary,
        mode: selectedMode,
        preferredLanguage,
        page: options.page || 1,
        signal: controller.signal,
        onChunk: (delta) => {
          accumulatedText += delta;
          setUiState('generating');
          setMessages((prev) =>
            prev.map((m) =>
              m.id === botPlaceholderId ? { ...m, text: accumulatedText, isStreaming: true } : m
            )
          );
        },
      });

      const resolvedText = finalData?.reply || accumulatedText || 'How can I assist you further?';
      const finalizedBot: ChatMessage = {
        id: botPlaceholderId,
        sender: 'assistant',
        text: resolvedText,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        isStreaming: false,
        mode: finalData?.mode,
        language: finalData?.language,
        recommendedProducts: finalData?.recommendedProducts || [],
        recommendedCategory: finalData?.recommendedCategory || undefined,
        deliveryInfoCard: finalData?.deliveryInfoCard || undefined,
        comparisonTable: finalData?.comparisonTable || undefined,
        cartActionProposal: finalData?.cartActionProposal || null,
        planDraft: finalData?.planDraft || null,
        verifiedLinks: finalData?.verifiedLinks || [],
        orderCards: finalData?.orderCards || [],
        hasMoreCatalogMatches: Boolean(finalData?.hasMoreCatalogMatches),
        nextPage: finalData?.nextPage || null,
        suggestedSmartTool: finalData?.suggestedSmartTool || undefined,
        suggestedReplies: finalData?.suggestedReplies || [],
      };

      const nextSummary =
        typeof finalData?.conversationSummary === 'string'
          ? finalData.conversationSummary
          : conversationSummary;
      if (typeof finalData?.conversationSummary === 'string') {
        setConversationSummary(finalData.conversationSummary);
      }

      setMessages((prev) => {
        const next = prev.map((m) => (m.id === botPlaceholderId ? finalizedBot : m));
        persistConversationIfSignedIn(next, finalData?.mode, nextSummary);
        return next;
      });
      setUiState('idle');

      // Auto-speak only if user explicitly enabled Auto-Speak AND reply is reasonably concise
      if (autoSpeak && resolvedText.length <= 480) {
        koreVoicePlayer.play({
          messageId: finalizedBot.id,
          text: resolvedText,
          language: finalData?.language,
          onPlaybackStart: stopListening,
        });
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === botPlaceholderId
              ? { ...m, isStreaming: false, text: m.text || 'Generation stopped.' }
              : m
          )
        );
        setUiState('idle');
        return;
      }

      // Preserve user's typed text on quota/rate-limit error so they never lose their message!
      if (!overrideText) {
        setInput(trimmed);
      }
      setLastFailedPrompt(trimmed);
      setUiState('error');
      setErrorBanner(
        err?.message || 'Unable to generate response right now. Your message has been preserved.'
      );
      setMessages((prev) => prev.filter((m) => m.id !== botPlaceholderId));
    } finally {
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
      }
    }
  };

  // Navigate cleanly via SPA router or fallback to QuickView
  const handleNavigateProduct = (prod: ChatMessageProduct) => {
    const matched = products.find(
      (p) => p.id === prod.id || (prod.slug && p.slug === prod.slug)
    );
    if (onNavigate && (prod.productUrl || prod.slug || matched?.slug)) {
      const url = prod.productUrl || `/product/${prod.slug || matched?.slug}`;
      onNavigate(url);
      if (isFullscreen) setIsFullscreen(false);
      return;
    }
    if (matched && onViewProduct) {
      onViewProduct(matched);
    }
  };

  // Account Handlers
  const handleAuthSubmit = async (params: {
    email: string;
    password: string;
    displayName?: string;
    mode: 'signin' | 'signup';
  }) => {
    setAuthError(null);
    setAuthLoading(true);
    try {
      const user =
        params.mode === 'signup'
          ? await signUpAiAccount(params)
          : await signInAiAccount(params);
      setAuthUser(user);
      resetWorkspaceForUserSwitch(user);
      await loadUserWorkspace(user);
    } catch (err: any) {
      setAuthError(err?.message || 'Authentication failed.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    await signOutAiAccount();
    setAuthUser(null);
    resetWorkspaceForUserSwitch(null);
  };

  // Save Plan & Convert Steps to Tasks
  const handleSavePlanDraft = async (draft: AiPlanDraft) => {
    if (!authUser) {
      setActiveTab('memory');
      setErrorBanner('Please sign in to save personal action plans to your account.');
      return;
    }
    const saved = await saveUserPlan({
      ...draft,
      steps: addPlanStepDefaults(draft.steps),
    });
    if (saved) {
      setSavedPlans((prev) => [saved, ...prev.filter((p) => p.id !== saved.id)]);
      setActiveTab('plans');
    }
  };

  const handleAddPlanTasks = async (draft: AiPlanDraft) => {
    if (!authUser) {
      setActiveTab('memory');
      setErrorBanner('Please sign in to save tasks to your personal account.');
      return;
    }
    const created: AiTask[] = [];
    for (const step of (draft.steps || []).slice(0, 6)) {
      const t = await saveUserTask({
        title: step.title,
        notes: step.detail || draft.title,
        priority: 'medium',
        status: 'todo',
      });
      if (t) created.push(t);
    }
    if (created.length > 0) {
      setTasks((prev) => [...created, ...prev]);
      setActiveTab('tasks');
    }
  };

  if (!aiAssistantConfig.isEnabled) return null;

  const statusBadgeMap: Record<AiAssistantUiState, { label: string; color: string }> = {
    idle: { label: 'Gemini 4 • Ready', color: 'text-emerald-400' },
    listening: { label: 'Listening...', color: 'text-rose-400' },
    processing: { label: 'Searching Live Data...', color: 'text-cyan-400' },
    generating: { label: 'Generating...', color: 'text-cyan-300' },
    speaking: { label: 'Speaking (Kore)', color: 'text-amber-300' },
    error: { label: 'Attention Needed', color: 'text-rose-400' },
    offline: { label: 'Offline Mode', color: 'text-slate-400' },
  };
  const currentStatus = statusBadgeMap[uiState];

  const authGateNode = (
    <AiAccountAuthCard
      authMode={authMode}
      setAuthMode={setAuthMode}
      onAuthSubmit={handleAuthSubmit}
      authError={authError}
      authLoading={authLoading}
    />
  );

  return (
    <>
      {/* FLOATING LAUNCHER */}
      {!isOpen && (
        <div className="fixed bottom-20 md:bottom-6 right-4 md:right-6 z-40">
          <button
            type="button"
            onClick={() => {
              setIsOpen(true);
              setIsMinimized(false);
              setUnreadCount(0);
            }}
            aria-label="Open ZST AI Voice & Shopping Assistant"
            className="flex items-center gap-2.5 pl-2.5 pr-4 py-2 rounded-full bg-slate-950 hover:bg-slate-900 border border-cyan-500/50 text-white shadow-2xl shadow-cyan-950/60 transition-all hover:scale-[1.03] active:scale-[0.98]"
          >
            <div className="w-9 h-9 rounded-full bg-gradient-to-br from-blue-600 to-cyan-500 flex items-center justify-center relative shrink-0">
              <Bot className="w-5 h-5 text-white" />
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-rose-500 text-[9px] font-bold flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </div>
            <div className="text-left">
              <span className="text-xs font-bold block leading-none">
                {aiAssistantConfig.aiName || 'ZST AI Companion'}
              </span>
              <span className="text-[10px] text-cyan-400 block mt-0.5">Voice • Store • Planner</span>
            </div>
          </button>
        </div>
      )}

      {/* ASSISTANT PANEL / FULLSCREEN WORKSPACE */}
      {isOpen && (
        <div
          className={`fixed z-50 transition-all duration-200 flex flex-col bg-slate-950 border border-slate-800 shadow-2xl overflow-hidden ${
            isFullscreen
              ? 'inset-2 md:inset-6 rounded-2xl'
              : isMinimized
              ? 'bottom-20 md:bottom-6 right-4 md:right-6 w-80 h-14 rounded-2xl'
              : 'bottom-20 md:bottom-6 right-3 md:right-6 w-[calc(100vw-24px)] sm:w-[440px] h-[78vh] sm:h-[640px] max-h-[88vh] rounded-2xl'
          }`}
        >
          {/* TOP HEADER */}
          <div className="px-3.5 py-2.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-600 to-cyan-500 flex items-center justify-center shrink-0">
                <Bot className="w-4 h-4 text-white" />
              </div>
              <div className="min-w-0">
                <h3 className="text-xs font-bold text-white truncate">
                  {aiAssistantConfig.aiName || 'ZST AI Companion'}
                </h3>
                <p className={`text-[10px] font-mono flex items-center gap-1 ${currentStatus.color}`}>
                  <span className="w-1.5 h-1.5 rounded-full bg-current" />
                  <span>{currentStatus.label}</span>
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {authUser ? (
                <button
                  type="button"
                  onClick={() => setActiveTab('memory')}
                  className="px-2 py-1 rounded-md bg-emerald-950/60 border border-emerald-500/30 text-[10px] text-emerald-300 font-semibold truncate max-w-[90px]"
                  title={`Signed in as ${authUser.email}`}
                >
                  {authUser.displayName}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setActiveTab('memory')}
                  className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[10px] text-cyan-300 font-semibold"
                >
                  Sign In
                </button>
              )}

              <button
                type="button"
                onClick={() => setIsMinimized(!isMinimized)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                title={isMinimized ? 'Expand' : 'Minimize'}
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsMinimized(false);
                  setIsFullscreen(!isFullscreen);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 hidden sm:inline-flex"
                title="Toggle Fullscreen"
              >
                {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  koreVoicePlayer.stop();
                  stopListening();
                  setIsOpen(false);
                  setIsFullscreen(false);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-950/60"
                title="Close"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {!isMinimized && (
            <>
              {/* WORKSPACE NAVIGATION TABS */}
              <div className="px-2 py-1.5 bg-slate-900/70 border-b border-slate-800 grid grid-cols-5 gap-1 shrink-0">
                {[
                  { id: 'chat' as WorkspaceTab, label: 'Chat', icon: MessageSquare },
                  { id: 'chats' as WorkspaceTab, label: 'History', icon: History },
                  { id: 'plans' as WorkspaceTab, label: 'Plans', icon: Bookmark },
                  { id: 'tasks' as WorkspaceTab, label: 'Tasks', icon: ListTodo },
                  { id: 'memory' as WorkspaceTab, label: 'Account', icon: Brain },
                ].map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setActiveTab(id)}
                    className={`py-1.5 rounded-lg text-[10px] font-bold flex items-center justify-center gap-1 transition-colors ${
                      activeTab === id
                        ? 'bg-cyan-600 text-slate-950'
                        : 'text-slate-400 hover:text-white hover:bg-slate-800/80'
                    }`}
                  >
                    <Icon className="w-3 h-3" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>

              {/* MAIN VIEWPORT */}
              <div className="flex-1 overflow-y-auto bg-slate-950">
                {activeTab === 'chat' && (
                  <div className="p-3 space-y-3">
                    {/* Mode & Language Bar */}
                    <div className="flex items-center justify-between gap-2 flex-wrap pb-2 border-b border-slate-900">
                      <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                        {[
                          { id: 'auto' as const, label: 'Smart Auto' },
                          { id: 'website' as const, label: 'Store' },
                          { id: 'planning' as const, label: 'Planner' },
                          { id: 'budget' as const, label: 'Budget' },
                          { id: 'general' as const, label: 'General' },
                        ].map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => setSelectedMode(m.id)}
                            className={`px-2 py-1 rounded-md text-[10px] font-semibold shrink-0 transition-colors ${
                              selectedMode === m.id
                                ? 'bg-slate-800 text-cyan-300 border border-cyan-500/40'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>

                      <select
                        value={preferredLanguage}
                        onChange={(e) => setPreferredLanguage(e.target.value as any)}
                        aria-label="Assistant Language"
                        className="px-2 py-1 rounded-md bg-slate-900 border border-slate-800 text-[10px] text-slate-300"
                      >
                        <option value="auto">Lang: Auto</option>
                        <option value="en">English</option>
                        <option value="roman">Roman Urdu</option>
                        <option value="ur">اردو (Urdu)</option>
                      </select>
                    </div>

                    {/* Offline / Error Alert */}
                    {uiState === 'offline' && (
                      <div className="p-2.5 rounded-xl bg-slate-900 border border-amber-500/40 text-amber-200 text-[11px] flex items-center gap-2">
                        <WifiOff className="w-4 h-4 shrink-0" />
                        <span>Offline: Reconnect to stream responses or hear Kore voice.</span>
                      </div>
                    )}

                    {errorBanner && (
                      <div className="p-2.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-[11px] flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                          <span>{errorBanner}</span>
                        </div>
                        {lastFailedPrompt && (
                          <button
                            type="button"
                            onClick={() => handleSendMessage(lastFailedPrompt)}
                            className="px-2 py-0.5 rounded bg-rose-800 text-white text-[10px] font-bold shrink-0"
                          >
                            Retry
                          </button>
                        )}
                      </div>
                    )}

                    {/* Messages */}
                    {messages.map((msg) => (
                      <div
                        key={msg.id}
                        className={`flex ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={`max-w-[92%] rounded-2xl p-3 ${
                            msg.sender === 'user'
                              ? 'bg-gradient-to-r from-blue-600 to-cyan-600 text-white rounded-br-sm shadow-md'
                              : 'bg-slate-900 border border-slate-800 text-slate-100 rounded-bl-sm'
                          }`}
                        >
                          {msg.sender === 'user' ? (
                            <div>
                              <p className="text-xs leading-relaxed whitespace-pre-wrap">{msg.text}</p>
                              <span className="text-[9px] text-cyan-100/80 block text-right mt-1 font-mono tabular-nums">
                                {msg.timestamp}
                              </span>
                            </div>
                          ) : (
                            <AiMessageRichCards
                              msg={msg}
                              allProducts={products}
                              isSignedIn={Boolean(authUser)}
                              koreState={koreState}
                              onPlayVoice={(m) =>
                                koreVoicePlayer.play({
                                  messageId: m.id,
                                  text: m.text,
                                  language: m.language,
                                  onPlaybackStart: stopListening,
                                })
                              }
                              onPauseVoice={() => koreVoicePlayer.pause()}
                              onResumeVoice={() => koreVoicePlayer.resume()}
                              onStopVoice={() => koreVoicePlayer.stop()}
                              onNavigateProduct={handleNavigateProduct}
                              onAddToCart={(prod, qty = 1, variantName) => {
                                onAddToCart?.(prod, qty, undefined, undefined, undefined, variantName);
                              }}
                              onConfirmCartProposal={(msgId, proposal) => {
                                const found = products.find((p) => p.id === proposal.product.id);
                                if (found && onAddToCart) {
                                  onAddToCart(
                                    found,
                                    proposal.quantity,
                                    undefined,
                                    undefined,
                                    undefined,
                                    proposal.variantName
                                  );
                                }
                                setMessages((prev) =>
                                  prev.map((m) =>
                                    m.id === msgId && m.cartActionProposal
                                      ? {
                                          ...m,
                                          cartActionProposal: { ...m.cartActionProposal, confirmed: true },
                                          text: `${m.text}\n\nAdded **${proposal.product.name}** (Qty ${proposal.quantity}) to your cart.`,
                                        }
                                      : m
                                  )
                                );
                              }}
                              onDismissCartProposal={(msgId) => {
                                setMessages((prev) =>
                                  prev.map((m) =>
                                    m.id === msgId ? { ...m, cartActionProposal: null } : m
                                  )
                                );
                              }}
                              onSavePlanDraft={handleSavePlanDraft}
                              onAddPlanTasks={handleAddPlanTasks}
                              onSelectCategory={(cat: CategoryCard) => onSelectCategory?.(cat.id)}
                              onOpenPlanner={onOpenPlanner}
                              onLoadMoreCatalog={(nextPage) => {
                                const lastUser = [...messages].reverse().find((m) => m.sender === 'user');
                                if (lastUser) handleSendMessage(lastUser.text, { page: nextPage });
                              }}
                              onQuickReply={(reply) => handleSendMessage(reply)}
                            />
                          )}
                        </div>
                      </div>
                    ))}
                    <div ref={messagesEndRef} />
                  </div>
                )}

                {activeTab === 'chats' && (
                  <AiChatsPanel
                    chats={savedChats}
                    activeChatId={activeChatId}
                    isSignedIn={Boolean(authUser)}
                    onNewChat={() => {
                      setActiveChatId(null);
                      setConversationSummary('');
                      setMessages([createWelcomeMessage(aiAssistantConfig)]);
                      setActiveTab('chat');
                    }}
                    onSelectChat={(chat) => {
                      setActiveChatId(chat.id);
                      setConversationSummary(chat.summary || '');
                      setMessages(
                        chat.messages?.length ? chat.messages : [createWelcomeMessage(aiAssistantConfig)]
                      );
                      setActiveTab('chat');
                    }}
                    onRenameChat={async (chat, newTitle) => {
                      const updated = await saveUserChat({ ...chat, title: newTitle });
                      if (updated) {
                        setSavedChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
                      }
                    }}
                    onDeleteChat={async (chatId) => {
                      await deleteUserChatSession(chatId);
                      setSavedChats((prev) => prev.filter((c) => c.id !== chatId));
                      if (activeChatId === chatId) {
                        setActiveChatId(null);
                        setConversationSummary('');
                        setMessages([createWelcomeMessage(aiAssistantConfig)]);
                      }
                    }}
                    authGate={authGateNode}
                  />
                )}

                {activeTab === 'plans' && (
                  <AiPlansPanel
                    plans={savedPlans}
                    isSignedIn={Boolean(authUser)}
                    onTogglePlanStep={async (plan, stepId) => {
                      const updatedSteps = (plan.steps || []).map((s) =>
                        s.id === stepId ? { ...s, done: !s.done } : s
                      );
                      const updated = await saveUserPlan({ ...plan, steps: updatedSteps });
                      if (updated) {
                        setSavedPlans((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
                      }
                    }}
                    onDeletePlan={async (planId) => {
                      await deleteUserPlanById(planId);
                      setSavedPlans((prev) => prev.filter((p) => p.id !== planId));
                    }}
                    onAskPlanInChat={(prompt) => {
                      setSelectedMode('planning');
                      setActiveTab('chat');
                      handleSendMessage(prompt);
                    }}
                    authGate={authGateNode}
                  />
                )}

                {activeTab === 'tasks' && (
                  <AiTasksPanel
                    tasks={tasks}
                    isSignedIn={Boolean(authUser)}
                    onCreateTask={async (title, priority, dueDate) => {
                      const saved = await saveUserTask({ title, priority, dueDate, status: 'todo' });
                      if (saved) setTasks((prev) => [saved, ...prev]);
                    }}
                    onToggleTask={async (task) => {
                      const nextStatus = task.status === 'done' ? 'todo' : 'done';
                      const saved = await saveUserTask({ ...task, status: nextStatus });
                      if (saved) {
                        setTasks((prev) => prev.map((t) => (t.id === saved.id ? saved : t)));
                      }
                    }}
                    onDeleteTask={async (taskId) => {
                      await deleteUserTaskById(taskId);
                      setTasks((prev) => prev.filter((t) => t.id !== taskId));
                    }}
                    authGate={authGateNode}
                  />
                )}

                {activeTab === 'memory' && (
                  <AiMemoryAndAccountPanel
                    user={authUser}
                    memories={memories}
                    autoSpeak={autoSpeak}
                    onToggleAutoSpeak={() => setAutoSpeak((v) => !v)}
                    onSaveMemory={async (item) => {
                      const saved = await saveUserMemoryItem(item);
                      if (saved) {
                        setMemories((prev) => {
                          const filtered = prev.filter((m) => m.id !== saved.id && m.key !== saved.key);
                          return [saved, ...filtered];
                        });
                      }
                    }}
                    onDeleteMemory={async (id) => {
                      await deleteUserMemoryItem(id);
                      setMemories((prev) => (id ? prev.filter((m) => m.id !== id) : []));
                    }}
                    onSignOut={handleSignOut}
                    authGate={authGateNode}
                  />
                )}
              </div>

              {/* BOTTOM COMPOSER BAR (Shown in Chat Tab) */}
              {activeTab === 'chat' && (
                <div className="p-2.5 bg-slate-900 border-t border-slate-800 space-y-2 shrink-0">
                  {/* Shortcut Strip */}
                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveChatId(null);
                        setConversationSummary('');
                        setMessages([createWelcomeMessage(aiAssistantConfig)]);
                      }}
                      className="px-2 py-1 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 text-[10px] font-semibold flex items-center gap-1 shrink-0"
                    >
                      <Plus className="w-3 h-3 text-cyan-400" />
                      <span>New Chat</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSendMessage('Show latest faucets & showers')}
                      className="px-2 py-1 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 text-[10px] font-semibold flex items-center gap-1 shrink-0"
                    >
                      <ShoppingBag className="w-3 h-3 text-blue-400" />
                      <span>Store</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSendMessage('Create a budget-friendly bathroom & plumbing plan')}
                      className="px-2 py-1 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 text-[10px] font-semibold flex items-center gap-1 shrink-0"
                    >
                      <Briefcase className="w-3 h-3 text-amber-400" />
                      <span>Plan Builder</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSendMessage('Check delivery fee to Lahore')}
                      className="px-2 py-1 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 text-[10px] font-semibold flex items-center gap-1 shrink-0"
                    >
                      <Calculator className="w-3 h-3 text-emerald-400" />
                      <span>Delivery Fee</span>
                    </button>
                    {koreState.status === 'playing' && (
                      <button
                        type="button"
                        onClick={() => koreVoicePlayer.stop()}
                        className="px-2 py-1 rounded-lg bg-amber-950 border border-amber-500/40 text-amber-200 text-[10px] font-bold flex items-center gap-1 shrink-0"
                      >
                        <Volume2 className="w-3 h-3" />
                        <span>Stop Voice</span>
                      </button>
                    )}
                  </div>

                  {/* Listening / Input Row */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleSendMessage();
                    }}
                    className="flex items-center gap-1.5"
                  >
                    <button
                      type="button"
                      onClick={isListening ? stopListening : startListening}
                      className={`p-2.5 rounded-xl border transition-all shrink-0 ${
                        isListening
                          ? 'bg-rose-600 border-rose-400 text-white animate-pulse'
                          : 'bg-slate-950 hover:bg-slate-800 border-slate-800 text-cyan-300'
                      }`}
                      title={isListening ? 'Stop Listening' : 'Speak (Voice Input)'}
                    >
                      {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                    </button>

                    <input
                      type="text"
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      placeholder={
                        isListening
                          ? 'Listening... speak in Urdu or English (tap mic to stop)'
                          : 'Ask about products, delivery, plans, budgets, or anything...'
                      }
                      className="flex-1 px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
                    />

                    {uiState === 'generating' || uiState === 'processing' ? (
                      <button
                        type="button"
                        onClick={() => streamAbortRef.current?.abort()}
                        className="p-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white shrink-0"
                        title="Stop Generating"
                      >
                        <Square className="w-4 h-4" />
                      </button>
                    ) : (
                      <button
                        type="submit"
                        disabled={!input.trim()}
                        className="p-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 text-white hover:opacity-90 disabled:opacity-40 shrink-0"
                        title="Send Message"
                      >
                        <Send className="w-4 h-4" />
                      </button>
                    )}
                  </form>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
};
