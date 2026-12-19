import crypto from "crypto";
import fs from "fs";
import fsPromises from "fs/promises";
import path from "path";
import { GoogleGenAI } from "@google/genai";
import { AiServiceError, classifyGeminiError, sanitizeModelOutputText } from "./aiQuotaAndSecurity.ts";
import { aiMonitor } from "./aiMonitoringService.ts";
import {
  BACKUP_GEMINI_MODEL,
  PRIMARY_GEMINI_MODEL,
  normalizeGeminiModelName,
} from "./aiKnowledgeEngine.ts";

export interface ManagedKeyRecord {
  id: string;
  label: string;
  source: "env" | "admin";
  cloudProjectId: string;
  maskedKey: string;
  encryptedKey?: {
    iv: string;
    authTag: string;
    ciphertext: string;
  };
  isActive: boolean;
  validationStatus: "valid" | "invalid" | "unverified";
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
  consecutiveFailures: number;
  circuitOpenUntilMs: number;
  modelCooldowns: Record<string, number>;
  createdAt: string;
}

export interface PublicKeySummary {
  id: string;
  label: string;
  source: "env" | "admin";
  cloudProjectId: string;
  maskedKey: string;
  isActive: boolean;
  health: "healthy" | "degraded" | "cooldown" | "invalid" | "disabled";
  validationStatus: "valid" | "invalid" | "unverified";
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
  modelCooldownsRemainingSec: Record<string, number>;
  sharedProjectWarning: boolean;
}

export interface ModelRoutingPolicy {
  primaryModel: string;
  backupModels: string[];
  smartFlashLiteRouting: boolean;
  lightweightModel: string;
  allowAdditionalBackups: boolean;
  updatedAt: string;
}

export type TaskRoutingIntent =
  | "complex_reasoning"
  | "planning_budget"
  | "store_comparison"
  | "store_consult"
  | "simple_qa"
  | "short_summary"
  | "intent_detection"
  | "general_lightweight"
  | "multimodal";

export interface RouteDecision {
  preferredModel: string;
  modelChain: string[];
  reason: string;
  isLightweight: boolean;
}

export interface FailoverExecutionResult<T> {
  result: T;
  modelUsed: string;
  requestedModel: string;
  usedBackupModel: boolean;
  keyRotated: boolean;
  keyId: string;
  maskedKey: string;
  keyLabel: string;
  attempts: number;
  failoverNotes: string[];
}

export interface FaultInjectionSpec {
  keyId?: string;
  model?: string;
  statusCode: 429 | 503 | 400 | 401;
  message?: string;
  failCount?: number;
}

const KEYS_STORE_PATH = path.resolve(process.cwd(), "server", "ai_keys.enc.json");
const ENGINE_POLICY_PATH = path.resolve(process.cwd(), "server", "ai_engine_policy.json");
const KEY_VAULT_SECRET_FILE = path.resolve(process.cwd(), "server", "backups", ".key_vault_secret");

const DEFAULT_MODEL_POLICY: ModelRoutingPolicy = {
  primaryModel: PRIMARY_GEMINI_MODEL,
  backupModels: [BACKUP_GEMINI_MODEL],
  smartFlashLiteRouting: true,
  lightweightModel: BACKUP_GEMINI_MODEL,
  allowAdditionalBackups: true,
  updatedAt: new Date().toISOString(),
};

const COMPATIBLE_BACKUP_MODEL_IDS = new Set([
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
  "gemini-4-argon",
  "gemini-4-neon",
  "gemini-4-chlorine",
  "gemini-3.1-pro-preview",
]);

function maskApiKey(rawKey: string): string {
  const clean = String(rawKey || "").trim();
  if (!clean) return "None";
  if (clean.length <= 8) return `****${clean.slice(-2)}`;
  const prefix = clean.startsWith("AIza") ? "AIza" : clean.slice(0, 4);
  return `${prefix}****${clean.slice(-4)}`;
}

function sanitizeErrorMessage(raw: unknown): string {
  const msg = String((raw as any)?.message || raw || "Unknown error");
  return sanitizeModelOutputText(msg)
    .replace(/key=[A-Za-z0-9\-_]+/gi, "key=[REDACTED]")
    .slice(0, 260);
}

function getEnvPrimaryKeyRaw(): string {
  return (process.env.GEMINI_API_KEY || "").trim();
}

