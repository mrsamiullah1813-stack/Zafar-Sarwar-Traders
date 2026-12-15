import crypto from "crypto";
import fs from "fs";
import fsPromises from "fs/promises";
import path from "path";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  exportLocalUserStoreSnapshot,
  replaceLocalUserStoreSnapshot,
  type StoredAiChatSession,
  type StoredAiMemoryItem,
  type StoredAiPlan,
  type StoredAiTask,
} from "./aiUserDataStore.ts";
import { aiMonitor } from "./aiMonitoringService.ts";
import { invalidateLiveAiKnowledgeCache } from "./aiKnowledgeEngine.ts";

export type BackupTrigger = "scheduled" | "manual_admin" | "pre_migration" | "pre_restore_guard";

export interface BackupRetentionPolicy {
  autoBackupIntervalHours: number;
  autoPruneEnabled: boolean;
  keepMinimumCount: number;
  maxAgeDays: number;
  protectPreMigration: boolean;
  updatedAt: string;
}

export interface BackupMetadataItem {
  backupId: string;
  trigger: BackupTrigger;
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

interface EncryptedBackupEnvelope {
  version: number;
  backupId: string;
  trigger: BackupTrigger;
  createdAt: string;
  createdBy: string;
  note?: string;
  encrypted: true;
  algorithm: "aes-256-gcm";
  iv: string;
  authTag: string;
  plaintextSha256: string;
  counts: BackupMetadataItem["counts"];
  ciphertext: string;
}

interface BackupPlaintextPayload {
  schemaVersion: 1;
  backupId: string;
  trigger: BackupTrigger;
  createdAt: string;
  createdBy: string;
  note?: string;
  data: {
    chats: StoredAiChatSession[];
    memories: StoredAiMemoryItem[];
    plans: StoredAiPlan[];
    tasks: StoredAiTask[];
    aiConfig: Record<string, any> | null;
    aiKnowledge: any[];
    deliveryRulesSummary: {
      cityCount: number;
      enabledCities: string[];
    };
  };
}

const BACKUP_VAULT_ROOT = path.resolve(process.cwd(), "server", "backups");
const BACKUP_DIR = path.resolve(BACKUP_VAULT_ROOT, "ai");
const POLICY_FILE = path.resolve(BACKUP_DIR, "retention_policy.json");
const VAULT_KEY_FILE = path.resolve(BACKUP_VAULT_ROOT, ".vault_key");

const DEFAULT_POLICY: BackupRetentionPolicy = {
  autoBackupIntervalHours: 6,
  autoPruneEnabled: false,
  keepMinimumCount: 10,
  maxAgeDays: 30,
  protectPreMigration: true,
  updatedAt: new Date().toISOString(),
};

function resolveBackupFilePath(backupId: string): string {
  const safeId = String(backupId || "").trim();
  if (!/^[a-zA-Z0-9_-]{8,96}$/.test(safeId)) {
    throw new Error("Invalid backup ID format.");
  }
  const resolved = path.resolve(BACKUP_DIR, `${safeId}.zstbak.json`);
  if (!resolved.startsWith(BACKUP_DIR + path.sep)) {
    throw new Error("Invalid backup path.");
  }
  return resolved;
}

async function getVaultEncryptionKey(): Promise<Buffer> {
  const envSecret = (
    process.env.AI_BACKUP_ENCRYPTION_KEY ||
    process.env.AI_SESSION_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.GEMINI_API_KEY ||
    ""
  ).trim();

  if (envSecret) {
    return crypto.scryptSync(envSecret, "zst-ai-backup-vault-salt-v1", 32);
  }

  await fsPromises.mkdir(BACKUP_VAULT_ROOT, { recursive: true, mode: 0o700 });
  if (fs.existsSync(VAULT_KEY_FILE)) {
    const existing = (await fsPromises.readFile(VAULT_KEY_FILE, "utf8")).trim();
    if (existing.length >= 32) {
      return crypto.scryptSync(existing, "zst-ai-backup-vault-salt-v1", 32);
    }
  }
  const generated = crypto.randomBytes(32).toString("hex");
  await fsPromises.writeFile(VAULT_KEY_FILE, generated, { encoding: "utf8", mode: 0o600 });
  return crypto.scryptSync(generated, "zst-ai-backup-vault-salt-v1", 32);
}

function sanitizeAiConfigForBackup(rawConfig: any): Record<string, any> | null {
  if (!rawConfig || typeof rawConfig !== "object") return null;
  const copy = JSON.parse(JSON.stringify(rawConfig));
  // Strip any accidental secrets if ever passed inside config
  delete copy.apiKey;
  delete copy.geminiApiKey;
  delete copy.serviceRoleKey;
  return copy;
}

export async function getRetentionPolicy(): Promise<BackupRetentionPolicy> {
  try {
    if (fs.existsSync(POLICY_FILE)) {
      const parsed = JSON.parse(await fsPromises.readFile(POLICY_FILE, "utf8"));
      return {
        autoBackupIntervalHours: Math.max(1, Math.min(168, Number(parsed.autoBackupIntervalHours) || 6)),
        autoPruneEnabled: parsed.autoPruneEnabled === true,
        keepMinimumCount: Math.max(5, Math.min(200, Number(parsed.keepMinimumCount) || 10)),
        maxAgeDays: Math.max(7, Math.min(365, Number(parsed.maxAgeDays) || 30)),
        protectPreMigration: parsed.protectPreMigration !== false,
        updatedAt: String(parsed.updatedAt || DEFAULT_POLICY.updatedAt),
      };
    }
  } catch {}
  return { ...DEFAULT_POLICY };
}

export async function updateRetentionPolicy(
  next: Partial<BackupRetentionPolicy>
): Promise<BackupRetentionPolicy> {
  const current = await getRetentionPolicy();
  const updated: BackupRetentionPolicy = {
    autoBackupIntervalHours:
      next.autoBackupIntervalHours !== undefined
        ? Math.max(1, Math.min(168, Number(next.autoBackupIntervalHours) || 6))
        : current.autoBackupIntervalHours,
    autoPruneEnabled:
      typeof next.autoPruneEnabled === "boolean" ? next.autoPruneEnabled : current.autoPruneEnabled,
    keepMinimumCount:
      next.keepMinimumCount !== undefined
        ? Math.max(5, Math.min(200, Number(next.keepMinimumCount) || 10))
        : current.keepMinimumCount,
    maxAgeDays:
      next.maxAgeDays !== undefined
        ? Math.max(7, Math.min(365, Number(next.maxAgeDays) || 30))
        : current.maxAgeDays,
    protectPreMigration:
      typeof next.protectPreMigration === "boolean"
        ? next.protectPreMigration
        : current.protectPreMigration,
    updatedAt: new Date().toISOString(),
  };

  await fsPromises.mkdir(BACKUP_DIR, { recursive: true, mode: 0o700 });
  await fsPromises.writeFile(POLICY_FILE, JSON.stringify(updated, null, 2), { encoding: "utf8", mode: 0o600 });
  return updated;
}

async function collectBackupPayload(params: {
  backupId: string;
  trigger: BackupTrigger;
  createdAt: string;
  createdBy: string;
  note?: string;
  dbClient: SupabaseClient | null;
  cmsDataStore: Record<string, any>;
}): Promise<BackupPlaintextPayload> {
  const localSnap = exportLocalUserStoreSnapshot();
  const chatMap = new Map<string, StoredAiChatSession>();
  const memoryMap = new Map<string, StoredAiMemoryItem>();
  const planMap = new Map<string, StoredAiPlan>();
  const taskMap = new Map<string, StoredAiTask>();

  localSnap.chats.forEach((c) => chatMap.set(c.id, c));
  localSnap.memories.forEach((m) => memoryMap.set(m.id, m));
  localSnap.plans.forEach((p) => planMap.set(p.id, p));
  localSnap.tasks.forEach((t) => taskMap.set(t.id, t));

  let aiConfig = sanitizeAiConfigForBackup(params.cmsDataStore?.zst_ai_assistant_config_v1);
  let aiKnowledge: any[] = Array.isArray(aiConfig?.customKnowledge) ? [...aiConfig.customKnowledge] : [];

  if (params.dbClient) {
    try {
      const [chatsRes, memRes, plansRes, tasksRes, knowRes, setRes] = await Promise.all([
        params.dbClient.from("ai_chat_sessions").select("*").limit(2000),
        params.dbClient.from("ai_user_memory").select("*").limit(2000),
        params.dbClient.from("ai_plans").select("*").limit(2000),
        params.dbClient.from("ai_tasks").select("*").limit(2000),
        params.dbClient.from("ai_knowledge").select("*").limit(1000),
        params.dbClient.from("site_settings").select("*").eq("key", "zst_ai_assistant_config_v1").maybeSingle(),
      ]);

      if (!chatsRes.error && Array.isArray(chatsRes.data)) {
        chatsRes.data.forEach((row: any) => {
          chatMap.set(String(row.id), {
            id: String(row.id),
            userId: String(row.user_id),
            title: String(row.title || "Chat"),
            mode: String(row.mode || "website"),
            summary: String(row.summary || ""),
            messages: Array.isArray(row.messages) ? row.messages : [],
            createdAt: row.created_at,
            updatedAt: row.updated_at,
          });
        });
      }
      if (!memRes.error && Array.isArray(memRes.data)) {
        memRes.data.forEach((row: any) => {
          memoryMap.set(String(row.id), {
            id: String(row.id),
            userId: String(row.user_id),
            key: String(row.memory_key || row.key),
            label: String(row.label || row.memory_key),
            value: String(row.memory_value || row.value || ""),
            category: row.category || "preference",
            updatedAt: row.updated_at,
          });
        });
      }
      if (!plansRes.error && Array.isArray(plansRes.data)) {
        plansRes.data.forEach((row: any) => {
          planMap.set(String(row.id), {
            id: String(row.id),
            userId: String(row.user_id),
            title: String(row.title || "Plan"),
            goal: String(row.goal || ""),
            budgetPkr: row.budget_pkr ?? null,
            summary: String(row.summary || ""),
            steps: Array.isArray(row.steps) ? row.steps : [],
            estimatedExpenses: Array.isArray(row.estimated_expenses) ? row.estimated_expenses : [],
            toolsRecommended: Array.isArray(row.tools_recommended) ? row.tools_recommended : [],
            risksAndTips: Array.isArray(row.risks_and_tips) ? row.risks_and_tips : [],
            createdAt: row.created_at,
            updatedAt: row.updated_at,
          });
        });
      }
      if (!tasksRes.error && Array.isArray(tasksRes.data)) {
        tasksRes.data.forEach((row: any) => {
          taskMap.set(String(row.id), {
            id: String(row.id),
            userId: String(row.user_id),
            title: String(row.title || "Task"),
            notes: String(row.notes || ""),
            status: row.status || "todo",
            priority: row.priority || "medium",
            dueDate: row.due_date || undefined,
            planId: row.plan_id || undefined,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
          });
        });
      }
      if (!knowRes.error && Array.isArray(knowRes.data) && knowRes.data.length > 0) {
        aiKnowledge = knowRes.data;
      }
      if (!setRes.error && setRes.data?.value) {
        aiConfig = sanitizeAiConfigForBackup(setRes.data.value);
      }
    } catch (err: any) {
      aiMonitor.recordDatabaseStatus({
        ok: false,
        source: "backup_collect_supabase",
        error: err?.message || "Supabase backup read warning (used local store)",
      });
    }
  }

  const rawCities = Array.isArray(params.cmsDataStore?.delivery_cities)
    ? params.cmsDataStore.delivery_cities
    : [];
  const enabledCities = rawCities
    .filter((c: any) => c?.isEnabled !== false && c?.enabled !== false)
    .map((c: any) => String(c.cityName || c.name || ""))
    .filter(Boolean)
    .slice(0, 40);

  return {
    schemaVersion: 1,
    backupId: params.backupId,
    trigger: params.trigger,
    createdAt: params.createdAt,
    createdBy: params.createdBy,
    note: params.note,
    data: {
      chats: Array.from(chatMap.values()),
      memories: Array.from(memoryMap.values()),
      plans: Array.from(planMap.values()),
      tasks: Array.from(taskMap.values()),
      aiConfig,
      aiKnowledge,
      deliveryRulesSummary: {
        cityCount: rawCities.length,
        enabledCities,
      },
    },
  };
}

export async function listAiBackups(): Promise<BackupMetadataItem[]> {
  try {
    if (!fs.existsSync(BACKUP_DIR)) return [];
    const files = await fsPromises.readdir(BACKUP_DIR);
    const items: BackupMetadataItem[] = [];

    for (const f of files) {
      if (!f.endsWith(".zstbak.json")) continue;
      const fullPath = path.resolve(BACKUP_DIR, f);
      if (!fullPath.startsWith(BACKUP_DIR + path.sep)) continue;
      try {
        const stat = await fsPromises.stat(fullPath);
        const raw = JSON.parse(await fsPromises.readFile(fullPath, "utf8")) as EncryptedBackupEnvelope;
        items.push({
          backupId: String(raw.backupId || f.replace(".zstbak.json", "")),
          trigger: raw.trigger || "manual_admin",
          createdAt: raw.createdAt || stat.mtime.toISOString(),
          createdBy: raw.createdBy || "system",
          encrypted: raw.encrypted === true,
          algorithm: raw.algorithm || "aes-256-gcm",
          sizeBytes: stat.size,
          checksumPrefix: String(raw.plaintextSha256 || "").slice(0, 12),
          note: raw.note,
          counts: raw.counts || {
            chats: 0,
            memories: 0,
            plans: 0,
            tasks: 0,
            aiKnowledge: 0,
            hasAiConfig: false,
          },
        });
      } catch {}
    }

    return items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  } catch {
    return [];
  }
}

async function applyDefinedRetentionPolicy(policy: BackupRetentionPolicy): Promise<number> {
  // CRITICAL SAFETY: Never auto-delete unless retention policy explicitly enables autoPruneEnabled!
  if (!policy.autoPruneEnabled) return 0;

  const all = await listAiBackups();
  if (all.length <= policy.keepMinimumCount) return 0;

  const cutoffMs = Date.now() - policy.maxAgeDays * 24 * 60 * 60 * 1000;
  let removed = 0;

  // Iterate oldest first while strictly preserving minimum count and pre-migration backups
  const oldestFirst = [...all].reverse();
  let remainingCount = all.length;

  for (const item of oldestFirst) {
    if (remainingCount <= policy.keepMinimumCount) break;
    if (policy.protectPreMigration && (item.trigger === "pre_migration" || item.trigger === "pre_restore_guard")) {
      continue;
    }
    const createdMs = new Date(item.createdAt).getTime();
    if (!isNaN(createdMs) && createdMs < cutoffMs) {
      try {
        const filePath = resolveBackupFilePath(item.backupId);
        await fsPromises.unlink(filePath);
        removed += 1;
        remainingCount -= 1;
      } catch {}
    }
  }

  return removed;
}

export async function createAiBackup(params: {
  trigger: BackupTrigger;
  createdBy: string;
  note?: string;
  dbClient: SupabaseClient | null;
  cmsDataStore: Record<string, any>;
}): Promise<BackupMetadataItem> {
  const backupId = `zst_bak_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
  const createdAt = new Date().toISOString();

  try {
    await fsPromises.mkdir(BACKUP_DIR, { recursive: true, mode: 0o700 });
    const payload = await collectBackupPayload({
      backupId,
      trigger: params.trigger,
      createdAt,
      createdBy: params.createdBy,
      note: params.note,
      dbClient: params.dbClient,
      cmsDataStore: params.cmsDataStore,
    });

    const plaintext = JSON.stringify(payload);
    const plaintextSha256 = crypto.createHash("sha256").update(plaintext, "utf8").digest("hex");

    const key = await getVaultEncryptionKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const encryptedBuf = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const counts: BackupMetadataItem["counts"] = {
      chats: payload.data.chats.length,
      memories: payload.data.memories.length,
      plans: payload.data.plans.length,
      tasks: payload.data.tasks.length,
      aiKnowledge: payload.data.aiKnowledge.length,
      hasAiConfig: Boolean(payload.data.aiConfig),
    };

    const envelope: EncryptedBackupEnvelope = {
      version: 1,
      backupId,
      trigger: params.trigger,
      createdAt,
      createdBy: params.createdBy,
      note: params.note,
      encrypted: true,
      algorithm: "aes-256-gcm",
      iv: iv.toString("base64"),
      authTag: authTag.toString("base64"),
      plaintextSha256,
      counts,
      ciphertext: encryptedBuf.toString("base64"),
    };

    const finalPath = resolveBackupFilePath(backupId);
    const tmpPath = `${finalPath}.tmp_${crypto.randomBytes(4).toString("hex")}`;
    const serialized = JSON.stringify(envelope, null, 2);

    await fsPromises.writeFile(tmpPath, serialized, { encoding: "utf8", mode: 0o600 });
    await fsPromises.rename(tmpPath, finalPath);

    const policy = await getRetentionPolicy();
    await applyDefinedRetentionPolicy(policy);

    const list = await listAiBackups();
    aiMonitor.recordBackupOutcome({
      ok: true,
      lastBackupId: backupId,
      totalBackupsCount: list.length,
    });

    return {
      backupId,
      trigger: params.trigger,
      createdAt,
      createdBy: params.createdBy,
      encrypted: true,
      algorithm: "aes-256-gcm",
      sizeBytes: Buffer.byteLength(serialized, "utf8"),
      checksumPrefix: plaintextSha256.slice(0, 12),
      note: params.note,
      counts,
    };
  } catch (err: any) {
    aiMonitor.recordBackupOutcome({
      ok: false,
      error: err?.message || "Backup creation failed",
    });
    throw err;
  }
}

async function decryptAndVerifyEnvelope(backupId: string): Promise<{
  envelope: EncryptedBackupEnvelope;
  payload: BackupPlaintextPayload;
}> {
  const filePath = resolveBackupFilePath(backupId);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Backup '${backupId}' was not found.`);
  }

  const envelope = JSON.parse(await fsPromises.readFile(filePath, "utf8")) as EncryptedBackupEnvelope;
  if (!envelope?.encrypted || envelope.algorithm !== "aes-256-gcm") {
    throw new Error("Backup envelope format or encryption algorithm is invalid.");
  }

  const key = await getVaultEncryptionKey();
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(envelope.iv, "base64")
  );
  decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");

  const actualSha = crypto.createHash("sha256").update(decrypted, "utf8").digest("hex");
  if (actualSha !== envelope.plaintextSha256) {
    throw new Error("Backup SHA-256 integrity checksum mismatch.");
  }

  const payload = JSON.parse(decrypted) as BackupPlaintextPayload;
  if (!payload?.data || typeof payload.data !== "object") {
    throw new Error("Decrypted backup payload structure is corrupted.");
  }

  return { envelope, payload };
}

