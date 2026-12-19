import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Archive,
  CheckCircle2,
  Cpu,
  Database,
  HardDrive,
  Key,
  Lock,
  Mic,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Trash2,
  Volume2,
  Zap,
} from 'lucide-react';
import { getAdminAuthToken, setAdminAuthToken } from '../utils/storage';

interface BackupItem {
  backupId: string;
  trigger: 'scheduled' | 'manual_admin' | 'pre_migration' | 'pre_restore_guard';
  createdAt: string;
  createdBy: string;
  encrypted: boolean;
  algorithm: string;
  sizeBytes: number;
  checksumPrefix: string;
  note?: string;
  counts: {
    chats: number;
    memories: number;
    plans: number;
    tasks: number;
    aiKnowledge: number;
    hasAiConfig: boolean;
  };
}

interface RetentionPolicy {
  autoBackupIntervalHours: number;
  autoPruneEnabled: boolean;
  keepMinimumCount: number;
  maxAgeDays: number;
  protectPreMigration: boolean;
  updatedAt: string;
}

interface MonitorEvent {
  id: string;
  timestamp: string;
  category: string;
  severity: 'warning' | 'error' | 'critical';
  source: string;
  statusCode?: number;
  message: string;
  retryable: boolean;
  acknowledged?: boolean;
}

interface PublicKeySummary {
  id: string;
  label: string;
  source: 'env' | 'admin';
  cloudProjectId: string;
  maskedKey: string;
  isActive: boolean;
  health: 'healthy' | 'degraded' | 'cooldown' | 'invalid' | 'disabled';
  validationStatus: 'valid' | 'invalid' | 'unverified';
  lastValidatedAt: string | null;
  lastError: string | null;
  lastErrorCode: string | null;
  lastUsedAt: string | null;
  requests: number;
  successes: number;
  errors: number;
  quotaErrors: number;
  promptTokens: number;
  outputTokens: number;
  cooldownRemainingSec: number;
  sharedProjectWarning: boolean;
}

interface EnginePolicyConfig {
  primaryModel: string;
  backupModels: string[];
  smartFlashLiteRouting: boolean;
  lightweightModel: string;
  allowAdditionalBackups: boolean;
  updatedAt: string;
}

interface ModelHealthItem {
  model: string;
  requests: number;
  successes: number;
  errors: number;
  quotaErrors: number;
  fallbacksFrom: number;
  fallbacksTo: number;
  promptTokens: number;
  outputTokens: number;
  avgLatencyMs: number;
  lastUsedAt: string | null;
  lastError: string | null;
  cooldownRemainingSec: number;
  health: 'healthy' | 'degraded' | 'cooldown';
}

interface RecentAiRequestLog {
  id: string;
  timestamp: string;
  channel: string;
  mode: string;
  routeReason: string;
  requestedModel: string;
  modelUsed: string;
  maskedKeyId: string;
  keyLabel: string;
  fallbackUsed: boolean;
  keyRotated: boolean;
  cached: boolean;
  latencyMs: number;
  promptTokens: number;
  outputTokens: number;
  status: 'ok' | 'error';
}

interface MonitorReport {
  systemHealth: 'healthy' | 'degraded' | 'critical';
  startedAt: string;
  uptimeSec: number;
  geminiConfigured: boolean;
  quotaCooldownRemainingSec: number;
  activeKey?: {
    id: string;
    label: string;
    maskedKey: string;
    cloudProjectId: string;
  } | null;
  keyPool?: PublicKeySummary[];
  enginePolicy?: EnginePolicyConfig;
  modelHealthList?: ModelHealthItem[];
  recentRequestLogs?: RecentAiRequestLog[];
  usage: {
    totalChatRequests: number;
    totalStreamRequests: number;
    totalFastPathHits: number;
    totalCacheHits: number;
    totalTtsRequests: number;
    totalTtsFallbackUses: number;
    totalTranscribeRequests: number;
    totalBackupRuns: number;
    totalSyncRuns: number;
    totalBackupModelFallbacks?: number;
    totalPromptTokens?: number;
    totalOutputTokens?: number;
    totalTokens?: number;
    estimatedCostUsd?: number;
    cacheHitRatePct?: number;
    avgLatencyMs: number;
    p95LatencyMs: number;
  };
  errorCounts: Record<string, number>;
  totalErrors: number;
  modelPolicy?: {
    primaryModel: string;
    backupModel: string;
    lastBackupModelUsedAt: string | null;
    lastBackupModelReason: string | null;
  };
  voiceStatus: {
    koreStatus: 'ready' | 'degraded' | 'unavailable';
    lastKoreSuccessAt: string | null;
    lastTtsError: string | null;
    transcribeStatus: 'ready' | 'degraded' | 'unavailable';
    lastTranscribeSuccessAt: string | null;
  };
  databaseStatus: {
    supabaseConfigured: boolean;
    supabaseReachable: boolean;
    localStoreHealthy: boolean;
    lastDbSuccessAt: string | null;
    lastDbError: string | null;
  };
  syncStatus: {
    lastSyncAt: string | null;
    lastSyncStatus: 'ok' | 'error' | 'pending';
    lastSyncReason: string;
    lastSyncError: string | null;
    catalogVersion: number;
    counts: {
      products: number;
      categories: number;
      brands: number;
      deliveryCities: number;
      aiKnowledge: number;
    };
  };
  backupStatus: {
    lastAttemptAt: string | null;
    lastSuccessfulBackupAt: string | null;
    lastBackupId: string | null;
    lastBackupStatus: 'ok' | 'failed' | 'never';
    lastBackupError: string | null;
    lastRestoreTestAt: string | null;
    lastRestoreTestOk: boolean | null;
    lastRestoreTestSummary: string | null;
    totalBackupsCount: number;
    encryptedAtRest: boolean;
  };
  recentEvents: MonitorEvent[];
  backups: BackupItem[];
  retentionPolicy: RetentionPolicy;
}

