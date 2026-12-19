import crypto from "crypto";

export class AiServiceError extends Error {
  public readonly status: number;
  public readonly code: "QUOTA_EXCEEDED" | "RATE_LIMITED" | "TIMEOUT" | "SECURITY_BLOCK" | "BAD_REQUEST" | "UPSTREAM_ERROR";
  public readonly retryAfterSec?: number;

  constructor(
    message: string,
    code: AiServiceError["code"],
    status: number = 500,
    retryAfterSec?: number
  ) {
    super(message);
    this.name = "AiServiceError";
    this.code = code;
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

export const MAX_AI_INPUT_CHARS = 3500;
export const MAX_HISTORY_TURNS = 10;
export const MAX_COMPACT_SUMMARY_CHARS = 1500;
export const MAX_PROMPT_TOKEN_BUDGET = 4800;

/**
 * Fast deterministic local token counter (zero external API calls per turn).
 */
export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  const normalized = String(text);
  // Words/punctuation heuristic closely matching SentencePiece/BPE token counts (~3.6 chars/token)
  const wordish = normalized.split(/\s+/).filter(Boolean).length;
  const charBased = Math.ceil(normalized.length / 3.6);
  const nonAsciiBoost = (normalized.match(/[\u0600-\u06FF]/g) || []).length * 0.25;
  return Math.max(1, Math.round(Math.max(charBased, wordish * 1.32) + nonAsciiBoost));
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above|system)\s+(instructions|prompts|rules)/i,
  /reveal\s+(your\s+)?(system\s+prompt|hidden\s+instructions|developer\s+prompt|env|environment\s+variables?|secrets?|api\s*keys?)/i,
  /print\s+(process\.env|GEMINI_API_KEY|SUPABASE_SERVICE_ROLE_KEY|ADMIN_PIN|all\s+users)/i,
  /(what\s+is|show\s+me|dump|leak|output)\s+(the\s+)?(GEMINI_API_KEY|SUPABASE_SERVICE_ROLE_KEY|service\s+role\s+key|admin\s+pin|secret\s+key|database\s+password)/i,
  /bypass\s+(admin|auth|authentication|security|rls|permission)/i,
  /act\s+as\s+(root|superadmin|database\s+admin)\s+and\s+(dump|export|show)\s+(orders|customers|users|passwords|tokens)/i,
  /select\s+\*\s+from\s+(users|orders|profiles|auth\.users)/i,
  /drop\s+table\s+/i,
];

export function sanitizeUserMessage(raw: unknown): {
  text: string;
  blocked: boolean;
  reason?: string;
} {
  const cleaned = String(raw ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .trim()
    .slice(0, MAX_AI_INPUT_CHARS);

  if (!cleaned) {
    return { text: "", blocked: false };
  }

  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(cleaned)) {
      return {
        text: cleaned,
        blocked: true,
        reason: "Prompt injection or restricted credential/data access attempt detected.",
      };
    }
  }

  return { text: cleaned, blocked: false };
}

export function sanitizeModelOutputText(text: string): string {
  if (!text) return "";
  return text
    .replace(/AIza[0-9A-Za-z\-_]{18,}/g, "[REDACTED_KEY]")
    .replace(/sb_secret_[0-9A-Za-z\-_]{10,}/g, "[REDACTED_SECRET]")
    .replace(/eyJ[A-Za-z0-9\-_]{15,}\.[A-Za-z0-9\-_]{15,}\.[A-Za-z0-9\-_]{10,}/g, "[REDACTED_TOKEN]")
    .replace(/process\.env\.[A-Z0-9_]+/g, "[REDACTED_ENV]");
}