export async function testBackupRestore(backupId: string): Promise<{
  ok: boolean;
  backupId: string;
  verifiedAt: string;
  checksumVerified: boolean;
  uidIsolationVerified: boolean;
  counts: BackupMetadataItem["counts"];
  summary: string;
}> {
  const verifiedAt = new Date().toISOString();
  try {
    const { envelope, payload } = await decryptAndVerifyEnvelope(backupId);
    const chats = Array.isArray(payload.data.chats) ? payload.data.chats : [];
    const memories = Array.isArray(payload.data.memories) ? payload.data.memories : [];
    const plans = Array.isArray(payload.data.plans) ? payload.data.plans : [];
    const tasks = Array.isArray(payload.data.tasks) ? payload.data.tasks : [];
    const aiKnowledge = Array.isArray(payload.data.aiKnowledge) ? payload.data.aiKnowledge : [];

    // Verify strict UID isolation: every user-owned record must carry an explicit userId
    const uidIsolationVerified =
      chats.every((c) => typeof c?.userId === "string" && c.userId.length > 0) &&
      memories.every((m) => typeof m?.userId === "string" && m.userId.length > 0) &&
      plans.every((p) => typeof p?.userId === "string" && p.userId.length > 0) &&
      tasks.every((t) => typeof t?.userId === "string" && t.userId.length > 0);

    if (!uidIsolationVerified) {
      throw new Error("Restore dry-run detected user records missing strict userId isolation.");
    }

    const summary = `Verified AES-256-GCM decryption & SHA-256 (${envelope.plaintextSha256.slice(0, 12)}) • ${chats.length} chats, ${plans.length} plans, ${tasks.length} tasks, ${memories.length} memories`;
    aiMonitor.recordBackupOutcome({
      lastRestoreTestAt: verifiedAt,
      lastRestoreTestOk: true,
      lastRestoreTestSummary: summary,
    });

    return {
      ok: true,
      backupId,
      verifiedAt,
      checksumVerified: true,
      uidIsolationVerified: true,
      counts: {
        chats: chats.length,
        memories: memories.length,
        plans: plans.length,
        tasks: tasks.length,
        aiKnowledge: aiKnowledge.length,
        hasAiConfig: Boolean(payload.data.aiConfig),
      },
      summary,
    };
  } catch (err: any) {
    const summary = `Restore verification failed for ${backupId}: ${err?.message || "Unknown error"}`;
    aiMonitor.recordBackupOutcome({
      lastRestoreTestAt: verifiedAt,
      lastRestoreTestOk: false,
      lastRestoreTestSummary: summary,
    });
    return {
      ok: false,
      backupId,
      verifiedAt,
      checksumVerified: false,
      uidIsolationVerified: false,
      counts: { chats: 0, memories: 0, plans: 0, tasks: 0, aiKnowledge: 0, hasAiConfig: false },
      summary,
    };
  }
}

