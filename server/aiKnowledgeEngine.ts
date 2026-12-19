import net from "net";
import type { SupabaseClient } from "@supabase/supabase-js";
import { aiQuotaManager } from "./aiQuotaAndSecurity.ts";
import { aiMonitor } from "./aiMonitoringService.ts";

export type AssistantMode =
  | "website"
  | "delivery"
  | "orders"
  | "planning"
  | "budget"
  | "general";

export type AssistantLanguage = "en" | "ur" | "roman";

export interface LiveCatalogSnapshot {
  timestamp: number;
  syncedAtIso: string;
  sourceMode: "supabase_live" | "cms_authoritative";
  version: number;
  products: any[];
  categories: any[];
  brands: any[];
  deliveryCities: any[];
  deliverySettings: any;
  paymentMethods: any[];
  checkoutSettings: any;
  aiKnowledge: any[];
  aiConfig: any;
  businessConfig: any;
}

export interface RetrievalResult {
  mode: AssistantMode;
  language: AssistantLanguage;
  candidateProducts: any[];
  recentlyUpdatedProducts: any[];
  matchedCategory: any | null;
  matchedBrand: any | null;
  deliveryEstimate: {
    status: "matched" | "unavailable_city" | "unknown_city" | "missing_location";
    cityName?: string;
    estimatedDays?: string;
    estimatedFeePkr?: number;
    isSameDayAvailable?: boolean;
    isNextDayAvailable?: boolean;
    notes: string;
    availableCitiesSample: string[];
  } | null;
  activeKnowledge: any[];
  leadershipIntent: "owner" | "ceo" | "combined" | null;
  comparisonSuggested: boolean;
  hasMoreCatalogMatches: boolean;
  totalCatalogCount: number;
  page: number;
  pageSize: number;
}

let catalogCache: LiveCatalogSnapshot | null = null;
let catalogVersion = 1;
let lastInvalidationReason = "boot";
const CATALOG_TTL_MS = 30_000;

export function invalidateLiveAiKnowledgeCache(reason: string = "catalog_mutation"): void {
  catalogCache = null;
  catalogVersion += 1;
  lastInvalidationReason = reason;
  aiQuotaManager.invalidateCaches();
}

function isBlockedPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === "localhost" ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal") ||
    lower === "metadata.google.internal"
  ) {
    return true;
  }
  const ipType = net.isIP(hostname);
  if (ipType === 4) {
    const parts = hostname.split(".").map(Number);
    if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  } else if (ipType === 6) {
    const clean = lower.replace(/^\[|\]$/g, "");
    if (clean === "::1" || clean.startsWith("fe80:") || clean.startsWith("fc") || clean.startsWith("fd")) {
      return true;
    }
  }
  return false;
}

export async function verifyExternalResourceLinks(
  links: Array<{ title: string; url: string; tier?: string; note?: string }>
): Promise<Array<{ title: string; url: string; tier?: string; note?: string; verifiedOnline?: boolean }>> {
  const checked: Array<{ title: string; url: string; tier?: string; note?: string; verifiedOnline?: boolean }> = [];
  let externalCheckCount = 0;

  for (const item of links) {
    if (item.url.startsWith("/")) {
      checked.push({ ...item, verifiedOnline: true });
      continue;
    }

    let parsed: URL | null = null;
    try {
      parsed = new URL(item.url);
    } catch {
      continue;
    }

    if (!["http:", "https:"].includes(parsed.protocol) || isBlockedPrivateHost(parsed.hostname)) {
      continue;
    }

    if (externalCheckCount >= 3) {
      checked.push(item);
      continue;
    }

    externalCheckCount += 1;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(parsed.toString(), {
        method: "HEAD",
        redirect: "manual",
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));
      const isOk = res.status >= 200 && res.status < 400;
      checked.push({
        ...item,
        verifiedOnline: isOk,
        note: isOk
          ? item.note || "Verified reachable"
          : `${item.note ? item.note + " • " : ""}Please double-check current availability`,
      });
    } catch {
      checked.push({
        ...item,
        verifiedOnline: false,
        note: `${item.note ? item.note + " • " : ""}Link reachability unverified right now`,
      });
    }
  }

  return checked;
}

export async function syncLiveKnowledgeSnapshot(
  dbClient: SupabaseClient | null,
  cmsDataStore: Record<string, any>,
  reason: string = "manual_sync"
): Promise<LiveCatalogSnapshot> {
  invalidateLiveAiKnowledgeCache(reason);
  return getLiveCatalogSnapshot(dbClient, cmsDataStore);
}

export const PRIMARY_GEMINI_MODEL = "gemini-4-hydrogen";
export const BACKUP_GEMINI_MODEL = "gemini-3.5-flash-lite";

export function normalizeGeminiModelName(requested?: string | null): string {
  const val = String(requested || "").trim().toLowerCase();
  if (!val) return PRIMARY_GEMINI_MODEL;
  if (val === "gemini-3.5-flash-lite" || val === "gemini-3.5" || val === "gemini-3.5-flash") {
    return BACKUP_GEMINI_MODEL;
  }
  if (val === "gemini-3.1-pro-preview" || val === "gemini-4-chlorine") {
    return val;
  }
  if (val.startsWith("gemini-4-")) {
    return val;
  }
  // Automatically upgrade legacy/deprecated models (gemini-2.5-flash, gemini-3.6-flash, gemini-3.8-flash)
  return PRIMARY_GEMINI_MODEL;
}

