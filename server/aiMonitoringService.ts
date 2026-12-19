import fs from "fs";
import fsPromises from "fs/promises";
import path from "path";
import type { SupabaseClient } from "@supabase/supabase-js";

export type MonitorErrorCategory =
  | "gemini_api"
  | "quota_exhausted"
  | "tts"
  | "speech_recognition"
  | "database"
  | "auth"
  | "slow_response"
  | "backup_failure"
  | "sync_failure";

export interface MonitorErrorEvent {
  id: string;
  timestamp: string;
  category: MonitorErrorCategory;
  severity: "warning" | "error" | "critical";
  source: string;
  statusCode?: number;
  message: string;
  retryable: boolean;
  acknowledged?: boolean;
}

export interface BackupStatusSummary {
  lastAttemptAt: string | null;
  lastSuccessfulBackupAt: string | null;
  lastBackupId: string | null;
  lastBackupStatus: "ok" | "failed" | "never";
  lastBackupError: string | null;
  lastRestoreTestAt: string | null;
  lastRestoreTestOk: boolean | null;
  lastRestoreTestSummary: string | null;
  totalBackupsCount: number;
  encryptedAtRest: boolean;
}

export interface SyncStatusSummary {
  lastSyncAt: string | null;
  lastSyncStatus: "ok" | "error" | "pending";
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
}

export interface ModelUsageMetrics {
  model: string;
  requests: number;
  successes: number;
  errors: number;
  quotaErrors: number;
  fallbacksFrom: number;
  fallbacksTo: number;
  promptTokens: number;
  outputTokens: number;
  totalLatencyMs: number;
  latencyCount: number;
  lastUsedAt: string | null;
  lastError: string | null;
  cooldownUntilMs: number;
}

export interface RecentAiRequestLog {
  id: string;
  timestamp: string;
  channel: "chat" | "stream" | "fast_path" | "cache_hit" | "tts" | "transcribe" | "consultant" | "visualizer";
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
  status: "ok" | "error";
}

interface MonitorDiskState {
  startedAt: string;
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
    totalBackupModelFallbacks: number;
    totalPromptTokens: number;
    totalOutputTokens: number;
    estimatedCostUsd: number;
  };
  errorCounts: Record<MonitorErrorCategory, number>;
  recentLatencyMs: number[];
  slowResponseThresholdMs: number;
  modelFailoverStatus: {
    primaryModel: string;
    backupModel: string;
    lastBackupModelUsedAt: string | null;
    lastBackupModelReason: string | null;
  };
  modelMetrics: Record<string, ModelUsageMetrics>;
  recentRequestLogs: RecentAiRequestLog[];
  voiceStatus: {
    koreStatus: "ready" | "degraded" | "unavailable";
    lastKoreSuccessAt: string | null;
    lastTtsError: string | null;
    transcribeStatus: "ready" | "degraded" | "unavailable";
    lastTranscribeSuccessAt: string | null;
  };
  databaseStatus: {
    supabaseConfigured: boolean;
    localStoreHealthy: boolean;
    lastDbSuccessAt: string | null;
    lastDbError: string | null;
  };
  syncStatus: SyncStatusSummary;
  backupStatus: BackupStatusSummary;
  quotaCooldownUntilMs: number;
  recentEvents: MonitorErrorEvent[];
}

const MONITOR_FILE = path.resolve(process.cwd(), "server", "ai_monitor_state.json");
const MAX_RECENT_EVENTS = 100;
const MAX_LATENCY_SAMPLES = 50;
const MAX_REQUEST_LOGS = 40;

const MODEL_PRICING_PER_1M_USD: Record<string, { input: number; output: number }> = {
  "gemini-4-hydrogen": { input: 0.3, output: 2.5 },
  "gemini-3.5-flash-lite": { input: 0.075, output: 0.3 },
  "gemini-3.1-pro-preview": { input: 1.25, output: 10.0 },
  "gemini-4-argon": { input: 0.15, output: 0.6 },
  "gemini-4-neon": { input: 0.15, output: 0.6 },
  "gemini-3.8-flash-lite-tts": { input: 0.1, output: 0.4 },
  "gemini-3.5-transcribe": { input: 0.1, output: 0.4 },
};