export async function restoreAiBackup(params: {
  backupId: string;
  adminActor: string;
  dbClient: SupabaseClient | null;
  cmsDataStore: Record<string, any>;
  persistCmsToDisk: () => Promise<void>;
}): Promise<{
  restoredBackupId: string;
  guardBackupId: string;
  restoredCounts: BackupMetadataItem["counts"];
}> {
  // 1. Verify target backup BEFORE altering anything
  const { payload } = await decryptAndVerifyEnvelope(params.backupId);

  // 2. Always take a protective pre-restore snapshot first!
  const guard = await createAiBackup({
    trigger: "pre_restore_guard",
    createdBy: params.adminActor,
    note: `Automatic safety guard before restoring ${params.backupId}`,
    dbClient: params.dbClient,
    cmsDataStore: params.cmsDataStore,
  });

  const chats = Array.isArray(payload.data.chats) ? payload.data.chats : [];
  const memories = Array.isArray(payload.data.memories) ? payload.data.memories : [];
  const plans = Array.isArray(payload.data.plans) ? payload.data.plans : [];
  const tasks = Array.isArray(payload.data.tasks) ? payload.data.tasks : [];

  await replaceLocalUserStoreSnapshot({ chats, memories, plans, tasks });

  if (payload.data.aiConfig) {
    params.cmsDataStore.zst_ai_assistant_config_v1 = payload.data.aiConfig;
    await params.persistCmsToDisk();
  }

  if (params.dbClient) {
    try {
      if (chats.length > 0) {
        await params.dbClient.from("ai_chat_sessions").upsert(
          chats.map((c) => ({
            id: c.id,
            user_id: c.userId,
            title: c.title,
            mode: c.mode,
            summary: c.summary,
            messages: c.messages,
            updated_at: c.updatedAt,
          })),
          { onConflict: "id" }
        );
      }
      if (memories.length > 0) {
        await params.dbClient.from("ai_user_memory").upsert(
          memories.map((m) => ({
            id: m.id,
            user_id: m.userId,
            memory_key: m.key,
            label: m.label,
            memory_value: m.value,
            category: m.category,
            updated_at: m.updatedAt,
          })),
          { onConflict: "id" }
        );
      }
      if (plans.length > 0) {
        await params.dbClient.from("ai_plans").upsert(
          plans.map((p) => ({
            id: p.id,
            user_id: p.userId,
            title: p.title,
            goal: p.goal,
            budget_pkr: p.budgetPkr,
            summary: p.summary,
            steps: p.steps,
            estimated_expenses: p.estimatedExpenses,
            tools_recommended: p.toolsRecommended,
            risks_and_tips: p.risksAndTips,
            updated_at: p.updatedAt,
          })),
          { onConflict: "id" }
        );
      }
      if (tasks.length > 0) {
        await params.dbClient.from("ai_tasks").upsert(
          tasks.map((t) => ({
            id: t.id,
            user_id: t.userId,
            title: t.title,
            notes: t.notes,
            status: t.status,
            priority: t.priority,
            due_date: t.dueDate || null,
            plan_id: t.planId || null,
            updated_at: t.updatedAt,
          })),
          { onConflict: "id" }
        );
      }
      if (payload.data.aiConfig) {
        await params.dbClient.from("site_settings").upsert(
          {
            key: "zst_ai_assistant_config_v1",
            value: payload.data.aiConfig,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "key" }
        );
      }
    } catch (err: any) {
      aiMonitor.recordDatabaseStatus({
        ok: false,
        source: "backup_restore_supabase",
        error: err?.message || "Supabase sync warning during restore",
      });
    }
  }

  invalidateLiveAiKnowledgeCache("backup_restored");

  return {
    restoredBackupId: params.backupId,
    guardBackupId: guard.backupId,
    restoredCounts: {
      chats: chats.length,
      memories: memories.length,
      plans: plans.length,
      tasks: tasks.length,
      aiKnowledge: Array.isArray(payload.data.aiKnowledge) ? payload.data.aiKnowledge.length : 0,
      hasAiConfig: Boolean(payload.data.aiConfig),
    },
  };
}