export function getBackupGeminiModel(activeModel?: string | null): string | null {
  const normalized = normalizeGeminiModelName(activeModel);
  return normalized === BACKUP_GEMINI_MODEL ? null : BACKUP_GEMINI_MODEL;
}

export function makeProductSlug(name: string, id: string): string {
  const base = String(name || "product")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${base || "product"}-${String(id || "").trim()}`;
}

export function detectQueryLanguage(text: string): AssistantLanguage {
  if (/[\u0600-\u06FF]/.test(text)) return "ur";
  if (
    /\b(kya|hai|hain|chahiye|dikhao|batao|kitne|ka|ki|ke|bhejo|toti|nal|commode|sasta|mehenga|lagti|hogi|mujhe|mjhe|aap|kaise|kahan|chahie|wala|wali|paisay|raqam|shukriya|salam|assalam)\b/i.test(
      text
    )
  ) {
    return "roman";
  }
  return "en";
}

export function matchBusinessLeadershipQuery(
  rawQuery: string
): "owner" | "ceo" | "combined" | null {
  if (!rawQuery) return null;
  const q = rawQuery
    .toLowerCase()
    .replace(/['"’`]/g, "")
    .replace(/[?.,!/\\-_:;]/g, " ")
    .trim();
  const normalized = ` ${q.replace(/\s+/g, " ")} `;

  const mentionsOwner =
    /\b(owner|founder|proprietor|started the business|established the business|founded the business|owns the shop|owns this|owns zafar|zafar sarwar|malik)\b/i.test(
      normalized
    );
  const mentionsCeo =
    /\b(ceo|chief executive|operations manager|day to day manager|manages the business|manages the shop|manages this business|management head|head of management|abubakar zafar|abubakar)\b/i.test(
      normalized
    );

  if (mentionsOwner && mentionsCeo) return "combined";

  const combinedPhrases = [
    " owner and ceo ",
    " owner & ceo ",
    " founder and ceo ",
    " who runs zafar ",
    " who is behind zafar ",
    " who is behind the shop ",
    " who is the main person ",
    " who is in charge ",
    " business leadership ",
    " management team ",
    " dukan kon chalata hai ",
    " incharge kon hai ",
  ];
  if (combinedPhrases.some((p) => normalized.includes(p))) return "combined";
  if (mentionsOwner && !mentionsCeo) return "owner";
  if (mentionsCeo && !mentionsOwner) return "ceo";

  const trimmed = q.trim();
  if (["owner", "founder", "proprietor", "shop owner"].includes(trimmed)) return "owner";
  if (["ceo", "chief executive", "chief executive officer"].includes(trimmed)) return "ceo";
  if (["management", "leadership", "management team"].includes(trimmed)) return "combined";
  return null;
}

const DEFAULT_AI_KNOWLEDGE = [
  {
    id: "ck-owner",
    title: "Owner & Founder: Zafar Sarwar",
    category: "companyInfo",
    questionOrTopic: "Owner and Founder of Zafar Sarwar Traders",
    answerOrContent:
      "Zafar Sarwar is the Founder and Owner of Zafar Sarwar Traders. He established and owns the business and provides overall vision and leadership.",
    isEnabled: true,
    displayOrder: 1,
  },
  {
    id: "ck-ceo",
    title: "CEO: Abubakar Zafar",
    category: "companyInfo",
    questionOrTopic: "CEO of Zafar Sarwar Traders",
    answerOrContent:
      "Abubakar Zafar, the son of Zafar Sarwar, serves as the CEO of Zafar Sarwar Traders and manages day-to-day operations and administration.",
    isEnabled: true,
    displayOrder: 2,
  },
  {
    id: "ck-1",
    title: "Showroom Hours & Live Testing",
    category: "general",
    questionOrTopic: "Showroom hours and location",
    answerOrContent:
      "Showroom features live water pressure test benches for rain showers and mixers. Open Monday-Saturday 8:00 AM - 9:00 PM (Friday break 1:00 PM - 2:30 PM), Sunday 10:00 AM - 6:00 PM.",
    isEnabled: true,
    displayOrder: 3,
  },
  {
    id: "ck-2",
    title: "100% Original Brand Warranty",
    category: "warranty",
    questionOrTopic: "Brand warranties",
    answerOrContent:
      "Every product sold by Zafar Sarwar Traders (Sonex, Faisal, Master, Hansgrohe, Grohe, Turkplast, Diamond, etc.) is 100% original and backed by official manufacturer warranties.",
    isEnabled: true,
    displayOrder: 4,
  },
  {
    id: "ck-3",
    title: "Delivery Policy & Nationwide Shipping",
    category: "shipping",
    questionOrTopic: "Delivery charges and shipping times",
    answerOrContent:
      "Standard courier/cargo delivery across Pakistan starts from PKR 250-400 depending on city and weight/bulkiness (bulk orders >60 kg require confirmation). Chiniot & nearby areas qualify for rapid local dispatch.",
    isEnabled: true,
    displayOrder: 5,
  },
  {
    id: "ck-4",
    title: "Return, Exchange & Order Cancellation Policy",
    category: "policy",
    questionOrTopic: "Returns, exchange, payment methods",
    answerOrContent:
      "Cash on Delivery (COD), Bank Transfer, EasyPaisa, and JazzCash are supported. Unused products in original packaging with invoice qualify for return/exchange inspection; contact +92 310 8002863 within 48 hours of delivery for transit damage claims.",
    isEnabled: true,
    displayOrder: 6,
  },
];