function estimateUsdCost(model: string, promptTokens: number, outputTokens: number): number {
  const rate = MODEL_PRICING_PER_1M_USD[model] || { input: 0.15, output: 0.6 };
  return (promptTokens / 1_000_000) * rate.input + (outputTokens / 1_000_000) * rate.output;
}

function sanitizeLogMessage(raw: unknown): string {
  return String(raw ?? "Unknown error")
    .replace(/AIza[0-9A-Za-z\-_]{10,}/g, "[REDACTED_KEY]")
    .replace(/sb_secret_[0-9A-Za-z\-_]{10,}/g, "[REDACTED_SECRET]")
    .replace(/eyJ[A-Za-z0-9\-_]{10,}\.[A-Za-z0-9\-_]{10,}\.[A-Za-z0-9\-_]{6,}/g, "[REDACTED_TOKEN]")
    .replace(/zst_(?:uauth|adm)_[A-Za-z0-9\-_.]+/g, "[REDACTED_SESSION]")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 320);
}

function createInitialState(): MonitorDiskState {
  return {
    startedAt: new Date().toISOString(),
    usage: {
      totalChatRequests: 0,
      totalStreamRequests: 0,
      totalFastPathHits: 0,
      totalCacheHits: 0,
      totalTtsRequests: 0,
      totalTtsFallbackUses: 0,
      totalTranscribeRequests: 0,
      totalBackupRuns: 0,
      totalSyncRuns: 0,
      totalBackupModelFallbacks: 0,
      totalPromptTokens: 0,
      totalOutputTokens: 0,
      estimatedCostUsd: 0,
    },
    errorCounts: {
      gemini_api: 0,
      quota_exhausted: 0,
      tts: 0,
      speech_recognition: 0,
      database: 0,
      auth: 0,
      slow_response: 0,
      backup_failure: 0,
      sync_failure: 0,
    },
    recentLatencyMs: [],
    slowResponseThresholdMs: 8000,
    modelFailoverStatus: {
      primaryModel: "gemini-4-hydrogen",
      backupModel: "gemini-3.5-flash-lite",
      lastBackupModelUsedAt: null,
      lastBackupModelReason: null,
    },
    modelMetrics: {},
    recentRequestLogs: [],
    voiceStatus: {
      koreStatus: process.env.GEMINI_API_KEY ? "ready" : "degraded",
      lastKoreSuccessAt: null,
      lastTtsError: null,
      transcribeStatus: process.env.GEMINI_API_KEY ? "ready" : "unavailable",
      lastTranscribeSuccessAt: null,
    },
    databaseStatus: {
      supabaseConfigured: Boolean(process.env.SUPABASE_URL && (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY)),
      localStoreHealthy: true,
      lastDbSuccessAt: null,
      lastDbError: null,
    },
    syncStatus: {
      lastSyncAt: null,
      lastSyncStatus: "pending",
      lastSyncReason: "boot",
      lastSyncError: null,
      catalogVersion: 1,
      counts: {
        products: 0,
        categories: 0,
        brands: 0,
        deliveryCities: 0,
        aiKnowledge: 0,
      },
    },
    backupStatus: {
      lastAttemptAt: null,
      lastSuccessfulBackupAt: null,
      lastBackupId: null,
      lastBackupStatus: "never",
      lastBackupError: null,
      lastRestoreTestAt: null,
      lastRestoreTestOk: null,
      lastRestoreTestSummary: null,
      totalBackupsCount: 0,
      encryptedAtRest: true,
    },
    quotaCooldownUntilMs: 0,
    recentEvents: [],
  };
}

class AiMonitoringService {
  private state: MonitorDiskState;
  private persistChain: Promise<void> = Promise.resolve();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private primaryCooldownUntilMs: number = 0;

  constructor() {
    this.state = this.loadState();
  }