function getEncryptionSecretSync(): Buffer {
  const envSecret = (
    process.env.AI_BACKUP_ENCRYPTION_KEY ||
    process.env.AI_SESSION_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ""
  ).trim();
  if (envSecret) {
    return crypto.scryptSync(envSecret, "zst-ai-key-vault-v2", 32);
  }
  try {
    const dir = path.dirname(KEY_VAULT_SECRET_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    if (fs.existsSync(KEY_VAULT_SECRET_FILE)) {
      const existing = fs.readFileSync(KEY_VAULT_SECRET_FILE, "utf8").trim();
      if (existing.length >= 32) {
        return crypto.scryptSync(existing, "zst-ai-key-vault-v2", 32);
      }
    }
    const generated = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(KEY_VAULT_SECRET_FILE, generated, { encoding: "utf8", mode: 0o600 });
    return crypto.scryptSync(generated, "zst-ai-key-vault-v2", 32);
  } catch {
    return crypto.scryptSync(process.cwd() + ":zst-fallback-salt", "zst-ai-key-vault-v2", 32);
  }
}

function encryptRawKey(rawKey: string): { iv: string; authTag: string; ciphertext: string } {
  const secret = getEncryptionSecretSync();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", secret, iv);
  const encrypted = Buffer.concat([cipher.update(rawKey, "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    ciphertext: encrypted.toString("base64"),
  };
}

function decryptRawKey(enc?: { iv: string; authTag: string; ciphertext: string }): string | null {
  if (!enc?.iv || !enc?.authTag || !enc?.ciphertext) return null;
  try {
    const secret = getEncryptionSecretSync();
    const decipher = crypto.createDecipheriv("aes-256-gcm", secret, Buffer.from(enc.iv, "base64"));
    decipher.setAuthTag(Buffer.from(enc.authTag, "base64"));
    const buf = Buffer.concat([
      decipher.update(Buffer.from(enc.ciphertext, "base64")),
      decipher.final(),
    ]);
    return buf.toString("utf8").trim();
  } catch {
    return null;
  }
}

export function isCompatibleBackupModel(modelId: string): boolean {
  const norm = String(modelId || "").trim().toLowerCase();
  if (!norm) return false;
  // Never allow TTS, Live, or Transcribe models in text chat backup chains
  if (norm.includes("tts") || norm.includes("live") || norm.includes("transcribe") || norm.includes("image")) {
    return false;
  }
  return COMPATIBLE_BACKUP_MODEL_IDS.has(norm) || norm.startsWith("gemini-4-") || norm === "gemini-3.5-flash-lite";
}

class AiKeyAndRouterManager {
  private keys: ManagedKeyRecord[] = [];
  private rawKeyCache = new Map<string, string>();
  private clientCache = new Map<string, GoogleGenAI>();
  private modelPolicy: ModelRoutingPolicy = { ...DEFAULT_MODEL_POLICY };
  private projectCooldowns = new Map<string, number>(); // key: `${cloudProjectId}::${model}` -> epoch ms
  private lastActiveKeyId: string | null = null;
  private persistPending = false;
  private initialized = false;

  private ensureInitialized(): void {
    if (this.initialized) return;
    this.initialized = true;
    this.loadPolicyFromDisk();
    this.loadKeysFromDisk();
    this.syncEnvKeyRecord();
  }

  private loadPolicyFromDisk(): void {
    try {
      if (fs.existsSync(ENGINE_POLICY_PATH)) {
        const parsed = JSON.parse(fs.readFileSync(ENGINE_POLICY_PATH, "utf8"));
        const primary = normalizeGeminiModelName(parsed?.primaryModel || PRIMARY_GEMINI_MODEL);
        const backupsRaw = Array.isArray(parsed?.backupModels) ? parsed.backupModels : [BACKUP_GEMINI_MODEL];
        const cleanBackups = Array.from(
          new Set<string>(
            backupsRaw
              .map((m: any) => String(m || "").trim().toLowerCase())
              .filter((m: string) => m && m !== primary && isCompatibleBackupModel(m))
          )
        );
        if (!cleanBackups.includes(BACKUP_GEMINI_MODEL) && primary !== BACKUP_GEMINI_MODEL) {
          cleanBackups.unshift(BACKUP_GEMINI_MODEL);
        }
        this.modelPolicy = {
          primaryModel: primary,
          backupModels: cleanBackups,
          smartFlashLiteRouting: parsed?.smartFlashLiteRouting !== false,
          lightweightModel: BACKUP_GEMINI_MODEL,
          allowAdditionalBackups: parsed?.allowAdditionalBackups !== false,
          updatedAt: String(parsed?.updatedAt || new Date().toISOString()),
        };
      }
    } catch {
      this.modelPolicy = { ...DEFAULT_MODEL_POLICY };
    }
  }

  private async savePolicyToDisk(): Promise<void> {
    try {
      await fsPromises.mkdir(path.dirname(ENGINE_POLICY_PATH), { recursive: true });
      await fsPromises.writeFile(
        ENGINE_POLICY_PATH,
        JSON.stringify(this.modelPolicy, null, 2),
        { encoding: "utf8", mode: 0o600 }
      );
    } catch {}
  }

  private loadKeysFromDisk(): void {
    try {
      if (!fs.existsSync(KEYS_STORE_PATH)) return;
      const parsed = JSON.parse(fs.readFileSync(KEYS_STORE_PATH, "utf8"));
      const list = Array.isArray(parsed?.keys) ? parsed.keys : [];
      const loaded: ManagedKeyRecord[] = [];
      for (const item of list) {
        if (!item || typeof item !== "object" || !item.id) continue;
        if (item.source === "admin" && item.encryptedKey) {
          const decrypted = decryptRawKey(item.encryptedKey);
          if (!decrypted) continue;
          this.rawKeyCache.set(String(item.id), decrypted);
        }
        loaded.push({
          id: String(item.id),
          label: String(item.label || "Gemini Key"),
          source: item.source === "env" ? "env" : "admin",
          cloudProjectId: String(item.cloudProjectId || "default-project"),
          maskedKey: String(item.maskedKey || "AIza****"),
          encryptedKey: item.encryptedKey,
          isActive: item.isActive !== false,
          validationStatus: item.validationStatus || "unverified",
          lastValidatedAt: item.lastValidatedAt || null,
          lastError: item.lastError || null,
          lastErrorCode: item.lastErrorCode || null,
          lastUsedAt: item.lastUsedAt || null,
          requests: Number(item.requests) || 0,
          successes: Number(item.successes) || 0,
          errors: Number(item.errors) || 0,
          quotaErrors: Number(item.quotaErrors) || 0,
          promptTokens: Number(item.promptTokens) || 0,
          outputTokens: Number(item.outputTokens) || 0,
          consecutiveFailures: 0,
          circuitOpenUntilMs: 0,
          modelCooldowns: {},
          createdAt: String(item.createdAt || new Date().toISOString()),
        });
      }
      this.keys = loaded;
    } catch {
      this.keys = [];
    }
  }

  private schedulePersistKeys(): void {
    if (this.persistPending) return;
    this.persistPending = true;
    setTimeout(() => {
      this.persistPending = false;
      void this.persistKeysNow();
    }, 300);
  }

  private async persistKeysNow(): Promise<void> {
    try {
      const serializable = this.keys.map((k) => ({
        ...k,
        modelCooldowns: {}, // runtime cooldowns stay transient; metrics and encrypted keys persist
      }));
      await fsPromises.mkdir(path.dirname(KEYS_STORE_PATH), { recursive: true });
      await fsPromises.writeFile(
        KEYS_STORE_PATH,
        JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), keys: serializable }, null, 2),
        { encoding: "utf8", mode: 0o600 }
      );
    } catch {}
  }

  private syncEnvKeyRecord(): void {
    const envRaw = getEnvPrimaryKeyRaw();
    const existingEnv = this.keys.find((k) => k.id === "key_env_primary");
    if (envRaw) {
      this.rawKeyCache.set("key_env_primary", envRaw);
      const masked = maskApiKey(envRaw);
      if (!existingEnv) {
        this.keys.unshift({
          id: "key_env_primary",
          label: "Primary Environment Key",
          source: "env",
          cloudProjectId: "project-env-primary",
          maskedKey: masked,
          isActive: true,
          validationStatus: "valid",
          lastValidatedAt: new Date().toISOString(),
          lastError: null,
          lastErrorCode: null,
          lastUsedAt: null,
          requests: 0,
          successes: 0,
          errors: 0,
          quotaErrors: 0,
          promptTokens: 0,
          outputTokens: 0,
          consecutiveFailures: 0,
          circuitOpenUntilMs: 0,
          modelCooldowns: {},
          createdAt: new Date().toISOString(),
        });
      } else {
        existingEnv.maskedKey = masked;
        if (existingEnv.validationStatus === "invalid" && envRaw !== this.rawKeyCache.get("key_env_primary")) {
          existingEnv.validationStatus = "unverified";
        }
      }
    } else if (existingEnv) {
      existingEnv.isActive = false;
      existingEnv.validationStatus = "invalid";
      existingEnv.lastError = "GEMINI_API_KEY not present in server environment.";
    }
  }

  public getGeminiClientForRawKey(rawKey: string): GoogleGenAI {
    let client = this.clientCache.get(rawKey);
    if (!client) {
      client = new GoogleGenAI({
        apiKey: rawKey,
        httpOptions: {
          headers: {
            "User-Agent": "aistudio-build",
          },
        },
      });
      this.clientCache.set(rawKey, client);
    }
    return client;
  }

  public getModelPolicy(catalogSelectedModel?: string | null): ModelRoutingPolicy {
    this.ensureInitialized();
    const effectivePrimary = catalogSelectedModel
      ? normalizeGeminiModelName(catalogSelectedModel)
      : this.modelPolicy.primaryModel;
    const backups = this.modelPolicy.backupModels.filter(
      (m) => m !== effectivePrimary && isCompatibleBackupModel(m)
    );
    if (effectivePrimary !== BACKUP_GEMINI_MODEL && !backups.includes(BACKUP_GEMINI_MODEL)) {
      backups.unshift(BACKUP_GEMINI_MODEL);
    }
    return {
      ...this.modelPolicy,
      primaryModel: effectivePrimary,
      backupModels: backups,
    };
  }

  public async updateModelPolicy(patch: {
    primaryModel?: string;
    backupModels?: string[];
    smartFlashLiteRouting?: boolean;
    allowAdditionalBackups?: boolean;
  }): Promise<ModelRoutingPolicy> {
    this.ensureInitialized();
    const nextPrimary = patch.primaryModel
      ? normalizeGeminiModelName(patch.primaryModel)
      : this.modelPolicy.primaryModel;

    let nextBackups = Array.isArray(patch.backupModels)
      ? patch.backupModels
          .map((m) => String(m || "").trim().toLowerCase())
          .filter((m) => m && m !== nextPrimary && isCompatibleBackupModel(m))
      : [...this.modelPolicy.backupModels];

    nextBackups = Array.from(new Set(nextBackups));
    if (nextPrimary !== BACKUP_GEMINI_MODEL && !nextBackups.includes(BACKUP_GEMINI_MODEL)) {
      nextBackups.unshift(BACKUP_GEMINI_MODEL);
    }

    this.modelPolicy = {
      primaryModel: nextPrimary,
      backupModels: nextBackups,
      smartFlashLiteRouting:
        typeof patch.smartFlashLiteRouting === "boolean"
          ? patch.smartFlashLiteRouting
          : this.modelPolicy.smartFlashLiteRouting,
      lightweightModel: BACKUP_GEMINI_MODEL,
      allowAdditionalBackups:
        typeof patch.allowAdditionalBackups === "boolean"
          ? patch.allowAdditionalBackups
          : this.modelPolicy.allowAdditionalBackups,
      updatedAt: new Date().toISOString(),
    };

    await this.savePolicyToDisk();
    return this.getModelPolicy();
  }

  /**
   * Smart Model Router:
   * - Uses primary model (e.g. gemini-4-hydrogen) for complex reasoning, planning, comparisons, multimodal.
   * - Routes simple Q&A, short summaries, intent detection, and general lightweight queries to gemini-3.5-flash-lite.
   * - Builds ordered fallback chain avoiding duplicate sends; never returns TTS/Live models.
   */
  public selectRouteForTurn(params: {
    text: string;
    mode: string;
    needsComplexReasoning?: boolean;
    hasAttachmentOrSearch?: boolean;
    catalogSelectedModel?: string | null;
    intentOverride?: TaskRoutingIntent;
  }): RouteDecision {
    this.ensureInitialized();
    const policy = this.getModelPolicy(params.catalogSelectedModel);
    const q = String(params.text || "").trim();
    const wordCount = q.split(/\s+/).filter(Boolean).length;

    const isComplexPrompt =
      Boolean(params.needsComplexReasoning) ||
      Boolean(params.hasAttachmentOrSearch) ||
      params.mode === "planning" ||
      params.mode === "budget" ||
      q.length > 220 ||
      wordCount > 36 ||
      /\b(compare|comparison|vs|versus|architecture|design|calculate|estimate|renovation|plumbing\s+layout|step[\s-]by[\s-]step|roadmap|analyze|analyse|strategy|troubleshoot|explain\s+in\s+detail)\b/i.test(
        q
      );

    const isSimpleLightweight =
      params.intentOverride === "simple_qa" ||
      params.intentOverride === "short_summary" ||
      params.intentOverride === "intent_detection" ||
      params.intentOverride === "general_lightweight" ||
      (!isComplexPrompt &&
        q.length <= 160 &&
        (params.mode === "general" ||
          params.mode === "delivery" ||
          /\b(hi|hello|assalam|salam|thanks|shukriya|summary|summarize|short|what\s+is|who\s+is|hours|timing|location|address|phone|whatsapp|price|stock)\b/i.test(
            q
          )));

    let preferredModel = policy.primaryModel;
    let reason = "primary_complex_or_consultative";
    let isLightweight = false;

    if (policy.smartFlashLiteRouting && isSimpleLightweight && policy.primaryModel !== BACKUP_GEMINI_MODEL) {
      preferredModel = BACKUP_GEMINI_MODEL;
      reason = "smart_lightweight_flash_lite";
      isLightweight = true;
    }

    const orderedCandidates: string[] = [preferredModel];
    if (preferredModel !== BACKUP_GEMINI_MODEL) {
      orderedCandidates.push(BACKUP_GEMINI_MODEL);
    } else if (policy.primaryModel !== BACKUP_GEMINI_MODEL) {
      // If lightweight Flash-Lite itself hits quota, allow primary as secondary failover if healthy
      orderedCandidates.push(policy.primaryModel);
    }

    if (policy.allowAdditionalBackups) {
      for (const b of policy.backupModels) {
        if (!orderedCandidates.includes(b) && isCompatibleBackupModel(b)) {
          orderedCandidates.push(b);
        }
      }
    }

    return {
      preferredModel,
      modelChain: orderedCandidates,
      reason,
      isLightweight,
    };
  }

  public async validateApiKeyWithGemini(rawKey: string): Promise<{
    valid: boolean;
    error?: string;
    statusCode?: number;
  }> {
    const trimmed = String(rawKey || "").trim();
    if (!trimmed || trimmed.length < 20) {
      return { valid: false, error: "API key format is too short or empty.", statusCode: 400 };
    }

    try {
      const ai = this.getGeminiClientForRawKey(trimmed);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error("Validation timeout")), 8000);
      try {
        // Lightweight metadata validation (consumes zero text generation tokens)
        await ai.models.get({
          model: BACKUP_GEMINI_MODEL,
          config: { abortSignal: controller.signal },
        });
      } finally {
        clearTimeout(timer);
      }
      return { valid: true };
    } catch (err: any) {
      const status = Number(err?.status || err?.statusCode || 0);
      const msg = sanitizeErrorMessage(err);
      if (status === 400 || status === 401 || status === 403 || /api[_\s]?key.*invalid|permission_denied|unauthenticated/i.test(msg)) {
        return {
          valid: false,
          error: "Key rejected by Gemini API (invalid or unauthorized key).",
          statusCode: status || 401,
        };
      }
      if (status === 429 || /quota|resource_exhausted/i.test(msg)) {
        // 429 proves the key itself authenticates to Gemini even if currently rate-limited
        return { valid: true, statusCode: 429 };
      }
      return {
        valid: false,
        error: `Validation failed: ${msg}`,
        statusCode: status || 502,
      };
    }
  }

  public async addAdminKey(params: {
    apiKey: string;
    label?: string;
    cloudProjectId?: string;
  }): Promise<PublicKeySummary> {
    this.ensureInitialized();
    const rawKey = String(params.apiKey || "").trim();
    if (!rawKey) {
      throw new AiServiceError("API key is required.", "BAD_REQUEST", 400);
    }

    // Prevent duplicates
    for (const [id, existingRaw] of this.rawKeyCache.entries()) {
      if (existingRaw === rawKey) {
        const existing = this.keys.find((k) => k.id === id);
        if (existing) {
          throw new AiServiceError(
            `This API key is already registered as "${existing.label}" (${existing.maskedKey}).`,
            "BAD_REQUEST",
            409
          );
        }
      }
    }

    // Validate before activation
    const validation = await this.validateApiKeyWithGemini(rawKey);
    if (!validation.valid) {
      throw new AiServiceError(
        validation.error || "Gemini rejected this API key during validation.",
        "BAD_REQUEST",
        validation.statusCode && validation.statusCode >= 400 && validation.statusCode < 500 ? 400 : 502
      );
    }

    const id = `key_adm_${crypto.randomBytes(4).toString("hex")}`;
    const label = String(params.label || `Backup Key ${this.keys.length}`).trim().slice(0, 48);
    const cloudProjectId =
      String(params.cloudProjectId || `project-${id.slice(-4)}`).trim().slice(0, 64) ||
      `project-${id.slice(-4)}`;

    const record: ManagedKeyRecord = {
      id,
      label,
      source: "admin",
      cloudProjectId,
      maskedKey: maskApiKey(rawKey),
      encryptedKey: encryptRawKey(rawKey),
      isActive: true,
      validationStatus: "valid",
      lastValidatedAt: new Date().toISOString(),
      lastError: validation.statusCode === 429 ? "Validated (currently near quota limit)" : null,
      lastErrorCode: validation.statusCode === 429 ? "QUOTA_EXCEEDED" : null,
      lastUsedAt: null,
      requests: 0,
      successes: 0,
      errors: 0,
      quotaErrors: 0,
      promptTokens: 0,
      outputTokens: 0,
      consecutiveFailures: 0,
      circuitOpenUntilMs: 0,
      modelCooldowns: {},
      createdAt: new Date().toISOString(),
    };

    this.rawKeyCache.set(id, rawKey);
    this.keys.push(record);
    await this.persistKeysNow();

    return this.toPublicSummary(record);
  }

  public async revalidateStoredKey(keyId: string): Promise<PublicKeySummary> {
    this.ensureInitialized();
    const record = this.keys.find((k) => k.id === keyId);
    if (!record) {
      throw new AiServiceError("Key entry not found.", "BAD_REQUEST", 404);
    }
    const rawKey = this.rawKeyCache.get(keyId);
    if (!rawKey) {
      record.validationStatus = "invalid";
      record.lastError = "Stored key unavailable.";
      await this.persistKeysNow();
      return this.toPublicSummary(record);
    }
    const check = await this.validateApiKeyWithGemini(rawKey);
    record.lastValidatedAt = new Date().toISOString();
    if (check.valid) {
      record.validationStatus = "valid";
      record.lastError = null;
      record.lastErrorCode = null;
      record.consecutiveFailures = 0;
      record.circuitOpenUntilMs = 0;
    } else {
      record.validationStatus = "invalid";
      record.lastError = check.error || "Key validation failed";
      record.lastErrorCode = "AUTH_INVALID";
    }
    await this.persistKeysNow();
    return this.toPublicSummary(record);
  }

  public async updateKeyConfig(
    keyId: string,
    patch: { isActive?: boolean; label?: string; cloudProjectId?: string }
  ): Promise<PublicKeySummary> {
    this.ensureInitialized();
    const record = this.keys.find((k) => k.id === keyId);
    if (!record) {
      throw new AiServiceError("Key entry not found.", "BAD_REQUEST", 404);
    }
    if (typeof patch.label === "string" && patch.label.trim()) {
      record.label = patch.label.trim().slice(0, 48);
    }
    if (typeof patch.cloudProjectId === "string" && patch.cloudProjectId.trim()) {
      record.cloudProjectId = patch.cloudProjectId.trim().slice(0, 64);
    }
    if (typeof patch.isActive === "boolean") {
      if (patch.isActive && record.validationStatus === "invalid") {
        // Re-validate before reactivating an invalid key
        const check = await this.revalidateStoredKey(keyId);
        if (check.validationStatus !== "valid") {
          throw new AiServiceError("Cannot activate key: validation failed.", "BAD_REQUEST", 400);
        }
      }
      record.isActive = patch.isActive;
      if (patch.isActive) {
        record.circuitOpenUntilMs = 0;
        record.consecutiveFailures = 0;
      }
    }
    await this.persistKeysNow();
    return this.toPublicSummary(record);
  }

  public async deleteAdminKey(keyId: string): Promise<boolean> {
    this.ensureInitialized();
    const idx = this.keys.findIndex((k) => k.id === keyId);
    if (idx === -1) return false;
    if (this.keys[idx].source === "env") {
      throw new AiServiceError("Environment primary key cannot be deleted; you can disable it instead.", "BAD_REQUEST", 400);
    }
    this.keys.splice(idx, 1);
    this.rawKeyCache.delete(keyId);
    await this.persistKeysNow();
    return true;
  }

  public hasAnyConfiguredKey(): boolean {
    this.ensureInitialized();
    this.syncEnvKeyRecord();
    return this.keys.some((k) => k.isActive && this.rawKeyCache.has(k.id) && k.validationStatus !== "invalid");
  }

  public getActivePreferredKeySummary(): PublicKeySummary | null {
    this.ensureInitialized();
    if (this.lastActiveKeyId) {
      const last = this.keys.find((k) => k.id === this.lastActiveKeyId);
      if (last) return this.toPublicSummary(last);
    }
    const healthy = this.getCandidateKeysForModel(this.modelPolicy.primaryModel);
    if (healthy[0]) return this.toPublicSummary(healthy[0]);
    const any = this.keys.find((k) => k.isActive);
    return any ? this.toPublicSummary(any) : null;
  }

  public getAdminKeySummaries(): PublicKeySummary[] {
    this.ensureInitialized();
    this.syncEnvKeyRecord();
    const projectCounts = new Map<string, number>();
    for (const k of this.keys) {
      if (!k.isActive) continue;
      const p = (k.cloudProjectId || "default").toLowerCase();
      projectCounts.set(p, (projectCounts.get(p) || 0) + 1);
    }
    return this.keys.map((k) => {
      const summary = this.toPublicSummary(k);
      const count = projectCounts.get((k.cloudProjectId || "default").toLowerCase()) || 0;
      summary.sharedProjectWarning = count > 1;
      return summary;
    });
  }

  private toPublicSummary(k: ManagedKeyRecord): PublicKeySummary {
    const now = Date.now();
    let maxCooldownMs = Math.max(0, k.circuitOpenUntilMs - now);
    const modelCooldownsRemainingSec: Record<string, number> = {};

    for (const [m, until] of Object.entries(k.modelCooldowns || {})) {
      const rem = Math.max(0, until - now);
      if (rem > 0) {
        modelCooldownsRemainingSec[m] = Math.ceil(rem / 1000);
        if (rem > maxCooldownMs) maxCooldownMs = rem;
      }
      const projUntil = this.projectCooldowns.get(`${k.cloudProjectId}::${m}`) || 0;
      const projRem = Math.max(0, projUntil - now);
      if (projRem > 0) {
        modelCooldownsRemainingSec[m] = Math.max(
          modelCooldownsRemainingSec[m] || 0,
          Math.ceil(projRem / 1000)
        );
      }
    }

    let health: PublicKeySummary["health"] = "healthy";
    if (!k.isActive) health = "disabled";
    else if (k.validationStatus === "invalid") health = "invalid";
    else if (maxCooldownMs > 0) health = "cooldown";
    else if (k.consecutiveFailures > 0 || k.errors > k.successes) health = "degraded";

    return {
      id: k.id,
      label: k.label,
      source: k.source,
      cloudProjectId: k.cloudProjectId,
      maskedKey: k.maskedKey,
      isActive: k.isActive,
      health,
      validationStatus: k.validationStatus,
      lastValidatedAt: k.lastValidatedAt,
      lastError: k.lastError,
      lastErrorCode: k.lastErrorCode,
      lastUsedAt: k.lastUsedAt,
      requests: k.requests,
      successes: k.successes,
      errors: k.errors,
      quotaErrors: k.quotaErrors,
      promptTokens: k.promptTokens,
      outputTokens: k.outputTokens,
      cooldownRemainingSec: Math.ceil(maxCooldownMs / 1000),
      modelCooldownsRemainingSec,
      sharedProjectWarning: false,
    };
  }

  private isKeyModelAvailable(k: ManagedKeyRecord, model: string, now: number): boolean {
    if (!k.isActive) return false;
    if (!this.rawKeyCache.has(k.id)) return false;
    if (k.validationStatus === "invalid") return false;
    if (k.circuitOpenUntilMs > now) return false;
    const keyModelCooldown = k.modelCooldowns[model] || 0;
    if (keyModelCooldown > now) return false;
    const projCooldown = this.projectCooldowns.get(`${k.cloudProjectId}::${model}`) || 0;
    if (projCooldown > now) return false;
    return true;
  }

  private getCandidateKeysForModel(model: string): ManagedKeyRecord[] {
    this.ensureInitialized();
    const now = Date.now();
    return this.keys
      .filter((k) => this.isKeyModelAvailable(k, model, now))
      .sort((a, b) => {
        // Prefer validated keys, then fewest consecutive failures, then least quota errors, then least recently used (round-robin load balance)
        if (a.validationStatus !== b.validationStatus) {
          return a.validationStatus === "valid" ? -1 : 1;
        }
        if (a.consecutiveFailures !== b.consecutiveFailures) {
          return a.consecutiveFailures - b.consecutiveFailures;
        }
        if (a.quotaErrors !== b.quotaErrors) {
          return a.quotaErrors - b.quotaErrors;
        }
        return a.requests - b.requests;
      });
  }

  /**
   * Returns a single healthy key client for auxiliary calls (TTS, Transcribe, Multimodal)
   */
  public acquireHealthyClient(preferredModel: string = PRIMARY_GEMINI_MODEL): {
    ai: GoogleGenAI;
    keyRecord: ManagedKeyRecord;
  } | null {
    this.ensureInitialized();
    this.syncEnvKeyRecord();
    const candidates = this.getCandidateKeysForModel(preferredModel);
    const pick = candidates[0] || this.keys.find((k) => k.isActive && this.rawKeyCache.has(k.id) && k.validationStatus !== "invalid");
    if (!pick) return null;
    const rawKey = this.rawKeyCache.get(pick.id);
    if (!rawKey) return null;
    return { ai: this.getGeminiClientForRawKey(rawKey), keyRecord: pick };
  }

  private markKeyModelSuccess(
    record: ManagedKeyRecord,
    model: string,
    tokens?: { promptTokens?: number; outputTokens?: number }
  ): void {
    record.requests += 1;
    record.successes += 1;
    record.consecutiveFailures = 0;
    record.circuitOpenUntilMs = 0;
    record.lastUsedAt = new Date().toISOString();
    record.lastError = null;
    record.lastErrorCode = null;
    if (tokens?.promptTokens) record.promptTokens += tokens.promptTokens;
    if (tokens?.outputTokens) record.outputTokens += tokens.outputTokens;
    delete record.modelCooldowns[model];
    this.projectCooldowns.delete(`${record.cloudProjectId}::${model}`);
    this.lastActiveKeyId = record.id;
    this.schedulePersistKeys();
  }

  private markKeyModelFailure(params: {
    record: ManagedKeyRecord;
    model: string;
    rawErr: any;
    source: string;
  }): {
    classified: AiServiceError;
    kind: "quota" | "transient" | "auth" | "bad_request";
    retrySameKeyPossible: boolean;
  } {
    const { record, model, rawErr, source } = params;
    const status = Number(rawErr?.status || rawErr?.statusCode || 0);
    const msg = sanitizeErrorMessage(rawErr);
    const lower = msg.toLowerCase();
    const classified = classifyGeminiError(rawErr);
    const now = Date.now();

    record.requests += 1;
    record.errors += 1;
    record.consecutiveFailures += 1;
    record.lastUsedAt = new Date().toISOString();
    record.lastError = msg;

    // 1. Client malformed / invalid request -> NEVER blame key or rotate blindly!
    if (
      status === 400 &&
      !/api[_\s]?key|invalid argument.*key|permission/i.test(lower)
    ) {
      record.lastErrorCode = "BAD_REQUEST";
      this.schedulePersistKeys();
      return {
        classified: new AiServiceError(
          "Could not process this request format cleanly. Please rephrase slightly.",
          "BAD_REQUEST",
          400
        ),
        kind: "bad_request",
        retrySameKeyPossible: false,
      };
    }

    // 2. Authentication / invalid key -> deactivate circuit for this key until revalidated
    if (
      status === 401 ||
      status === 403 ||
      /api[_\s]?key.*invalid|permission_denied|unauthenticated/i.test(lower)
    ) {
      record.validationStatus = "invalid";
      record.lastErrorCode = "AUTH_INVALID";
      record.circuitOpenUntilMs = now + 10 * 60_000;
      aiMonitor.recordError({
        category: "gemini_api",
        severity: "error",
        source: `${source}:${record.maskedKey}`,
        statusCode: status || 401,
        message: `Key ${record.label} (${record.maskedKey}) failed authentication; rotating to next healthy key.`,
        retryable: true,
      });
      this.schedulePersistKeys();
      return {
        classified: new AiServiceError(
          "An API credential needs attention; switching to backup key.",
          "UPSTREAM_ERROR",
          status || 401
        ),
        kind: "auth",
        retrySameKeyPossible: false,
      };
    }

    // 3. Quota / Rate limit (429 / RESOURCE_EXHAUSTED) -> Cooldown ONLY (project, model) & NEVER retry same project blindly
    if (classified.code === "QUOTA_EXCEEDED" || status === 429) {
      const cooldownSec = Math.max(15, Math.min(180, classified.retryAfterSec ?? 45));
      record.quotaErrors += 1;
      record.lastErrorCode = "QUOTA_EXCEEDED";
      record.modelCooldowns[model] = now + cooldownSec * 1000;
      // Important: share quota cooldown across keys belonging to the exact same Google Cloud project for this model
      this.projectCooldowns.set(`${record.cloudProjectId}::${model}`, now + cooldownSec * 1000);
      aiMonitor.recordModelQuotaCooldown({
        model,
        cooldownSec,
        keyLabel: `${record.label} (${record.maskedKey})`,
        source,
      });
      this.schedulePersistKeys();
      return {
        classified,
        kind: "quota",
        retrySameKeyPossible: false,
      };
    }

    // 4. Temporary unavailability / 503 / Timeout / Transient 5xx -> Apply adaptive model cooldown so next turns bypass unhealthy primary model,
    // without locking out the backup model on a single slow request.
    const isTimeoutOrUnavailable = classified.code === "TIMEOUT" || classified.status === 503 || classified.status === 504;
    const modelCooldownSec =
      model === BACKUP_GEMINI_MODEL
        ? record.consecutiveFailures >= 3
          ? 20
          : 3
        : isTimeoutOrUnavailable
        ? Math.min(240, 90 * Math.min(record.consecutiveFailures, 3))
        : Math.min(90, 20 * Math.min(record.consecutiveFailures, 3));
    record.lastErrorCode = classified.code;
    record.modelCooldowns[model] = now + modelCooldownSec * 1000;
    if (record.consecutiveFailures >= 3 && model !== BACKUP_GEMINI_MODEL) {
      record.circuitOpenUntilMs = now + modelCooldownSec * 1000;
    }
    aiMonitor.recordError({
      category: classified.code === "TIMEOUT" ? "slow_response" : "gemini_api",
      severity: "warning",
      source: `${source}:${model}:${record.maskedKey}`,
      statusCode: classified.status,
      message: `${model} on ${record.maskedKey} encountered ${classified.status} (${msg})`,
      retryable: true,
    });
    this.schedulePersistKeys();
    return {
      classified,
      kind: "transient",
      retrySameKeyPossible: false,
    };
  }

  /**
   * Executes a Gemini operation across healthy keys (preferring distinct Cloud Projects on 429)
   * and ordered model fallback chain (Primary -> gemini-3.5-flash-lite -> configured compatible backups).
   * Guarantees bounded execution, circuit-breaking, and ZERO rotation on 400 malformed inputs.
   */
  public async executeWithFailover<T>(params: {
    modelChain: string[];
    requestedModel: string;
    source: string;
    timeoutMs?: number;
    maxTotalAttempts?: number;
    faultInjections?: FaultInjectionSpec[];
    canFailover?: () => boolean;
    operation: (ctx: {
      ai: GoogleGenAI;
      model: string;
      keyRecord: ManagedKeyRecord;
      signal: AbortSignal;
      isBackupModel: boolean;
      attemptIndex: number;
    }) => Promise<{
      data: T;
      promptTokens?: number;
      outputTokens?: number;
    }>;
  }): Promise<FailoverExecutionResult<T>> {
    this.ensureInitialized();
    this.syncEnvKeyRecord();

    const uniqueModels = Array.from(
      new Set(params.modelChain.filter((m) => isCompatibleBackupModel(m)))
    );
    if (uniqueModels.length === 0) {
      uniqueModels.push(PRIMARY_GEMINI_MODEL, BACKUP_GEMINI_MODEL);
    }

    const activePool = this.keys.filter(
      (k) => k.isActive && this.rawKeyCache.has(k.id) && k.validationStatus !== "invalid"
    );
    if (activePool.length === 0) {
      throw new AiServiceError(
        "No healthy Gemini API keys are currently active.",
        "UPSTREAM_ERROR",
        503
      );
    }

    const maxTotalAttempts = Math.min(8, Math.max(2, params.maxTotalAttempts ?? 6));
    const injectedRemaining = (params.faultInjections || []).map((f) => ({
      ...f,
      remaining: f.failCount ?? 1,
    }));

    const exhaustedProjectsPerModel = new Map<string, Set<string>>();
    const triedPairs = new Set<string>();
    const failoverNotes: string[] = [];
    let attempts = 0;
    let firstKeyUsedId: string | null = null;
    let lastError: any = null;

    for (const targetModel of uniqueModels) {
      const exhaustedProjects = exhaustedProjectsPerModel.get(targetModel) || new Set<string>();
      exhaustedProjectsPerModel.set(targetModel, exhaustedProjects);

      // Build ordered key attempts for this model:
      // 1. Healthy keys NOT on project cooldown and NOT from an already-429'd Cloud Project
      const healthyCandidates = this.getCandidateKeysForModel(targetModel);
      // Fallback passive list if all keys had mild transient cooldowns earlier and we want to verify non-invalid keys once if needed
      const fallbackActiveCandidates = activePool.filter(
        (k) =>
          !healthyCandidates.some((h) => h.id === k.id) &&
          !exhaustedProjects.has(k.cloudProjectId.toLowerCase()) &&
          (this.projectCooldowns.get(`${k.cloudProjectId}::${targetModel}`) || 0) <= Date.now() &&
          ((k.modelCooldowns[targetModel] || 0) <= Date.now() || targetModel === BACKUP_GEMINI_MODEL)
      );
      const candidates = [...healthyCandidates, ...fallbackActiveCandidates];

      for (const keyRecord of candidates) {
        if (attempts >= maxTotalAttempts) break;
        if (params.canFailover && !params.canFailover()) break;

        const projLower = (keyRecord.cloudProjectId || "default").toLowerCase();
        if (exhaustedProjects.has(projLower)) {
          // Different keys in the exact same Google Cloud project share project-level quota on 429!
          continue;
        }

        const pairKey = `${keyRecord.id}::${targetModel}`;
        if (triedPairs.has(pairKey)) continue;
        triedPairs.add(pairKey);

        const rawKey = this.rawKeyCache.get(keyRecord.id);
        if (!rawKey) continue;

        attempts += 1;
        if (!firstKeyUsedId) firstKeyUsedId = keyRecord.id;

        const isBackupModel = targetModel !== params.requestedModel;
        const ai = this.getGeminiClientForRawKey(rawKey);
        const controller = new AbortController();
        const timeoutMs = params.timeoutMs ?? (isBackupModel ? 28_000 : 11_000);
        let timer: ReturnType<typeof setTimeout> | null = null;

        try {
          // Check admin test fault injection (only when explicitly passed by test suite / admin route)
          const matchingFault = injectedRemaining.find(
            (f) =>
              f.remaining > 0 &&
              (!f.keyId || f.keyId === keyRecord.id) &&
              (!f.model || f.model === targetModel)
          );
          if (matchingFault) {
            matchingFault.remaining -= 1;
            const err: any = new Error(
              matchingFault.message || `Simulated HTTP ${matchingFault.statusCode} failure`
            );
            err.status = matchingFault.statusCode;
            throw err;
          }

          const timeoutPromise = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              const err = new Error("AI request timed out");
              (err as any).status = 504;
              controller.abort(err);
              reject(err);
            }, timeoutMs);
          });

          const output = await Promise.race([
            params.operation({
              ai,
              model: targetModel,
              keyRecord,
              signal: controller.signal,
              isBackupModel,
              attemptIndex: attempts,
            }),
            timeoutPromise,
          ]);
          if (timer) clearTimeout(timer);

          this.markKeyModelSuccess(keyRecord, targetModel, {
            promptTokens: output.promptTokens,
            outputTokens: output.outputTokens,
          });

          if (isBackupModel && params.requestedModel !== targetModel) {
            aiMonitor.recordBackupModelFailover({
              fromModel: params.requestedModel,
              toModel: targetModel,
              source: params.source,
              reason: failoverNotes.join(" | ") || "Smart failover / cooldown bypass",
            });
          }

          return {
            result: output.data,
            modelUsed: targetModel,
            requestedModel: params.requestedModel,
            usedBackupModel: isBackupModel,
            keyRotated: Boolean(firstKeyUsedId && firstKeyUsedId !== keyRecord.id),
            keyId: keyRecord.id,
            maskedKey: keyRecord.maskedKey,
            keyLabel: keyRecord.label,
            attempts,
            failoverNotes,
          };
        } catch (err: any) {
          if (timer) clearTimeout(timer);
          lastError = err;

          // If streaming had already started producing user-visible output, do not re-run silently
          if (params.canFailover && !params.canFailover()) {
            throw classifyGeminiError(err);
          }

          const handled = this.markKeyModelFailure({
            record: keyRecord,
            model: targetModel,
            rawErr: err,
            source: params.source,
          });

          failoverNotes.push(
            `${targetModel}@${keyRecord.maskedKey}: ${handled.kind} (${handled.classified.status})`
          );

          if (handled.kind === "bad_request") {
            // Do NOT rotate keys or retry other models on malformed 400 requests
            throw handled.classified;
          }

          if (handled.kind === "quota") {
            // Mark this Google Cloud project exhausted for targetModel so sibling keys in same project are skipped cleanly
            exhaustedProjects.add(projLower);
          }
        }
      }
    }

    throw lastError instanceof AiServiceError
      ? lastError
      : classifyGeminiError(lastError || new Error("All configured models and keys are temporarily unavailable."));
  }

  /**
   * Executes Voice/TTS/Transcribe calls across healthy API keys on the exact compatible voice model
   * (NEVER switches Live/TTS models to text models like gemini-3.5-flash-lite).
   */
  public async executeVoiceWithKeyRotation<T>(params: {
    voiceModel: string;
    apiVersion?: string;
    source: string;
    timeoutMs?: number;
    operation: (ctx: {
      ai: GoogleGenAI;
      keyRecord: ManagedKeyRecord;
      signal: AbortSignal;
    }) => Promise<T>;
  }): Promise<{ data: T; keyId: string; maskedKey: string; keyLabel: string }> {
    this.ensureInitialized();
    this.syncEnvKeyRecord();

    const candidates = this.getCandidateKeysForModel(params.voiceModel);
    const activeFallback = this.keys.filter(
      (k) =>
        k.isActive &&
        this.rawKeyCache.has(k.id) &&
        k.validationStatus !== "invalid" &&
        !candidates.some((c) => c.id === k.id)
    );
    const orderedKeys = [...candidates, ...activeFallback];
    if (orderedKeys.length === 0) {
      throw new AiServiceError("No healthy Gemini API keys configured for voice.", "UPSTREAM_ERROR", 503);
    }

    const exhaustedProjects = new Set<string>();
    let lastErr: any = null;

    for (const keyRecord of orderedKeys) {
      const proj = (keyRecord.cloudProjectId || "default").toLowerCase();
      if (exhaustedProjects.has(proj)) continue;

      const rawKey = this.rawKeyCache.get(keyRecord.id);
      if (!rawKey) continue;

      const ai = params.apiVersion
        ? new GoogleGenAI({
            apiKey: rawKey,
            apiVersion: params.apiVersion,
            httpOptions: { headers: { "User-Agent": "aistudio-build" } },
          })
        : this.getGeminiClientForRawKey(rawKey);

      const controller = new AbortController();
      const timeoutMs = params.timeoutMs ?? 18_000;
      let timer: ReturnType<typeof setTimeout> | null = null;

      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error("Voice AI request timed out");
            (err as any).status = 504;
            controller.abort(err);
            reject(err);
          }, timeoutMs);
        });

        const data = await Promise.race([
          params.operation({ ai, keyRecord, signal: controller.signal }),
          timeoutPromise,
        ]);
        if (timer) clearTimeout(timer);
        this.markKeyModelSuccess(keyRecord, params.voiceModel);
        return {
          data,
          keyId: keyRecord.id,
          maskedKey: keyRecord.maskedKey,
          keyLabel: keyRecord.label,
        };
      } catch (err: any) {
        if (timer) clearTimeout(timer);
        lastErr = err;
        const handled = this.markKeyModelFailure({
          record: keyRecord,
          model: params.voiceModel,
          rawErr: err,
          source: params.source,
        });
        if (handled.kind === "bad_request") throw handled.classified;
        if (handled.kind === "quota") exhaustedProjects.add(proj);
      }
    }

    throw lastErr instanceof AiServiceError ? lastErr : classifyGeminiError(lastErr);
  }
}

export const aiKeyManager = new AiKeyAndRouterManager();