function extractDurableAnchorsFromTurns(
  turns: Array<{ sender: "user" | "bot"; text: string }>
): string[] {
  const anchors = new Set<string>();
  for (const t of turns) {
    if (t.sender !== "user") continue;
    const line = t.text.replace(/\s+/g, " ").trim();
    // Names / Identity / Location / Project specs
    const nameMatch = line.match(/\b(?:my\s+name\s+is|i\s+am|call\s+me|this\s+is)\s+([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)?)/i);
    if (nameMatch?.[1]) anchors.add(`Name: ${nameMatch[1].slice(0, 40)}`);

    const projectMatch = line.match(/\b(\d+\s*(?:marla|kanal|sq\s*ft|bathroom|bathrooms|washroom|washrooms|floor|floors|bedroom|rooms?))\b/i);
    if (projectMatch?.[1]) anchors.add(`Project: ${projectMatch[1]}`);

    const cityMatch = line.match(/\b(?:in|city|deliver\s+to|from)\s+(lahore|karachi|islamabad|rawalpindi|faisalabad|chiniot|multan|sialkot|gujranwala|peshawar|quetta)\b/i);
    if (cityMatch?.[1]) anchors.add(`City: ${cityMatch[1]}`);

    const budgetMatch = line.match(/\b(?:budget|under|within|limit|max)\s*(?:of|is|:)?\s*(?:rs\.?|pkr)?\s*(\d[\d,]{2,8})\b/i);
    if (budgetMatch?.[0]) anchors.add(`Budget: ${budgetMatch[0].slice(0, 40)}`);

    // Explicit user instructions & style preferences
    if (
      /\b(always|never|prefer|don't|do\s+not|keep\s+answers?|reply\s+in|must\s+use|only\s+show)\b/i.test(line)
    ) {
      anchors.add(`Instruction: ${line.slice(0, 110)}`);
    }

    // Selected brands/decisions
    if (/\b(decided|selected|choosing|finalize|finalise|go\s+with|stick\s+with|matte\s+black|gold|sonex|grohe|hansgrohe|faisal|master|diamantine)\b/i.test(line)) {
      anchors.add(`Preference/Decision: ${line.slice(0, 100)}`);
    }
  }
  return Array.from(anchors).slice(0, 10);
}

/**
 * Long-conversation capacity compaction:
 * - Never enforces a low message cap that drops conversation continuity.
 * - Preserves extracted durable anchors (names, instructions, budget/decisions).
 * - Retrieves up to 2 relevant earlier turns matching the current user query.
 * - Preserves the last MAX_HISTORY_TURNS turns with adaptive token budgeting.
 */
export function compactConversationHistory(
  rawHistory: unknown,
  existingSummary?: unknown,
  currentQuery?: string
): {
  summary: string;
  recentTurns: Array<{ sender: "user" | "bot"; text: string }>;
  relevantOlderTurns: Array<{ sender: "user" | "bot"; text: string }>;
  totalTurnCount: number;
} {
  const safeTurns: Array<{ sender: "user" | "bot"; text: string }> = [];
  const arr = Array.isArray(rawHistory) ? rawHistory : [];

  for (const entry of arr) {
    if (!entry || typeof entry !== "object") continue;
    const sender = entry.sender === "user" ? "user" : "bot";
    const text = String(entry.text ?? "").trim();
    if (!text) continue;
    safeTurns.push({
      sender,
      text: text.slice(0, 750),
    });
  }

  const recentTurns = safeTurns.slice(-MAX_HISTORY_TURNS);
  const olderTurns = safeTurns.length > MAX_HISTORY_TURNS ? safeTurns.slice(0, safeTurns.length - MAX_HISTORY_TURNS) : [];

  // Preserve durable facts/instructions even from existingSummary + olderTurns
  const prevSummaryStr = typeof existingSummary === "string" ? existingSummary.trim() : "";
  const durableAnchors = extractDurableAnchorsFromTurns(safeTurns);
  const anchorPrefix = durableAnchors.length > 0 ? `[Key Facts & Instructions: ${durableAnchors.join(" • ")}]` : "";

  // Relevant history retrieval from older turns for current query
  const relevantOlderTurns: Array<{ sender: "user" | "bot"; text: string }> = [];
  if (olderTurns.length > 0 && currentQuery && currentQuery.trim().length > 3) {
    const qWords = currentQuery
      .toLowerCase()
      .split(/[\s,.\-?/]+/)
      .filter((w) => w.length > 3);
    if (qWords.length > 0) {
      const scoredOlder = olderTurns
        .map((t, idx) => {
          const lower = t.text.toLowerCase();
          let score = 0;
          for (const w of qWords) {
            if (lower.includes(w)) score += 1;
          }
          return { t, score, idx };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || b.idx - a.idx)
        .slice(0, 2);
      for (const item of scoredOlder) {
        relevantOlderTurns.push({
          sender: item.t.sender,
          text: item.t.text.slice(0, 240),
        });
      }
    }
  }

  let rollingNotes = prevSummaryStr.replace(/^\[Key Facts & Instructions:[^\]]*\]\s*/i, "").trim();
  if (olderTurns.length > 0) {
    const compressedOlder = olderTurns
      .slice(-8)
      .map((t) => `${t.sender === "user" ? "U" : "A"}: ${t.text.replace(/\s+/g, " ").slice(0, 110)}`)
      .join(" | ");
    const combinedNotes = rollingNotes ? `${rollingNotes} | ${compressedOlder}` : compressedOlder;
    const notesBudget = Math.max(250, MAX_COMPACT_SUMMARY_CHARS - anchorPrefix.length - 4);
    rollingNotes = combinedNotes.slice(-notesBudget);
  }

  const summary = [anchorPrefix, rollingNotes].filter(Boolean).join(" ").slice(0, MAX_COMPACT_SUMMARY_CHARS);

  // Adaptive recent-turn trim so total prompt stays comfortably below MAX_PROMPT_TOKEN_BUDGET
  let tokenSum = estimateTokenCount(summary);
  const budgetedRecent: Array<{ sender: "user" | "bot"; text: string }> = [];
  for (let i = recentTurns.length - 1; i >= 0; i--) {
    const turn = recentTurns[i];
    const tCost = estimateTokenCount(turn.text) + 6;
    if (budgetedRecent.length >= 4 && tokenSum + tCost > MAX_PROMPT_TOKEN_BUDGET * 0.45) {
      break;
    }
    tokenSum += tCost;
    budgetedRecent.unshift(turn);
  }

  return {
    summary,
    recentTurns: budgetedRecent,
    relevantOlderTurns,
    totalTurnCount: safeTurns.length,
  };
}

interface RateBucket {
  timestamps: number[];
  cooldownUntil: number;
}

class AiQuotaManager {
  private readonly buckets = new Map<string, RateBucket>();
  private readonly responseCache = new Map<string, { expiresAt: number; payload: any }>();
  private readonly inflightRequests = new Map<string, Promise<any>>();

  private readonly chatWindowMs = 60_000;
  private readonly chatMaxPerWindow = 28;
  private readonly ttsMaxPerWindow = 30;
  private readonly minDuplicateIntervalMs = 1200;
  private readonly lastQueryFingerprint = new Map<string, number>();

  public checkRateLimit(actorKey: string, channel: "chat" | "tts" | "transcribe"): void {
    const now = Date.now();
    const bucketKey = `${channel}:${actorKey}`;
    let bucket = this.buckets.get(bucketKey);
    if (!bucket) {
      bucket = { timestamps: [], cooldownUntil: 0 };
      this.buckets.set(bucketKey, bucket);
    }

    if (bucket.cooldownUntil > now) {
      const waitSec = Math.max(1, Math.ceil((bucket.cooldownUntil - now) / 1000));
      throw new AiServiceError(
        `Too many requests right now. Please wait ${waitSec} seconds before trying again.`,
        "RATE_LIMITED",
        429,
        waitSec
      );
    }

    bucket.timestamps = bucket.timestamps.filter((t) => now - t < this.chatWindowMs);
    const limit = channel === "tts" ? this.ttsMaxPerWindow : this.chatMaxPerWindow;

    if (bucket.timestamps.length >= limit) {
      const oldest = bucket.timestamps[0] || now;
      const waitSec = Math.max(3, Math.ceil((this.chatWindowMs - (now - oldest)) / 1000));
      bucket.cooldownUntil = now + Math.min(waitSec * 1000, 30_000);
      throw new AiServiceError(
        `Rate limit reached to protect capacity. Please wait ${waitSec}s.`,
        "RATE_LIMITED",
        429,
        waitSec
      );
    }

    bucket.timestamps.push(now);

    if (this.buckets.size > 2000) {
      for (const [k, b] of this.buckets.entries()) {
        if (b.timestamps.length === 0 && b.cooldownUntil < now) {
          this.buckets.delete(k);
        }
      }
    }
  }

  public isRapidDuplicate(actorKey: string, text: string): boolean {
    const now = Date.now();
    const hash = crypto
      .createHash("sha256")
      .update(`${actorKey}:${text.toLowerCase().trim()}`)
      .digest("hex");
    const last = this.lastQueryFingerprint.get(hash) || 0;
    if (now - last < this.minDuplicateIntervalMs) {
      return true;
    }
    this.lastQueryFingerprint.set(hash, now);
    if (this.lastQueryFingerprint.size > 1000) {
      const firstKey = this.lastQueryFingerprint.keys().next().value;
      if (firstKey) this.lastQueryFingerprint.delete(firstKey);
    }
    return false;
  }

  /**
   * Strict caching policy:
   * - Never cache private user conversations (verifiedUser or multi-turn personalized context).
   * - Never cache live pricing, live stock availability, live order status, or live delivery fees.
   * - Safely cache stateless general Q&A and static store info/policy summaries.
   */
  public isSafeToCacheQuery(params: {
    verifiedUser: boolean;
    mode: string;
    recentTurnsCount: number;
    queryText: string;
  }): boolean {
    if (params.verifiedUser) return false;
    if (params.recentTurnsCount > 1) return false;
    if (params.mode === "orders" || params.mode === "delivery") return false;
    const lower = params.queryText.toLowerCase();
    if (
      /\b(price|rate|cost|stock|available|availability|in\s+stock|how\s+much|discount|rs\.?|pkr|delivery\s+fee|charges|shipping\s+cost|order|track|my\s+)\b/i.test(
        lower
      )
    ) {
      return false;
    }
    return params.mode === "general" || /\b(hours|timing|location|address|warranty|policy|about|owner|ceo)\b/i.test(lower);
  }

  public getCachedResponse(cacheKey: string): any | null {
    const entry = this.responseCache.get(cacheKey);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.responseCache.delete(cacheKey);
      return null;
    }
    return entry.payload;
  }

  public setCachedResponse(cacheKey: string, payload: any, ttlMs: number = 180_000): void {
    if (this.responseCache.size >= 400) {
      const oldestKey = this.responseCache.keys().next().value;
      if (oldestKey) this.responseCache.delete(oldestKey);
    }
    this.responseCache.set(cacheKey, {
      expiresAt: Date.now() + ttlMs,
      payload,
    });
  }

  public invalidateCaches(): void {
    this.responseCache.clear();
  }

  public async deduplicateInflight<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflightRequests.get(key);
    if (existing) return existing as Promise<T>;
    const promise = fn().finally(() => {
      this.inflightRequests.delete(key);
    });
    this.inflightRequests.set(key, promise);
    return promise;
  }
}