  private loadState(): MonitorDiskState {
    const fallback = createInitialState();
    try {
      if (fs.existsSync(MONITOR_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(MONITOR_FILE, "utf8"));
        return {
          ...fallback,
          ...parsed,
          startedAt: new Date().toISOString(),
          usage: { ...fallback.usage, ...(parsed.usage || {}) },
          errorCounts: { ...fallback.errorCounts, ...(parsed.errorCounts || {}) },
          modelFailoverStatus: {
            ...fallback.modelFailoverStatus,
            ...(parsed.modelFailoverStatus || {}),
            primaryModel: parsed.modelFailoverStatus?.primaryModel || "gemini-4-hydrogen",
            backupModel: parsed.modelFailoverStatus?.backupModel || "gemini-3.5-flash-lite",
          },
          modelMetrics: parsed.modelMetrics && typeof parsed.modelMetrics === "object" ? parsed.modelMetrics : {},
          recentRequestLogs: Array.isArray(parsed.recentRequestLogs) ? parsed.recentRequestLogs.slice(0, MAX_REQUEST_LOGS) : [],
          voiceStatus: { ...fallback.voiceStatus, ...(parsed.voiceStatus || {}) },
          databaseStatus: {
            ...fallback.databaseStatus,
            ...(parsed.databaseStatus || {}),
            supabaseConfigured: fallback.databaseStatus.supabaseConfigured,
          },
          syncStatus: {
            ...fallback.syncStatus,
            ...(parsed.syncStatus || {}),
            counts: { ...fallback.syncStatus.counts, ...(parsed.syncStatus?.counts || {}) },
          },
          backupStatus: { ...fallback.backupStatus, ...(parsed.backupStatus || {}) },
          recentLatencyMs: Array.isArray(parsed.recentLatencyMs) ? parsed.recentLatencyMs.slice(-MAX_LATENCY_SAMPLES) : [],
          recentEvents: Array.isArray(parsed.recentEvents) ? parsed.recentEvents.slice(0, MAX_RECENT_EVENTS) : [],
          quotaCooldownUntilMs: 0,
        };
      }
    } catch (err) {
      console.warn("[AI Monitor] Could not load persisted state, starting fresh:", err);
    }
    return fallback;
  }

  private getOrCreateModelMetric(model: string): ModelUsageMetrics {
    const cleanModel = String(model || "gemini-4-hydrogen").trim();
    if (!this.state.modelMetrics[cleanModel]) {
      this.state.modelMetrics[cleanModel] = {
        model: cleanModel,
        requests: 0,
        successes: 0,
        errors: 0,
        quotaErrors: 0,
        fallbacksFrom: 0,
        fallbacksTo: 0,
        promptTokens: 0,
        outputTokens: 0,
        totalLatencyMs: 0,
        latencyCount: 0,
        lastUsedAt: null,
        lastError: null,
        cooldownUntilMs: 0,
      };
    }
    return this.state.modelMetrics[cleanModel];
  }

