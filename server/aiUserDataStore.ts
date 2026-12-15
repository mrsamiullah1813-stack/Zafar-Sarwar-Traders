import crypto from "crypto";
import fs from "fs";
import fsPromises from "fs/promises";
import path from "path";
import type { Request } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { aiMonitor } from "./aiMonitoringService.ts";

export interface VerifiedAiUser {
  id: string;
  email: string;
  displayName: string;
  role: string;
  provider: "supabase" | "local_signed";
}

export interface StoredAiChatSession {
  id: string;
  userId: string;
  title: string;
  mode: string;
  summary: string;
  messages: any[];
  createdAt: string;
  updatedAt: string;
}

export interface StoredAiMemoryItem {
  id: string;
  userId: string;
  key: string;
  label: string;
  value: string;
  category: "language" | "budget" | "preference" | "project" | "style";
  updatedAt: string;
}

export interface StoredAiPlan {
  id: string;
  userId: string;
  title: string;
  goal: string;
  budgetPkr: number | null;
  summary: string;
  steps: Array<{ id: string; title: string; detail: string; done: boolean; estimatedCost?: string }>;
  estimatedExpenses: Array<{ item: string; estimatedCost: string; isFreeOption?: boolean }>;
  toolsRecommended: Array<{ name: string; pricingTier: "free" | "freemium" | "paid"; note: string; url?: string }>;
  risksAndTips: string[];
  createdAt: string;
  updatedAt: string;
}

export interface StoredAiTask {
  id: string;
  userId: string;
  title: string;
  notes: string;
  status: "todo" | "in_progress" | "done";
  priority: "low" | "medium" | "high";
  dueDate?: string;
  planId?: string;
  createdAt: string;
  updatedAt: string;
}

interface LocalAccountRecord {
  id: string;
  email: string;
  displayName: string;
  passwordSalt: string;
  passwordHash: string;
  role: string;
  createdAt: string;
}

interface AiUserStoreDiskShape {
  accounts: LocalAccountRecord[];
  chats: StoredAiChatSession[];
  memories: StoredAiMemoryItem[];
  plans: StoredAiPlan[];
  tasks: StoredAiTask[];
}

const STORE_FILE = path.resolve(process.cwd(), "server", "ai_user_store.json");

const SESSION_SECRET = (
  process.env.AI_SESSION_SECRET ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.GEMINI_API_KEY ||
  "zst-local-dev-hmac-secret-do-not-hardcode-in-prod"
).trim();

function loadDiskStore(): AiUserStoreDiskShape {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
      return {
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
        chats: Array.isArray(parsed.chats) ? parsed.chats : [],
        memories: Array.isArray(parsed.memories) ? parsed.memories : [],
        plans: Array.isArray(parsed.plans) ? parsed.plans : [],
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      };
    }
  } catch (err) {
    console.warn("[AI User Store] Failed reading disk store, starting fresh:", err);
  }
  return { accounts: [], chats: [], memories: [], plans: [], tasks: [] };
}

let storeState: AiUserStoreDiskShape = loadDiskStore();
let writeChain: Promise<void> = Promise.resolve();

async function persistStore(): Promise<void> {
  const snapshot = JSON.stringify(storeState, null, 2);
  writeChain = writeChain
    .then(async () => {
      await fsPromises.mkdir(path.dirname(STORE_FILE), { recursive: true });
      await fsPromises.writeFile(STORE_FILE, snapshot, "utf8");
      aiMonitor.recordDatabaseStatus({ ok: true, source: "local_store" });
    })
    .catch((err) => {
      console.error("[AI User Store] Write failed:", err);
      aiMonitor.recordDatabaseStatus({
        ok: false,
        source: "local_store",
        error: err?.message || "Failed writing AI user store",
      });
    });
  return writeChain;
}

export function exportLocalUserStoreSnapshot() {
  return {
    chats: storeState.chats.map((c) => ({ ...c })),
    memories: storeState.memories.map((m) => ({ ...m })),
    plans: storeState.plans.map((p) => ({ ...p })),
    tasks: storeState.tasks.map((t) => ({ ...t })),
  };
}

