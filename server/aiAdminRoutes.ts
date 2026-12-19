import crypto from "crypto";
import type { Express, NextFunction, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { aiMonitor } from "./aiMonitoringService.ts";
import {
  createAiBackup,
  deleteAiBackupById,
  getRetentionPolicy,
  listAiBackups,
  restoreAiBackup,
  testBackupRestore,
  updateRetentionPolicy,
} from "./aiBackupService.ts";
import { syncLiveKnowledgeSnapshot } from "./aiKnowledgeEngine.ts";
import { aiKeyManager } from "./aiKeyManager.ts";
import { classifyGeminiError } from "./aiQuotaAndSecurity.ts";

const EPHEMERAL_ADMIN_SECRET = crypto.randomBytes(32).toString("hex");

function getAdminSigningSecret(): string {
  return (
    process.env.AI_SESSION_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.GEMINI_API_KEY ||
    EPHEMERAL_ADMIN_SECRET
  ).trim();
}

export function issueSignedAdminToken(actor: string = "admin"): string {
  const payload = {
    role: "admin",
    actor,
    iat: Date.now(),
    exp: Date.now() + 12 * 60 * 60 * 1000,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", getAdminSigningSecret()).update(body).digest("base64url");
  return `zst_adm_${body}.${sig}`;
}

export function verifySignedAdminToken(token: string): { actor: string } | null {
  if (!token.startsWith("zst_adm_")) return null;
  const raw = token.slice("zst_adm_".length);
  const parts = raw.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = crypto.createHmac("sha256", getAdminSigningSecret()).update(body).digest("base64url");
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (parsed?.role !== "admin" || typeof parsed?.exp !== "number" || Date.now() > parsed.exp) {
      return null;
    }
    return { actor: String(parsed.actor || "admin") };
  } catch {
    return null;
  }
}

export function registerAiAdminRoutes(params: {
  app: Express;
  dbClient: SupabaseClient | null;
  cmsDataStore: Record<string, any>;
  persistDataStoreToDisk: () => Promise<void>;
  isValidAdminPin: (pin: string) => boolean;
}) {
  const { app, dbClient, cmsDataStore, persistDataStoreToDisk, isValidAdminPin } = params;

  const requireStrictAdminAuth = async (req: Request, res: Response, next: NextFunction) => {
    const authHeader = String(req.headers.authorization || "");
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const headerToken = String(req.headers["x-admin-token"] || "").trim();
    const headerPin = String(req.headers["x-admin-pin"] || "").trim();

    const candidateToken = bearer || headerToken;

    // 1. Server-signed HMAC Admin Session Token
    if (candidateToken.startsWith("zst_adm_")) {
      const verified = verifySignedAdminToken(candidateToken);
      if (verified) {
        (req as any).verifiedAdminActor = verified.actor;
        return next();
      }
    }

    // 2. Explicit valid Security PIN via header
    if (headerPin && isValidAdminPin(headerPin)) {
      (req as any).verifiedAdminActor = "admin_pin";
      return next();
    }

    // 3. Verified Supabase Admin JWT (rejects normal customers)
    if (candidateToken && !candidateToken.startsWith("zst_") && dbClient) {
      try {
        const {
          data: { user },
          error,
        } = await dbClient.auth.getUser(candidateToken);
        if (user && !error) {
          const { data: prof } = await dbClient
            .from("profiles")
            .select("role")
            .eq("id", user.id)
            .maybeSingle();
          const role = String(prof?.role || user.user_metadata?.role || "").toLowerCase();
          if (role === "admin" || role === "superadmin" || role === "owner") {
            (req as any).verifiedAdminActor = user.email || user.id;
            return next();
          }
        }
      } catch {}
    }

    aiMonitor.recordError({
      category: "auth",
      severity: "warning",
      source: `admin_ai:${req.path}`,
      statusCode: 401,
      message: "Blocked unauthorized access attempt to admin AI monitoring/backup route",
      retryable: false,
    });

    return res.status(401).json({
      success: false,
      code: "ADMIN_AUTH_REQUIRED",
      error: "Authorized admin session or valid Security PIN is required.",
    });
  };

  const verifyRiskyChangeApproval = (req: Request, res: Response): boolean => {
    const approvalPin = String(req.body?.approvalPin || req.headers["x-admin-pin"] || "").trim();
    const confirmAction = req.body?.confirmAction === true;

    if (!confirmAction) {
      res.status(400).json({
        success: false,
        code: "CONFIRMATION_REQUIRED",
        error: "Explicit confirmation is required before applying risky AI backup or retention changes.",
      });
      return false;
    }

    if (!approvalPin || !isValidAdminPin(approvalPin)) {
      aiMonitor.recordError({
        category: "auth",
        severity: "warning",
        source: `admin_risky_approval:${req.path}`,
        statusCode: 403,
        message: "Risky AI administrative change rejected due to missing/invalid Admin Approval PIN",
        retryable: false,
      });
      res.status(403).json({
        success: false,
        code: "ADMIN_APPROVAL_REQUIRED",
        error: "Valid Admin Approval PIN is required to authorize this risky operation.",
      });
      return false;
    }

    return true;
  };

  // GET Full System Health, Errors, Key Pool, Routing Policy, Sync Status & Encrypted Backups
  app.get("/api/admin/ai/monitor", requireStrictAdminAuth, async (req, res) => {
    try {
      const geminiConfigured = aiKeyManager.hasAnyConfiguredKey();
      const [report, backups, retentionPolicy] = await Promise.all([
        aiMonitor.getAdminDashboardReport(dbClient, geminiConfigured),
        listAiBackups(),
        getRetentionPolicy(),
      ]);

      const keyPool = aiKeyManager.getAdminKeySummaries();
      const enginePolicy = aiKeyManager.getModelPolicy(cmsDataStore?.zst_ai_assistant_config_v1?.selectedModel);
      const activeKey = aiKeyManager.getActivePreferredKeySummary();

      return res.json({
        success: true,
        data: {
          ...report,
          geminiConfigured,
          activeKey,
          keyPool,
          enginePolicy,
          backups,
          retentionPolicy,
        },
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || "Failed loading AI system monitor report.",
      });
    }
  });

  // =========================================================
  // ADMIN MULTI-KEY VAULT & MODEL ROUTING CONTROLS
  // =========================================================
  app.get("/api/admin/ai/keys", requireStrictAdminAuth, (_req, res) => {
    return res.json({
      success: true,
      data: {
        keys: aiKeyManager.getAdminKeySummaries(),
        activeKey: aiKeyManager.getActivePreferredKeySummary(),
        enginePolicy: aiKeyManager.getModelPolicy(cmsDataStore?.zst_ai_assistant_config_v1?.selectedModel),
      },
    });
  });

  app.post("/api/admin/ai/keys", requireStrictAdminAuth, async (req, res) => {
    try {
      const { apiKey, label, cloudProjectId } = req.body || {};
      const created = await aiKeyManager.addAdminKey({
        apiKey: String(apiKey || ""),
        label: typeof label === "string" ? label : undefined,
        cloudProjectId: typeof cloudProjectId === "string" ? cloudProjectId : undefined,
      });
      return res.json({ success: true, data: created });
    } catch (err: any) {
      return res.status(err?.status || 400).json({
        success: false,
        error: err?.message || "Could not validate and save API key.",
      });
    }
  });

  app.post("/api/admin/ai/keys/:id/validate", requireStrictAdminAuth, async (req, res) => {
    try {
      const updated = await aiKeyManager.revalidateStoredKey(req.params.id);
      return res.json({ success: true, data: updated });
    } catch (err: any) {
      return res.status(err?.status || 400).json({
        success: false,
        error: err?.message || "Key revalidation failed.",
      });
    }
  });

  app.patch("/api/admin/ai/keys/:id", requireStrictAdminAuth, async (req, res) => {
    try {
      const updated = await aiKeyManager.updateKeyConfig(req.params.id, {
        isActive: typeof req.body?.isActive === "boolean" ? req.body.isActive : undefined,
        label: typeof req.body?.label === "string" ? req.body.label : undefined,
        cloudProjectId: typeof req.body?.cloudProjectId === "string" ? req.body.cloudProjectId : undefined,
      });
      return res.json({ success: true, data: updated });
    } catch (err: any) {
      return res.status(err?.status || 400).json({
        success: false,
        error: err?.message || "Failed updating key configuration.",
      });
    }
  });

  app.delete("/api/admin/ai/keys/:id", requireStrictAdminAuth, async (req, res) => {
    try {
      const deleted = await aiKeyManager.deleteAdminKey(req.params.id);
      return res.json({ success: true, deleted });
    } catch (err: any) {
      return res.status(err?.status || 400).json({
        success: false,
        error: err?.message || "Failed deleting API key.",
      });
    }
  });

  app.post("/api/admin/ai/model-policy", requireStrictAdminAuth, async (req, res) => {
    try {
      const updated = await aiKeyManager.updateModelPolicy({
        primaryModel: typeof req.body?.primaryModel === "string" ? req.body.primaryModel : undefined,
        backupModels: Array.isArray(req.body?.backupModels) ? req.body.backupModels : undefined,
        smartFlashLiteRouting:
          typeof req.body?.smartFlashLiteRouting === "boolean"
            ? req.body.smartFlashLiteRouting
            : undefined,
        allowAdditionalBackups:
          typeof req.body?.allowAdditionalBackups === "boolean"
            ? req.body.allowAdditionalBackups
            : undefined,
      });

      if (cmsDataStore?.zst_ai_assistant_config_v1) {
        cmsDataStore.zst_ai_assistant_config_v1.selectedModel = updated.primaryModel;
        await persistDataStoreToDisk().catch(() => {});
      }

      return res.json({ success: true, data: updated });
    } catch (err: any) {
      return res.status(400).json({
        success: false,
        error: err?.message || "Failed updating model routing policy.",
      });
    }
  });

  // Admin-only self-test endpoint supporting controlled fault injection for verification
  app.post("/api/admin/ai/test-routing", requireStrictAdminAuth, async (req, res) => {
    try {
      const { prompt, mode = "general", faultInjections } = req.body || {};
      const q = String(prompt || "Hello, confirm your active model and respond concisely.");
      const decision = aiKeyManager.selectRouteForTurn({
        text: q,
        mode: String(mode),
        needsComplexReasoning: mode === "planning" || mode === "budget",
        catalogSelectedModel: cmsDataStore?.zst_ai_assistant_config_v1?.selectedModel,
      });

      const started = Date.now();
      const exec = await aiKeyManager.executeWithFailover<string>({
        modelChain: decision.modelChain,
        requestedModel: decision.preferredModel,
        source: "admin_routing_test",
        faultInjections: Array.isArray(faultInjections) ? faultInjections : undefined,
        operation: async ({ ai, model, signal }) => {
          const r = await (ai.interactions.create as any)(
            {
              model,
              input: q,
              generation_config: {
                max_output_tokens: 180,
                thinking_level: model === "gemini-3.5-flash-lite" ? "minimal" : "low",
              },
              store: false,
            },
            { signal }
          );
          const replyText = String(r?.output_text || "").trim();
          return {
            data: replyText,
            promptTokens: r?.usage?.total_input_tokens || Math.ceil(q.length / 4),
            outputTokens: r?.usage?.total_output_tokens || Math.ceil(replyText.length / 4),
          };
        },
      });

      return res.json({
        success: true,
        data: {
          reply: exec.result,
          requestedModel: exec.requestedModel,
          modelUsed: exec.modelUsed,
          usedBackupModel: exec.usedBackupModel,
          keyRotated: exec.keyRotated,
          maskedKey: exec.maskedKey,
          attempts: exec.attempts,
          failoverNotes: exec.failoverNotes,
          routeReason: decision.reason,
          latencyMs: Date.now() - started,
        },
      });
    } catch (err: any) {
      const classified = classifyGeminiError(err);
      return res.status(classified.status).json({
        success: false,
        code: classified.code,
        error: classified.message,
      });
    }
  });

  // POST Force Synchronize Knowledge & Catalog Now
  app.post("/api/admin/ai/sync", requireStrictAdminAuth, async (req, res) => {
    try {
      const snapshot = await syncLiveKnowledgeSnapshot(
        dbClient,
        cmsDataStore,
        String(req.body?.reason || "admin_manual_sync")
      );
      const report = await aiMonitor.getAdminDashboardReport(dbClient);
      return res.json({
        success: true,
        data: {
          version: snapshot.version,
          syncedAtIso: snapshot.syncedAtIso,
          sourceMode: snapshot.sourceMode,
          syncStatus: report.syncStatus,
        },
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || "Catalog synchronization failed.",
      });
    }
  });

  // POST Acknowledge Monitor Alerts
  app.post("/api/admin/ai/alerts/ack", requireStrictAdminAuth, (_req, res) => {
    aiMonitor.acknowledgeAllAlerts();
    return res.json({ success: true });
  });

  // GET List Encrypted Backups
  app.get("/api/admin/ai/backups", requireStrictAdminAuth, async (_req, res) => {
    const [backups, retentionPolicy] = await Promise.all([listAiBackups(), getRetentionPolicy()]);
    return res.json({ success: true, data: { backups, retentionPolicy } });
  });

  // POST Create Manual or Pre-Migration Encrypted Backup
  app.post("/api/admin/ai/backups/create", requireStrictAdminAuth, async (req, res) => {
    try {
      const requestedTrigger = String(req.body?.trigger || "manual_admin");
      const trigger = requestedTrigger === "pre_migration" ? "pre_migration" : "manual_admin";
      const note = typeof req.body?.note === "string" ? req.body.note.slice(0, 180) : undefined;

      const created = await createAiBackup({
        trigger,
        createdBy: String((req as any).verifiedAdminActor || "admin"),
        note,
        dbClient,
        cmsDataStore,
      });

      return res.json({ success: true, data: created });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || "Backup creation failed.",
      });
    }
  });

  // POST Non-Destructive Restore Verification Drill
  app.post("/api/admin/ai/backups/:id/test-restore", requireStrictAdminAuth, async (req, res) => {
    try {
      const result = await testBackupRestore(req.params.id);
      return res.status(result.ok ? 200 : 400).json({
        success: result.ok,
        data: result,
        error: result.ok ? null : result.summary,
      });
    } catch (err: any) {
      return res.status(400).json({
        success: false,
        error: err?.message || "Backup restore test failed.",
      });
    }
  });

  // POST Authorized Risky Restore Backup (auto-creates pre_restore_guard backup first)
  app.post("/api/admin/ai/backups/:id/restore", requireStrictAdminAuth, async (req, res) => {
    if (!verifyRiskyChangeApproval(req, res)) return;
    try {
      const restored = await restoreAiBackup({
        backupId: req.params.id,
        adminActor: String((req as any).verifiedAdminActor || "admin"),
        dbClient,
        cmsDataStore,
        persistCmsToDisk: persistDataStoreToDisk,
      });
      return res.json({ success: true, data: restored });
    } catch (err: any) {
      aiMonitor.recordBackupOutcome({
        ok: false,
        error: err?.message || "Backup restore failed",
      });
      return res.status(400).json({
        success: false,
        error: err?.message || "Backup restore failed.",
      });
    }
  });

  // DELETE Backup Snapshot (requires explicit admin PIN approval + refuses deleting last backup)
  app.delete("/api/admin/ai/backups/:id", requireStrictAdminAuth, async (req, res) => {
    if (!verifyRiskyChangeApproval(req, res)) return;
    try {
      const result = await deleteAiBackupById(req.params.id);
      return res.json({ success: true, data: result });
    } catch (err: any) {
      return res.status(400).json({
        success: false,
        error: err?.message || "Failed deleting backup.",
      });
    }
  });

  // POST Update Backup Retention Policy (requires explicit admin PIN approval)
  app.post("/api/admin/ai/retention-policy", requireStrictAdminAuth, async (req, res) => {
    if (!verifyRiskyChangeApproval(req, res)) return;
    try {
      const updated = await updateRetentionPolicy(req.body || {});
      return res.json({ success: true, data: updated });
    } catch (err: any) {
      return res.status(400).json({
        success: false,
        error: err?.message || "Failed updating retention policy.",
      });
    }
  });
}
