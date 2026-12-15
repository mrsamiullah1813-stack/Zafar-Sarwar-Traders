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

export const MAX_AI_INPUT_CHARS = 2500;
export const MAX_HISTORY_TURNS = 8;
export const MAX_COMPACT_SUMMARY_CHARS = 650;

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
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, "[REDACTED_KEY]")
    .replace(/sb_secret_[0-9A-Za-z\-_]{10,}/g, "[REDACTED_SECRET]")
    .replace(/eyJ[A-Za-z0-9\-_]{15,}\.[A-Za-z0-9\-_]{15,}\.[A-Za-z0-9\-_]{10,}/g, "[REDACTED_TOKEN]")
    .replace(/process\.env\.[A-Z0-9_]+/g, "[REDACTED_ENV]");
}

export function compactConversationHistory(
  rawHistory: unknown,
  existingSummary?: unknown
): {
  summary: string;
  recentTurns: Array<{ sender: "user" | "bot"; text: string }>;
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
      text: text.slice(0, 500),
    });
  }

  let summary = typeof existingSummary === "string" ? existingSummary.trim().slice(0, MAX_COMPACT_SUMMARY_CHARS) : "";

  if (safeTurns.length > MAX_HISTORY_TURNS) {
    const older = safeTurns.slice(0, safeTurns.length - MAX_HISTORY_TURNS);
    const compressedOlder = older
      .map((t) => `${t.sender === "user" ? "U" : "A"}: ${t.text.replace(/\s+/g, " ").slice(0, 90)}`)
      .join(" | ");
    summary = `${summary ? summary + " | " : ""}${compressedOlder}`.slice(-MAX_COMPACT_SUMMARY_CHARS);
  }

  return {
    summary,
    recentTurns: safeTurns.slice(-MAX_HISTORY_TURNS),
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
  private readonly chatMaxPerWindow = 22;
  private readonly ttsMaxPerWindow = 25;
  private readonly minDuplicateIntervalMs = 1500;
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
        `Too many requests. Please wait ${waitSec} seconds before trying again.`,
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
        `Rate limit reached to protect API quota. Please wait ${waitSec}s.`,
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

  public getCachedResponse(cacheKey: string): any | null {
    const entry = this.responseCache.get(cacheKey);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.responseCache.delete(cacheKey);
      return null;
    }
    return entry.payload;
  }

  public setCachedResponse(cacheKey: string, payload: any, ttlMs: number = 45_000): void {
    if (this.responseCache.size >= 250) {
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
      "AI request timed out. Please try again with a shorter prompt.",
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

  if (status === 503 || lower.includes("503") || lower.includes("unavailable") || lower.includes("high demand")) {
    return new AiServiceError(
      "AI model is experiencing temporary high demand (503). Please try again in a few seconds.",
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