export async function replaceLocalUserStoreSnapshot(next: {
  chats: StoredAiChatSession[];
  memories: StoredAiMemoryItem[];
  plans: StoredAiPlan[];
  tasks: StoredAiTask[];
}): Promise<void> {
  storeState = {
    accounts: storeState.accounts,
    chats: Array.isArray(next.chats) ? next.chats : [],
    memories: Array.isArray(next.memories) ? next.memories : [],
    plans: Array.isArray(next.plans) ? next.plans : [],
    tasks: Array.isArray(next.tasks) ? next.tasks : [],
  };
  await persistStore();
}

function hashPassword(password: string, salt?: string): { salt: string; hash: string } {
  const actualSalt = salt || crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, actualSalt, 64).toString("hex");
  return { salt: actualSalt, hash };
}

function signUserToken(payload: { uid: string; email: string; name: string; exp: number }): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
  return `zst_uauth_${body}.${sig}`;
}

function verifyLocalSignedToken(token: string): VerifiedAiUser | null {
  if (!token.startsWith("zst_uauth_")) return null;
  const raw = token.slice("zst_uauth_".length);
  const parts = raw.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!payload?.uid || typeof payload.exp !== "number" || Date.now() > payload.exp) {
      return null;
    }
    const account = storeState.accounts.find((acc) => acc.id === payload.uid);
    return {
      id: String(payload.uid),
      email: String(account?.email || payload.email || ""),
      displayName: String(account?.displayName || payload.name || "Customer"),
      role: String(account?.role || "customer"),
      provider: "local_signed",
    };
  } catch {
    return null;
  }
}

export async function resolveVerifiedAiUser(
  req: Request,
  dbClient: SupabaseClient | null
): Promise<VerifiedAiUser | null> {
  const authHeader = String(req.headers.authorization || "");
  if (!authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token || token === "null" || token === "undefined") return null;

  // 1. Check server-signed token (used when local account auth is active)
  if (token.startsWith("zst_uauth_")) {
    return verifyLocalSignedToken(token);
  }

  // 2. Verify real Supabase JWT server-side (never trusts decoded unverified JWT!)
  if (dbClient) {
    try {
      const {
        data: { user },
        error,
      } = await dbClient.auth.getUser(token);
      if (user && !error) {
        let role = "customer";
        let displayName =
          user.user_metadata?.full_name ||
          user.user_metadata?.name ||
          (user.email ? user.email.split("@")[0] : "Customer");
        try {
          const { data: prof } = await dbClient
            .from("profiles")
            .select("role, full_name")
            .eq("id", user.id)
            .maybeSingle();
          if (prof?.role) role = String(prof.role);
          if (prof?.full_name) displayName = String(prof.full_name);
        } catch {}
        return {
          id: user.id,
          email: user.email || "",
          displayName,
          role,
          provider: "supabase",
        };
      }
    } catch {
      return null;
    }
  }

  return null;
}

export async function signUpLocalAiUser(params: {
  email: string;
  password: string;
  displayName?: string;
}): Promise<{ token: string; user: VerifiedAiUser }> {
  const email = String(params.email || "").trim().toLowerCase();
  const password = String(params.password || "");
  const displayName = String(params.displayName || email.split("@")[0] || "Customer")
    .trim()
    .slice(0, 80);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Please enter a valid email address.");
  }
  if (password.length < 6) {
    throw new Error("Password must be at least 6 characters.");
  }

  const existing = storeState.accounts.find((a) => a.email === email);
  if (existing) {
    throw new Error("An account with this email already exists. Please sign in.");
  }

  const { salt, hash } = hashPassword(password);
  const id = `usr_${crypto.randomUUID()}`;
  const record: LocalAccountRecord = {
    id,
    email,
    displayName,
    passwordSalt: salt,
    passwordHash: hash,
    role: "customer",
    createdAt: new Date().toISOString(),
  };

  storeState.accounts.push(record);
  await persistStore();

  const token = signUserToken({
    uid: record.id,
    email: record.email,
    name: record.displayName,
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
  });

  return {
    token,
    user: {
      id: record.id,
      email: record.email,
      displayName: record.displayName,
      role: record.role,
      provider: "local_signed",
    },
  };
}