function formatTs(iso?: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return 'Never';
  return d.toLocaleString();
}

function buildAdminHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = getAdminAuthToken();
  const headers: Record<string, string> = { ...extra };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
    headers['x-admin-token'] = token;
  }
  return headers;
}

export const AdminAiSystemMonitorPanel: React.FC<{
  onConfigRestored?: () => void;
}> = ({ onConfigRestored }) => {
  const [report, setReport] = useState<MonitorReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinLoading, setPinLoading] = useState(false);

  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Explicit admin approval modal/inline state for risky actions
  const [pendingRiskyAction, setPendingRiskyAction] = useState<{
    kind: 'restore' | 'delete' | 'retention';
    backupId?: string;
    label: string;
    payload?: Partial<RetentionPolicy>;
  } | null>(null);
  const [approvalPin, setApprovalPin] = useState('');
  const [confirmChecked, setConfirmChecked] = useState(false);

  // Editable retention draft
  const [retentionDraft, setRetentionDraft] = useState<RetentionPolicy | null>(null);

  // Add Gemini API Key Vault form (cleared on submit, never persisted client-side)
  const [newKeySecret, setNewKeySecret] = useState('');
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [newKeyProjectId, setNewKeyProjectId] = useState('');

  // Model Priority & Smart Routing draft
  const [policyDraft, setPolicyDraft] = useState<{
    primaryModel: string;
    backupModels: string[];
    smartFlashLiteRouting: boolean;
    allowAdditionalBackups: boolean;
  }>({
    primaryModel: 'gemini-4-hydrogen',
    backupModels: ['gemini-3.5-flash-lite'],
    smartFlashLiteRouting: true,
    allowAdditionalBackups: true,
  });

  const notify = (type: 'ok' | 'err', text: string) => {
    setBanner({ type, text });
    setTimeout(() => {
      setBanner((prev) => (prev?.text === text ? null : prev));
    }, 6000);
  };

  const loadMonitor = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/ai/monitor', {
        headers: buildAdminHeaders(),
      });
      if (res.status === 401 || res.status === 403) {
        setAuthRequired(true);
        setReport(null);
        return;
      }
      const json = await res.json();
      if (res.ok && json.success && json.data) {
        setAuthRequired(false);
        setReport(json.data);
        setRetentionDraft(json.data.retentionPolicy);
        if (json.data.enginePolicy) {
          setPolicyDraft({
            primaryModel: json.data.enginePolicy.primaryModel || 'gemini-4-hydrogen',
            backupModels: Array.isArray(json.data.enginePolicy.backupModels)
              ? json.data.enginePolicy.backupModels
              : ['gemini-3.5-flash-lite'],
            smartFlashLiteRouting: json.data.enginePolicy.smartFlashLiteRouting !== false,
            allowAdditionalBackups: json.data.enginePolicy.allowAdditionalBackups !== false,
          });
        }
      } else {
        notify('err', json.error || 'Failed to load AI monitoring telemetry.');
      }
    } catch (err: any) {
      notify('err', err?.message || 'Network error while fetching system health.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMonitor();
  }, [loadMonitor]);

  const handleUnlockWithPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinInput.trim()) return;
    setPinLoading(true);
    try {
      const res = await fetch('/api/admin/verify-time-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pinInput.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.adminSessionToken) {
        setAdminAuthToken(data.adminSessionToken);
        setPinInput('');
        setAuthRequired(false);
        await loadMonitor();
      } else {
        notify('err', data?.error || 'Invalid Admin Security PIN.');
      }
    } catch (err: any) {
      notify('err', err?.message || 'PIN verification failed.');
    } finally {
      setPinLoading(false);
    }
  };

  const handleForceSync = async () => {
    setBusyAction('sync');
    try {
      const res = await fetch('/api/admin/ai/sync', {
        method: 'POST',
        headers: buildAdminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ reason: 'admin_dashboard_manual_sync' }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        notify('ok', `Catalog synchronized cleanly (v${json.data.version}).`);
        await loadMonitor();
      } else {
        notify('err', json.error || 'Synchronization failed.');
      }
    } catch (err: any) {
      notify('err', err?.message || 'Sync request failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateBackup = async (trigger: 'manual_admin' | 'pre_migration') => {
    setBusyAction(`create:${trigger}`);
    try {
      const res = await fetch('/api/admin/ai/backups/create', {
        method: 'POST',
        headers: buildAdminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          trigger,
          note:
            trigger === 'pre_migration'
              ? 'Pre-migration / structural safety checkpoint'
              : 'Manual admin encrypted snapshot',
        }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        notify('ok', `Encrypted backup created (${json.data.backupId}).`);
        await loadMonitor();
      } else {
        notify('err', json.error || 'Backup creation failed.');
      }
    } catch (err: any) {
      notify('err', err?.message || 'Backup request failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestRestore = async (backupId: string) => {
    setBusyAction(`test:${backupId}`);
    try {
      const res = await fetch(`/api/admin/ai/backups/${encodeURIComponent(backupId)}/test-restore`, {
        method: 'POST',
        headers: buildAdminHeaders(),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        notify('ok', json.data.summary);
      } else {
        notify('err', json.error || 'Restore integrity check failed.');
      }
      await loadMonitor();
    } catch (err: any) {
      notify('err', err?.message || 'Restore test error.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAckAlerts = async () => {
    setBusyAction('ack');
    try {
      const res = await fetch('/api/admin/ai/alerts/ack', {
        method: 'POST',
        headers: buildAdminHeaders(),
      });
      if (res.ok) {
        notify('ok', 'All alerts marked as acknowledged.');
        await loadMonitor();
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeySecret.trim()) {
      notify('err', 'Paste a Gemini API key first.');
      return;
    }
    setBusyAction('add_key');
    try {
      const res = await fetch('/api/admin/ai/keys', {
        method: 'POST',
        headers: buildAdminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          apiKey: newKeySecret.trim(),
          label: newKeyLabel.trim() || undefined,
          cloudProjectId: newKeyProjectId.trim() || undefined,
        }),
      });
      const json = await res.json();
      setNewKeySecret('');
      if (res.ok && json.success) {
        setNewKeyLabel('');
        setNewKeyProjectId('');
        notify('ok', `Validated & encrypted key ${json.data?.maskedKey} into backend vault.`);
        await loadMonitor();
      } else {
        notify('err', json.error || 'Key validation failed before activation.');
      }
    } catch (err: any) {
      setNewKeySecret('');
      notify('err', err?.message || 'Could not validate API key.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleKey = async (keyItem: PublicKeySummary) => {
    setBusyAction(`toggle_key:${keyItem.id}`);
    try {
      const res = await fetch(`/api/admin/ai/keys/${encodeURIComponent(keyItem.id)}`, {
        method: 'PATCH',
        headers: buildAdminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ isActive: !keyItem.isActive }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        notify('ok', `Key ${keyItem.maskedKey} is now ${!keyItem.isActive ? 'active' : 'paused'}.`);
        await loadMonitor();
      } else {
        notify('err', json.error || 'Failed updating key state.');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleValidateKey = async (keyItem: PublicKeySummary) => {
    setBusyAction(`val_key:${keyItem.id}`);
    try {
      const res = await fetch(`/api/admin/ai/keys/${encodeURIComponent(keyItem.id)}/validate`, {
        method: 'POST',
        headers: buildAdminHeaders(),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        notify(
          json.data?.health === 'healthy' ? 'ok' : 'err',
          json.data?.health === 'healthy'
            ? `Key ${keyItem.maskedKey} passed live Gemini validation.`
            : `Key ${keyItem.maskedKey}: ${json.data?.lastError || 'Validation failed.'}`
        );
        await loadMonitor();
      } else {
        notify('err', json.error || 'Validation failed.');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteKey = async (keyItem: PublicKeySummary) => {
    setBusyAction(`del_key:${keyItem.id}`);
    try {
      const res = await fetch(`/api/admin/ai/keys/${encodeURIComponent(keyItem.id)}`, {
        method: 'DELETE',
        headers: buildAdminHeaders(),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        notify('ok', `Removed key ${keyItem.maskedKey} from backend vault.`);
        await loadMonitor();
      } else {
        notify('err', json.error || 'Failed removing API key.');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveModelPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('save_policy');
    try {
      const res = await fetch('/api/admin/ai/model-policy', {
        method: 'POST',
        headers: buildAdminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(policyDraft),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        notify('ok', 'Model priority & Smart Flash-Lite routing policy saved.');
        onConfigRestored?.();
        await loadMonitor();
      } else {
        notify('err', json.error || 'Failed updating routing policy.');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const toggleBackupModel = (modelId: string) => {
    setPolicyDraft((prev) => {
      const exists = prev.backupModels.includes(modelId);
      const next = exists
        ? prev.backupModels.filter((m) => m !== modelId)
        : [...prev.backupModels, modelId];
      return { ...prev, backupModels: next };
    });
  };

  const executeRiskyAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingRiskyAction) return;
    if (!confirmChecked || !approvalPin.trim()) {
      notify('err', 'Please check confirmation and enter your Admin Approval PIN.');
      return;
    }

    setBusyAction(`risky:${pendingRiskyAction.kind}`);
    try {
      let url = '';
      let method: 'POST' | 'DELETE' = 'POST';
      let body: any = {
        confirmAction: true,
        approvalPin: approvalPin.trim(),
      };

      if (pendingRiskyAction.kind === 'restore' && pendingRiskyAction.backupId) {
        url = `/api/admin/ai/backups/${encodeURIComponent(pendingRiskyAction.backupId)}/restore`;
      } else if (pendingRiskyAction.kind === 'delete' && pendingRiskyAction.backupId) {
        url = `/api/admin/ai/backups/${encodeURIComponent(pendingRiskyAction.backupId)}`;
        method = 'DELETE';
      } else if (pendingRiskyAction.kind === 'retention') {
        url = '/api/admin/ai/retention-policy';
        body = { ...body, ...(pendingRiskyAction.payload || {}) };
      }

      const res = await fetch(url, {
        method,
        headers: buildAdminHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        if (pendingRiskyAction.kind === 'restore') {
          notify(
            'ok',
            `Restored snapshot ${json.data.restoredBackupId} safely (guard backup: ${json.data.guardBackupId}).`
          );
          onConfigRestored?.();
        } else if (pendingRiskyAction.kind === 'delete') {
          notify('ok', 'Selected backup removed.');
        } else {
          notify('ok', 'Backup retention policy updated.');
        }
        setPendingRiskyAction(null);
        setApprovalPin('');
        setConfirmChecked(false);
        await loadMonitor();
      } else {
        notify('err', json.error || 'Risky operation rejected.');
      }
    } catch (err: any) {
      notify('err', err?.message || 'Operation failed.');
    } finally {
      setBusyAction(null);
    }
  };

  if (authRequired) {
    return (
      <div className="p-6 rounded-2xl bg-slate-900 border border-amber-500/40 max-w-md mx-auto space-y-4">
        <div className="flex items-center gap-3 text-amber-300">
          <Lock className="w-6 h-6 shrink-0" />
          <div>
            <h3 className="text-sm font-bold text-white">Verify Admin PIN</h3>
            <p className="text-xs text-slate-300">
              System monitoring and encrypted backups require a signed Admin Security PIN session.
            </p>
          </div>
        </div>

        {banner && (
          <div className="p-3 rounded-xl bg-rose-950/70 border border-rose-500/40 text-xs text-rose-200">
            {banner.text}
          </div>
        )}

        <form onSubmit={handleUnlockWithPin} className="flex gap-2">
          <input
            type="password"
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value)}
            placeholder="Enter Admin Security PIN"
            className="flex-1 px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white focus:outline-none focus:border-amber-400"
          />
          <button
            type="submit"
            disabled={pinLoading}
            className="px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold"
          >
            {pinLoading ? 'Verifying...' : 'Unlock'}
          </button>
        </form>
      </div>
    );
  }

  if (loading && !report) {
    return (
      <div className="p-8 rounded-2xl bg-slate-900 border border-slate-800 text-center text-xs text-slate-300">
        Loading live AI telemetry, sync metrics, and encrypted backup vault...
      </div>
    );
  }

  if (!report) return null;

  const healthColor =
    report.systemHealth === 'healthy'
      ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
      : report.systemHealth === 'degraded'
      ? 'border-amber-500/40 bg-amber-950/30 text-amber-300'
      : 'border-rose-500/40 bg-rose-950/30 text-rose-300';

  return (
    <div className="space-y-6 animate-fadeIn">
      {banner && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
            banner.type === 'ok'
              ? 'bg-emerald-950/80 border-emerald-500/40 text-emerald-200'
              : 'bg-rose-950/80 border-rose-500/40 text-rose-200'
          }`}
        >
          {banner.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {/* System Health Top Header */}
      <div className="p-5 rounded-2xl bg-slate-900 border border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className={`p-3 rounded-xl border ${healthColor}`}>
            <Activity className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-base font-bold text-white">ZST AI System Health & Recovery</h3>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase border ${healthColor}`}
              >
                {report.systemHealth}
              </span>
              {report.quotaCooldownRemainingSec > 0 && (
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-amber-950 border border-amber-500/40 text-amber-300">
                  Quota Cooldown: {report.quotaCooldownRemainingSec}s
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Authorized admin telemetry • Uptime {Math.floor(report.uptimeSec / 60)}m • Gemini Key{' '}
              {report.geminiConfigured ? 'Configured' : 'Missing'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => void loadMonitor()}
            disabled={loading}
            className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={handleForceSync}
            disabled={busyAction !== null}
            className="px-3.5 py-2 rounded-xl bg-cyan-700 hover:bg-cyan-600 text-white text-xs font-bold flex items-center gap-1.5"
          >
            <Zap className="w-3.5 h-3.5" />
            <span>{busyAction === 'sync' ? 'Syncing...' : 'Force Sync Now'}</span>
          </button>

          <button
            type="button"
            onClick={() => handleCreateBackup('manual_admin')}
            disabled={busyAction !== null}
            className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5"
          >
            <Archive className="w-3.5 h-3.5" />
            <span>{busyAction === 'create:manual_admin' ? 'Backing Up...' : 'Backup Now'}</span>
          </button>

          <button
            type="button"
            onClick={() => handleCreateBackup('pre_migration')}
            disabled={busyAction !== null}
            className="px-3.5 py-2 rounded-xl bg-purple-700 hover:bg-purple-600 text-white text-xs font-bold flex items-center gap-1.5"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Pre-Migration Checkpoint</span>
          </button>
        </div>
      </div>

      {/* 6 Core Monitoring Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {/* 1. Last Backup */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
              <Archive className="w-4 h-4 text-blue-400" />
              Last Successful Backup
            </span>
            <span
              className={`px-2 py-0.5 rounded text-[10px] font-mono uppercase ${
                report.backupStatus.lastBackupStatus === 'ok'
                  ? 'bg-emerald-950 text-emerald-300'
                  : report.backupStatus.lastBackupStatus === 'failed'
                  ? 'bg-rose-950 text-rose-300'
                  : 'bg-slate-800 text-slate-300'
              }`}
            >
              {report.backupStatus.lastBackupStatus}
            </span>
          </div>
          <p className="text-sm font-bold text-white">{formatTs(report.backupStatus.lastSuccessfulBackupAt)}</p>
          <p className="text-[11px] text-slate-400">
            Vault: {report.backupStatus.totalBackupsCount} snapshots • AES-256-GCM Encrypted
          </p>
          <p className="text-[11px] text-cyan-300">
            Restore Test:{' '}
            {report.backupStatus.lastRestoreTestOk === true
              ? `Passed (${formatTs(report.backupStatus.lastRestoreTestAt)})`
              : report.backupStatus.lastRestoreTestOk === false
              ? 'Failed — inspect alerts'
              : 'Not run yet'}
          </p>
        </div>

        {/* 2. Latest Synchronization */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
              <RefreshCw className="w-4 h-4 text-cyan-400" />
              Knowledge Synchronization
            </span>
            <span className="px-2 py-0.5 rounded bg-cyan-950 text-cyan-300 text-[10px] font-mono uppercase">
              v{report.syncStatus.catalogVersion} ({report.syncStatus.lastSyncStatus})
            </span>
          </div>
          <p className="text-sm font-bold text-white">{formatTs(report.syncStatus.lastSyncAt)}</p>
          <p className="text-[11px] text-slate-400">
            {report.syncStatus.counts.products} products • {report.syncStatus.counts.deliveryCities} cities •{' '}
            {report.syncStatus.counts.aiKnowledge} knowledge rules
          </p>
          <p className="text-[11px] text-slate-400">Trigger: {report.syncStatus.lastSyncReason}</p>
        </div>

        {/* 3. API Usage, Tokens & Cost */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
              <Zap className="w-4 h-4 text-amber-400" />
              Tokens, Cache &amp; Latency
            </span>
            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] font-mono">
              avg {report.usage.avgLatencyMs}ms • cache {report.usage.cacheHitRatePct ?? 0}%
            </span>
          </div>
          <p className="text-sm font-bold text-white">
            {report.usage.totalChatRequests} Turns • {(report.usage.totalTokens || 0).toLocaleString()} tok
          </p>
          <p className="text-[11px] text-slate-400">
            Prompt: {(report.usage.totalPromptTokens || 0).toLocaleString()} • Out:{' '}
            {(report.usage.totalOutputTokens || 0).toLocaleString()} • Est: $
            {(report.usage.estimatedCostUsd || 0).toFixed(4)}
          </p>
          <p className="text-[11px] text-cyan-300">
            Active Key: {report.activeKey?.maskedKey || 'None'} ({report.activeKey?.label || 'Unset'})
          </p>
          <p className="text-[11px] text-slate-400">
            Primary: {report.enginePolicy?.primaryModel || report.modelPolicy?.primaryModel || 'gemini-4-hydrogen'} •
            Failovers: {report.usage.totalBackupModelFallbacks || 0}
          </p>
        </div>

        {/* 4. API & Quota Errors */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-rose-400" />
              API Errors & Quota Protection
            </span>
            <span className="px-2 py-0.5 rounded bg-rose-950 text-rose-300 text-[10px] font-mono">
              {report.totalErrors} total
            </span>
          </div>
          <p className="text-sm font-bold text-white">
            Gemini: {report.errorCounts.gemini_api || 0} • Quota (429): {report.errorCounts.quota_exhausted || 0}
          </p>
          <p className="text-[11px] text-slate-400">
            Slow (&gt;8s): {report.errorCounts.slow_response || 0} • Sync Errors:{' '}
            {report.errorCounts.sync_failure || 0}
          </p>
          <p className="text-[11px] text-emerald-400">Quota-exhausted auto-retries: Disabled (Safe Mode)</p>
        </div>

        {/* 5. Voice & Speech Status */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
              <Volume2 className="w-4 h-4 text-purple-400" />
              Voice & Speech Services
            </span>
            <span className="px-2 py-0.5 rounded bg-purple-950 text-purple-300 text-[10px] font-mono uppercase">
              Kore: {report.voiceStatus.koreStatus}
            </span>
          </div>
          <p className="text-sm font-bold text-white">
            TTS: {report.usage.totalTtsRequests} ({report.usage.totalTtsFallbackUses} fallback)
          </p>
          <p className="text-[11px] text-slate-400 flex items-center gap-1">
            <Mic className="w-3 h-3 text-cyan-400" />
            <span>
              Transcribe: {report.voiceStatus.transcribeStatus} ({report.usage.totalTranscribeRequests} clips)
            </span>
          </p>
          <p className="text-[11px] text-slate-400">
            TTS Errors: {report.errorCounts.tts || 0} • Speech Errors: {report.errorCounts.speech_recognition || 0}
          </p>
        </div>

        {/* 6. Database & Auth Status */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
              <Database className="w-4 h-4 text-emerald-400" />
              Database & Auth Guard
            </span>
            <span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-300 text-[10px] font-mono">
              {report.databaseStatus.localStoreHealthy ? 'Local Store OK' : 'Local Store Error'}
            </span>
          </div>
          <p className="text-sm font-bold text-white">
            Supabase:{' '}
            {!report.databaseStatus.supabaseConfigured
              ? 'Not Configured (Local Vault Active)'
              : report.databaseStatus.supabaseReachable
              ? 'Connected & Reachable'
              : 'Fallback Active'}
          </p>
          <p className="text-[11px] text-slate-400">
            DB Errors: {report.errorCounts.database || 0} • Auth Failures: {report.errorCounts.auth || 0}
          </p>
          {report.databaseStatus.lastDbError && (
            <p className="text-[11px] text-amber-300 truncate">{report.databaseStatus.lastDbError}</p>
          )}
        </div>
      </div>

      {/* Model Priority, Smart Routing & Quota Health */}
      <form
        onSubmit={handleSaveModelPolicy}
        className="p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div>
            <h4 className="text-xs font-bold text-white uppercase tracking-wider font-mono flex items-center gap-2">
              <Sliders className="w-4 h-4 text-cyan-400" />
              <span>Model Priority Chain &amp; Smart Quota Optimization</span>
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Primary model handles complex planning &amp; store intelligence; <span className="font-mono text-cyan-300">gemini-3.5-flash-lite</span> accelerates lightweight Q&amp;A and acts as automatic backup failover.
            </p>
          </div>
          <button
            type="submit"
            disabled={busyAction !== null}
            className="px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold shrink-0"
          >
            {busyAction === 'save_policy' ? 'Saving...' : 'Save Routing Policy'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-[10px] font-mono uppercase text-slate-400">
              1. Primary Intelligence Model
            </label>
            <select
              value={policyDraft.primaryModel}
              onChange={(e) => setPolicyDraft({ ...policyDraft, primaryModel: e.target.value })}
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white"
            >
              <option value="gemini-4-hydrogen">gemini-4-hydrogen (Primary Default)</option>
              <option value="gemini-3.1-pro-preview">gemini-3.1-pro-preview (Deep Reasoning)</option>
              <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (High-Volume Lite)</option>
            </select>
          </div>

          <div className="space-y-2">
            <label className="block text-[10px] font-mono uppercase text-slate-400">
              2. Smart Quota Saver &amp; Failover Controls
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={policyDraft.smartFlashLiteRouting}
                onChange={(e) =>
                  setPolicyDraft({ ...policyDraft, smartFlashLiteRouting: e.target.checked })
                }
              />
              <span>
                Smart route simple Q&amp;A, short summaries &amp; intent checks to <span className="font-mono text-cyan-300">gemini-3.5-flash-lite</span>
              </span>
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={policyDraft.allowAdditionalBackups}
                onChange={(e) =>
                  setPolicyDraft({ ...policyDraft, allowAdditionalBackups: e.target.checked })
                }
              />
              <span>Allow secondary compatible backup models after Flash-Lite</span>
            </label>
          </div>
        </div>

        <div className="space-y-2">
          <span className="block text-[10px] font-mono uppercase text-slate-400">
            Ordered Backup Failover Chain (TTS &amp; Transcribe stay isolated on Kore/Transcribe models)
          </span>
          <div className="flex flex-wrap gap-2">
            {['gemini-3.5-flash-lite', 'gemini-4-argon', 'gemini-4-neon', 'gemini-3.1-pro-preview'].map((mId) => {
              const active = policyDraft.backupModels.includes(mId);
              const isPrimary = policyDraft.primaryModel === mId;
              return (
                <button
                  key={mId}
                  type="button"
                  disabled={isPrimary}
                  onClick={() => toggleBackupModel(mId)}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-mono border transition-colors ${
                    isPrimary
                      ? 'bg-slate-950 border-slate-800 text-slate-600 cursor-not-allowed'
                      : active
                      ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  {active ? '✓ ' : '+ '}
                  {mId}
                  {mId === 'gemini-3.5-flash-lite' ? ' (Recommended Backup)' : ''}
                </button>
              );
            })}
          </div>
        </div>

        {Array.isArray(report.modelHealthList) && report.modelHealthList.length > 0 && (
          <div className="overflow-x-auto pt-2 border-t border-slate-800">
            <table className="w-full text-left text-[11px]">
              <thead>
                <tr className="text-slate-400 font-mono uppercase border-b border-slate-800">
                  <th className="py-2 pr-3">Model ID</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Reqs</th>
                  <th className="py-2 pr-3">429s / Errs</th>
                  <th className="py-2 pr-3">Failovers</th>
                  <th className="py-2 pr-3">Tokens</th>
                  <th className="py-2 pr-3">Avg Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {report.modelHealthList.map((m) => (
                  <tr key={m.model} className="text-slate-200">
                    <td className="py-2 pr-3 font-mono font-bold text-white flex items-center gap-1.5">
                      <Cpu className="w-3.5 h-3.5 text-cyan-400" />
                      <span>{m.model}</span>
                    </td>
                    <td className="py-2 pr-3">
                      <span
                        className={`px-2 py-0.5 rounded font-mono text-[10px] uppercase ${
                          m.health === 'healthy'
                            ? 'bg-emerald-950 text-emerald-300'
                            : m.health === 'cooldown'
                            ? 'bg-amber-950 text-amber-300'
                            : 'bg-rose-950 text-rose-300'
                        }`}
                      >
                        {m.health}
                        {m.cooldownRemainingSec > 0 ? ` (${m.cooldownRemainingSec}s)` : ''}
                      </span>
                    </td>
                    <td className="py-2 pr-3 font-mono">{m.requests}</td>
                    <td className="py-2 pr-3 font-mono">
                      {m.quotaErrors} / {m.errors}
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      -{m.fallbacksFrom} / +{m.fallbacksTo}
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {(m.promptTokens + m.outputTokens).toLocaleString()}
                    </td>
                    <td className="py-2 pr-3 font-mono">{m.avgLatencyMs}ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </form>

      {/* Backend Gemini API Key Vault & Multi-Key Rotation */}
      <div className="p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div>
            <h4 className="text-xs font-bold text-white uppercase tracking-wider font-mono flex items-center gap-2">
              <Key className="w-4 h-4 text-amber-400" />
              <span>Encrypted Backend Gemini API Key Vault ({report.keyPool?.length || 0})</span>
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Keys are validated via Gemini before activation, stored AES-256-GCM encrypted server-side only, and rotated automatically on project quota/429 errors. Different keys under the same Google Cloud Project share project quota — tag distinct Cloud Project IDs for true quota separation.
            </p>
          </div>
        </div>

        <form onSubmit={handleAddKey} className="grid grid-cols-1 md:grid-cols-4 gap-2.5 items-end">
          <div className="md:col-span-2">
            <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
              New Gemini API Key (Validated Before Saving)
            </label>
            <input
              type="password"
              autoComplete="off"
              value={newKeySecret}
              onChange={(e) => setNewKeySecret(e.target.value)}
              placeholder="Paste AIza... key (encrypted server-side immediately)"
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-amber-500"
            />
          </div>
          <div>
            <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
              Key Label
            </label>
            <input
              type="text"
              value={newKeyLabel}
              onChange={(e) => setNewKeyLabel(e.target.value)}
              placeholder="e.g. Project B Backup"
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-amber-500"
            />
          </div>
          <div className="flex gap-2">
            <div className="flex-1">
              <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                Cloud Project Tag
              </label>
              <input
                type="text"
                value={newKeyProjectId}
                onChange={(e) => setNewKeyProjectId(e.target.value)}
                placeholder="gcp-project-2"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-amber-500"
              />
            </div>
            <button
              type="submit"
              disabled={busyAction !== null}
              className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold flex items-center gap-1 shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{busyAction === 'add_key' ? 'Validating...' : 'Validate & Add'}</span>
            </button>
          </div>
        </form>

        <div className="space-y-2.5">
          {(report.keyPool || []).map((k) => (
            <div
              key={k.id}
              className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-bold text-white">{k.label}</span>
                  <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-[10px] text-cyan-300">
                    {k.maskedKey}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-blue-950 border border-blue-500/30 font-mono text-[10px] uppercase text-blue-300">
                    {k.source}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-900 font-mono text-[10px] text-slate-300">
                    Project: {k.cloudProjectId}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded font-mono text-[10px] uppercase ${
                      k.health === 'healthy'
                        ? 'bg-emerald-950 text-emerald-300'
                        : k.health === 'cooldown'
                        ? 'bg-amber-950 text-amber-300'
                        : k.health === 'disabled'
                        ? 'bg-slate-800 text-slate-400'
                        : 'bg-rose-950 text-rose-300'
                    }`}
                  >
                    {k.health}
                    {k.cooldownRemainingSec > 0 ? ` (${k.cooldownRemainingSec}s)` : ''}
                  </span>
                  {k.sharedProjectWarning && (
                    <span className="px-2 py-0.5 rounded bg-amber-950/60 border border-amber-500/40 text-[10px] text-amber-300">
                      Shares project quota with another active key
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-400 font-mono">
                  Reqs: {k.requests} • OK: {k.successes} • Errs: {k.errors} • 429s: {k.quotaErrors} • Tokens:{' '}
                  {(k.promptTokens + k.outputTokens).toLocaleString()}
                </p>
                {k.lastError && <p className="text-[11px] text-amber-300 break-words">{k.lastError}</p>}
              </div>

              <div className="flex items-center gap-2 shrink-0 flex-wrap">
                <button
                  type="button"
                  onClick={() => void handleValidateKey(k)}
                  disabled={busyAction !== null}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[11px] font-bold border border-slate-700"
                >
                  {busyAction === `val_key:${k.id}` ? 'Checking...' : 'Re-validate'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleToggleKey(k)}
                  disabled={busyAction !== null}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-bold border border-slate-700"
                >
                  {k.isActive ? 'Disable' : 'Enable'}
                </button>
                {k.source !== 'env' && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteKey(k)}
                    disabled={busyAction !== null}
                    className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-950"
                    title="Delete key from backend vault"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Recent Per-Request Attribution Log */}
      {Array.isArray(report.recentRequestLogs) && report.recentRequestLogs.length > 0 && (
        <div className="p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <h4 className="text-xs font-bold text-white uppercase tracking-wider font-mono flex items-center gap-2">
              <Zap className="w-4 h-4 text-cyan-400" />
              <span>Recent AI Request Attribution ({report.recentRequestLogs.length})</span>
            </h4>
          </div>
          <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
            {report.recentRequestLogs.map((log) => (
              <div
                key={log.id}
                className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                  <span className="px-1.5 py-0.5 rounded bg-slate-900 font-mono uppercase text-cyan-300 text-[10px]">
                    {log.channel}
                  </span>
                  <span className="font-mono text-white font-semibold">
                    {log.requestedModel !== log.modelUsed
                      ? `${log.requestedModel} → ${log.modelUsed}`
                      : log.modelUsed}
                  </span>
                  <span className="font-mono text-slate-400">{log.maskedKeyId}</span>
                  <span className="text-slate-400">{log.routeReason}</span>
                  {log.fallbackUsed && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-950 text-amber-300 font-mono text-[10px]">
                      BACKUP MODEL
                    </span>
                  )}
                  {log.keyRotated && (
                    <span className="px-1.5 py-0.5 rounded bg-purple-950 text-purple-300 font-mono text-[10px]">
                      KEY ROTATED
                    </span>
                  )}
                  {log.cached && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 font-mono text-[10px]">
                      CACHED
                    </span>
                  )}
                </div>
                <span className="font-mono text-slate-400 whitespace-nowrap shrink-0">
                  {log.latencyMs}ms • {(log.promptTokens + log.outputTokens).toLocaleString()} tok
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Inline Admin Approval Dialog for Risky Operations */}
      {pendingRiskyAction && (
        <form
          onSubmit={executeRiskyAction}
          className="p-5 rounded-2xl bg-amber-950/40 border border-amber-500/60 space-y-3"
        >
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold text-amber-200 uppercase font-mono flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-400" />
              <span>Admin Approval Required — {pendingRiskyAction.label}</span>
            </h4>
            <button
              type="button"
              onClick={() => {
                setPendingRiskyAction(null);
                setApprovalPin('');
                setConfirmChecked(false);
              }}
              className="text-xs text-slate-400 hover:text-white"
            >
              Cancel
            </button>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={confirmChecked}
              onChange={(e) => setConfirmChecked(e.target.checked)}
              className="rounded border-amber-500"
            />
            <span>
              I confirm this administrative change (restores create a safety guard backup beforehand).
            </span>
          </label>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="password"
              value={approvalPin}
              onChange={(e) => setApprovalPin(e.target.value)}
              placeholder="Enter Admin Approval PIN to authorize"
              className="flex-1 px-3.5 py-2 rounded-xl bg-slate-950 border border-amber-500/40 text-xs text-white focus:outline-none"
            />
            <button
              type="submit"
              disabled={busyAction !== null}
              className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold"
            >
              {busyAction?.startsWith('risky:') ? 'Executing...' : 'Approve & Execute'}
            </button>
          </div>
        </form>
      )}

      {/* Encrypted Backup & Recovery Vault */}
      <div className="p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div>
            <h4 className="text-xs font-bold text-white uppercase tracking-wider font-mono flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-blue-400" />
              <span>Encrypted AI Backup & Recovery Vault ({report.backups.length})</span>
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Isolated server-only snapshots covering user chats, plans, tasks, memories, and AI configuration. Existing
              backups are never auto-deleted unless an explicit retention policy enables pruning.
            </p>
          </div>
        </div>

        {report.backups.length === 0 ? (
          <p className="text-xs text-slate-400 py-4 text-center">No backups created yet. Click "Backup Now".</p>
        ) : (
          <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
            {report.backups.map((b) => (
              <div
                key={b.backupId}
                className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-mono font-bold text-white">{b.backupId}</span>
                    <span className="px-2 py-0.5 rounded bg-blue-950 border border-blue-500/30 text-blue-300 text-[10px] font-mono uppercase">
                      {b.trigger}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-emerald-950 border border-emerald-500/30 text-emerald-300 text-[10px] font-mono">
                      {b.algorithm} • sha:{b.checksumPrefix}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    {formatTs(b.createdAt)} • By {b.createdBy} • {(b.sizeBytes / 1024).toFixed(1)} KB •{' '}
                    {b.counts.chats} chats, {b.counts.plans} plans, {b.counts.tasks} tasks, {b.counts.memories} mem
                  </p>
                  {b.note && <p className="text-[11px] text-slate-500">{b.note}</p>}
                </div>

                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  <button
                    type="button"
                    onClick={() => handleTestRestore(b.backupId)}
                    disabled={busyAction !== null}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[11px] font-bold border border-slate-700"
                  >
                    {busyAction === `test:${b.backupId}` ? 'Testing...' : 'Test Restore'}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setConfirmChecked(false);
                      setApprovalPin('');
                      setPendingRiskyAction({
                        kind: 'restore',
                        backupId: b.backupId,
                        label: `Restore Snapshot ${b.backupId}`,
                      });
                    }}
                    disabled={busyAction !== null}
                    className="px-3 py-1.5 rounded-lg bg-amber-950 hover:bg-amber-900 text-amber-200 text-[11px] font-bold border border-amber-500/40 flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Restore</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setConfirmChecked(false);
                      setApprovalPin('');
                      setPendingRiskyAction({
                        kind: 'delete',
                        backupId: b.backupId,
                        label: `Delete Snapshot ${b.backupId}`,
                      });
                    }}
                    disabled={busyAction !== null || report.backups.length <= 1}
                    title={
                      report.backups.length <= 1
                        ? 'Cannot delete the last remaining snapshot'
                        : 'Delete snapshot (requires admin PIN approval)'
                    }
                    className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-950 disabled:opacity-40"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Retention Policy Settings */}
        {retentionDraft && (
          <div className="pt-3 border-t border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <div>
              <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                Schedule (Hours)
              </label>
              <input
                type="number"
                min={1}
                max={168}
                value={retentionDraft.autoBackupIntervalHours}
                onChange={(e) =>
                  setRetentionDraft({
                    ...retentionDraft,
                    autoBackupIntervalHours: Math.max(1, Number(e.target.value) || 6),
                  })
                }
                className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white"
              />
            </div>

            <div>
              <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                Min Keep Count
              </label>
              <input
                type="number"
                min={5}
                max={200}
                value={retentionDraft.keepMinimumCount}
                onChange={(e) =>
                  setRetentionDraft({
                    ...retentionDraft,
                    keepMinimumCount: Math.max(5, Number(e.target.value) || 10),
                  })
                }
                className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white"
              />
            </div>

            <div>
              <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                Max Age (Days)
              </label>
              <input
                type="number"
                min={7}
                max={365}
                value={retentionDraft.maxAgeDays}
                onChange={(e) =>
                  setRetentionDraft({
                    ...retentionDraft,
                    maxAgeDays: Math.max(7, Number(e.target.value) || 30),
                  })
                }
                className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-300 py-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={retentionDraft.autoPruneEnabled}
                onChange={(e) =>
                  setRetentionDraft({ ...retentionDraft, autoPruneEnabled: e.target.checked })
                }
              />
              <span>Auto-Prune Expired</span>
            </label>

            <button
              type="button"
              onClick={() => {
                setConfirmChecked(false);
                setApprovalPin('');
                setPendingRiskyAction({
                  kind: 'retention',
                  label: 'Update Backup Retention Policy',
                  payload: retentionDraft,
                });
              }}
              className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold border border-slate-700"
            >
              Save Policy (PIN)
            </button>
          </div>
        )}
      </div>

      {/* Recent Error & Alert Log */}
      <div className="p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <h4 className="text-xs font-bold text-white uppercase tracking-wider font-mono flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400" />
            <span>Self-Monitoring Alert Log ({report.recentEvents.length})</span>
          </h4>
          {report.recentEvents.some((e) => !e.acknowledged) && (
            <button
              type="button"
              onClick={handleAckAlerts}
              disabled={busyAction !== null}
              className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-bold"
            >
              Acknowledge All
            </button>
          )}
        </div>

        {report.recentEvents.length === 0 ? (
          <p className="text-xs text-emerald-400 py-3">
            No errors detected across Gemini API, quota, voice, database, auth, sync, or backups.
          </p>
        ) : (
          <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
            {report.recentEvents.map((ev) => (
              <div
                key={ev.id}
                className={`p-3 rounded-xl border text-xs flex items-start justify-between gap-3 ${
                  ev.severity === 'critical'
                    ? 'bg-rose-950/40 border-rose-500/40 text-rose-200'
                    : ev.severity === 'error'
                    ? 'bg-amber-950/30 border-amber-500/30 text-amber-200'
                    : 'bg-slate-950 border-slate-800 text-slate-300'
                } ${ev.acknowledged ? 'opacity-60' : ''}`}
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-1.5 py-0.5 rounded bg-slate-900 text-[10px] font-mono uppercase">
                      {ev.category}
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">{ev.source}</span>
                    {ev.statusCode && (
                      <span className="font-mono text-[10px] text-slate-400">HTTP {ev.statusCode}</span>
                    )}
                  </div>
                  <p className="text-xs break-words">{ev.message}</p>
                </div>
                <span className="text-[10px] text-slate-400 whitespace-nowrap shrink-0">
                  {formatTs(ev.timestamp)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