export async function getLiveCatalogSnapshot(
  dbClient: SupabaseClient | null,
  cmsDataStore: Record<string, any>
): Promise<LiveCatalogSnapshot> {
  const now = Date.now();
  if (catalogCache && now - catalogCache.timestamp < CATALOG_TTL_MS) {
    return catalogCache;
  }

  let products: any[] = [];
  let categories: any[] = [];
  let brands: any[] = [];
  let deliveryCities: any[] = [];
  let deliverySettings: any = cmsDataStore.zst_delivery_settings_v1 || {};
  let paymentMethods: any[] = Array.isArray(cmsDataStore.zst_payment_methods_v1)
    ? cmsDataStore.zst_payment_methods_v1
    : [];
  let checkoutSettings: any = cmsDataStore.zst_checkout_settings_v1 || {};
  let aiConfig: any = cmsDataStore.zst_ai_assistant_config_v1 || {};
  let businessConfig: any = cmsDataStore.zst_business_config_v1 || {};
  let dbAiKnowledge: any[] = [];

  let sourceMode: LiveCatalogSnapshot["sourceMode"] = "cms_authoritative";

  const isHiddenProductRecord = (p: any): boolean =>
    p?.hidden === true ||
    p?.is_hidden === true ||
    p?.isHidden === true ||
    p?.specifications?._is_hidden === true;

  const cmsProductsById = new Map<string, any>();
  if (Array.isArray(cmsDataStore.zst_products_v1)) {
    cmsDataStore.zst_products_v1.forEach((p: any) => {
      if (p?.id) cmsProductsById.set(String(p.id), p);
    });
  }

  if (dbClient) {
    try {
      let prodRes: any = await dbClient
        .from("products")
        .select(
          "id, title, slug, short_description, price, sale_price, sale_enabled, category_id, brand_id, features, stock_quantity, display_order"
        )
        .order("display_order", { ascending: true })
        .limit(300);

      if (
        prodRes.error &&
        (prodRes.error.code === "42703" || prodRes.error.message?.toLowerCase().includes("column"))
      ) {
        prodRes = await dbClient.from("products").select("id, title, price").limit(300);
      }

      const [catRes, brandRes, cityRes, knowRes, setRes] = await Promise.all([
        dbClient.from("categories").select("*").order("display_order", { ascending: true }),
        dbClient.from("brands").select("*").order("display_order", { ascending: true }),
        dbClient.from("delivery_cities").select("*").order("display_order", { ascending: true }),
        dbClient
          .from("ai_knowledge")
          .select(
            "id, title, category, question_or_topic, answer_or_content, is_enabled, display_order"
          )
          .order("display_order", { ascending: true }),
        dbClient.from("site_settings").select("*"),
      ]);

      if (prodRes.error) {
        throw new Error(prodRes.error.message || "Supabase catalog read failed");
      }

      if (Array.isArray(catRes.data) && catRes.data.length > 0) {
        categories = catRes.data.filter(
          (c: any) => c.is_active !== false && c.isActive !== false
        );
      }
      if (Array.isArray(brandRes.data) && brandRes.data.length > 0) {
        brands = brandRes.data.filter(
          (b: any) => b.enabled !== false && b.is_active !== false && b.isActive !== false
        );
      }

      const catNameById = new Map<string, string>();
      (categories.length > 0
        ? categories
        : Array.isArray(cmsDataStore.zst_categories_v1)
        ? cmsDataStore.zst_categories_v1
        : []
      ).forEach((c: any) => {
        if (c?.id && c?.name) catNameById.set(String(c.id), String(c.name));
      });

      const brandNameById = new Map<string, string>();
      (brands.length > 0
        ? brands
        : Array.isArray(cmsDataStore.zst_brands_v1)
        ? cmsDataStore.zst_brands_v1
        : []
      ).forEach((b: any) => {
        if (b?.id && b?.name) brandNameById.set(String(b.id), String(b.name));
      });

      if (Array.isArray(prodRes.data) && prodRes.data.length > 0) {
        products = prodRes.data
          .map((dbRow: any) => {
            const cmsMeta = cmsProductsById.get(String(dbRow.id)) || {};
            const merged = {
              ...cmsMeta,
              ...dbRow,
              category:
                cmsMeta.category ||
                catNameById.get(String(dbRow.category_id || "")) ||
                dbRow.category_id ||
                "",
              brand:
                cmsMeta.brand ||
                brandNameById.get(String(dbRow.brand_id || "")) ||
                dbRow.brand_id ||
                "",
              image: cmsMeta.image || "/images/categories/sanitaryware.png",
            };
            return merged;
          })
          .filter((p: any) => !isHiddenProductRecord(p))
          .map((p: any) => normalizeProductRecord(p));
        sourceMode = "supabase_live";
      }
      if (Array.isArray(cityRes.data) && cityRes.data.length > 0) {
        deliveryCities = cityRes.data.map((c: any) => normalizeCityRecord(c));
      }
      if (Array.isArray(knowRes.data) && knowRes.data.length > 0) {
        dbAiKnowledge = knowRes.data.map((k: any) => ({
          id: k.id,
          title: k.title,
          category: k.category || "general",
          questionOrTopic: k.question_or_topic || "",
          answerOrContent: k.answer_or_content || "",
          isEnabled: k.is_enabled !== false,
          displayOrder: k.display_order || 0,
        }));
      }

      if (Array.isArray(setRes.data)) {
        for (const row of setRes.data) {
          if (row.key === "zst_ai_assistant_config_v1" && row.value) aiConfig = row.value;
          else if (row.key === "zst_business_config_v1" && row.value) businessConfig = row.value;
          else if (row.key === "zst_delivery_settings_v1" && row.value) deliverySettings = row.value;
          else if (row.key === "zst_checkout_settings_v1" && row.value) checkoutSettings = row.value;
          else if (row.key === "zst_payment_methods_v1" && row.value) paymentMethods = row.value;
          else if (row.id === "config") {
            if (row.ai_assistant) aiConfig = { ...aiConfig, ...row.ai_assistant };
            if (row.delivery_settings) deliverySettings = { ...deliverySettings, ...row.delivery_settings };
            if (row.checkout_settings) {
              checkoutSettings = { ...checkoutSettings, ...row.checkout_settings };
              if (Array.isArray(row.checkout_settings.payment_methods)) {
                paymentMethods = row.checkout_settings.payment_methods;
              }
            }
          }
        }
      }
      aiMonitor.recordDatabaseStatus({ ok: true, source: "supabase_catalog" });
    } catch (err: any) {
      console.warn("[AI Knowledge Engine] Supabase read fallback to CMS store:", err);
      aiMonitor.recordDatabaseStatus({
        ok: false,
        source: "supabase_catalog",
        error: err?.message || "Supabase catalog read error",
      });
      aiMonitor.recordSyncStatus({
        ok: false,
        reason: lastInvalidationReason,
        catalogVersion,
        error: err?.message || "Supabase catalog sync fallback triggered",
      });
    }
  }

  if (products.length === 0 && Array.isArray(cmsDataStore.zst_products_v1)) {
    products = cmsDataStore.zst_products_v1
      .filter((p: any) => !isHiddenProductRecord(p))
      .map((p: any) => normalizeProductRecord(p));
  }
  if (categories.length === 0 && Array.isArray(cmsDataStore.zst_categories_v1)) {
    categories = cmsDataStore.zst_categories_v1.filter((c: any) => c?.isActive !== false);
  }
  if (brands.length === 0 && Array.isArray(cmsDataStore.zst_brands_v1)) {
    brands = cmsDataStore.zst_brands_v1.filter((b: any) => b?.isActive !== false);
  }
  if (deliveryCities.length === 0) {
    const rawCities = Array.isArray(cmsDataStore.delivery_cities)
      ? cmsDataStore.delivery_cities
      : Array.isArray(deliverySettings?.cities)
      ? deliverySettings.cities
      : [];
    deliveryCities = rawCities.map((c: any) => normalizeCityRecord(c));
  }

  const knowledgeMap = new Map<string, any>();
  const pushKnowledge = (k: any) => {
    if (!k || typeof k !== "object") return;
    const key = String(k.id || k.title || "").trim().toLowerCase();
    if (!key) return;
    knowledgeMap.set(key, {
      id: k.id || `ck-${knowledgeMap.size + 1}`,
      title: k.title || "Store Policy",
      category: k.category || "general",
      questionOrTopic: k.questionOrTopic || k.question_or_topic || "",
      answerOrContent: k.answerOrContent || k.answer_or_content || "",
      isEnabled: k.isEnabled !== false && k.is_enabled !== false,
      displayOrder: k.displayOrder ?? k.display_order ?? knowledgeMap.size + 1,
    });
  };

  DEFAULT_AI_KNOWLEDGE.forEach(pushKnowledge);
  if (Array.isArray(aiConfig?.customKnowledge)) aiConfig.customKnowledge.forEach(pushKnowledge);
  if (Array.isArray(cmsDataStore.zst_ai_assistant_config_v1?.customKnowledge)) {
    cmsDataStore.zst_ai_assistant_config_v1.customKnowledge.forEach(pushKnowledge);
  }
  dbAiKnowledge.forEach(pushKnowledge);

  const syncedAtIso = new Date(now).toISOString();
  const aiKnowledge = Array.from(knowledgeMap.values());

  catalogCache = {
    timestamp: now,
    syncedAtIso,
    sourceMode,
    version: catalogVersion,
    products,
    categories,
    brands,
    deliveryCities,
    deliverySettings,
    paymentMethods,
    checkoutSettings,
    aiKnowledge,
    aiConfig,
    businessConfig,
  };

  aiMonitor.recordSyncStatus({
    ok: true,
    reason: lastInvalidationReason,
    catalogVersion,
    counts: {
      products: products.length,
      categories: categories.length,
      brands: brands.length,
      deliveryCities: deliveryCities.length,
      aiKnowledge: aiKnowledge.length,
    },
  });

  return catalogCache;
}