  private schedulePersist(immediate: boolean = false): void {
    const flush = () => {
      const serialized = JSON.stringify(this.state, null, 2);
      this.persistChain = this.persistChain
        .then(async () => {
          await fsPromises.mkdir(path.dirname(MONITOR_FILE), { recursive: true });
          await fsPromises.writeFile(MONITOR_FILE, serialized, "utf8");
        })
        .catch(() => {});
    };

    if (immediate) {
      if (this.persistTimer) {
        clearTimeout(this.persistTimer);
        this.persistTimer = null;
      }
      flush();
      return;
    }

    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      flush();
    }, 1500);
  }

  public recordChatUsage(kind: "chat" | "stream" | "fast_path" | "cache_hit", latencyMs?: number): void {
    if (kind === "stream") this.state.usage.totalStreamRequests += 1;
    if (kind === "chat" || kind === "stream") this.state.usage.totalChatRequests += 1;
    if (kind === "fast_path") this.state.usage.totalFastPathHits += 1;
    if (kind === "cache_hit") this.state.usage.totalCacheHits += 1;

    if (typeof latencyMs === "number" && latencyMs >= 0) {
      this.state.recentLatencyMs.push(Math.round(latencyMs));
      if (this.state.recentLatencyMs.length > MAX_LATENCY_SAMPLES) {
        this.state.recentLatencyMs.shift();
      }
      if (latencyMs > this.state.slowResponseThresholdMs) {
        this.recordError({
          category: "slow_response",
          severity: latencyMs > 18_000 ? "error" : "warning",
          source: kind,
          message: `Slow response completed in ${Math.round(latencyMs)}ms`,
          retryable: false,
        });
      }
    }
    this.schedulePersist(false);
  }

  public recordRequestAttribution(entry: {
    channel: RecentAiRequestLog["channel"];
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
    status: "ok" | "error";
  }): void {
    const promptT = Math.max(0, Math.round(entry.promptTokens || 0));
    const outputT = Math.max(0, Math.round(entry.outputTokens || 0));

    if (!entry.cached && entry.channel !== "fast_path") {
      this.state.usage.totalPromptTokens += promptT;
      this.state.usage.totalOutputTokens += outputT;
      this.state.usage.estimatedCostUsd += estimateUsdCost(entry.modelUsed, promptT, outputT);

      const m = this.getOrCreateModelMetric(entry.modelUsed);
      m.requests += 1;
      if (entry.status === "ok") {
        m.successes += 1;
        m.cooldownUntilMs = 0;
        m.lastError = null;
      } else {
        m.errors += 1;
      }
      m.promptTokens += promptT;
      m.outputTokens += outputT;
      m.totalLatencyMs += Math.max(0, Math.round(entry.latencyMs));
      m.latencyCount += 1;
      m.lastUsedAt = new Date().toISOString();
    }

    const logItem: RecentAiRequestLog = {
      id: `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      channel: entry.channel,
      mode: entry.mode,
      routeReason: entry.routeReason,
      requestedModel: entry.requestedModel,
      modelUsed: entry.modelUsed,
      maskedKeyId: entry.maskedKeyId,
      keyLabel: entry.keyLabel,
      fallbackUsed: entry.fallbackUsed,
      keyRotated: entry.keyRotated,
      cached: entry.cached,
      latencyMs: Math.round(entry.latencyMs),
      promptTokens: promptT,
      outputTokens: outputT,
      status: entry.status,
    };

    this.state.recentRequestLogs.unshift(logItem);
    if (this.state.recentRequestLogs.length > MAX_REQUEST_LOGS) {
      this.state.recentRequestLogs = this.state.recentRequestLogs.slice(0, MAX_REQUEST_LOGS);
    }
    this.schedulePersist(false);
  }

  public recordModelQuotaCooldown(params: {
    model: string;
    cooldownSec: number;
    keyLabel: string;
    source: string;
  }): void {
    const m = this.getOrCreateModelMetric(params.model);
    m.quotaErrors += 1;
    m.errors += 1;
    m.cooldownUntilMs = Math.max(m.cooldownUntilMs, Date.now() + params.cooldownSec * 1000);
    m.lastError = `429 quota/rate limit on ${params.keyLabel} (${params.cooldownSec}s cooldown)`;
    this.recordError({
      category: "quota_exhausted",
      severity: "warning",
      source: `${params.source}:${params.model}`,
      statusCode: 429,
      message: `${params.model} on ${params.keyLabel} reached quota/rate limit; switching to healthy key or backup model (${params.cooldownSec}s cooldown).`,
      retryable: false,
    });
  }

  public recordBackupModelFailover(params: {
    fromModel: string;
    toModel: string;
    source: string;
    reason: string;
    statusCode?: number;
  }): void {
    this.state.usage.totalBackupModelFallbacks += 1;
    const fromMetric = this.getOrCreateModelMetric(params.fromModel);
    fromMetric.fallbacksFrom += 1;
    const toMetric = this.getOrCreateModelMetric(params.toModel);
    toMetric.fallbacksTo += 1;

    const cleanReason = sanitizeLogMessage(params.reason || "Primary model unavailable");
    this.state.modelFailoverStatus = {
      primaryModel: params.fromModel || "gemini-4-hydrogen",
      backupModel: params.toModel || "gemini-3.5-flash-lite",
      lastBackupModelUsedAt: new Date().toISOString(),
      lastBackupModelReason: cleanReason,
    };
    this.recordError({
      category: "gemini_api",
      severity: "warning",
      source: params.source,
      statusCode: params.statusCode,
      message: `Primary model (${params.fromModel}) switched cleanly to backup model ${params.toModel} (${cleanReason}).`,
      retryable: false,
    });
  }

  public recordTtsOutcome(params: { ok: boolean; fallbackUsed?: boolean; error?: string }): void {
    this.state.usage.totalTtsRequests += 1;
    if (params.fallbackUsed) {
      this.state.usage.totalTtsFallbackUses += 1;
    }
    if (params.ok) {
      this.state.voiceStatus.koreStatus = params.fallbackUsed ? "degraded" : "ready";
      this.state.voiceStatus.lastKoreSuccessAt = new Date().toISOString();
      if (!params.fallbackUsed) {
        this.state.voiceStatus.lastTtsError = null;
      }
    } else {
      this.state.voiceStatus.koreStatus = "unavailable";
      this.state.voiceStatus.lastTtsError = sanitizeLogMessage(params.error || "TTS failure");
      this.recordError({
        category: "tts",
        severity: "error",
        source: "aiKoreTtsService",
        message: this.state.voiceStatus.lastTtsError,
        retryable: false,
      });
    }
    this.schedulePersist(false);
  }

  public recordTranscribeOutcome(params: { ok: boolean; error?: string }): void {
    this.state.usage.totalTranscribeRequests += 1;
    if (params.ok) {
      this.state.voiceStatus.transcribeStatus = "ready";
      this.state.voiceStatus.lastTranscribeSuccessAt = new Date().toISOString();
    } else {
      this.state.voiceStatus.transcribeStatus = "degraded";
      this.recordError({
        category: "speech_recognition",
        severity: "error",
        source: "transcribeAudioClip",
        message: params.error || "Speech transcription failed",
        retryable: true,
      });
    }
    this.schedulePersist(false);
  }

  public recordDatabaseStatus(params: { ok: boolean; source: string; error?: string }): void {
    if (params.ok) {
      this.state.databaseStatus.lastDbSuccessAt = new Date().toISOString();
      this.state.databaseStatus.lastDbError = null;
      if (params.source === "local_store") {
        this.state.databaseStatus.localStoreHealthy = true;
      }
    } else {
      const msg = sanitizeLogMessage(params.error || "Database operation failed");
      this.state.databaseStatus.lastDbError = msg;
      if (params.source === "local_store") {
        this.state.databaseStatus.localStoreHealthy = false;
      }
      this.recordError({
        category: "database",
        severity: "error",
        source: params.source,
        message: msg,
        retryable: false,
      });
    }
    this.schedulePersist(false);
  }

  public recordSyncStatus(params: {
    ok: boolean;
    reason: string;
    catalogVersion: number;
    counts?: SyncStatusSummary["counts"];
    error?: string;
  }): void {
    this.state.usage.totalSyncRuns += 1;
    this.state.syncStatus = {
      lastSyncAt: new Date().toISOString(),
      lastSyncStatus: params.ok ? "ok" : "error",
      lastSyncReason: params.reason,
      lastSyncError: params.ok ? null : sanitizeLogMessage(params.error || "Sync failed"),
      catalogVersion: params.catalogVersion,
      counts: params.counts || this.state.syncStatus.counts,
    };

    if (!params.ok) {
      this.recordError({
        category: "sync_failure",
        severity: "error",
        source: "aiKnowledgeEngine",
        message: params.error || `Knowledge synchronization failed (${params.reason})`,
        retryable: true,
      });
    }
    this.schedulePersist(false);
  }

  public recordBackupOutcome(params: Partial<BackupStatusSummary> & { ok?: boolean; error?: string }): void {
    if (params.ok !== undefined) {
      this.state.usage.totalBackupRuns += 1;
      this.state.backupStatus.lastAttemptAt = new Date().toISOString();
      if (params.ok) {
        this.state.backupStatus.lastSuccessfulBackupAt = new Date().toISOString();
        this.state.backupStatus.lastBackupStatus = "ok";
        this.state.backupStatus.lastBackupError = null;
      } else {
        this.state.backupStatus.lastBackupStatus = "failed";
        this.state.backupStatus.lastBackupError = sanitizeLogMessage(params.error || "Backup failed");
        this.recordError({
          category: "backup_failure",
          severity: "critical",
          source: "aiBackupService",
          message: this.state.backupStatus.lastBackupError,
          retryable: false,
        });
      }
    }
    if (params.lastBackupId !== undefined) this.state.backupStatus.lastBackupId = params.lastBackupId;
    if (params.totalBackupsCount !== undefined) this.state.backupStatus.totalBackupsCount = params.totalBackupsCount;
    if (params.lastRestoreTestAt !== undefined) this.state.backupStatus.lastRestoreTestAt = params.lastRestoreTestAt;
    if (params.lastRestoreTestOk !== undefined) {
      this.state.backupStatus.lastRestoreTestOk = params.lastRestoreTestOk;
      if (params.lastRestoreTestOk === false) {
        this.recordError({
          category: "backup_failure",
          severity: "critical",
          source: "aiBackupRestoreTest",
          message: params.lastRestoreTestSummary || "Backup restore verification test failed",
          retryable: false,
        });
      }
    }
    if (params.lastRestoreTestSummary !== undefined) {
      this.state.backupStatus.lastRestoreTestSummary = sanitizeLogMessage(params.lastRestoreTestSummary);
    }
    this.schedulePersist(true);
  }

  public recordPrimaryQuotaExhaustion(
    retryAfterSec: number = 45,
    source: string = "gemini_primary"
  ): void {
    const waitMs = Math.min(120_000, Math.max(15_000, retryAfterSec * 1000));
    this.primaryCooldownUntilMs = Math.max(this.primaryCooldownUntilMs, Date.now() + waitMs);
    this.recordError({
      category: "quota_exhausted",
      severity: "warning",
      source,
      statusCode: 429,
      message: `Primary model quota/rate limit reached; switching directly to backup model for ${Math.ceil(waitMs / 1000)}s.`,
      retryable: false,
    });
  }

  public getPrimaryCooldownRemainingSec(): number {
    const diff = this.primaryCooldownUntilMs - Date.now();
    return diff > 0 ? Math.ceil(diff / 1000) : 0;
  }

  public recordQuotaExhaustion(retryAfterSec: number = 20, source: string = "gemini"): void {
    const waitMs = Math.min(90_000, Math.max(5_000, retryAfterSec * 1000));
    this.state.quotaCooldownUntilMs = Math.max(this.state.quotaCooldownUntilMs, Date.now() + waitMs);
    this.recordError({
      category: "quota_exhausted",
      severity: "warning",
      source,
      statusCode: 429,
      message: `Upstream API quota/rate limit reached (${Math.ceil(waitMs / 1000)}s cooldown).`,
      retryable: false,
    });
  }

  public getQuotaCooldownRemainingSec(): number {
    const diff = this.state.quotaCooldownUntilMs - Date.now();
    return diff > 0 ? Math.ceil(diff / 1000) : 0;
  }

  public clearQuotaCooldown(): void {
    this.state.quotaCooldownUntilMs = 0;
    this.primaryCooldownUntilMs = 0;
  }

  public recordError(input: {
    category: MonitorErrorCategory;
    severity?: "warning" | "error" | "critical";
    source: string;
    statusCode?: number;
    message: string;
    retryable: boolean;
  }): void {
    this.state.errorCounts[input.category] = (this.state.errorCounts[input.category] || 0) + 1;
    const event: MonitorErrorEvent = {
      id: `err_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      category: input.category,
      severity: input.severity || "error",
      source: input.source,
      statusCode: input.statusCode,
      message: sanitizeLogMessage(input.message),
      retryable: input.retryable,
      acknowledged: false,
    };
    this.state.recentEvents.unshift(event);
    if (this.state.recentEvents.length > MAX_RECENT_EVENTS) {
      this.state.recentEvents = this.state.recentEvents.slice(0, MAX_RECENT_EVENTS);
    }
    this.schedulePersist(true);
  }

  public acknowledgeAllAlerts(): void {
    this.state.recentEvents = this.state.recentEvents.map((ev) => ({ ...ev, acknowledged: true }));
    this.schedulePersist(true);
  }

  public async getAdminDashboardReport(
    dbClient: SupabaseClient | null,
    geminiConfiguredOverride?: boolean
  ) {
    const supabaseConfigured = Boolean(dbClient);
    let supabaseReachable = false;
    if (dbClient) {
      try {
        const { error } = await dbClient.from("site_settings").select("key").limit(1);
        supabaseReachable = !error;
        if (error) {
          this.state.databaseStatus.lastDbError = sanitizeLogMessage(error.message);
        }
      } catch (err: any) {
        this.state.databaseStatus.lastDbError = sanitizeLogMessage(err?.message || "Supabase ping failed");
      }
    }

    const latencies = this.state.recentLatencyMs;
    const avgLatencyMs =
      latencies.length > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0;
    const sortedLatencies = [...latencies].sort((a, b) => a - b);
    const p95LatencyMs =
      sortedLatencies.length > 0
        ? sortedLatencies[Math.min(sortedLatencies.length - 1, Math.floor(sortedLatencies.length * 0.95))]
        : 0;

    const totalInteractive =
      this.state.usage.totalChatRequests +
      this.state.usage.totalCacheHits +
      this.state.usage.totalFastPathHits;
    const cacheHitRatePct =
      totalInteractive > 0
        ? Math.round(
            ((this.state.usage.totalCacheHits + this.state.usage.totalFastPathHits) / totalInteractive) * 1000
          ) / 10
        : 0;

    const now = Date.now();
    const modelHealthList = Object.values(this.state.modelMetrics).map((m) => {
      const rem = Math.max(0, Math.ceil(((m.cooldownUntilMs || 0) - now) / 1000));
      return {
        model: m.model,
        requests: m.requests,
        successes: m.successes,
        errors: m.errors,
        quotaErrors: m.quotaErrors,
        fallbacksFrom: m.fallbacksFrom,
        fallbacksTo: m.fallbacksTo,
        promptTokens: m.promptTokens,
        outputTokens: m.outputTokens,
        avgLatencyMs: m.latencyCount > 0 ? Math.round(m.totalLatencyMs / m.latencyCount) : 0,
        lastUsedAt: m.lastUsedAt,
        lastError: m.lastError,
        cooldownRemainingSec: rem,
        health: rem > 0 ? "cooldown" : m.errors > m.successes && m.requests > 0 ? "degraded" : "healthy",
      };
    });

    const totalErrors = Object.values(this.state.errorCounts).reduce((a, b) => a + b, 0);
    const unackCritical = this.state.recentEvents.filter((e) => !e.acknowledged && e.severity === "critical").length;
    const unackErrors = this.state.recentEvents.filter((e) => !e.acknowledged && e.severity === "error").length;
    const hasConfiguredGeminiKey =
      typeof geminiConfiguredOverride === "boolean"
        ? geminiConfiguredOverride
        : Boolean((process.env.GEMINI_API_KEY || "").trim());

    let systemHealth: "healthy" | "degraded" | "critical" = "healthy";
    if (
      !this.state.databaseStatus.localStoreHealthy ||
      this.state.backupStatus.lastBackupStatus === "failed" ||
      unackCritical > 0
    ) {
      systemHealth = "critical";
    } else if (
      this.getQuotaCooldownRemainingSec() > 0 ||
      this.state.voiceStatus.koreStatus === "unavailable" ||
      this.state.syncStatus.lastSyncStatus === "error" ||
      unackErrors >= 3 ||
      !hasConfiguredGeminiKey
    ) {
      systemHealth = "degraded";
    }

    return {
      systemHealth,
      startedAt: this.state.startedAt,
      uptimeSec: Math.round(process.uptime()),
      geminiConfigured: hasConfiguredGeminiKey,
      quotaCooldownRemainingSec: this.getQuotaCooldownRemainingSec(),
      usage: {
        ...this.state.usage,
        totalTokens: this.state.usage.totalPromptTokens + this.state.usage.totalOutputTokens,
        estimatedCostUsd: Math.round(this.state.usage.estimatedCostUsd * 10_000) / 10_000,
        cacheHitRatePct,
        avgLatencyMs,
        p95LatencyMs,
      },
      errorCounts: { ...this.state.errorCounts },
      totalErrors,
      modelPolicy: { ...this.state.modelFailoverStatus },
      modelHealthList,
      recentRequestLogs: this.state.recentRequestLogs.slice(0, 30),
      voiceStatus: { ...this.state.voiceStatus },
      databaseStatus: {
        ...this.state.databaseStatus,
        supabaseConfigured,
        supabaseReachable,
      },
      syncStatus: { ...this.state.syncStatus },
      backupStatus: { ...this.state.backupStatus },
      recentEvents: this.state.recentEvents.slice(0, 40),
    };
  }
}

export const aiMonitor = new AiMonitoringService();
