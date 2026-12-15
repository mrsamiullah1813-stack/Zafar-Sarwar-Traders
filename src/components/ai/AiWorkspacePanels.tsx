import React, { useState } from 'react';
import {
  Bookmark,
  Brain,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Edit3,
  KeyRound,
  ListTodo,
  LogOut,
  MessageSquare,
  Plus,
  Search,
  Trash2,
  UserCheck,
} from 'lucide-react';
import type {
  AiAuthUser,
  AiChatSession,
  AiMemoryItem,
  AiPlan,
  AiTask,
} from '../../types';

interface AccountGateProps {
  authMode: 'signin' | 'signup';
  setAuthMode: (m: 'signin' | 'signup') => void;
  onAuthSubmit: (params: { email: string; password: string; displayName?: string; mode: 'signin' | 'signup' }) => Promise<void>;
  authError: string | null;
  authLoading: boolean;
}

export const AiAccountAuthCard: React.FC<AccountGateProps> = ({
  authMode,
  setAuthMode,
  onAuthSubmit,
  authError,
  authLoading,
}) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onAuthSubmit({ email, password, displayName, mode: authMode });
  };

  return (
    <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-3">
      <div className="flex items-center gap-2">
        <div className="w-8 h-8 rounded-lg bg-cyan-950 border border-cyan-500/40 flex items-center justify-center text-cyan-300">
          <KeyRound className="w-4 h-4" />
        </div>
        <div>
          <h3 className="text-xs font-bold text-white">
            {authMode === 'signin' ? 'Sign In for Personal AI Workspace' : 'Create Personal AI Account'}
          </h3>
          <p className="text-[10px] text-slate-400">
            Save chats, plans, tasks & memory privately to your account across devices.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-950 border border-slate-800">
        <button
          type="button"
          onClick={() => setAuthMode('signin')}
          className={`py-1.5 rounded-md text-[11px] font-bold transition-colors ${
            authMode === 'signin' ? 'bg-cyan-600 text-slate-950' : 'text-slate-400 hover:text-white'
          }`}
        >
          Sign In
        </button>
        <button
          type="button"
          onClick={() => setAuthMode('signup')}
          className={`py-1.5 rounded-md text-[11px] font-bold transition-colors ${
            authMode === 'signup' ? 'bg-cyan-600 text-slate-950' : 'text-slate-400 hover:text-white'
          }`}
        >
          Create Account
        </button>
      </div>

      {authError && (
        <div className="p-2 rounded-lg bg-rose-950/70 border border-rose-500/40 text-[11px] text-rose-200">
          {authError}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-2.5">
        {authMode === 'signup' && (
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Your Name"
            className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-cyan-500"
          />
        )}
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Email address"
          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-cyan-500"
        />
        <input
          type="password"
          required
          minLength={6}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Password (min 6 characters)"
          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-cyan-500"
        />
        <button
          type="submit"
          disabled={authLoading}
          className="w-full py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-slate-950 text-xs font-bold disabled:opacity-50"
        >
          {authLoading ? 'Authenticating...' : authMode === 'signin' ? 'Sign In' : 'Create Account & Sync'}
        </button>
      </form>
    </div>
  );
};

// =======================================================
// CHATS HISTORY PANEL
// =======================================================
export const AiChatsPanel: React.FC<{
  chats: AiChatSession[];
  activeChatId: string | null;
  isSignedIn: boolean;
  onNewChat: () => void;
  onSelectChat: (chat: AiChatSession) => void;
  onRenameChat: (chat: AiChatSession, newTitle: string) => Promise<void>;
  onDeleteChat: (chatId: string) => Promise<void>;
  authGate: React.ReactNode;
}> = ({
  chats,
  activeChatId,
  isSignedIn,
  onNewChat,
  onSelectChat,
  onRenameChat,
  onDeleteChat,
  authGate,
}) => {
  const [search, setSearch] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');

  if (!isSignedIn) {
    return (
      <div className="p-3 space-y-3">
        <button
          type="button"
          onClick={onNewChat}
          className="w-full py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-cyan-300 flex items-center justify-center gap-1.5"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Start Fresh Guest Session</span>
        </button>
        {authGate}
      </div>
    );
  }

  const filtered = chats.filter((c) =>
    `${c.title} ${c.summary}`.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="p-3 space-y-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search saved chats..."
            className="w-full pl-8 pr-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-xs text-white focus:outline-none focus:border-cyan-500"
          />
        </div>
        <button
          type="button"
          onClick={onNewChat}
          className="px-3 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-slate-950 text-xs font-bold flex items-center gap-1 shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New</span>
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="p-6 text-center rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-400">
          <MessageSquare className="w-6 h-6 mx-auto mb-2 text-slate-600" />
          <p>No saved conversations yet. Send a message to save automatically to your account.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((chat) => (
            <div
              key={chat.id}
              className={`p-3 rounded-xl border transition-colors ${
                chat.id === activeChatId
                  ? 'bg-cyan-950/40 border-cyan-500/50'
                  : 'bg-slate-900 border-slate-800 hover:border-slate-700'
              }`}
            >
              {editingId === chat.id ? (
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    className="flex-1 px-2 py-1 rounded bg-slate-950 border border-cyan-500 text-xs text-white"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      await onRenameChat(chat, draftTitle);
                      setEditingId(null);
                    }}
                    className="p-1.5 rounded bg-emerald-600 text-white"
                  >
                    <Check className="w-3 h-3" />
                  </button>
                </div>
              ) : (
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectChat(chat)}
                    className="flex-1 text-left min-w-0"
                  >
                    <p className="text-xs font-bold text-white truncate">{chat.title}</p>
                    <p className="text-[10px] text-slate-400 mt-0.5 font-mono tabular-nums">
                      {chat.messages?.length || 0} msgs • {new Date(chat.updatedAt).toLocaleDateString()}
                    </p>
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(chat.id);
                        setDraftTitle(chat.title);
                      }}
                      className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800"
                      title="Rename chat"
                    >
                      <Edit3 className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteChat(chat.id)}
                      className="p-1 rounded text-rose-400 hover:text-rose-300 hover:bg-rose-950"
                      title="Delete chat"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

// =======================================================
// SAVED PLANS PANEL
// =======================================================
export const AiPlansPanel: React.FC<{
  plans: AiPlan[];
  isSignedIn: boolean;
  onTogglePlanStep: (plan: AiPlan, stepId: string) => Promise<void>;
  onDeletePlan: (planId: string) => Promise<void>;
  onAskPlanInChat: (prompt: string) => void;
  authGate: React.ReactNode;
}> = ({ plans, isSignedIn, onTogglePlanStep, onDeletePlan, onAskPlanInChat, authGate }) => {
  if (!isSignedIn) return <div className="p-3">{authGate}</div>;

  return (
    <div className="p-3 space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-white">Your Saved Plans ({plans.length})</span>
        <button
          type="button"
          onClick={() => onAskPlanInChat('Create a practical step-by-step plan for my next project with estimated PKR budget')}
          className="px-2.5 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-slate-950 text-[10px] font-bold flex items-center gap-1"
        >
          <Plus className="w-3 h-3" />
          <span>New AI Plan</span>
        </button>
      </div>

      {plans.length === 0 ? (
        <div className="p-6 text-center rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-400">
          <Bookmark className="w-6 h-6 mx-auto mb-2 text-slate-600" />
          <p>Ask ZST AI to generate a business, renovation, or budget plan, then click Save.</p>
        </div>
      ) : (
        plans.map((plan) => {
          const doneCount = (plan.steps || []).filter((s) => s.done).length;
          return (
            <div key={plan.id} className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold text-white">{plan.title}</h4>
                  <p className="text-[10px] text-slate-400">
                    {doneCount}/{(plan.steps || []).length} steps completed
                    {typeof plan.budgetPkr === 'number' ? ` • PKR ${plan.budgetPkr.toLocaleString()}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onDeletePlan(plan.id)}
                  className="p-1 rounded text-rose-400 hover:bg-rose-950"
                  title="Delete plan"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
              {plan.summary && <p className="text-[11px] text-slate-300">{plan.summary}</p>}
              {Array.isArray(plan.steps) && plan.steps.length > 0 && (
                <div className="space-y-1">
                  {plan.steps.map((step) => (
                    <button
                      key={step.id}
                      type="button"
                      onClick={() => onTogglePlanStep(plan, step.id)}
                      className="w-full text-left flex items-start gap-2 p-1.5 rounded-lg bg-slate-950 hover:bg-slate-800/80 text-[11px]"
                    >
                      {step.done ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                      ) : (
                        <Circle className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
                      )}
                      <span className={step.done ? 'line-through text-slate-500' : 'text-slate-200'}>
                        {step.title}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={() =>
                  onAskPlanInChat(`Continue working on my saved plan "${plan.title}". Summary: ${plan.summary}`)
                }
                className="w-full py-1.5 rounded-lg bg-slate-950 hover:bg-cyan-950/60 border border-slate-700 text-cyan-300 text-[10px] font-bold"
              >
                Continue This Plan in Chat
              </button>
            </div>
          );
        })
      )}
    </div>
  );
};

// =======================================================
// MY TASKS PANEL
// =======================================================
export const AiTasksPanel: React.FC<{
  tasks: AiTask[];
  isSignedIn: boolean;
  onCreateTask: (title: string, priority: AiTask['priority'], dueDate?: string) => Promise<void>;
  onToggleTask: (task: AiTask) => Promise<void>;
  onDeleteTask: (taskId: string) => Promise<void>;
  authGate: React.ReactNode;
}> = ({ tasks, isSignedIn, onCreateTask, onToggleTask, onDeleteTask, authGate }) => {
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<AiTask['priority']>('medium');
  const [dueDate, setDueDate] = useState('');

  if (!isSignedIn) return <div className="p-3">{authGate}</div>;

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    await onCreateTask(title.trim(), priority, dueDate || undefined);
    setTitle('');
    setDueDate('');
  };

  const completed = tasks.filter((t) => t.status === 'done').length;

  return (
    <div className="p-3 space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-white flex items-center gap-1.5">
          <ListTodo className="w-3.5 h-3.5 text-cyan-400" />
          Personal Tasks ({completed}/{tasks.length})
        </span>
      </div>

      <form onSubmit={handleAdd} className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 space-y-2">
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Add a task or milestone..."
          className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-cyan-500"
        />
        <div className="flex items-center gap-2">
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as AiTask['priority'])}
            className="px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-white"
          >
            <option value="low">Low Priority</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
          <input
            type="date"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            className="flex-1 px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-300"
          />
          <button
            type="submit"
            className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-slate-950 text-[11px] font-bold"
          >
            Add
          </button>
        </div>
      </form>

      <div className="space-y-1.5">
        {tasks.length === 0 ? (
          <p className="text-center text-xs text-slate-400 p-4 rounded-xl bg-slate-900 border border-slate-800">
            No tasks yet. Add milestones here or generate them from a plan.
          </p>
        ) : (
          tasks.map((task) => (
            <div
              key={task.id}
              className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-between gap-2"
            >
              <button
                type="button"
                onClick={() => onToggleTask(task)}
                className="flex items-start gap-2 text-left flex-1 min-w-0"
              >
                {task.status === 'done' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <Circle className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <p
                    className={`text-xs font-medium truncate ${
                      task.status === 'done' ? 'line-through text-slate-500' : 'text-white'
                    }`}
                  >
                    {task.title}
                  </p>
                  <div className="flex items-center gap-2 text-[10px] text-slate-400 mt-0.5">
                    <span className="uppercase font-mono">{task.priority}</span>
                    {task.dueDate && (
                      <span className="flex items-center gap-0.5 font-mono tabular-nums">
                        <Clock className="w-2.5 h-2.5" />
                        {task.dueDate}
                      </span>
                    )}
                  </div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => onDeleteTask(task.id)}
                className="p-1 rounded text-rose-400 hover:bg-rose-950 shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
};

// =======================================================
// MEMORY & ACCOUNT PROFILE PANEL
// =======================================================
export const AiMemoryAndAccountPanel: React.FC<{
  user: AiAuthUser | null;
  memories: AiMemoryItem[];
  autoSpeak: boolean;
  onToggleAutoSpeak: () => void;
  onSaveMemory: (item: { key: string; label: string; value: string; category: AiMemoryItem['category'] }) => Promise<void>;
  onDeleteMemory: (id?: string) => Promise<void>;
  onSignOut: () => Promise<void>;
  authGate: React.ReactNode;
}> = ({
  user,
  memories,
  autoSpeak,
  onToggleAutoSpeak,
  onSaveMemory,
  onDeleteMemory,
  onSignOut,
  authGate,
}) => {
  const [label, setLabel] = useState('');
  const [value, setValue] = useState('');

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim() || !value.trim()) return;
    await onSaveMemory({
      key: label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_'),
      label: label.trim(),
      value: value.trim(),
      category: 'preference',
    });
    setLabel('');
    setValue('');
  };

  return (
    <div className="p-3 space-y-3">
      {/* Voice Preference */}
      <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-between gap-2">
        <div>
          <p className="text-xs font-bold text-white">Kore Female Voice Auto-Speak</p>
          <p className="text-[10px] text-slate-400">
            Off by default for long replies. Enable to automatically read short replies aloud.
          </p>
        </div>
        <button
          type="button"
          onClick={onToggleAutoSpeak}
          className={`px-3 py-1.5 rounded-lg text-[11px] font-bold shrink-0 ${
            autoSpeak
              ? 'bg-cyan-600 text-slate-950'
              : 'bg-slate-800 text-slate-300 border border-slate-700'
          }`}
        >
          {autoSpeak ? 'Enabled' : 'Manual'}
        </button>
      </div>

      {!user ? (
        authGate
      ) : (
        <>
          {/* Active User Account Card */}
          <div className="p-3 rounded-xl bg-slate-900 border border-emerald-500/30 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <UserCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-bold text-white truncate">{user.displayName}</p>
                <p className="text-[10px] text-slate-400 truncate">{user.email}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              className="px-2.5 py-1.5 rounded-lg bg-rose-950 hover:bg-rose-900 border border-rose-500/30 text-rose-200 text-[10px] font-bold flex items-center gap-1 shrink-0"
            >
              <LogOut className="w-3 h-3" />
              <span>Sign Out</span>
            </button>
          </div>

          {/* Personal Memory Manager */}
          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-white flex items-center gap-1.5">
                <Brain className="w-3.5 h-3.5 text-cyan-400" />
                Personal AI Memory ({memories.length})
              </span>
              {memories.length > 0 && (
                <button
                  type="button"
                  onClick={() => onDeleteMemory()}
                  className="text-[10px] text-rose-400 hover:underline"
                >
                  Clear All
                </button>
              )}
            </div>

            <form onSubmit={handleAddMemory} className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Preference (e.g. Budget)"
                  className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-white"
                />
                <input
                  type="text"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  placeholder="Value (e.g. PKR 40,000)"
                  className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-white"
                />
              </div>
              <button
                type="submit"
                className="w-full py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[11px] font-bold"
              >
                Save Preference to Memory
              </button>
            </form>

            <div className="space-y-1.5">
              {memories.map((m) => (
                <div
                  key={m.id}
                  className="p-2 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-between gap-2 text-[11px]"
                >
                  <div className="min-w-0">
                    <span className="font-bold text-cyan-300">{m.label}: </span>
                    <span className="text-slate-200">{m.value}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onDeleteMemory(m.id)}
                    className="text-rose-400 hover:text-rose-300 p-1 shrink-0"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