export async function deleteAiBackupById(backupId: string): Promise<{ deleted: boolean }> {
  const filePath = resolveBackupFilePath(backupId);
  if (!fs.existsSync(filePath)) return { deleted: false };

  const all = await listAiBackups();
  if (all.length <= 1) {
    throw new Error("Safety lock: cannot delete the last remaining backup snapshot.");
  }

  await fsPromises.unlink(filePath);
  const remaining = await listAiBackups();
  aiMonitor.recordBackupOutcome({ totalBackupsCount: remaining.length });
  return { deleted: true };
}

let schedulerTimer: ReturnType<typeof setInterval> | null = null;

export function startAiBackupScheduler(params: {
  dbClient: SupabaseClient | null;
  cmsDataStore: Record<string, any>;
}): void {
  if (schedulerTimer) return;

  const checkAndRunScheduledBackup = async () => {
    try {
      const policy = await getRetentionPolicy();
      const existing = await listAiBackups();
      aiMonitor.recordBackupOutcome({ totalBackupsCount: existing.length });

      const latest = existing[0];
      const intervalMs = policy.autoBackupIntervalHours * 60 * 60 * 1000;
      const latestAgeMs = latest ? Date.now() - new Date(latest.createdAt).getTime() : Infinity;

      if (!latest || latestAgeMs >= intervalMs) {
        await createAiBackup({
          trigger: "scheduled",
          createdBy: "system-scheduler",
          note: "Automated periodic ZST AI vault backup",
          dbClient: params.dbClient,
          cmsDataStore: params.cmsDataStore,
        });
      }
    } catch (err: any) {
      aiMonitor.recordBackupOutcome({
        ok: false,
        error: err?.message || "Scheduled backup run failed",
      });
    }
  };

  setTimeout(() => {
    void checkAndRunScheduledBackup();
  }, 6000);

  schedulerTimer = setInterval(() => {
    void checkAndRunScheduledBackup();
  }, 60 * 60 * 1000);
}