function normalizeProductRecord(p: any): any {
  const rawSpecs =
    typeof p.specifications === "object" && p.specifications
      ? p.specifications
      : typeof p.specs === "object" && p.specs
      ? p.specs
      : {};

  const isSale = Boolean(
    p.saleEnabled ??
      p.sale_enabled ??
      p.is_on_sale ??
      p.sale_active ??
      rawSpecs._sale_enabled ??
      (p.salePrice && Number(p.salePrice) > 0) ??
      (p.sale_price && Number(p.sale_price) > 0)
  );
  const salePriceRaw = p.salePrice ?? p.sale_price ?? rawSpecs._sale_price ?? rawSpecs._raw_sale_price;
  const regularPriceRaw = p.price ?? rawSpecs._raw_price;

  const parseNum = (v: any): number => {
    if (typeof v === "number") return isNaN(v) ? 0 : v;
    const str = String(v ?? "").replace(/,/g, "");
    const match = str.match(/\d+(?:\.\d+)?/);
    if (!match) return 0;
    const num = parseFloat(match[0]);
    return isNaN(num) ? 0 : num;
  };

  const saleNum = parseNum(salePriceRaw);
  const regNum = parseNum(regularPriceRaw);
  const activeNum = isSale && saleNum > 0 ? saleNum : regNum;
  const name = p.title || p.name || "Product";
  const id = String(p.id || "");
  const slug = p.slug || makeProductSlug(name, id);
  const priceDisplay =
    activeNum > 0
      ? `PKR ${activeNum.toLocaleString("en-PK")}`
      : typeof p.price === "string" && p.price.trim()
      ? p.price
      : "Price on Request";

  const rawStock = String(p.stockStatus || p.stock_status || "").trim();
  const stockQty = typeof p.stockQuantity === "number" ? p.stockQuantity : p.stock_quantity;
  const stockStatus =
    rawStock || (typeof stockQty === "number" ? (stockQty > 0 ? "In Stock" : "Out of Stock") : "In Stock");

  const variantsList = Array.isArray(p.variantsList)
    ? p.variantsList
    : Array.isArray(p.available_variants)
    ? p.available_variants
    : Array.isArray(p.availableVariants)
    ? p.availableVariants
    : [];

  return {
    id,
    slug,
    productUrl: `/product/${slug}`,
    name,
    price: priceDisplay,
    originalPrice: isSale && regNum > activeNum ? `PKR ${regNum.toLocaleString("en-PK")}` : undefined,
    numericPrice: activeNum,
    isSale,
    category: p.category || p.category_id || "",
    brand: p.brand || p.brand_id || "",
    image: p.image || p.main_image || "/images/categories/sanitaryware.png",
    features: Array.isArray(p.features) ? p.features.slice(0, 6) : [],
    description: String(p.short_description || p.description || "").slice(0, 400),
    specifications: rawSpecs,
    stockStatus,
    badge: p.badge || "",
    weightKg: Number(p.weightKg ?? p.weight_kg ?? 0) || undefined,
    weightClass: p.weightClass || p.weight_class || undefined,
    variantsEnabled: Boolean(p.variantsEnabled || variantsList.length > 0),
    variantsList: variantsList.slice(0, 12),
    availableColors: Array.isArray(p.availableColors || p.available_colors)
      ? p.availableColors || p.available_colors
      : [],
    updatedAt: p.updated_at || p.updatedAt || p.created_at || p.createdAt || null,
  };
}

