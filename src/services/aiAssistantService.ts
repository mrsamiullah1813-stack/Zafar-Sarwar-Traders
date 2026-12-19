import { isSupabaseConfigured, supabase } from '../lib/supabase';
import type {
  AiAuthUser,
  AiChatSession,
  AiMemoryItem,
  AiMode,
  AiPlan,
  AiPlanDraft,
  AiTask,
  ChatMessage,
} from '../types';

const LOCAL_AUTH_TOKEN_KEY = 'zst_ai_user_auth_token_v1';
const LOCAL_SESSION_ID_KEY = 'zst_ai_client_sid_v1';

export function getClientSessionId(): string {
  try {
    let sid = sessionStorage.getItem(LOCAL_SESSION_ID_KEY);
    if (!sid) {
      sid = `sid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
      sessionStorage.setItem(LOCAL_SESSION_ID_KEY, sid);
    }
    return sid;
  } catch {
    return 'sid_ephemeral';
  }
}

export async function getActiveAuthToken(): Promise<string | null> {
  if (isSupabaseConfigured) {
    try {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.access_token) {
        return data.session.access_token;
      }
    } catch {}
  }
  try {
    return localStorage.getItem(LOCAL_AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
}

async function buildAuthHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const token = await getActiveAuthToken();
  const headers: Record<string, string> = {
    'X-AI-Session-Id': getClientSessionId(),
    ...extra,
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

export async function fetchAiAuthStatus(): Promise<{
  authProvider: 'supabase' | 'local_signed';
  user: AiAuthUser | null;
}> {
  const headers = await buildAuthHeaders();
  const res = await fetch('/api/ai/auth/status', { headers });
  if (!res.ok) return { authProvider: isSupabaseConfigured ? 'supabase' : 'local_signed', user: null };
  const json = await res.json();
  return {
    authProvider: json.authProvider || (isSupabaseConfigured ? 'supabase' : 'local_signed'),
    user: json.user || null,
  };
}

export async function signInAiAccount(params: {
  email: string;
  password: string;
}): Promise<AiAuthUser> {
  if (isSupabaseConfigured) {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: params.email.trim(),
      password: params.password,
    });
    if (error || !data.user) {
      throw new Error(error?.message || 'Sign in failed.');
    }
    const status = await fetchAiAuthStatus();
    if (status.user) return status.user;
    return {
      id: data.user.id,
      email: data.user.email || params.email,
      displayName: data.user.user_metadata?.full_name || params.email.split('@')[0],
      role: 'customer',
      provider: 'supabase',
    };
  }

  const res = await fetch('/api/ai/auth/signin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const json = await res.json();
  if (!res.ok || !json.success) {
    throw new Error(json.error || 'Invalid email or password.');
  }
  try {
    localStorage.setItem(LOCAL_AUTH_TOKEN_KEY, json.token);
  } catch {}
  return json.user;
}

export async function signUpAiAccount(params: {
  email: string;
  password: string;
  displayName?: string;
}): Promise<AiAuthUser> {
  if (isSupabaseConfigured) {
    const { data, error } = await supabase.auth.signUp({
      email: params.email.trim(),
      password: params.password,
      options: {
        data: { full_name: params.displayName || params.email.split('@')[0] },
      },
    });
    if (error || !data.user) {
      throw new Error(error?.message || 'Sign up failed.');
    }
    const status = await fetchAiAuthStatus();
    if (status.user) return status.user;
    return {
      id: data.user.id,
      email: data.user.email || params.email,
      displayName: params.displayName || params.email.split('@')[0],
      role: 'customer',
      provider: 'supabase',
    };
  }

  const res = await fetch('/api/ai/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const json = await res.json();
  if (!res.ok || !json.success) {
    throw new Error(json.error || 'Account creation failed.');
  }
  try {
    localStorage.setItem(LOCAL_AUTH_TOKEN_KEY, json.token);
  } catch {}
  return json.user;
}

export async function signOutAiAccount(): Promise<void> {
  try {
    localStorage.removeItem(LOCAL_AUTH_TOKEN_KEY);
  } catch {}
  if (isSupabaseConfigured) {
    try {
      await supabase.auth.signOut();
    } catch {}
  }
}

// =======================================================
// STRICTLY ISOLATED WORKSPACE API CALLS
// =======================================================

export async function fetchUserChats(): Promise<AiChatSession[]> {
  const headers = await buildAuthHeaders();
  const res = await fetch('/api/ai/user/chats', { headers });
  if (!res.ok) return [];
  const json = await res.json();
  return Array.isArray(json.data) ? json.data : [];
}

export async function saveUserChat(payload: {
  id?: string;
  title: string;
  mode?: string;
  summary?: string;
  messages: ChatMessage[];
}): Promise<AiChatSession | null> {
  const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
  const res = await fetch('/api/ai/user/chats', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) return null;
  const json = await res.json();
  return json.data || null;
}

export async function deleteUserChatSession(chatId: string): Promise<boolean> {
  const headers = await buildAuthHeaders();
  const res = await fetch(`/api/ai/user/chats/${encodeURIComponent(chatId)}`, {
    method: 'DELETE',
    headers,
  });
  return res.ok;
}

export async function fetchUserMemory(): Promise<AiMemoryItem[]> {
  const headers = await buildAuthHeaders();
  const res = await fetch('/api/ai/user/memory', { headers });
  if (!res.ok) return [];
  const json = await res.json();
  return Array.isArray(json.data) ? json.data : [];
}

export async function saveUserMemoryItem(item: {
  id?: string;
  key: string;
  label: string;
  value: string;
  category?: AiMemoryItem['category'];
}): Promise<AiMemoryItem | null> {
  const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
  const res = await fetch('/api/ai/user/memory', {
    method: 'POST',
    headers,
    body: JSON.stringify(item),
  });
  if (!res.ok) return null;
  const json = await res.json();
  return json.data || null;
}

export async function deleteUserMemoryItem(id?: string): Promise<boolean> {
  const headers = await buildAuthHeaders();
  const url = id ? `/api/ai/user/memory?id=${encodeURIComponent(id)}` : '/api/ai/user/memory';
  const res = await fetch(url, { method: 'DELETE', headers });
  return res.ok;
}

export async function fetchUserPlans(): Promise<AiPlan[]> {
  const headers = await buildAuthHeaders();
  const res = await fetch('/api/ai/user/plans', { headers });
  if (!res.ok) return [];
  const json = await res.json();
  return Array.isArray(json.data) ? json.data : [];
}

export async function saveUserPlan(plan: Partial<AiPlanDraft> & { id?: string; title: string }): Promise<AiPlan | null> {
  const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
  const res = await fetch('/api/ai/user/plans', {
    method: 'POST',
    headers,
    body: JSON.stringify(plan),
  });
  if (!res.ok) return null;
  const json = await res.json();
  return json.data || null;
}

export async function deleteUserPlanById(planId: string): Promise<boolean> {
  const headers = await buildAuthHeaders();
  const res = await fetch(`/api/ai/user/plans/${encodeURIComponent(planId)}`, {
    method: 'DELETE',
    headers,
  });
  return res.ok;
}

export async function fetchUserTasks(): Promise<AiTask[]> {
  const headers = await buildAuthHeaders();
  const res = await fetch('/api/ai/user/tasks', { headers });
  if (!res.ok) return [];
  const json = await res.json();
  return Array.isArray(json.data) ? json.data : [];
}

export async function saveUserTask(task: Partial<AiTask> & { title: string }): Promise<AiTask | null> {
  const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
  const res = await fetch('/api/ai/user/tasks', {
    method: 'POST',
    headers,
    body: JSON.stringify(task),
  });
  if (!res.ok) return null;
  const json = await res.json();
  return json.data || null;
}

export async function deleteUserTaskById(taskId: string): Promise<boolean> {
  const headers = await buildAuthHeaders();
  const res = await fetch(`/api/ai/user/tasks/${encodeURIComponent(taskId)}`, {
    method: 'DELETE',
    headers,
  });
  return res.ok;
}

// =======================================================
// STREAMING CHAT CLIENT (SSE WITH ABORT & COOLDOWN PROTECTION)
// =======================================================

export interface StreamChatParams {
  message: string;
  history: Array<{ sender: 'user' | 'bot'; text: string }>;
  conversationSummary?: string;
  mode?: AiMode | 'auto';
  preferredLanguage?: 'auto' | 'en' | 'ur' | 'roman';
  page?: number;
  productIdOrSlug?: string | null;
  signal?: AbortSignal;
  onChunk: (deltaText: string) => void;
}

export async function streamAiChatMessage(params: StreamChatParams): Promise<any> {
  const headers = await buildAuthHeaders({
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  });

  const body: any = {
    message: params.message,
    history: params.history.slice(-40),
    conversationSummary: params.conversationSummary || '',
    preferredLanguage: params.preferredLanguage || 'auto',
    page: params.page || 1,
  };
  if (params.mode && params.mode !== 'auto') {
    body.mode = params.mode;
  }
  if (params.productIdOrSlug) {
    body.productIdOrSlug = params.productIdOrSlug;
  }

  const response = await fetch('/api/ai/chat/stream', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: params.signal,
  });

  if (!response.ok || !response.body) {
    let errPayload: any = null;
    try {
      errPayload = await response.json();
    } catch {}
    const err: any = new Error(errPayload?.error || 'Failed to connect to AI stream.');
    err.status = response.status;
    err.code = errPayload?.code || 'UPSTREAM_ERROR';
    err.retryAfterSec = errPayload?.retryAfterSec;
    throw err;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let finalData: any = null;
  let receivedChunk = false;

  const processEventBlock = (rawEvent: string) => {
    const lines = rawEvent.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    const dataStr = dataLines.join('\n').trim();
    if (!dataStr) return;

    try {
      const parsed = JSON.parse(dataStr);
      if (eventName === 'chunk' && typeof parsed.text === 'string') {
        if (parsed.text.length > 0) receivedChunk = true;
        params.onChunk(parsed.text);
      } else if (eventName === 'done') {
        finalData = parsed.data;
      } else if (eventName === 'error') {
        const err: any = new Error(parsed.error || 'AI service interrupted.');
        err.code = parsed.code;
        err.retryAfterSec = parsed.retryAfterSec;
        throw err;
      }
    } catch (parseErr: any) {
      if (parseErr?.code || parseErr?.message?.includes('quota') || eventName === 'error') {
        throw parseErr;
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

    let sepIdx: number;
    while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
      const rawEvent = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);
      processEventBlock(rawEvent);
    }
  }

  const remaining = buffer.trim();
  if (remaining) {
    processEventBlock(remaining);
  }

  if (!finalData && !receivedChunk) {
    throw new Error('AI response stream ended before producing a reply. Please retry.');
  }

  return finalData;
}

// =======================================================
// KORE FEMALE VOICE PLAYBACK CONTROLLER
// Single active audio lock + Play / Pause / Resume / Stop / Replay
// =======================================================

export type KorePlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

class KoreVoiceController {
  private audio: HTMLAudioElement | null = null;
  private currentUrl: string | null = null;
  private activeMessageId: string | null = null;
  private activeEngine: string | null = null;
  private abortController: AbortController | null = null;
  private listeners = new Set<(state: { status: KorePlaybackStatus; messageId: string | null; engine: string | null }) => void>();
  private status: KorePlaybackStatus = 'idle';

  public subscribe(fn: (state: { status: KorePlaybackStatus; messageId: string | null; engine: string | null }) => void) {
    this.listeners.add(fn);
    fn({ status: this.status, messageId: this.activeMessageId, engine: this.activeEngine });
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit() {
    const snap = { status: this.status, messageId: this.activeMessageId, engine: this.activeEngine };
    this.listeners.forEach((fn) => fn(snap));
  }

  public stop(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (this.audio) {
      try {
        this.audio.pause();
        this.audio.currentTime = 0;
        this.audio.src = '';
      } catch {}
      this.audio = null;
    }
    if (this.currentUrl) {
      try {
        URL.revokeObjectURL(this.currentUrl);
      } catch {}
      this.currentUrl = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
    this.activeMessageId = null;
    this.status = 'idle';
    this.emit();
  }

  public pause(): void {
    if (this.audio && !this.audio.paused) {
      this.audio.pause();
      this.status = 'paused';
      this.emit();
    }
  }

  public async resume(): Promise<void> {
    if (this.audio && this.audio.paused) {
      await this.audio.play();
      this.status = 'playing';
      this.emit();
    }
  }

  public async play(params: {
    messageId: string;
    text: string;
    language?: string;
    onPlaybackStart?: () => void;
  }): Promise<void> {
    if (this.activeMessageId === params.messageId && this.status === 'paused') {
      await this.resume();
      return;
    }

    this.stop();
    this.activeMessageId = params.messageId;
    this.status = 'loading';
    this.emit();

    const controller = new AbortController();
    this.abortController = controller;

    try {
      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch('/api/ai/tts', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          text: params.text,
          language: params.language,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`TTS HTTP ${res.status}`);
      }

      this.activeEngine = res.headers.get('X-ZST-Voice-Engine') || 'gemini-3.8-flash-lite-tts:Kore';
      const blob = await res.blob();
      if (controller.signal.aborted) return;

      const objectUrl = URL.createObjectURL(blob);
      this.currentUrl = objectUrl;
      const audio = new Audio(objectUrl);
      this.audio = audio;

      audio.onended = () => {
        if (this.activeMessageId === params.messageId) {
          this.stop();
        }
      };
      audio.onerror = () => {
        if (this.activeMessageId === params.messageId) {
          this.status = 'error';
          this.emit();
        }
      };

      params.onPlaybackStart?.();
      await audio.play();
      if (!controller.signal.aborted) {
        this.status = 'playing';
        this.emit();
      }
    } catch (err: any) {
      if (controller.signal.aborted) return;
      console.warn('[Kore Player] Server TTS unavailable, checking browser speech fallback:', err?.message);
      this.status = 'error';
      this.emit();
    }
  }
}

export const koreVoicePlayer = new KoreVoiceController();

export async function transcribeRecordedAudioBlob(blob: Blob, languageHint?: string): Promise<string> {
  const base64Audio = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });

  const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
  const res = await fetch('/api/ai/transcribe', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      audioBase64: base64Audio,
      mimeType: blob.type || 'audio/webm',
      languageHint,
    }),
  });
  const json = await res.json();
  if (!res.ok || !json.success) {
    throw new Error(json.error || 'Audio transcription failed');
  }
  return String(json.text || '').trim();
}