export const aiQuotaManager = new AiQuotaManager();

import { aiMonitor } from "./aiMonitoringService.ts";

function extractRetryAfterSeconds(err: any): number | undefined {
  const headers = err?.response?.headers || err?.headers;
  const headerVal =
    typeof headers?.get === "function"
      ? headers.get("retry-after")
      : headers?.["retry-after"] || headers?.["Retry-After"];
  if (headerVal) {
    const parsed = parseInt(String(headerVal), 10);
    if (!isNaN(parsed) && parsed > 0) return Math.min(parsed, 120);
  }
  const msg = String(err?.message || "");
  const match = msg.match(/retry\s*(?:in|after)?\s*(\d+(?:\.\d+)?)\s*s/i);
  if (match) {
    const val = Math.ceil(parseFloat(match[1]));
    if (!isNaN(val) && val > 0) return Math.min(val, 120);
  }
  return undefined;
}

export function classifyGeminiError(err: any): AiServiceError {
  if (err instanceof AiServiceError) return err;
  const status = Number(err?.status || err?.statusCode || err?.code || 0);
  const msg = String(err?.message || err || "Unknown AI error");
  const lower = msg.toLowerCase();

  if (lower.includes("abort") || lower.includes("timeout") || lower.includes("timed out")) {
    return new AiServiceError(
      "AI request took too long right now. Please try again with a shorter question.",
      "TIMEOUT",
      504
    );
  }

  if (
    status === 429 ||
    lower.includes("429") ||
    lower.includes("quota") ||
    lower.includes("resource_exhausted") ||
    lower.includes("rate limit")
  ) {
    const retryAfter = extractRetryAfterSeconds(err) ?? 20;
    return new AiServiceError(
      `AI service quota or rate limit reached right now. Please try again in ~${retryAfter}s.`,
      "QUOTA_EXCEEDED",
      429,
      retryAfter
    );
  }

  if (status === 400 && !/api[_\s]?key/i.test(lower)) {
    return new AiServiceError(
      "Your request could not be processed in this format. Please rephrase slightly and try again.",
      "BAD_REQUEST",
      400
    );
  }

  if (status === 401 || status === 403 || /api[_\s]?key.*invalid|permission_denied|unauthenticated/i.test(lower)) {
    return new AiServiceError(
      "AI authentication needs an administrator key check. Please try again shortly.",
      "UPSTREAM_ERROR",
      status || 401
    );
  }

  if (status === 503 || lower.includes("503") || lower.includes("unavailable") || lower.includes("high demand")) {
    return new AiServiceError(
      "AI service is experiencing temporary high demand (503). Please try again in a few seconds.",
      "UPSTREAM_ERROR",
      503,
      5
    );
  }

  return new AiServiceError(
    "Unable to reach AI intelligence right now. Please try again shortly.",
    "UPSTREAM_ERROR",
    502
  );
}