function normalizeCityRecord(c: any): any {
  const cityName = String(c.cityName || c.name || c.city_name || "City").trim();
  const baseFee = Number(c.baseFee ?? c.deliveryFee ?? c.delivery_fee ?? c.fee ?? 250);
  const clampedBase = Math.min(400, Math.max(250, isNaN(baseFee) || baseFee <= 0 ? 250 : baseFee));
  const heavyFee = Number(c.heavyWeightFee ?? c.heavy_weight_fee ?? Math.min(400, clampedBase + 50));
  return {
    id: String(c.id || `city-${cityName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`),
    cityName,
    deliveryFee: clampedBase,
    lightWeightFee: Number(c.lightWeightFee ?? c.light_weight_fee ?? clampedBase) || clampedBase,
    heavyWeightFee: Math.min(400, Math.max(250, isNaN(heavyFee) ? 350 : heavyFee)),
    estimatedDays: c.estimatedDays || c.estimated_days || "2-4 Working Days",
    isEnabled: c.isEnabled !== false && c.enabled !== false && c.active !== false && c.status !== "unavailable",
    isSameDayAvailable: Boolean(c.isSameDayAvailable ?? c.same_day_available ?? c.is_same_day_available),
    isNextDayAvailable: Boolean(c.isNextDayAvailable ?? c.next_day_available ?? c.is_next_day_available),
    notes: c.notes || "",
  };
}