export async function signInLocalAiUser(params: {
  email: string;
  password: string;
}): Promise<{ token: string; user: VerifiedAiUser }> {
  const email = String(params.email || "").trim().toLowerCase();
  const password = String(params.password || "");

  const account = storeState.accounts.find((a) => a.email === email);
  if (!account) {
    throw new Error("Invalid email or password.");
  }

  const { hash } = hashPassword(password, account.passwordSalt);
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(account.passwordHash, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error("Invalid email or password.");
  }

  const token = signUserToken({
    uid: account.id,
    email: account.email,
    name: account.displayName,
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
  });

  return {
    token,
    user: {
      id: account.id,
      email: account.email,
      displayName: account.displayName,
      role: account.role,
      provider: "local_signed",
    },
  };
}

// =======================================================
// STRICT USER-ISOLATED WORKSPACE CRUD (chats, memory, plans, tasks)
// Every query filters exclusively by verified userId.
// =======================================================

export async function listUserChats(
  userId: string,
  dbClient: SupabaseClient | null
): Promise<StoredAiChatSession[]> {
  if (dbClient) {
    try {
      const { data, error } = await dbClient
        .from("ai_chat_sessions")
        .select("*")
        .eq("user_id", userId)
        .order("updated_at", { ascending: false })
        .limit(50);
      if (!error && Array.isArray(data)) {
        return data.map((row: any) => ({
          id: String(row.id),
          userId: String(row.user_id),
          title: String(row.title || "Chat"),
          mode: String(row.mode || "website"),
          summary: String(row.summary || ""),
          messages: Array.isArray(row.messages) ? row.messages : [],
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }));
      }
    } catch {}
  }

  return storeState.chats
    .filter((c) => c.userId === userId)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

export async function getUserChatById(
  userId: string,
  chatId: string,
  dbClient: SupabaseClient | null
): Promise<{ chat: StoredAiChatSession | null; forbidden: boolean }> {
  if (dbClient) {
    try {
      const { data, error } = await dbClient
        .from("ai_chat_sessions")
        .select("*")
        .eq("id", chatId)
        .maybeSingle();
      if (!error && data) {
        if (String(data.user_id) !== userId) {
          return { chat: null, forbidden: true };
        }
        return {
          chat: {
            id: String(data.id),
            userId: String(data.user_id),
            title: String(data.title || "Chat"),
            mode: String(data.mode || "website"),
            summary: String(data.summary || ""),
            messages: Array.isArray(data.messages) ? data.messages : [],
            createdAt: data.created_at,
            updatedAt: data.updated_at,
          },
          forbidden: false,
        };
      }
    } catch {}
  }

  const found = storeState.chats.find((c) => c.id === chatId);
  if (!found) return { chat: null, forbidden: false };
  if (found.userId !== userId) return { chat: null, forbidden: true };
  return { chat: found, forbidden: false };
}

export async function upsertUserChat(
  userId: string,
  payload: {
    id?: string;
    title: string;
    mode?: string;
    summary?: string;
    messages: any[];
  },
  dbClient: SupabaseClient | null
): Promise<StoredAiChatSession> {
  const now = new Date().toISOString();
  const chatId = payload.id || `chat_${crypto.randomUUID()}`;

  const existing = storeState.chats.find((c) => c.id === chatId);
  if (existing && existing.userId !== userId) {
    throw new Error("FORBIDDEN_OWNERSHIP");
  }

  const trimmedMessages = (Array.isArray(payload.messages) ? payload.messages : []).slice(-60);

  const record: StoredAiChatSession = {
    id: chatId,
    userId,
    title: String(payload.title || "New Conversation").trim().slice(0, 120),
    mode: String(payload.mode || "website"),
    summary: String(payload.summary || "").slice(0, 700),
    messages: trimmedMessages,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  if (existing) {
    Object.assign(existing, record);
  } else {
    storeState.chats.unshift(record);
  }
  await persistStore();

  if (dbClient) {
    try {
      const { data: dbRow } = await dbClient
        .from("ai_chat_sessions")
        .select("user_id")
        .eq("id", chatId)
        .maybeSingle();
      if (dbRow && String(dbRow.user_id) !== userId) {
        throw new Error("FORBIDDEN_OWNERSHIP");
      }
      await dbClient.from("ai_chat_sessions").upsert(
        {
          id: record.id,
          user_id: userId,
          title: record.title,
          mode: record.mode,
          summary: record.summary,
          messages: record.messages,
          updated_at: now,
        },
        { onConflict: "id" }
      );
    } catch (err: any) {
      if (err?.message === "FORBIDDEN_OWNERSHIP") throw err;
    }
  }

  return record;
}

export async function deleteUserChat(
  userId: string,
  chatId: string,
  dbClient: SupabaseClient | null
): Promise<{ deleted: boolean; forbidden: boolean }> {
  const existing = storeState.chats.find((c) => c.id === chatId);
  if (existing && existing.userId !== userId) {
    return { deleted: false, forbidden: true };
  }

  if (dbClient) {
    try {
      const { data: dbRow } = await dbClient
        .from("ai_chat_sessions")
        .select("user_id")
        .eq("id", chatId)
        .maybeSingle();
      if (dbRow && String(dbRow.user_id) !== userId) {
        return { deleted: false, forbidden: true };
      }
      await dbClient.from("ai_chat_sessions").delete().eq("id", chatId).eq("user_id", userId);
    } catch {}
  }

  const prevLen = storeState.chats.length;
  storeState.chats = storeState.chats.filter((c) => !(c.id === chatId && c.userId === userId));
  if (storeState.chats.length !== prevLen) {
    await persistStore();
  }

  return { deleted: prevLen !== storeState.chats.length || Boolean(existing), forbidden: false };
}

export async function listUserMemory(
  userId: string,
  dbClient: SupabaseClient | null
): Promise<StoredAiMemoryItem[]> {
  if (dbClient) {
    try {
      const { data, error } = await dbClient
        .from("ai_user_memory")
        .select("*")
        .eq("user_id", userId)
        .order("updated_at", { ascending: false });
      if (!error && Array.isArray(data)) {
        return data.map((row: any) => ({
          id: String(row.id),
          userId: String(row.user_id),
          key: String(row.memory_key || row.key),
          label: String(row.label || row.memory_key),
          value: String(row.memory_value || row.value || ""),
          category: row.category || "preference",
          updatedAt: row.updated_at,
        }));
      }
    } catch {}
  }

  return storeState.memories.filter((m) => m.userId === userId);
}

export async function upsertUserMemory(
  userId: string,
  item: {
    id?: string;
    key: string;
    label?: string;
    value: string;
    category?: StoredAiMemoryItem["category"];
  },
  dbClient: SupabaseClient | null
): Promise<StoredAiMemoryItem> {
  const now = new Date().toISOString();
  const cleanKey = String(item.key || "preference").trim().toLowerCase().slice(0, 60);
  const existing = storeState.memories.find(
    (m) => m.userId === userId && (m.id === item.id || m.key === cleanKey)
  );

  const record: StoredAiMemoryItem = {
    id: existing?.id || item.id || `mem_${crypto.randomUUID()}`,
    userId,
    key: cleanKey,
    label: String(item.label || cleanKey).trim().slice(0, 80),
    value: String(item.value || "").trim().slice(0, 400),
    category: item.category || "preference",
    updatedAt: now,
  };

  if (existing) {
    Object.assign(existing, record);
  } else {
    storeState.memories.push(record);
  }
  await persistStore();

  if (dbClient) {
    try {
      await dbClient.from("ai_user_memory").upsert(
        {
          id: record.id,
          user_id: userId,
          memory_key: record.key,
          label: record.label,
          memory_value: record.value,
          category: record.category,
          updated_at: now,
        },
        { onConflict: "id" }
      );
    } catch {}
  }

  return record;
}

export async function deleteUserMemory(
  userId: string,
  memoryId?: string | null,
  dbClient?: SupabaseClient | null
): Promise<{ forbidden: boolean }> {
  if (memoryId) {
    const target = storeState.memories.find((m) => m.id === memoryId);
    if (target && target.userId !== userId) {
      return { forbidden: true };
    }
    if (dbClient) {
      try {
        const { data: row } = await dbClient
          .from("ai_user_memory")
          .select("user_id")
          .eq("id", memoryId)
          .maybeSingle();
        if (row && String(row.user_id) !== userId) return { forbidden: true };
        await dbClient.from("ai_user_memory").delete().eq("id", memoryId).eq("user_id", userId);
      } catch {}
    }
    storeState.memories = storeState.memories.filter((m) => !(m.id === memoryId && m.userId === userId));
  } else {
    if (dbClient) {
      try {
        await dbClient.from("ai_user_memory").delete().eq("user_id", userId);
      } catch {}
    }
    storeState.memories = storeState.memories.filter((m) => m.userId !== userId);
  }
  await persistStore();
  return { forbidden: false };
}

export async function listUserPlans(
  userId: string,
  dbClient: SupabaseClient | null
): Promise<StoredAiPlan[]> {
  if (dbClient) {
    try {
      const { data, error } = await dbClient
        .from("ai_plans")
        .select("*")
        .eq("user_id", userId)
        .order("updated_at", { ascending: false });
      if (!error && Array.isArray(data)) {
        return data.map((row: any) => ({
          id: String(row.id),
          userId: String(row.user_id),
          title: String(row.title || "Saved Plan"),
          goal: String(row.goal || ""),
          budgetPkr: row.budget_pkr ?? null,
          summary: String(row.summary || ""),
          steps: Array.isArray(row.steps) ? row.steps : [],
          estimatedExpenses: Array.isArray(row.estimated_expenses) ? row.estimated_expenses : [],
          toolsRecommended: Array.isArray(row.tools_recommended) ? row.tools_recommended : [],
          risksAndTips: Array.isArray(row.risks_and_tips) ? row.risks_and_tips : [],
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }));
      }
    } catch {}
  }

  return storeState.plans
    .filter((p) => p.userId === userId)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

export async function upsertUserPlan(
  userId: string,
  payload: Partial<StoredAiPlan> & { title: string },
  dbClient: SupabaseClient | null
): Promise<StoredAiPlan> {
  const now = new Date().toISOString();
  const planId = payload.id || `plan_${crypto.randomUUID()}`;
  const existing = storeState.plans.find((p) => p.id === planId);
  if (existing && existing.userId !== userId) {
    throw new Error("FORBIDDEN_OWNERSHIP");
  }

  const record: StoredAiPlan = {
    id: planId,
    userId,
    title: String(payload.title || "Action Plan").trim().slice(0, 140),
    goal: String(payload.goal || "").trim().slice(0, 400),
    budgetPkr: typeof payload.budgetPkr === "number" ? payload.budgetPkr : existing?.budgetPkr ?? null,
    summary: String(payload.summary || "").slice(0, 1200),
    steps: Array.isArray(payload.steps) ? payload.steps : existing?.steps || [],
    estimatedExpenses: Array.isArray(payload.estimatedExpenses)
      ? payload.estimatedExpenses
      : existing?.estimatedExpenses || [],
    toolsRecommended: Array.isArray(payload.toolsRecommended)
      ? payload.toolsRecommended
      : existing?.toolsRecommended || [],
    risksAndTips: Array.isArray(payload.risksAndTips)
      ? payload.risksAndTips
      : existing?.risksAndTips || [],
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  if (existing) Object.assign(existing, record);
  else storeState.plans.unshift(record);
  await persistStore();

  if (dbClient) {
    try {
      const { data: row } = await dbClient
        .from("ai_plans")
        .select("user_id")
        .eq("id", planId)
        .maybeSingle();
      if (row && String(row.user_id) !== userId) throw new Error("FORBIDDEN_OWNERSHIP");
      await dbClient.from("ai_plans").upsert(
        {
          id: record.id,
          user_id: userId,
          title: record.title,
          goal: record.goal,
          budget_pkr: record.budgetPkr,
          summary: record.summary,
          steps: record.steps,
          estimated_expenses: record.estimatedExpenses,
          tools_recommended: record.toolsRecommended,
          risks_and_tips: record.risksAndTips,
          updated_at: now,
        },
        { onConflict: "id" }
      );
    } catch (err: any) {
      if (err?.message === "FORBIDDEN_OWNERSHIP") throw err;
    }
  }

  return record;
}

export async function deleteUserPlan(
  userId: string,
  planId: string,
  dbClient: SupabaseClient | null
): Promise<{ forbidden: boolean }> {
  const existing = storeState.plans.find((p) => p.id === planId);
  if (existing && existing.userId !== userId) return { forbidden: true };

  if (dbClient) {
    try {
      const { data: row } = await dbClient
        .from("ai_plans")
        .select("user_id")
        .eq("id", planId)
        .maybeSingle();
      if (row && String(row.user_id) !== userId) return { forbidden: true };
      await dbClient.from("ai_plans").delete().eq("id", planId).eq("user_id", userId);
    } catch {}
  }

  storeState.plans = storeState.plans.filter((p) => !(p.id === planId && p.userId === userId));
  await persistStore();
  return { forbidden: false };
}

export async function listUserTasks(
  userId: string,
  dbClient: SupabaseClient | null
): Promise<StoredAiTask[]> {
  if (dbClient) {
    try {
      const { data, error } = await dbClient
        .from("ai_tasks")
        .select("*")
        .eq("user_id", userId)
        .order("updated_at", { ascending: false });
      if (!error && Array.isArray(data)) {
        return data.map((row: any) => ({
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
        }));
      }
    } catch {}
  }

  return storeState.tasks
    .filter((t) => t.userId === userId)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

export async function upsertUserTask(
  userId: string,
  payload: Partial<StoredAiTask> & { title: string },
  dbClient: SupabaseClient | null
): Promise<StoredAiTask> {
  const now = new Date().toISOString();
  const taskId = payload.id || `task_${crypto.randomUUID()}`;
  const existing = storeState.tasks.find((t) => t.id === taskId);
  if (existing && existing.userId !== userId) {
    throw new Error("FORBIDDEN_OWNERSHIP");
  }

  const record: StoredAiTask = {
    id: taskId,
    userId,
    title: String(payload.title || "Task").trim().slice(0, 160),
    notes: String(payload.notes || "").trim().slice(0, 500),
    status:
      payload.status === "done" || payload.status === "in_progress" || payload.status === "todo"
        ? payload.status
        : existing?.status || "todo",
    priority:
      payload.priority === "high" || payload.priority === "medium" || payload.priority === "low"
        ? payload.priority
        : existing?.priority || "medium",
    dueDate: payload.dueDate ?? existing?.dueDate,
    planId: payload.planId ?? existing?.planId,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  if (existing) Object.assign(existing, record);
  else storeState.tasks.unshift(record);
  await persistStore();

  if (dbClient) {
    try {
      const { data: row } = await dbClient
        .from("ai_tasks")
        .select("user_id")
        .eq("id", taskId)
        .maybeSingle();
      if (row && String(row.user_id) !== userId) throw new Error("FORBIDDEN_OWNERSHIP");
      await dbClient.from("ai_tasks").upsert(
        {
          id: record.id,
          user_id: userId,
          title: record.title,
          notes: record.notes,
          status: record.status,
          priority: record.priority,
          due_date: record.dueDate || null,
          plan_id: record.planId || null,
          updated_at: now,
        },
        { onConflict: "id" }
      );
    } catch (err: any) {
      if (err?.message === "FORBIDDEN_OWNERSHIP") throw err;
    }
  }

  return record;
}

export async function deleteUserTask(
  userId: string,
  taskId: string,
  dbClient: SupabaseClient | null
): Promise<{ forbidden: boolean }> {
  const existing = storeState.tasks.find((t) => t.id === taskId);
  if (existing && existing.userId !== userId) return { forbidden: true };

  if (dbClient) {
    try {
      const { data: row } = await dbClient
        .from("ai_tasks")
        .select("user_id")
        .eq("id", taskId)
        .maybeSingle();
      if (row && String(row.user_id) !== userId) return { forbidden: true };
      await dbClient.from("ai_tasks").delete().eq("id", taskId).eq("user_id", userId);
    } catch {}
  }

  storeState.tasks = storeState.tasks.filter((t) => !(t.id === taskId && t.userId === userId));
  await persistStore();
  return { forbidden: false };
}