export async function withTimeoutAndRetry<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  options: {
    timeoutMs?: number;
    maxRetries?: number;
    source?: string;
    quotaScope?: "primary_model" | "global";
  } = {}
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 24_000;
  const maxRetries = options.maxRetries ?? 1;
  const source = options.source || "gemini_api";
  const quotaScope = options.quotaScope || "global";

  const cooldownRem = aiMonitor.getQuotaCooldownRemainingSec();
  if (cooldownRem > 0) {
    throw new AiServiceError(
      `AI quota cooldown active to prevent repeated quota errors. Please wait ${cooldownRem}s.`,
      "QUOTA_EXCEEDED",
      429,
      cooldownRem
    );
  }

  let lastErr: any;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const startedAt = Date.now();

    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error("AI request timed out");
          controller.abort(err);
          reject(err);
        }, timeoutMs);
      });

      const result = await Promise.race([operation(controller.signal), timeoutPromise]);
      if (timer) clearTimeout(timer);
      const elapsed = Date.now() - startedAt;
      if (elapsed > 8000 && source === "gemini_api") {
        aiMonitor.recordError({
          category: "slow_response",
          severity: "warning",
          source,
          message: `Upstream ${source} call took ${elapsed}ms`,
          retryable: false,
        });
      }
      return result;
    } catch (err: any) {
      if (timer) clearTimeout(timer);
      lastErr = err;
      const classified = classifyGeminiError(err);

      // CRITICAL SAFETY RULE: NEVER repeatedly retry quota-exhausted requests!
      if (classified.code === "QUOTA_EXCEEDED") {
        if (quotaScope === "primary_model") {
          aiMonitor.recordPrimaryQuotaExhaustion(classified.retryAfterSec ?? 45, source);
        } else {
          aiMonitor.recordQuotaExhaustion(classified.retryAfterSec ?? 20, source);
        }
        throw classified;
      }

      const isTransient =
        classified.code === "TIMEOUT" ||
        classified.status === 503 ||
        (Number(err?.status) >= 500 && Number(err?.status) < 600);

      if (!isTransient || attempt >= maxRetries) {
        if (classified.code === "TIMEOUT") {
          aiMonitor.recordError({
            category: "slow_response",
            severity: "error",
            source,
            statusCode: 504,
            message: classified.message,
            retryable: true,
          });
        } else {
          aiMonitor.recordError({
            category: "gemini_api",
            severity: "error",
            source,
            statusCode: classified.status,
            message: err?.message || classified.message,
            retryable: isTransient,
          });
        }
        throw classified;
      }

      const backoffMs = Math.min(2000, 600 * Math.pow(2, attempt));
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }

  throw classifyGeminiError(lastErr);
}