export function classifyAssistantMode(
  query: string,
  catalog: LiveCatalogSnapshot,
  requestedMode?: string | null
): AssistantMode {
  const q = query.toLowerCase().trim();
  const websiteEntityRegex =
    /\b(zafar sarwar|zst|faucets?|taps?|toti|nal|mixers?|bib[\s-]?cocks?|tee[\s-]?cocks?|angles?|showers?|fawwara|toilets?|commodes?|wcs?|basins?|vanit(?:y|ies)|sinks?|pipes?|pprc|upvc|cpvc|paints?|emulsions?|enamels?|weather[\s-]?sheets?|primers?|cement|tanks?|tanki|pumps?|motors?|tiles?|sanitary(?:ware)?|bathrooms?|washrooms?|kitchens?|plumbing|fittings?|accessories|valves?|drains?|mirrors?|cabinets?|showroom|warrant(?:y|ies)|wholesale|sonex|faisal|master|hansgrohe|grohe|turkplast|paragon|primax|popular|dura|prices?|rates?|stocks?|add to cart|catalog|categories|brands?|compare|owner|ceo)\b/i;

  if (requestedMode && ["website", "delivery", "orders", "planning", "budget", "general"].includes(requestedMode)) {
    if (requestedMode === "general" && websiteEntityRegex.test(q)) {
      return "website";
    }
    return requestedMode as AssistantMode;
  }

  if (/\b(track|my order|order status|order #|zst-|order id|cancel order|invoice)\b/i.test(q)) {
    return "orders";
  }

  if (/\b(delivery|shipping|courier|charges|delivery fee|deliver to|bhejo|kitna kiraya|days to deliver)\b/i.test(q)) {
    return "delivery";
  }

  const hasWebsiteEntity =
    websiteEntityRegex.test(q) ||
    catalog.categories.some((c: any) => {
      const cname = String(c?.name || "").trim().toLowerCase();
      return cname.length >= 3 && q.includes(cname);
    }) ||
    catalog.brands.some((b: any) => {
      const bname = String(b?.name || "").trim().toLowerCase();
      return bname.length >= 3 && q.includes(bname);
    });

  if (hasWebsiteEntity) {
    return "website";
  }

  if (
    /\b(free tool|free software|free website|optimize budget|budget optimizer|under budget|zero cost|open source alternative|free vs paid|alternative to)\b/i.test(
      q
    )
  ) {
    return "budget";
  }

  if (
    /\b(plan|roadmap|business plan|project plan|strategy|step by step|checklist|milestone|renovation plan|budget plan|schedule)\b/i.test(
      q
    )
  ) {
    return "planning";
  }

  return "general";
}

export function estimateDeliveryForQuery(
  query: string,
  catalog: LiveCatalogSnapshot
): RetrievalResult["deliveryEstimate"] {
  const q = query.toLowerCase();
  const enabledCities = catalog.deliveryCities.filter((c) => c.isEnabled);
  const allCities = catalog.deliveryCities;
  const sampleNames = enabledCities.slice(0, 8).map((c) => c.cityName);

  // Match configured cities first
  const matchedAll = allCities.find((c) => {
    const name = String(c.cityName || "").trim().toLowerCase();
    return name.length >= 3 && q.includes(name);
  });

  if (matchedAll) {
    if (!matchedAll.isEnabled) {
      return {
        status: "unavailable_city",
        cityName: matchedAll.cityName,
        notes: `Delivery to ${matchedAll.cityName} is currently disabled/unavailable in our delivery schedule. Please contact showroom support for custom cargo options.`,
        availableCitiesSample: sampleNames,
      };
    }

    const isHeavyHint = /\b(commode|toilet|tank|pump|cement|tile|vanity|heavy|bulk)\b/i.test(q);
    const estFee = isHeavyHint ? matchedAll.heavyWeightFee : matchedAll.lightWeightFee;

    return {
      status: "matched",
      cityName: matchedAll.cityName,
      estimatedDays: matchedAll.estimatedDays,
      estimatedFeePkr: estFee,
      isSameDayAvailable: matchedAll.isSameDayAvailable,
      isNextDayAvailable: matchedAll.isNextDayAvailable,
      notes: `Estimated standard delivery fee for ${matchedAll.cityName} (${isHeavyHint ? "Heavy/Bulky" : "Light/Standard"} class). Final fee is calculated at checkout by total weight/bulk (PKR 250-400 standard range; orders >60 kg require confirmation).`,
      availableCitiesSample: sampleNames,
    };
  }

  // Detect named Pakistan or international cities not in configured enabled list
  const namedCityMatch = q.match(
    /\b(karachi|quetta|peshawar|gilgit|skardu|hyderabad|sukkur|bahawalpur|gwadar|sialkot|gujranwala|abbottabad|mirpur|muzaffarabad|london|dubai|new york|riyadh)\b/i
  );

  if (namedCityMatch) {
    const cityLabel = namedCityMatch[1].replace(/^\w/, (c) => c.toUpperCase());
    return {
      status: "unknown_city",
      cityName: cityLabel,
      notes: `${cityLabel} is outside our pre-configured instant delivery rate table (${sampleNames.slice(0, 5).join(", ")}, etc.). Our team can arrange custom courier/cargo quotes via WhatsApp (+92 310 8002863).`,
      availableCitiesSample: sampleNames,
    };
  }

  return {
    status: "missing_location",
    notes: "Ask the customer which city/area in Pakistan they need delivery to so an accurate estimate can be checked.",
    availableCitiesSample: sampleNames,
  };
}

export function retrieveLiveStoreContext(params: {
  query: string;
  catalog: LiveCatalogSnapshot;
  requestedMode?: string | null;
  page?: number;
  pageSize?: number;
  productIdOrSlug?: string | null;
}): RetrievalResult {
  const { query, catalog, requestedMode, page = 1, pageSize = 8, productIdOrSlug } = params;
  const qLower = query.toLowerCase().trim();
  const language = detectQueryLanguage(query);
  const mode = classifyAssistantMode(query, catalog, requestedMode);
  const leadershipIntent = matchBusinessLeadershipQuery(query);
  const comparisonSuggested = /\b(compare|comparison|vs|versus|difference between|behtar)\b/i.test(qLower);

  const products = catalog.products || [];

  // Exact ID / Slug match when inspecting a specific product or page route
  let exactProduct: any = null;
  if (productIdOrSlug) {
    const target = productIdOrSlug.toLowerCase().trim();
    exactProduct = products.find(
      (p) => String(p.id).toLowerCase() === target || String(p.slug).toLowerCase() === target
    );
  }

  // Recently added / updated products (sorted by updatedAt desc)
  const recentlyUpdatedProducts = [...products]
    .sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime())
    .slice(0, 6);

  // Price filters
  let maxPrice: number | null = null;
  let minPrice: number | null = null;
  const priceMatch = qLower.match(/\b\d{3,7}\b/g);
  if (priceMatch && priceMatch.length > 0) {
    const num = parseInt(priceMatch[0], 10);
    if (/\b(under|below|less than|within|kam|tak|se kam)\b/i.test(qLower)) maxPrice = num;
    else if (/\b(above|over|more than|ziyada)\b/i.test(qLower)) minPrice = num;
    else if (/\b(around|approx|karib|about)\b/i.test(qLower)) {
      minPrice = Math.floor(num * 0.75);
      maxPrice = Math.ceil(num * 1.25);
    }
  }

  const stopwords = new Set([
    "show",
    "me",
    "the",
    "and",
    "for",
    "with",
    "have",
    "you",
    "want",
    "need",
    "this",
    "that",
    "wala",
    "wali",
    "dikhao",
    "chahiye",
    "kya",
    "hai",
    "bhi",
    "mujhe",
    "under",
    "below",
    "around",
    "price",
    "rate",
    "cost",
    "rs",
    "pkr",
    "batao",
    "please",
    "latest",
    "newest",
    "new",
    "recent",
    "products",
    "product",
    "items",
    "item",
    "store",
    "available",
    "find",
    "list",
    "what",
    "which",
    "do",
    "your",
    "are",
    "how",
    "many",
    "exist",
  ]);
  const rawTokens = qLower
    .split(/[\s,.\-?/]+/)
    .filter((t) => t.length > 1 && !stopwords.has(t));

  const stemToken = (tok: string): string => {
    if (tok.endsWith("ies") && tok.length > 4) return tok.slice(0, -3) + "y";
    if (tok.endsWith("es") && tok.length > 4 && /(ches|shes|xes|ses|zes)$/.test(tok)) return tok.slice(0, -2);
    if (tok.endsWith("s") && tok.length > 3 && !tok.endsWith("ss")) return tok.slice(0, -1);
    return tok;
  };

  const tokens = Array.from(new Set(rawTokens.flatMap((t) => {
    const stemmed = stemToken(t);
    return stemmed !== t ? [t, stemmed] : [t];
  })));

  const baseTerms = Array.from(new Set(rawTokens.map(stemToken)));

  const synonyms: Record<string, string[]> = {
    faucet: ["tap", "mixer", "toti", "nal", "basin mixer", "sink mixer", "bib cock", "tee cock", "angle valve"],
    kitchen: ["sink", "sink mixer", "kitchen tap"],
    shower: ["fawwara", "rain shower", "head shower", "shower set", "body jet"],
    toilet: ["commode", "wc", "pot", "one piece", "wall hung"],
    basin: ["sink", "wash basin", "vanity"],
    pipe: ["pprc", "upvc", "cpvc", "plumbing"],
    paint: ["emulsion", "weather", "silk", "primer", "finish"],
    cement: ["opc", "src", "53 grade", "bag"],
    tank: ["tanki", "water tank", "poly"],
  };

  const expanded = new Set(tokens);
  tokens.forEach((tok) => {
    for (const [k, list] of Object.entries(synonyms)) {
      if (tok === k || list.includes(tok)) {
        expanded.add(k);
        list.forEach((item) => expanded.add(item));
      }
    }
  });

  const explicitCategory =
    catalog.categories.find((c: any) => {
      const cname = String(c?.name || "").trim().toLowerCase();
      const cslug = String(c?.slug || "").trim().toLowerCase();
      return (
        (cname.length >= 3 && qLower.includes(cname)) ||
        (cslug.length >= 3 && qLower.includes(cslug))
      );
    }) || null;

  const matchedBrand =
    catalog.brands.find((b: any) => {
      const bname = String(b?.name || "").trim().toLowerCase();
      return bname.length >= 3 && qLower.includes(bname);
    }) || null;

  const wantsLatest = /\b(latest|newest|new arrivals|recently added|recently updated|fresh stock|naya)\b/i.test(
    qLower
  );

  const phraseStemmed = baseTerms.join(" ");

  let scored = products.map((p: any) => {
    let score = 0;
    const pName = String(p.name || "").toLowerCase();
    const pCat = String(p.category || "").toLowerCase();
    const pBrand = String(p.brand || "").toLowerCase();
    const pDesc = String(p.description || "").toLowerCase();
    const pFeat = (p.features || []).join(" ").toLowerCase();
    const combinedText = `${pName} ${pBrand} ${pCat} ${pFeat} ${pDesc}`;

    if (exactProduct && p.id === exactProduct.id) score += 100;
    if (explicitCategory && pCat.includes(String(explicitCategory.name || "").toLowerCase())) score += 14;
    if (matchedBrand && pBrand.includes(String(matchedBrand.name || "").toLowerCase())) score += 16;
    if (phraseStemmed.length > 3 && pName.includes(phraseStemmed)) score += 40;

    let baseCoverage = 0;
    baseTerms.forEach((term) => {
      if (combinedText.includes(term)) baseCoverage += 1;
      if (pName.includes(term)) score += 18;
    });
    if (baseTerms.length > 1 && baseCoverage >= baseTerms.length) {
      score += 30;
    } else {
      score += baseCoverage * 8;
    }

    expanded.forEach((term) => {
      if (pName.includes(term)) score += 10;
      if (pBrand.includes(term)) score += 8;
      if (pCat.includes(term)) score += 6;
      if (pFeat.includes(term)) score += 4;
      if (pDesc.includes(term)) score += 2;
    });

    if (maxPrice !== null || minPrice !== null) {
      if (p.numericPrice > 0) {
        const withinMax = maxPrice === null || p.numericPrice <= maxPrice;
        const withinMin = minPrice === null || p.numericPrice >= minPrice;
        if (withinMax && withinMin) score += 22;
        else score -= 12;
      }
    }

    if (wantsLatest && score > 0 && p.updatedAt) {
      // Gentle recency boost for matching latest items without overriding category relevance
      const ageDays = Math.max(0, (Date.now() - new Date(p.updatedAt).getTime()) / 86_400_000);
      if (ageDays < 30) score += 6;
    }

    return { product: p, score };
  });

  if (wantsLatest && baseTerms.length === 0 && !explicitCategory && !matchedBrand) {
    scored = recentlyUpdatedProducts.map((p, idx) => ({ product: p, score: 50 - idx }));
  }

  const matchedPositive = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (wantsLatest) {
        return new Date(b.product.updatedAt || 0).getTime() - new Date(a.product.updatedAt || 0).getTime();
      }
      return 0;
    })
    .map((s) => s.product);

  const totalMatches = matchedPositive.length > 0 ? matchedPositive.length : products.length;
  const offset = Math.max(0, (page - 1) * pageSize);

  let candidateProducts: any[] = [];
  if (mode === "website" || mode === "delivery" || comparisonSuggested) {
    const sourceList = matchedPositive.length > 0 ? matchedPositive : recentlyUpdatedProducts;
    candidateProducts = sourceList.slice(offset, offset + pageSize);
    if (exactProduct && !candidateProducts.some((c) => c.id === exactProduct.id)) {
      candidateProducts = [exactProduct, ...candidateProducts].slice(0, pageSize);
    }
  }

  // Derive category from top matched products if query didn't spell out exact category name
  let matchedCategory = explicitCategory;
  if (!matchedCategory && candidateProducts.length > 0) {
    const topCatName = String(candidateProducts[0]?.category || "").trim().toLowerCase();
    if (topCatName) {
      matchedCategory =
        catalog.categories.find(
          (c: any) => String(c?.name || "").trim().toLowerCase() === topCatName
        ) || null;
    }
  }

  const deliveryEstimate =
    mode === "delivery" || mode === "website"
      ? estimateDeliveryForQuery(query, catalog)
      : null;

  const activeKnowledge = (catalog.aiKnowledge || []).filter((k: any) => k.isEnabled !== false);

  return {
    mode,
    language,
    candidateProducts,
    recentlyUpdatedProducts,
    matchedCategory,
    matchedBrand,
    deliveryEstimate,
    activeKnowledge,
    leadershipIntent,
    comparisonSuggested,
    hasMoreCatalogMatches: offset + candidateProducts.length < totalMatches,
    totalCatalogCount: products.length,
    page,
    pageSize,
  };
}
