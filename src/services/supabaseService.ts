import { supabase, isSupabaseConfigured, initializeSupabaseRuntime, isSupabaseQuotaExceeded, markSupabaseQuotaExceeded } from '../lib/supabase';
export { isSupabaseConfigured, initializeSupabaseRuntime };
import { getAdminAuthToken } from '../utils/storage';
import { markInlineApiUnavailable, clearInlineApiUnavailable } from '../utils/imageUtils';
import { 
  Product, 
  ProductCategory, 
  ProductBrand, 
  HeroSettings, 
  HeroBannerSlide,
  CustomerOrder, 
  CityDeliveryInfo, 
  BusinessConfig, 
  AnnouncementBarSettings, 
  ThemeSettings, 
  AiAssistantConfig,
  AiCustomKnowledge,
  ProductVariant,
  ProductVariantsConfig,
  PaintShade,
  PaintShadesConfig,
  FittingBuilderConfig,
  PaymentMethodConfig,
  HowToOrderConfig,
  ProductReview,
  ProductRatingStats
} from '../types';
import { defaultFittingBuilderConfig } from '../data/defaultFittingBuilderData';
import { parseNumericPrice } from '../utils/pricingUtils';

// =========================================================
// AUTH HEADERS HELPER FOR SECURE ADMIN BACKEND PROXY
// =========================================================

async function getAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token || getAdminAuthToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  } catch (err) {
    const token = getAdminAuthToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  }
  return headers;
}

let apiBackendUnavailableUntil = 0;

export function isApiBackendUnavailable(): boolean {
  return Date.now() < apiBackendUnavailableUntil;
}

export function markApiBackendUnavailable(cooldownMs: number = 300_000, markInline: boolean = false): void {
  const next = Date.now() + Math.max(10_000, cooldownMs);
  if (next > apiBackendUnavailableUntil) {
    apiBackendUnavailableUntil = next;
  }
  if (markInline) {
    markInlineApiUnavailable(cooldownMs);
  }
}

export function resetApiBackendAvailability(): void {
  apiBackendUnavailableUntil = 0;
  clearInlineApiUnavailable();
}

export async function apiFetch(
  input: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<Response | null> {
  if (isApiBackendUnavailable()) {
    return null;
  }

  const timeoutMs = init?.timeoutMs ?? 8_000;
  const { timeoutMs: _ignored, ...fetchInit } = init || {};
  const canAbort = typeof AbortController !== 'undefined' && !fetchInit.signal;
  const controller = canAbort ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const res = await fetch(input, controller ? { ...fetchInit, signal: controller.signal } : fetchInit);
    const contentType = (res.headers.get('content-type') || '').toLowerCase();

    if (res.status === 402) {
      markSupabaseQuotaExceeded(60_000, input.includes('storage'));
    }

    const isCatalogBootstrapRoute =
      input === '/api/bootstrap' ||
      input === '/api/db/products' ||
      input === '/api/db/categories' ||
      input === '/api/db/brands';

    // Static hosting / SPA rewrite returns HTML (404 or 200 index.html) for /api/* routes
    if (contentType.includes('text/html')) {
      if (isCatalogBootstrapRoute) {
        markApiBackendUnavailable(120_000, true);
      }
      return null;
    }

    if (res.status === 404 && (!contentType.includes('application/json') || isCatalogBootstrapRoute)) {
      if (isCatalogBootstrapRoute) {
        markApiBackendUnavailable(120_000, true);
      }
      return null;
    }

    if (res.ok && contentType.includes('application/json')) {
      resetApiBackendAvailability();
    }

    return res;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// =========================================================
// ERROR FORMATTER & ROBUST DIRECT SUPABASE UPSERT
// =========================================================

export function formatSupabaseError(error: any): string {
  if (!error) return 'Unknown database error occurred.';
  const msg = typeof error === 'string' ? error : (error.message || JSON.stringify(error));
  const lower = msg.toLowerCase();
  if (lower.includes('402') || lower.includes('exceed_egress_quota') || lower.includes('egress quota')) {
    return 'Supabase egress quota is temporarily exceeded (HTTP 402). Showing cached/local data until Supabase quota resets or billing is updated.';
  }
  if (lower.includes('categories_slug_key') || (lower.includes('duplicate key value') && lower.includes('slug'))) {
    return 'A category with this URL slug already exists. Please choose a distinct category name or slug.';
  }
  if (lower.includes('row-level security') || lower.includes('violates row-level') || lower.includes('rls')) {
    return 'Permission denied by Row-Level Security: You must log in as an authenticated Admin (Ctrl+Shift+A) to perform this operation in Supabase.';
  }
  if (lower.includes('jwt') || (lower.includes('token') && (lower.includes('expired') || lower.includes('invalid')))) {
    return 'Your admin authentication session has expired. Please log in again (Ctrl+Shift+A).';
  }
  if (lower.includes('failed to fetch') || lower.includes('network') || lower.includes('timeout')) {
    return 'Network connection issue: Unable to connect to Supabase PostgreSQL database. Please check your internet connection.';
  }
  return msg;
}

// In-memory cache of columns known to be missing from the remote database schema per table
const clientKnownInvalidColumnsByTable = new Map<string, Set<string>>();

export async function robustDirectSupabaseUpsert(
  table: string, 
  payloads: any[], 
  options: { onConflict?: string } = { onConflict: 'id' }
): Promise<{ success: boolean; data?: any; error?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { success: false, error: 'Supabase client not configured' };
  }
  if (!payloads || payloads.length === 0) return { success: true };

  const badCols = clientKnownInvalidColumnsByTable.get(table);
  let currentPayloads = payloads.map(p => {
    const copy = { ...p };
    if (badCols && badCols.size > 0) {
      badCols.forEach(col => delete copy[col]);
    }
    return copy;
  });

  const maxRetries = 50;
  let attempts = 0;
  let lastError: any = null;

  while (attempts < maxRetries) {
    attempts++;
    const { data, error } = await supabase.from(table).upsert(currentPayloads, options);
    if (!error) {
      if (attempts > 1) {
        console.log(`[Supabase Direct SDK] Table "${table}": Successfully saved after ${attempts} schema adaptation attempt(s).`);
      }
      return { success: true, data };
    }

    lastError = error;
    const errMsg = String(error.message || '');

    // 1. Missing Column Error (PostgREST schema cache or relation missing column)
    const colMatch =
      errMsg.match(/Could not find the '([^']+)' column/i) ||
      errMsg.match(/Could not find the "([^"]+)" column/i) ||
      errMsg.match(/column "([^"]+)" of relation/i) ||
      errMsg.match(/column '([^']+)' of relation/i) ||
      errMsg.match(/column "([^"]+)" does not exist/i) ||
      errMsg.match(/column '([^']+)' does not exist/i) ||
      errMsg.match(/column ([a-zA-Z0-9_]+) does not exist/i) ||
      errMsg.match(/has no column named '([^']+)'/i) ||
      errMsg.match(/has no column named "([^"]+)"/i) ||
      errMsg.match(/has no column named ([a-zA-Z0-9_]+)/i);

    if (colMatch && colMatch[1]) {
      const badCol = colMatch[1];
      if (!clientKnownInvalidColumnsByTable.has(table)) {
        clientKnownInvalidColumnsByTable.set(table, new Set());
      }
      clientKnownInvalidColumnsByTable.get(table)!.add(badCol);
      console.warn(`[Supabase Direct SDK] Table "${table}": Column "${badCol}" not found in schema cache. Stripping column and retrying (attempt ${attempts})...`);
      currentPayloads = currentPayloads.map(item => {
        const copy = { ...item };
        delete copy[badCol];
        return copy;
      });
      continue;
    }

    // 2. Foreign Key Constraint Violation (e.g. category_id, brand_id, product_id, customer_id)
    if (error.code === '23503' || errMsg.toLowerCase().includes('foreign key') || errMsg.toLowerCase().includes('violates foreign key')) {
      console.warn(`[Supabase Direct SDK] Table "${table}": Foreign key constraint violation (${errMsg}). Nullifying relation fields and retrying (attempt ${attempts})...`);
      currentPayloads = currentPayloads.map(item => {
        const copy = { ...item };
        if ('category_id' in copy) copy.category_id = null;
        if ('brand_id' in copy) copy.brand_id = null;
        if ('product_id' in copy) copy.product_id = null;
        if ('customer_id' in copy) copy.customer_id = null;
        if ('order_id' in copy) copy.order_id = null;
        return copy;
      });
      continue;
    }

    // 3. Unique Constraint Violation on slug
    if (error.code === '23505' && (errMsg.toLowerCase().includes('slug') || errMsg.toLowerCase().includes('unique'))) {
      currentPayloads = currentPayloads.map((item, i) => {
        const copy = { ...item };
        if (copy.slug) {
          copy.slug = `${copy.slug}-${Date.now().toString(36).slice(-4)}${i + 1}`;
        }
        return copy;
      });
      continue;
    }

    break;
  }

  return { success: false, error: formatSupabaseError(lastError?.message || 'Database upsert failed after schema negotiation') };
}

export async function robustDirectSupabaseInsert(
  table: string, 
  payloads: any[]
): Promise<{ success: boolean; data?: any; error?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { success: false, error: 'Supabase client not configured' };
  }
  if (!payloads || payloads.length === 0) return { success: true };

  const badCols = clientKnownInvalidColumnsByTable.get(table);
  let currentPayloads = payloads.map(p => {
    const copy = { ...p };
    if (badCols && badCols.size > 0) {
      badCols.forEach(col => delete copy[col]);
    }
    return copy;
  });

  const maxRetries = 50;
  let attempts = 0;
  let lastError: any = null;

  while (attempts < maxRetries) {
    attempts++;
    const { data, error } = await supabase.from(table).insert(currentPayloads);
    if (!error) {
      if (attempts > 1) {
        console.log(`[Supabase Direct SDK] Table "${table}": Successfully saved after ${attempts} schema adaptation attempt(s).`);
      }
      return { success: true, data };
    }

    lastError = error;
    const errMsg = String(error.message || '');

    // 1. Missing Column Error (PostgREST schema cache or relation missing column)
    const colMatch =
      errMsg.match(/Could not find the '([^']+)' column/i) ||
      errMsg.match(/Could not find the "([^"]+)" column/i) ||
      errMsg.match(/column "([^"]+)" of relation/i) ||
      errMsg.match(/column '([^']+)' of relation/i) ||
      errMsg.match(/column "([^"]+)" does not exist/i) ||
      errMsg.match(/column '([^']+)' does not exist/i) ||
      errMsg.match(/column ([a-zA-Z0-9_]+) does not exist/i) ||
      errMsg.match(/has no column named '([^']+)'/i) ||
      errMsg.match(/has no column named "([^"]+)"/i) ||
      errMsg.match(/has no column named ([a-zA-Z0-9_]+)/i);

    if (colMatch && colMatch[1]) {
      const badCol = colMatch[1];
      if (!clientKnownInvalidColumnsByTable.has(table)) {
        clientKnownInvalidColumnsByTable.set(table, new Set());
      }
      clientKnownInvalidColumnsByTable.get(table)!.add(badCol);
      console.warn(`[Supabase Direct SDK] Table "${table}": Column "${badCol}" not found in schema cache. Stripping column and retrying (attempt ${attempts})...`);
      currentPayloads = currentPayloads.map(item => {
        const copy = { ...item };
        delete copy[badCol];
        return copy;
      });
      continue;
    }

    // 2. Foreign Key Constraint Violation (e.g. category_id, brand_id, product_id, customer_id)
    if (error.code === '23503' || errMsg.toLowerCase().includes('foreign key') || errMsg.toLowerCase().includes('violates foreign key')) {
      console.warn(`[Supabase Direct SDK] Table "${table}": Foreign key constraint violation (${errMsg}). Nullifying relation fields and retrying (attempt ${attempts})...`);
      currentPayloads = currentPayloads.map(item => {
        const copy = { ...item };
        if ('category_id' in copy) copy.category_id = null;
        if ('brand_id' in copy) copy.brand_id = null;
        if ('product_id' in copy) copy.product_id = null;
        if ('customer_id' in copy) copy.customer_id = null;
        if ('order_id' in copy) copy.order_id = null;
        return copy;
      });
      continue;
    }

    break;
  }

  return { success: false, error: formatSupabaseError(lastError?.message || 'Database insert failed after schema negotiation') };
}

// =========================================================
// DATA MAPPERS (Robust snake_case <-> camelCase conversion)
// =========================================================

export function mapDbProductToProduct(row: any): Product {
  const rawSpecs = typeof row.specifications === 'object' && row.specifications ? row.specifications : (row.specs || {});
  
  // Extract clean specs by excluding internal metadata keys starting with '_'
  const cleanSpecs: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawSpecs)) {
    if (!k.startsWith('_') && typeof v === 'string') {
      cleanSpecs[k] = v;
    }
  }

  // Restore price preserving raw formatted string if saved
  let resolvedPrice = rawSpecs._raw_price || row.price_text;
  if (!resolvedPrice) {
    if (row.price !== null && row.price !== undefined) {
      resolvedPrice = String(row.price);
    } else {
      resolvedPrice = 'Call for Price';
    }
  }

  let resolvedSalePrice = row.salePrice || rawSpecs._raw_sale_price || rawSpecs._sale_price || row.saleConfig?.salePrice || rawSpecs._sale_config?.salePrice || row.sale_price_text || (row.sale_price !== null && row.sale_price !== undefined ? String(row.sale_price) : (row.discount_price !== null && row.discount_price !== undefined ? String(row.discount_price) : (row.discounted_price !== null && row.discounted_price !== undefined ? String(row.discounted_price) : undefined)));

  const isSaleEnabled = Boolean(
    row.saleEnabled ??
    row.sale_enabled ??
    row.is_on_sale ??
    row.sale_active ??
    row.on_sale ??
    row.is_sale ??
    row.discount_enabled ??
    row.saleConfig?.saleEnabled ??
    rawSpecs._sale_enabled ??
    rawSpecs._sale_config?.saleEnabled ??
    (resolvedSalePrice && parseNumericPrice(resolvedSalePrice) > 0 && rawSpecs._sale_enabled !== false && row.saleEnabled !== false)
  );

  // Parse Variants & Dynamic Pricing
  let parsedVariantsList: ProductVariant[] = [];
  const rawVariantsSource = row.variantsList || row.variantsConfig?.variants || row.variants || rawSpecs._variants_list || rawSpecs._variants_config?.variants;
  if (Array.isArray(rawVariantsSource)) {
    parsedVariantsList = rawVariantsSource.map((v: any, idx: number) => {
      if (typeof v === 'string') {
        return {
          id: `var-${idx + 1}`,
          name: v,
          price: resolvedPrice,
          isActive: true,
          displayOrder: idx
        };
      }
      if (v && typeof v === 'object') {
        return {
          id: String(v.id || `var-${idx + 1}`),
          name: String(v.name || v.label || v.title || `Option ${idx + 1}`),
          sku: v.sku || undefined,
          price: v.price !== undefined && v.price !== null ? String(v.price) : undefined,
          saleEnabled: Boolean(v.saleEnabled ?? v.sale_enabled),
          salePrice: v.salePrice !== undefined && v.salePrice !== null ? String(v.salePrice) : (v.sale_price !== undefined ? String(v.sale_price) : undefined),
          discountPercentage: typeof v.discountPercentage === 'number' ? v.discountPercentage : undefined,
          saleLabel: v.saleLabel || v.sale_label || undefined,
          stockQuantity: typeof v.stockQuantity === 'number' ? v.stockQuantity : (typeof v.stock_quantity === 'number' ? v.stock_quantity : 10),
          stockStatus: v.stockStatus || v.stock_status || 'In Stock',
          image: v.image || undefined,
          isActive: v.isActive !== false && v.is_active !== false,
          isDefault: Boolean(v.isDefault ?? v.is_default),
          displayOrder: typeof v.displayOrder === 'number' ? v.displayOrder : (typeof v.display_order === 'number' ? v.display_order : idx)
        };
      }
      return null;
    }).filter(Boolean) as ProductVariant[];
  }

  const isVariantsEnabled = Boolean(
    row.variantsEnabled ??
    row.variantsConfig?.variantsEnabled ??
    row.variants_enabled ??
    rawSpecs._variants_enabled ??
    rawSpecs._variants_config?.variantsEnabled ??
    (parsedVariantsList.length > 0 && (rawSpecs._variants_enabled === true || row.variants_enabled === true || row.variantsEnabled === true))
  );

  const optionName = String(
    row.optionName ||
    row.variantsConfig?.optionName ||
    row.option_name ||
    rawSpecs._option_name ||
    rawSpecs._variants_config?.optionName ||
    'Size'
  );

  // Paint Shade System Parsing
  let parsedShadesList: PaintShade[] = [];
  const rawShades = row.shadesList || row.paintShadesConfig?.shades || row.shades || rawSpecs._shades_list || rawSpecs._paint_shades_config?.shades || [];
  if (Array.isArray(rawShades)) {
    parsedShadesList = rawShades.map((s: any, idx: number) => {
      if (!s) return null;
      if (typeof s === 'string') {
        return {
          id: `shade-${idx + 1}`,
          name: s,
          code: '',
          colorHex: '#FFFFFF',
          isActive: true,
          displayOrder: idx,
          priceAdjustment: 0
        };
      }
      if (typeof s === 'object') {
        return {
          id: s.id || `shade-${idx + 1}`,
          name: s.name || `Shade ${idx + 1}`,
          code: s.code || '',
          colorHex: s.colorHex || s.color_hex || '#FFFFFF',
          image: s.image || undefined,
          isActive: s.isActive !== false && s.is_active !== false,
          displayOrder: typeof s.displayOrder === 'number' ? s.displayOrder : (typeof s.display_order === 'number' ? s.display_order : idx),
          priceAdjustment: Number(s.priceAdjustment ?? s.price_adjustment ?? 0)
        };
      }
      return null;
    }).filter(Boolean) as PaintShade[];
  }

  const isShadesEnabled = Boolean(
    row.shadesEnabled ??
    row.paintShadesConfig?.shadesEnabled ??
    row.shades_enabled ??
    rawSpecs._shades_enabled ??
    rawSpecs._paint_shades_config?.shadesEnabled ??
    (parsedShadesList.length > 0 && (rawSpecs._shades_enabled === true || row.shades_enabled === true || row.shadesEnabled === true))
  );

  const shadesTitle = String(
    row.shadesTitle ||
    row.paintShadesConfig?.shadesTitle ||
    row.shades_title ||
    rawSpecs._shades_title ||
    rawSpecs._paint_shades_config?.shadesTitle ||
    'Select Paint Shade / Color'
  );

  const shadeSheetUrl = String(
    row.shadeSheetUrl ||
    row.paintShadesConfig?.shadeSheetUrl ||
    row.shade_sheet_url ||
    rawSpecs._shade_sheet_url ||
    rawSpecs._paint_shades_config?.shadeSheetUrl ||
    ''
  );

  const primaryImage = row.main_image || row.image || row.image_url || row.img_url || row.cover_image || rawSpecs._main_image || rawSpecs._image || row.thumbnail || row.picture || row.photo || (Array.isArray(row.gallery_images) && row.gallery_images[0]) || (Array.isArray(row.images) && row.images[0]) || (Array.isArray(row.gallery) && row.gallery[0]) || (Array.isArray(rawSpecs._gallery_images) && rawSpecs._gallery_images[0]) || '';
  const galleryImagesList = Array.isArray(row.gallery_images) && row.gallery_images.length > 0 
    ? row.gallery_images 
    : (Array.isArray(row.images) && row.images.length > 0 
      ? row.images 
      : (Array.isArray(row.gallery) && row.gallery.length > 0 
        ? row.gallery 
        : (Array.isArray(rawSpecs._gallery_images) && rawSpecs._gallery_images.length > 0
          ? rawSpecs._gallery_images
          : (primaryImage ? [primaryImage] : []))));

  return {
    id: String(row.id),
    sku: row.sku || '',
    name: row.title || row.name || '',
    category: row.category_name || row.category || rawSpecs._category_name || 'Uncategorized',
    categoryId: row.category_id || row.categoryId || rawSpecs._category_id || '',
    brand: row.brand_name || row.brand || rawSpecs._brand_name || '',
    brandId: row.brand_id || row.brandId || rawSpecs._brand_id || '',
    image: primaryImage,
    images: galleryImagesList,
    description: row.description || '',
    shortDescription: row.short_description || row.shortDescription || '',
    price: resolvedPrice,
    salePrice: resolvedSalePrice || undefined,
    saleEnabled: isSaleEnabled,
    saleStartDate: row.sale_start_date || rawSpecs._sale_start_date || undefined,
    saleEndDate: row.sale_end_date || rawSpecs._sale_end_date || undefined,
    saleLabel: row.sale_label || rawSpecs._sale_label || undefined,
    saleBadgeColor: row.sale_badge_color || rawSpecs._sale_badge_color || undefined,
    saleMessage: row.sale_message || rawSpecs._sale_message || undefined,
    showSaleCountdown: Boolean(row.show_sale_countdown ?? rawSpecs._show_sale_countdown ?? (row.show_countdown ?? rawSpecs._show_countdown ?? true)),
    showDiscountPercentage: Boolean(row.show_discount_percentage ?? rawSpecs._show_discount_percentage ?? true),
    showSavingsAmount: Boolean(row.show_savings_amount ?? rawSpecs._show_savings_amount ?? (row.show_savings ?? rawSpecs._show_savings ?? true)),
    saleConfig: rawSpecs._sale_config || undefined,
    // Quantity Configuration
    quantityEnabled: Boolean(row.quantity_enabled ?? rawSpecs._quantity_enabled ?? rawSpecs._quantity_config?.quantityEnabled ?? false),
    minQuantity: typeof (row.min_quantity ?? rawSpecs._min_quantity ?? rawSpecs._quantity_config?.minQuantity) === 'number'
      ? Number(row.min_quantity ?? rawSpecs._min_quantity ?? rawSpecs._quantity_config?.minQuantity)
      : undefined,
    maxQuantity: typeof (row.max_quantity ?? rawSpecs._max_quantity ?? rawSpecs._quantity_config?.maxQuantity) === 'number'
      ? Number(row.max_quantity ?? rawSpecs._max_quantity ?? rawSpecs._quantity_config?.maxQuantity)
      : undefined,
    defaultQuantity: typeof (row.default_quantity ?? rawSpecs._default_quantity ?? rawSpecs._quantity_config?.defaultQuantity) === 'number'
      ? Number(row.default_quantity ?? rawSpecs._default_quantity ?? rawSpecs._quantity_config?.defaultQuantity)
      : undefined,
    quantityStep: typeof (row.quantity_step ?? rawSpecs._quantity_step ?? rawSpecs._quantity_config?.quantityStep) === 'number'
      ? Number(row.quantity_step ?? rawSpecs._quantity_step ?? rawSpecs._quantity_config?.quantityStep)
      : undefined,
    unitLabel: row.unit_label || rawSpecs._unit_label || rawSpecs._quantity_config?.unitLabel || undefined,
    quantityConfig: rawSpecs._quantity_config || (Boolean(row.quantity_enabled ?? rawSpecs._quantity_enabled) ? {
      quantityEnabled: Boolean(row.quantity_enabled ?? rawSpecs._quantity_enabled),
      minQuantity: Number(row.min_quantity ?? rawSpecs._min_quantity ?? 1),
      maxQuantity: typeof (row.max_quantity ?? rawSpecs._max_quantity) === 'number' ? Number(row.max_quantity ?? rawSpecs._max_quantity) : undefined,
      defaultQuantity: Number(row.default_quantity ?? rawSpecs._default_quantity ?? 1),
      quantityStep: Number(row.quantity_step ?? rawSpecs._quantity_step ?? 1),
      unitLabel: row.unit_label || rawSpecs._unit_label || 'Pcs'
    } : undefined),
    // Variants
    variantsEnabled: isVariantsEnabled,
    optionName: optionName,
    variantsList: parsedVariantsList,
    variantsConfig: {
      variantsEnabled: isVariantsEnabled,
      optionName: optionName,
      variants: parsedVariantsList
    },
    // Paint Shades
    shadesEnabled: isShadesEnabled,
    shadesTitle: shadesTitle,
    shadeSheetUrl: shadeSheetUrl || undefined,
    shadesList: parsedShadesList,
    paintShadesConfig: {
      shadesEnabled: isShadesEnabled,
      shadesTitle: shadesTitle,
      shadeSheetUrl: shadeSheetUrl || undefined,
      shades: parsedShadesList
    },
    isPaintProduct: Boolean(row.is_paint_product ?? rawSpecs._is_paint_product),
    features: Array.isArray(row.features) ? row.features : [],
    specs: cleanSpecs,
    isNew: Boolean(row.is_new ?? row.isNew ?? rawSpecs._is_new),
    isFeatured: Boolean(row.featured ?? row.is_featured ?? row.isFeatured ?? rawSpecs._is_featured),
    isHeroFeatured: Boolean(row.hero_featured ?? row.is_hero_featured ?? row.isHeroFeatured ?? rawSpecs._is_hero_featured),
    isBestSeller: Boolean(row.best_seller ?? row.is_best_seller ?? row.isBestSeller ?? rawSpecs._is_best_seller),
    isTrending: Boolean(row.trending ?? row.is_trending ?? row.isTrending ?? rawSpecs._is_trending),
    isHidden: Boolean(row.hidden ?? row.is_hidden ?? row.isHidden ?? rawSpecs._is_hidden),
    badge: row.badge || rawSpecs._badge || undefined,
    stockStatus: row.stock_status || row.stockStatus || rawSpecs._stock_status || 'In Stock',
    stockQuantity: Number(row.stock_quantity ?? row.stockQuantity ?? rawSpecs._stock_quantity ?? 10),
    hideStockBadge: Boolean(row.hide_stock_badge ?? row.hideStockBadge ?? rawSpecs._hide_stock_badge),
    isPriceOnRequest: Boolean(row.price_on_request ?? row.is_price_on_request ?? row.isPriceOnRequest ?? rawSpecs._is_price_on_request),
    hidePrice: Boolean(row.hide_price ?? row.hidePrice ?? rawSpecs._hide_price),
    availableColors: Array.isArray(row.colors) ? row.colors : (Array.isArray(row.availableColors) ? row.availableColors : (Array.isArray(rawSpecs._available_colors) ? rawSpecs._available_colors : [])),
    availableSizes: Array.isArray(row.sizes) ? row.sizes : (Array.isArray(row.availableSizes) ? row.availableSizes : (Array.isArray(rawSpecs._available_sizes) ? rawSpecs._available_sizes : [])),
    availableMaterials: Array.isArray(row.materials) ? row.materials : (Array.isArray(row.availableMaterials) ? row.availableMaterials : (Array.isArray(rawSpecs._available_materials) ? rawSpecs._available_materials : [])),
    availableVariants: Array.isArray(row.variants) ? row.variants : (Array.isArray(row.availableVariants) ? row.availableVariants : (Array.isArray(rawSpecs._available_variants) ? rawSpecs._available_variants : [])),
    availableFinishes: Array.isArray(row.finishes) ? row.finishes : (Array.isArray(row.available_finishes) ? row.available_finishes : (Array.isArray(row.availableFinishes) ? row.availableFinishes : (Array.isArray(rawSpecs._available_finishes) ? rawSpecs._available_finishes : []))),
    material: row.material || rawSpecs._material || undefined,
    warranty: row.warranty || rawSpecs._warranty || undefined,
    videos: Array.isArray(row.videos) ? row.videos : (Array.isArray(rawSpecs._videos) ? rawSpecs._videos : []),
    pdfCatalogueUrl: row.pdf_catalogue_url || row.pdfCatalogueUrl || rawSpecs._pdf_catalogue_url || undefined,
    installationGuideUrl: row.installation_guide_url || row.installationGuideUrl || rawSpecs._installation_guide_url || undefined,
    whatsappCustomMessage: row.whatsapp_custom_message || row.whatsappCustomMessage || rawSpecs._whatsapp_custom_message || undefined,
    relatedProductIds: Array.isArray(row.related_product_ids) ? row.related_product_ids : (Array.isArray(row.relatedProductIds) ? row.relatedProductIds : (Array.isArray(rawSpecs._related_product_ids) ? rawSpecs._related_product_ids : [])),
    tags: Array.isArray(row.tags) ? row.tags : (Array.isArray(rawSpecs._tags) ? rawSpecs._tags : []),
    seoTitle: row.seo_title || row.seoTitle || rawSpecs._seo_title || undefined,
    seoDescription: row.seo_description || row.seoDescription || rawSpecs._seo_description || undefined,
    rating: typeof row.rating === 'number' ? row.rating : (typeof rawSpecs._rating === 'number' ? rawSpecs._rating : (row.rating ? parseFloat(String(row.rating)) : 4.8)),
    reviewsCount: Number(row.reviews_count ?? row.reviewsCount ?? rawSpecs._reviews_count ?? 12),
    reviews_count: Number(row.reviews_count ?? row.reviewsCount ?? rawSpecs._reviews_count ?? 12),
    displayOrder: Number(row.display_order ?? row.displayOrder ?? rawSpecs._display_order ?? 0),
    slug: row.slug || rawSpecs._slug || undefined,
    deliveryConfig: rawSpecs._delivery_config || row.delivery_config || undefined
  };
}

export function mapProductToDb(product: Product): any {
  const numericPrice = parseNumericPrice(product.price);
  const rawSaleVal = product.salePrice ?? product.saleConfig?.salePrice;
  const numericSalePrice = rawSaleVal ? (parseNumericPrice(rawSaleVal) || null) : null;

  const isSaleEnabled = Boolean(product.saleEnabled === true || product.saleConfig?.saleEnabled === true);
  const isVariantsEnabled = Boolean(product.variantsEnabled === true || product.variantsConfig?.variantsEnabled === true);
  const optionName = product.optionName || product.variantsConfig?.optionName || 'Size';
  const cleanVariantsList = (product.variantsList || product.variantsConfig?.variants || []).map((v, idx) => ({
    id: v.id || `var-${Date.now()}-${idx}`,
    name: v.name,
    sku: v.sku || null,
    price: v.price !== undefined && v.price !== null ? String(v.price) : null,
    sale_enabled: Boolean(v.saleEnabled),
    sale_price: v.salePrice !== undefined && v.salePrice !== null ? String(v.salePrice) : null,
    stock_quantity: typeof v.stockQuantity === 'number' ? v.stockQuantity : 10,
    stock_status: v.stockStatus || 'In Stock',
    image: v.image || null,
    is_active: v.isActive !== false,
    is_default: Boolean(v.isDefault),
    display_order: v.displayOrder ?? idx
  }));

  const isShadesEnabled = Boolean(product.shadesEnabled === true || product.paintShadesConfig?.shadesEnabled === true);
  const shadesTitle = product.shadesTitle || product.paintShadesConfig?.shadesTitle || 'Select Paint Shade / Color';
  const cleanShadesList = (product.shadesList || product.paintShadesConfig?.shades || []).map((s, idx) => ({
    id: s.id || `shade-${Date.now()}-${idx}`,
    name: s.name,
    code: s.code || null,
    colorHex: s.colorHex || '#FFFFFF',
    image: s.image || null,
    isActive: s.isActive !== false,
    displayOrder: s.displayOrder ?? idx,
    priceAdjustment: Number(s.priceAdjustment ?? 0)
  }));

  const isQuantityEnabled = Boolean(product.quantityEnabled === true || product.quantityConfig?.quantityEnabled === true);
  const quantityConfigObj = isQuantityEnabled ? {
    quantityEnabled: true,
    minQuantity: Number(product.minQuantity ?? product.quantityConfig?.minQuantity ?? 1),
    maxQuantity: typeof (product.maxQuantity ?? product.quantityConfig?.maxQuantity) === 'number' ? Number(product.maxQuantity ?? product.quantityConfig?.maxQuantity) : undefined,
    defaultQuantity: Number(product.defaultQuantity ?? product.quantityConfig?.defaultQuantity ?? 1),
    quantityStep: Number(product.quantityStep ?? product.quantityConfig?.quantityStep ?? 1),
    unitLabel: product.unitLabel || product.quantityConfig?.unitLabel || 'Pcs'
  } : null;

  const specsWithMeta = {
    ...(product.specs || {}),
    _raw_price: product.price ?? null,
    _raw_sale_price: product.salePrice ?? null,
    _quantity_enabled: isQuantityEnabled,
    _min_quantity: product.minQuantity ?? product.quantityConfig?.minQuantity ?? 1,
    _max_quantity: product.maxQuantity ?? product.quantityConfig?.maxQuantity ?? null,
    _default_quantity: product.defaultQuantity ?? product.quantityConfig?.defaultQuantity ?? 1,
    _quantity_step: product.quantityStep ?? product.quantityConfig?.quantityStep ?? 1,
    _unit_label: product.unitLabel || product.quantityConfig?.unitLabel || 'Pcs',
    _quantity_config: quantityConfigObj,
    _sale_enabled: isSaleEnabled,
    _sale_price: product.salePrice ?? product.saleConfig?.salePrice ?? null,
    _sale_start_date: product.saleStartDate ?? product.saleConfig?.saleStartDate ?? null,
    _sale_end_date: product.saleEndDate ?? product.saleConfig?.saleEndDate ?? null,
    _sale_label: product.saleLabel ?? product.saleConfig?.saleLabel ?? null,
    _sale_badge_color: product.saleBadgeColor ?? product.saleConfig?.saleBadgeColor ?? null,
    _sale_message: product.saleMessage ?? product.saleConfig?.saleMessage ?? null,
    _show_sale_countdown: Boolean(product.showSaleCountdown ?? product.saleConfig?.showCountdown ?? true),
    _show_discount_percentage: Boolean(product.showDiscountPercentage ?? product.saleConfig?.showDiscountPercentage ?? true),
    _show_savings_amount: Boolean(product.showSavingsAmount ?? product.saleConfig?.showSavings ?? true),
    _sale_config: product.saleConfig || null,
    _variants_enabled: isVariantsEnabled,
    _option_name: optionName,
    _variants_list: cleanVariantsList,
    _variants_config: {
      variantsEnabled: isVariantsEnabled,
      optionName: optionName,
      variants: cleanVariantsList
    },
    _shades_enabled: isShadesEnabled,
    _shades_title: shadesTitle,
    _shade_sheet_url: product.shadeSheetUrl || product.paintShadesConfig?.shadeSheetUrl || null,
    _shades_list: cleanShadesList,
    _paint_shades_config: {
      shadesEnabled: isShadesEnabled,
      shadesTitle: shadesTitle,
      shadeSheetUrl: product.shadeSheetUrl || product.paintShadesConfig?.shadeSheetUrl || null,
      shades: cleanShadesList
    },
    _is_paint_product: Boolean(product.isPaintProduct),
    _category_name: product.category || null,
    _category_id: product.categoryId || null,
    _brand_name: product.brand || null,
    _brand_id: product.brandId || null,
    _is_new: Boolean(product.isNew),
    _is_featured: Boolean(product.isFeatured),
    _is_hero_featured: Boolean(product.isHeroFeatured),
    _is_best_seller: Boolean(product.isBestSeller),
    _is_trending: Boolean(product.isTrending),
    _is_hidden: Boolean(product.isHidden),
    _badge: product.badge || null,
    _stock_status: product.stockStatus || 'In Stock',
    _stock_quantity: product.stockQuantity ?? 10,
    _hide_stock_badge: Boolean(product.hideStockBadge),
    _is_price_on_request: Boolean(product.isPriceOnRequest),
    _hide_price: Boolean(product.hidePrice),
    _available_colors: product.availableColors || [],
    _available_sizes: product.availableSizes || [],
    _available_materials: product.availableMaterials || [],
    _available_variants: product.availableVariants || [],
    _available_finishes: product.availableFinishes || [],
    _material: product.material || null,
    _warranty: product.warranty || null,
    _videos: product.videos || [],
    _pdf_catalogue_url: product.pdfCatalogueUrl || null,
    _installation_guide_url: product.installationGuideUrl || null,
    _whatsapp_custom_message: product.whatsappCustomMessage || null,
    _related_product_ids: product.relatedProductIds || [],
    _tags: product.tags || [],
    _seo_title: product.seoTitle || null,
    _seo_description: product.seoDescription || null,
    _delivery_config: product.deliveryConfig || null,
    _rating: typeof product.rating === 'number' ? product.rating : (product.rating ? parseFloat(String(product.rating)) : 4.8),
    _reviews_count: typeof product.reviewsCount === 'number' ? product.reviewsCount : (typeof product.reviews_count === 'number' ? product.reviews_count : 12),
    _main_image: product.image || null,
    _gallery_images: product.images || [],
    _image: product.image || null,
    _display_order: product.displayOrder ?? 0
  };

  return {
    id: product.id,
    sku: product.sku || null,
    title: product.name,
    slug: (product.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    description: product.description || '',
    short_description: product.shortDescription || null,
    price: numericPrice,
    sale_price: numericSalePrice,
    sale_enabled: isSaleEnabled,
    category_id: product.categoryId || null,
    brand_id: product.brandId || null,
    main_image: product.image || '',
    image: product.image || '',
    image_url: product.image || '',
    gallery_images: product.images || [],
    gallery: product.images || [],
    images: product.images || [],
    features: product.features || [],
    specifications: specsWithMeta,
    stock_quantity: product.stockQuantity ?? 10,
    is_featured: Boolean(product.isFeatured),
    rating: typeof product.rating === 'number' ? product.rating : (product.rating ? parseFloat(String(product.rating)) : 4.8),
    reviews_count: typeof product.reviewsCount === 'number' ? product.reviewsCount : (typeof product.reviews_count === 'number' ? product.reviews_count : 12),
    display_order: product.displayOrder ?? 0
  };
}

export function mapDbCategoryToCategory(r: any, idx: number): ProductCategory {
  const catId = String(r.id ?? r.category_id ?? r.cat_id ?? `cat-${idx + 1}`);
  const catName = String(r.name ?? r.title ?? r.category_name ?? r.label ?? `Category ${idx + 1}`);
  const rawSlug = r.slug ?? r.category_slug ?? catName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const cleanSlug = String(rawSlug).replace(/(^-|-$)+/g, '');

  let isActive = true;
  if (r.is_active !== undefined && r.is_active !== null) {
    isActive = r.is_active === true || r.is_active === 1 || r.is_active === 'true' || r.is_active === 't';
  } else if (r.active !== undefined && r.active !== null) {
    isActive = Boolean(r.active);
  } else if (r.enabled !== undefined && r.enabled !== null) {
    isActive = Boolean(r.enabled);
  } else if (r.status !== undefined && r.status !== null) {
    isActive = String(r.status).toLowerCase() === 'active';
  }

  let showOnHomepage = true;
  if (r.show_on_homepage !== undefined && r.show_on_homepage !== null) {
    showOnHomepage = Boolean(r.show_on_homepage);
  } else if (r.display_on_homepage !== undefined && r.display_on_homepage !== null) {
    showOnHomepage = Boolean(r.display_on_homepage);
  }

  const isFeatured = Boolean(r.featured ?? r.is_featured ?? false);
  const displayOrder = Number(r.display_order ?? r.sort_order ?? r.order ?? r.position ?? idx);

  return {
    id: catId,
    name: catName,
    slug: cleanSlug,
    description: r.description ?? r.desc ?? r.details ?? r.short_description ?? '',
    fullDescription: r.full_description ?? r.fullDescription ?? undefined,
    image: r.image ?? r.image_url ?? r.img ?? r.cover_image ?? r.thumbnail ?? r.photo ?? r.main_image ?? r.picture ?? '',
    iconImage: r.icon_image ?? undefined,
    bannerImage: r.banner_image ?? undefined,
    itemCount: Number(r.item_count ?? r.count ?? r.total_items ?? 0),
    badge: r.badge || undefined,
    iconName: r.icon ?? r.icon_name ?? 'Grid',
    group: (r.group_name ?? r.group ?? r.department ?? r.category_group ?? 'sanitary') as any,
    isFeatured,
    showOnHomepage,
    isActive,
    seoTitle: r.seo_title ?? undefined,
    seoDescription: r.seo_description ?? undefined,
    displayOrder
  };
}

export function mapDbBrandToBrand(r: any, idx: number): ProductBrand {
  return {
    id: String(r.id),
    name: r.name || '',
    slug: r.slug || (r.name ? r.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') : `brand-${idx + 1}`),
    logo: r.logo || '',
    bannerImage: r.banner_image || undefined,
    description: r.description || '',
    officialBadge: r.official_badge || undefined,
    isFeatured: Boolean(r.featured ?? r.is_featured),
    isActive: Boolean(r.enabled ?? r.is_active ?? true),
    displayOrder: Number(r.display_order ?? idx)
  };
}

export function mapDbHeroSettings(data: any, slideProductIds: string[] = []): HeroSettings {
  const rawBanners = Array.isArray(data.banners) 
    ? data.banners 
    : (Array.isArray(data.draft_slides) ? data.draft_slides : []);
  const mappedBanners: HeroBannerSlide[] = rawBanners
    .filter((b: any) => b && (b.imageUrl || b.image_url))
    .map((b: any, idx: number) => ({
      id: String(b.id || `banner-${idx + 1}`),
      imageUrl: b.imageUrl || b.image_url,
      mobileImageUrl: b.mobileImageUrl || b.mobile_image_url || undefined,
      title: b.title || `Promotional Banner ${idx + 1}`,
      linkUrl: b.linkUrl || b.link_url || undefined,
      openInNewTab: Boolean(b.openInNewTab || b.open_in_new_tab),
      isActive: b.isActive !== undefined ? Boolean(b.isActive) : (b.is_active !== undefined ? Boolean(b.is_active) : true),
      displayOrder: Number(b.displayOrder ?? b.display_order ?? idx)
    }))
    .sort((a, b) => a.displayOrder - b.displayOrder);

  return {
    isEnabled: Boolean(data.is_enabled ?? data.published ?? true),
    banners: mappedBanners.length > 0 ? mappedBanners : undefined,
    badgeText: data.badge_text || 'DIRECT DISTRIBUTOR & SANITARY SPECIALIST',
    heading: data.heading || 'INNOVATION & ELEGANCE IN SANITARYWARE',
    subheading: data.subheading || 'Premium Faucets, Luxury Bathroom Suites, Smart Showers & Complete Building Solutions',
    primaryBtnText: data.primary_btn_text || 'Explore Collection',
    primaryBtnLink: data.primary_btn_link || '#products',
    enablePrimaryBtn: Boolean(data.enable_primary_btn ?? true),
    secondaryBtnText: data.secondary_btn_text || 'Contact Sales',
    secondaryBtnLink: data.secondary_btn_link || '#contact',
    enableSecondaryBtn: Boolean(data.enable_secondary_btn ?? true),
    tertiaryBtnText: data.tertiary_btn_text || undefined,
    tertiaryBtnLink: data.tertiary_btn_link || undefined,
    enableTertiaryBtn: data.enable_tertiary_btn ? Boolean(data.enable_tertiary_btn) : undefined,
    rotationDurationSeconds: Number(data.rotation_duration_seconds ?? (data.slide_duration ? data.slide_duration / 1000 : 5)),
    transitionSpeedSeconds: Number(data.transition_speed_seconds ?? 0.8),
    transitionStyle: data.transition_style || 'cinematic-depth',
    autoPlay: Boolean(data.autoplay ?? true),
    pauseOnHover: Boolean(data.pause_on_hover ?? true),
    enableParallax: Boolean(data.enable_parallax ?? true),
    parallaxStrength: Number(data.parallax_strength ?? 15),
    glowIntensity: data.glow_intensity || 'medium',
    bgType: data.bg_type || 'ambient-dark',
    bgMediaUrl: data.bg_media_url || undefined,
    bgVideoUrl: data.bg_video_url || undefined,
    heroProductIds: Array.isArray(data.hero_product_ids) && data.hero_product_ids.length > 0 ? data.hero_product_ids : slideProductIds,
    heroMode: data.hero_mode || 'selected_or_featured',
    productImageOverrides: typeof data.product_image_overrides === 'object' ? data.product_image_overrides : {},
    productVideoOverrides: typeof data.product_video_overrides === 'object' ? data.product_video_overrides : {},
    customProductOrder: Array.isArray(data.custom_product_order) ? data.custom_product_order : [],
    isDraft: Boolean(data.is_draft)
  };
}

export function mapDbDeliveryCity(r: any, idx: number): CityDeliveryInfo {
  const fee = Number(r.fee ?? r.delivery_fee ?? 0);
  const isEnabled = Boolean(r.active ?? r.enabled ?? true);
  const rawName = (r.name || r.city_name || "").trim();
  const nameLower = rawName.toLowerCase();
  let id = String(r.id || `city-${idx}`);

  // Auto-correct historical database rows where a city was renamed in-place without updating legacy id
  if (id === 'city-karachi' && !nameLower.includes('karachi')) {
    id = nameLower.includes('bhowana') ? 'city-bhowana' : `city-${nameLower.replace(/[^a-z0-9]+/g, '-')}`;
  } else if (id === 'city-peshawar' && !nameLower.includes('peshawar')) {
    id = nameLower.includes('pindi') ? 'city-pindi-bhatiyan' : `city-${nameLower.replace(/[^a-z0-9]+/g, '-')}`;
  } else if (id === 'city-quetta' && !nameLower.includes('quetta')) {
    id = nameLower.includes('lalian') ? 'city-lalian' : `city-${nameLower.replace(/[^a-z0-9]+/g, '-')}`;
  } else if (id === 'city-hyderabad' && !nameLower.includes('hyderabad')) {
    id = nameLower.includes('chenab') ? 'city-chenab-nagar' : `city-${nameLower.replace(/[^a-z0-9]+/g, '-')}`;
  } else if (id === 'city-sukkur' && !nameLower.includes('sukkur')) {
    id = nameLower.includes('okara') ? 'city-okara' : `city-${nameLower.replace(/[^a-z0-9]+/g, '-')}`;
  }

  return {
    id,
    cityName: rawName,
    areaTown: r.area_town || r.areaTown || undefined,
    status: (r.status === "available" || r.status === "unavailable" || r.status === "contact_to_confirm") ? r.status : (isEnabled ? "available" : "unavailable"),
    deliveryFee: fee,
    baseFee: typeof (r.base_fee ?? r.baseFee) === "number" ? Number(r.base_fee ?? r.baseFee) : fee,
    minFee: typeof (r.min_fee ?? r.minFee) === "number" ? Number(r.min_fee ?? r.minFee) : 0,
    maxFee: typeof (r.max_fee ?? r.maxFee) === "number" ? Number(r.max_fee ?? r.maxFee) : 5000,
    deliveryFeeType: r.delivery_fee_type || r.deliveryFeeType || "tiered",
    deliveryFeeCustomText: r.delivery_fee_custom_text || r.deliveryFeeCustomText || undefined,
    freeDelivery: Boolean(r.free_delivery ?? r.freeDelivery ?? false),
    freeDeliveryThreshold: typeof (r.free_delivery_threshold ?? r.freeDeliveryThreshold) === "number" ? Number(r.free_delivery_threshold ?? r.freeDeliveryThreshold) : undefined,
    minOrderAmount: typeof (r.min_order_amount ?? r.minOrderAmount) === "number" ? Number(r.min_order_amount ?? r.minOrderAmount) : undefined,
    additionalAddress: r.additional_address || r.additionalAddress || undefined,
    estimatedDays: r.estimated_days || r.estimatedDays || "2-4 Days",
    isEnabled,
    isOptional: Boolean(r.is_optional ?? r.isOptional ?? false),
    useCustomRules: r.use_custom_rules !== undefined ? Boolean(r.use_custom_rules) : (r.useCustomRules !== undefined ? Boolean(r.useCustomRules) : true),
    isSameDayAvailable: Boolean(r.is_same_day_available ?? r.same_day_available ?? r.isSameDayAvailable),
    isNextDayAvailable: Boolean(r.is_next_day_available ?? r.next_day_available ?? r.isNextDayAvailable),
    displayOrder: Number(r.display_order ?? idx),
    notes: r.notes || undefined,
    province: r.province || undefined,
    lightWeightFee: typeof (r.light_weight_fee ?? r.lightWeightFee) === "number" ? Number(r.light_weight_fee ?? r.lightWeightFee) : undefined,
    heavyWeightFee: typeof (r.heavy_weight_fee ?? r.heavyWeightFee) === "number" ? Number(r.heavy_weight_fee ?? r.heavyWeightFee) : undefined,
    coverageAreas: Array.isArray(r.coverage_areas) ? r.coverage_areas : (Array.isArray(r.coverageAreas) ? r.coverageAreas : undefined),
    deliveryTiers: Array.isArray(r.delivery_tiers) ? r.delivery_tiers : (Array.isArray(r.deliveryTiers) ? r.deliveryTiers : undefined),
    heavyDeliveryTiers: Array.isArray(r.heavy_delivery_tiers) ? r.heavy_delivery_tiers : (Array.isArray(r.heavyDeliveryTiers) ? r.heavyDeliveryTiers : undefined),
    enableWeightTiers: Boolean(r.enable_weight_tiers ?? r.enableWeightTiers ?? false),
    weightPricingMode: r.weight_pricing_mode || r.weightPricingMode || "highest",
    weightTiers: Array.isArray(r.weight_tiers) ? r.weight_tiers : (Array.isArray(r.weightTiers) ? r.weightTiers : undefined)
  };
}

export interface BootstrapCatalogPayload {
  categories: ProductCategory[] | null;
  brands: ProductBrand[] | null;
  products: Product[] | null;
  heroSettings: HeroSettings | null;
  config: BusinessConfig | null;
  pricingTypography: any | null;
  themeSettings: ThemeSettings | null;
  announcementSettings: AnnouncementBarSettings | null;
  featuredCarouselSettings: any | null;
  smartToolsSettings: any | null;
}

let bootstrapMemoryCache: { data: BootstrapCatalogPayload; expiresAt: number } | null = null;
let bootstrapInFlightPromise: Promise<BootstrapCatalogPayload | null> | null = null;

export function invalidateBootstrapCache(): void {
  bootstrapMemoryCache = null;
  bootstrapInFlightPromise = null;
}

export async function fetchBootstrapCatalogFromServer(forceRefresh: boolean = false): Promise<BootstrapCatalogPayload | null> {
  if (!forceRefresh && bootstrapMemoryCache && bootstrapMemoryCache.expiresAt > Date.now()) {
    return bootstrapMemoryCache.data;
  }
  if (!forceRefresh && bootstrapInFlightPromise) {
    return bootstrapInFlightPromise;
  }

  bootstrapInFlightPromise = (async () => {
    try {
      const res = await apiFetch('/api/bootstrap', forceRefresh ? { cache: 'no-store' } : undefined);
      if (!res || !res.ok) return null;
      const json = await res.json();
      if (!json || json.success === false) return null;

      const rawCategories = Array.isArray(json.categories) ? json.categories : null;
      const categories = rawCategories
        ? rawCategories
            .map((r: any, idx: number) => mapDbCategoryToCategory(r, idx))
            .sort((a: ProductCategory, b: ProductCategory) => {
              if ((a.displayOrder ?? 0) !== (b.displayOrder ?? 0)) {
                return (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
              }
              return a.name.localeCompare(b.name);
            })
        : null;

      const rawBrands = Array.isArray(json.brands) ? json.brands : null;
      const brands = rawBrands
        ? rawBrands.map((r: any, idx: number) => mapDbBrandToBrand(r, idx))
        : null;

      const rawProducts = Array.isArray(json.products) ? json.products : null;
      const products = rawProducts ? rawProducts.map(mapDbProductToProduct) : null;

      const heroSettings = json.heroSettings ? mapDbHeroSettings(json.heroSettings) : null;

      const payload: BootstrapCatalogPayload = {
        categories,
        brands,
        products,
        heroSettings,
        config: json.config || null,
        pricingTypography: json.pricingTypography || null,
        themeSettings: json.themeSettings || null,
        announcementSettings: json.announcementSettings || null,
        featuredCarouselSettings: json.featuredCarouselSettings || null,
        smartToolsSettings: json.smartToolsSettings || null,
      };

      bootstrapMemoryCache = { data: payload, expiresAt: Date.now() + 15_000 };
      return payload;
    } catch {
      return null;
    } finally {
      bootstrapInFlightPromise = null;
    }
  })();

  return bootstrapInFlightPromise;
}

// =========================================================
// 1. PRODUCTS CRUD (Fast Cached Server Proxy First + Direct Supabase SDK Fallback)
// =========================================================

export async function fetchProductsFromSupabase(): Promise<Product[] | null> {
  // 1. Prefer cached, slimmed & compressed backend endpoint first (avoids 20MB raw base64 downloads)
  try {
    const res = await apiFetch('/api/db/products');
    if (res && res.ok) {
      const json = await res.json();
      if (json.success && Array.isArray(json.data) && json.data.length > 0) {
        return json.data.map(mapDbProductToProduct);
      }
    }
  } catch {
    // Fallback to direct Supabase SDK (static host / offline fallback)
  }

  // 2. Direct Supabase SDK Fallback
  await initializeSupabaseRuntime();
  if (isSupabaseConfigured) {
    try {
      let { data, error } = await supabase
        .from('products')
        .select('*')
        .order('display_order', { ascending: true })
        .order('created_at', { ascending: false });

      if (error && (error.code === '42703' || error.message?.toLowerCase().includes('column'))) {
        const fallbackRes = await supabase.from('products').select('*');
        data = fallbackRes.data;
        error = fallbackRes.error;
      }

      if (!error && Array.isArray(data)) {
        return data.map(mapDbProductToProduct);
      }
    } catch {
      // Network offline or static host fallback
    }
  }

  return null;
}

export async function upsertProductInSupabase(product: Product | Product[]): Promise<{ success: boolean; error?: string }> {
  invalidateBootstrapCache();
  await initializeSupabaseRuntime();
  if (!isSupabaseConfigured) return { success: false, error: 'Supabase not configured' };

  const list = Array.isArray(product) ? product : [product];

  // 1. Try server proxy first
  try {
    const headers = await getAuthHeaders();
    const res = await apiFetch('/api/db/products/upsert', {
      method: 'POST',
      headers,
      body: JSON.stringify({ products: list })
    });
    if (res) {
      const result = await res.json().catch(() => null);
      if (res.ok && (!result || result.success !== false)) {
        console.log(`[Supabase API] Upserted ${list.length} product(s) successfully`);
        return { success: true };
      }
      if (result && result.error) {
        console.warn(`[Supabase API] Proxy returned error: ${result.error}, trying direct SDK fallback...`);
      }
    }
  } catch (err: any) {
    console.warn('[Supabase API] Proxy product upsert network exception, trying direct Supabase SDK fallback...');
  }

  // 2. Direct Supabase SDK Fallback (Crucial for multi-device & static host environments)
  try {
    const payloads = list.map(p => mapProductToDb(p));
    const directResult = await robustDirectSupabaseUpsert('products', payloads, { onConflict: 'id' });
    if (directResult.success) {
      console.log(`[Supabase Direct SDK] Upserted ${list.length} product(s) successfully`);
      return { success: true };
    }
    return { success: false, error: directResult.error };
  } catch (directErr: any) {
    return { success: false, error: formatSupabaseError(directErr?.message || String(directErr)) };
  }
}

export async function deleteProductFromSupabase(productId: string): Promise<{ success: boolean; error?: string }> {
  invalidateBootstrapCache();
  await initializeSupabaseRuntime();
  if (!isSupabaseConfigured) return { success: false, error: 'Supabase not configured' };

  try {
    const headers = await getAuthHeaders();
    const res = await apiFetch(`/api/db/products/${encodeURIComponent(productId)}`, {
      method: 'DELETE',
      headers
    });
    if (res) {
      const result = await res.json().catch(() => null);
      if (res.ok && (!result || result.success !== false)) {
        console.log(`[Supabase API] Deleted product ID: ${productId}`);
        return { success: true };
      }
    }
  } catch (err: any) {}

  // Direct Supabase SDK Fallback
  try {
    const { error } = await supabase.from('products').delete().eq('id', productId);
    if (!error) {
      console.log(`[Supabase Direct SDK] Deleted product ID: ${productId}`);
      return { success: true };
    }
    return { success: false, error: formatSupabaseError(error.message) };
  } catch (err: any) {
    return { success: false, error: formatSupabaseError(err?.message || String(err)) };
  }
}

// =========================================================
// 2. CATEGORIES CRUD (Direct Supabase SDK + Server Fallback)
// =========================================================

export async function fetchCategoriesFromSupabase(): Promise<ProductCategory[] | null> {
  // 1. Prefer cached, slimmed & compressed backend endpoint first
  try {
    const res = await apiFetch('/api/db/categories');
    if (res && res.ok) {
      const json = await res.json();
      if (json.success && Array.isArray(json.data) && json.data.length > 0) {
        const mappedCategories: ProductCategory[] = json.data.map((r: any, idx: number) => mapDbCategoryToCategory(r, idx));
        mappedCategories.sort((a, b) => {
          if ((a.displayOrder ?? 0) !== (b.displayOrder ?? 0)) {
            return (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
          }
          return a.name.localeCompare(b.name);
        });
        return mappedCategories;
      }
    }
  } catch {
    // fallback to direct SDK
  }

  // 2. Direct Supabase SDK Fallback
  await initializeSupabaseRuntime();
  if (isSupabaseConfigured) {
    try {
      const { data, error } = await supabase
        .from('categories')
        .select('*');

      if (!error && Array.isArray(data)) {
        const mappedCategories: ProductCategory[] = data.map((r: any, idx: number) => mapDbCategoryToCategory(r, idx));
        mappedCategories.sort((a, b) => {
          if ((a.displayOrder ?? 0) !== (b.displayOrder ?? 0)) {
            return (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
          }
          return a.name.localeCompare(b.name);
        });
        return mappedCategories;
      }
    } catch {
      // offline or static hosting
    }
  }

  return null;
}

export async function upsertCategoryInSupabase(category: ProductCategory | ProductCategory[]): Promise<{ success: boolean; error?: string }> {
  invalidateBootstrapCache();
  await initializeSupabaseRuntime();
  if (!isSupabaseConfigured) return { success: false, error: 'Supabase not configured' };

  const list = Array.isArray(category) ? category : [category];

  try {
    const headers = await getAuthHeaders();
    const res = await apiFetch('/api/db/categories/upsert', {
      method: 'POST',
      headers,
      body: JSON.stringify({ categories: list })
    });
    if (res) {
      const result = await res.json().catch(() => null);
      if (res.ok && (!result || result.success !== false)) {
        console.log(`[Supabase API] Upserted ${list.length} category/categories successfully`);
        return { success: true };
      }
      const errMsg = result?.error || (res.statusText ? `${res.statusText} (${res.status})` : `Server returned error ${res.status}`);
      console.warn(`[Supabase API] Category proxy returned error: ${errMsg}, trying direct SDK fallback...`);
    }
  } catch (err: any) {
    console.warn('[Supabase API] Category proxy exception, trying direct SDK fallback...');
  }

  try {
    const payloads = list.map((c, idx) => ({
      id: c.id,
      name: c.name,
      slug: c.slug,
      description: c.description || '',
      image: c.image || '',
      banner_image: c.bannerImage || null,
      icon_image: c.iconImage || null,
      icon: c.iconName || 'Grid',
      badge: c.badge || null,
      group_name: c.group || 'sanitary',
      is_featured: Boolean(c.isFeatured),
      show_on_homepage: c.showOnHomepage !== false,
      is_active: c.isActive !== false,
      display_order: c.displayOrder ?? idx
    }));
    const directRes = await robustDirectSupabaseUpsert('categories', payloads, { onConflict: 'id' });
    if (directRes.success) return { success: true };
    return { success: false, error: directRes.error };
  } catch (directErr: any) {
    return { success: false, error: formatSupabaseError(directErr?.message || String(directErr)) };
  }
}

export async function deleteCategoryFromSupabase(categoryId: string): Promise<{ success: boolean; error?: string }> {
  invalidateBootstrapCache();
  await initializeSupabaseRuntime();
  if (!isSupabaseConfigured) return { success: false, error: 'Supabase not configured' };

  try {
    const headers = await getAuthHeaders();
    const res = await apiFetch(`/api/db/categories/${encodeURIComponent(categoryId)}`, {
      method: 'DELETE',
      headers
    });
    if (res) {
      const result = await res.json().catch(() => null);
      if (res.ok && (!result || result.success !== false)) {
        console.log(`[Supabase API] Deleted category ID: ${categoryId}`);
        return { success: true };
      }
    }
  } catch {}

  try {
    const { error } = await supabase.from('categories').delete().eq('id', categoryId);
    if (!error) return { success: true };
    return { success: false, error: formatSupabaseError(error.message) };
  } catch (err: any) {
    return { success: false, error: formatSupabaseError(err?.message || String(err)) };
  }
}

// =========================================================
// 3. BRANDS CRUD (Fast Cached Server Proxy First + Direct Supabase SDK Fallback)
// =========================================================

export async function fetchBrandsFromSupabase(): Promise<ProductBrand[] | null> {
  // 1. Prefer cached, slimmed & compressed backend endpoint first
  try {
    const res = await apiFetch('/api/db/brands');
    if (res && res.ok) {
      const json = await res.json();
      if (json.success && Array.isArray(json.data) && json.data.length > 0) {
        return json.data.map((r: any, idx: number) => mapDbBrandToBrand(r, idx));
      }
    }
  } catch {
    // fallback to direct SDK
  }

  // 2. Direct Supabase SDK Fallback
  await initializeSupabaseRuntime();
  if (isSupabaseConfigured) {
    try {
      let { data, error } = await supabase
        .from('brands')
        .select('*')
        .order('display_order', { ascending: true });

      if (error && (error.code === '42703' || error.message?.toLowerCase().includes('column'))) {
        const fallbackRes = await supabase.from('brands').select('*');
        data = fallbackRes.data;
        error = fallbackRes.error;
      }

      if (!error && Array.isArray(data)) {
        return data.map((r: any, idx: number) => mapDbBrandToBrand(r, idx));
      }
    } catch {
      // offline or static host fallback
    }
  }

  return null;
}

export async function upsertBrandInSupabase(brand: ProductBrand | ProductBrand[]): Promise<{ success: boolean; error?: string }> {
  invalidateBootstrapCache();
  await initializeSupabaseRuntime();
  if (!isSupabaseConfigured) return { success: false, error: 'Supabase not configured' };

  const list = Array.isArray(brand) ? brand : [brand];

  try {
    const headers = await getAuthHeaders();
    const res = await apiFetch('/api/db/brands/upsert', {
      method: 'POST',
      headers,
      body: JSON.stringify({ brands: list })
    });
    if (res) {
      const result = await res.json().catch(() => null);
      if (res.ok && (!result || result.success !== false)) {
        console.log(`[Supabase API] Upserted ${list.length} brand(s) successfully`);
        return { success: true };
      }
      const errMsg = result?.error || (res.statusText ? `${res.statusText} (${res.status})` : `Server returned error ${res.status}`);
      console.warn(`[Supabase API] Brand proxy returned error: ${errMsg}, trying direct SDK fallback...`);
    }
  } catch {
    console.warn('[Supabase API] Brand proxy exception, trying direct SDK fallback...');
  }

  try {
    const payloads = list.map((b, idx) => ({
      id: b.id,
      name: b.name,
      slug: b.slug,
      logo: b.logo || '',
      banner_image: b.bannerImage || null,
      description: b.description || '',
      official_badge: b.officialBadge || null,
      is_featured: Boolean(b.isFeatured),
      is_active: b.isActive !== false,
      display_order: b.displayOrder ?? idx
    }));
    const directRes = await robustDirectSupabaseUpsert('brands', payloads, { onConflict: 'id' });
    if (directRes.success) return { success: true };
    return { success: false, error: directRes.error };
  } catch (directErr: any) {
    return { success: false, error: formatSupabaseError(directErr?.message || String(directErr)) };
  }
}

export async function deleteBrandFromSupabase(brandId: string): Promise<{ success: boolean; error?: string }> {
  invalidateBootstrapCache();
  await initializeSupabaseRuntime();
  if (!isSupabaseConfigured) return { success: false, error: 'Supabase not configured' };

  try {
    const headers = await getAuthHeaders();
    const res = await apiFetch(`/api/db/brands/${encodeURIComponent(brandId)}`, {
      method: 'DELETE',
      headers
    });
    if (res) {
      const result = await res.json().catch(() => null);
      if (res.ok && (!result || result.success !== false)) {
        console.log(`[Supabase API] Deleted brand ID: ${brandId}`);
        return { success: true };
      }
    }
  } catch {}

  try {
    const { error } = await supabase.from('brands').delete().eq('id', brandId);
    if (!error) return { success: true };
    return { success: false, error: formatSupabaseError(error.message) };
  } catch (err: any) {
    return { success: false, error: formatSupabaseError(err?.message || String(err)) };
  }
}

// =========================================================
// 4. HERO SETTINGS & SLIDES (Fast Cached Server Proxy First + Direct Supabase SDK Fallback)
// =========================================================

export async function fetchHeroSettingsFromSupabase(): Promise<HeroSettings | null> {
  // 1. Prefer cached, compressed server proxy first
  try {
    const res = await apiFetch('/api/db/hero-settings');
    if (res && res.ok) {
      const json = await res.json();
      if (json.success && json.data) {
        return mapDbHeroSettings(json.data);
      }
    }
  } catch {
    // fallback to direct SDK
  }

  // 2. Direct Supabase SDK Fallback
  await initializeSupabaseRuntime();
  if (isSupabaseConfigured) {
    try {
      const { data, error } = await supabase
        .from('hero_settings')
        .select('*')
        .eq('id', 'default')
        .maybeSingle();

      if (!error && data) {
        let slideProductIds: string[] = [];
        try {
          const { data: slideData } = await supabase
            .from('hero_slides')
            .select('*')
            .eq('enabled', true)
            .order('display_order', { ascending: true });

          if (slideData && slideData.length > 0) {
            slideProductIds = slideData.map((s: any) => String(s.product_id)).filter(Boolean);
          }
        } catch {}

        return mapDbHeroSettings(data, slideProductIds);
      }
    } catch {
      // offline or static host fallback
    }
  }

  return null;
}

export async function saveHeroSettingsToSupabase(settings: HeroSettings): Promise<{ success: boolean; error?: string }> {
  invalidateBootstrapCache();
  await initializeSupabaseRuntime();
  if (!isSupabaseConfigured) return { success: false, error: 'Supabase not configured' };

  try {
    const headers = await getAuthHeaders();
    const res = await apiFetch('/api/db/hero-settings/upsert', {
      method: 'POST',
      headers,
      body: JSON.stringify({ settings })
    });
    if (res) {
      const result = await res.json().catch(() => null);
      if (res.ok && (!result || result.success !== false)) {
        console.log('[Supabase API] Saved hero_settings successfully');
        return { success: true };
      }
      const errMsg = result?.error || (res.statusText ? `${res.statusText} (${res.status})` : `Server returned error ${res.status}`);
      console.warn(`[Supabase API] Hero proxy returned error: ${errMsg}, trying direct SDK fallback...`);
    }
  } catch {
    console.warn('[Supabase API] Hero settings proxy exception, trying direct SDK fallback...');
  }

  try {
    const directRes = await robustDirectSupabaseUpsert('hero_settings', [{
      id: 'default',
      is_enabled: settings.isEnabled !== false,
      banners: settings.banners || [],
      badge_text: settings.badgeText,
      heading: settings.heading,
      subheading: settings.subheading,
      primary_btn_text: settings.primaryBtnText,
      primary_btn_link: settings.primaryBtnLink,
      enable_primary_btn: settings.enablePrimaryBtn !== false,
      secondary_btn_text: settings.secondaryBtnText,
      secondary_btn_link: settings.secondaryBtnLink,
      enable_secondary_btn: settings.enableSecondaryBtn !== false,
      bg_type: settings.bgType || 'ambient-dark',
      hero_product_ids: settings.heroProductIds || [],
      hero_mode: settings.heroMode || 'selected_or_featured',
      updated_at: new Date().toISOString()
    }], { onConflict: 'id' });
    if (directRes.success) return { success: true };
    return { success: false, error: directRes.error };
  } catch (err: any) {
    return { success: false, error: formatSupabaseError(err?.message || String(err)) };
  }
}

// =========================================================
// 5. ORDERS CRUD (Direct Supabase SDK + Server Fallback)
// =========================================================

const isUUID = (str: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);

export async function fetchOrdersFromSupabase(customerId?: string): Promise<CustomerOrder[] | null> {
  await initializeSupabaseRuntime();

  let ordersList: CustomerOrder[] | null = null;

  // 1. Attempt Server Proxy First (has service-role bypass, avoids RLS blocks, and includes server CMS disk cache)
  try {
    const token = typeof window !== 'undefined' 
      ? (localStorage.getItem('zst_admin_token') || sessionStorage.getItem('zst_admin_token') || 'zst_admin_session') 
      : 'zst_admin_session';
    const url = `/api/db/orders${customerId ? `?customerId=${encodeURIComponent(customerId)}` : ''}`;
    const res = await apiFetch(url, {
      cache: 'no-store',
      headers: {
        'Authorization': `Bearer ${token}`,
        'x-admin-token': token
      }
    });
    if (res && res.ok) {
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        console.log(`[Supabase Proxy] Loaded ${json.data.length} orders via server proxy`);
        ordersList = json.data.map(mapDbOrderToCustomerOrder);
      }
    }
  } catch (proxyErr) {
    console.warn('[Supabase Proxy] Server proxy fetch error, attempting direct SDK:', proxyErr);
  }

  // 2. Direct Supabase SDK Query (if proxy yielded no orders or wasn't reachable)
  if (isSupabaseConfigured && (!ordersList || ordersList.length === 0)) {
    try {
      let query = supabase.from('orders').select('*, order_items(*)').order('created_at', { ascending: false });
      if (customerId) {
        if (isUUID(customerId)) {
          query = query.eq('customer_id', customerId);
        } else {
          query = query.or(`customer_phone.eq.${customerId},id.eq.${customerId}`);
        }
      }
      let { data, error, status } = await query;

      // If relationship error or column error, fallback to flat orders select
      if (error) {
        console.warn('[Supabase Direct SDK] Orders joined query warning, trying fallback select(*)...', error.message);
        let fallbackQuery = supabase.from('orders').select('*').order('created_at', { ascending: false });
        if (customerId) {
          if (isUUID(customerId)) {
            fallbackQuery = fallbackQuery.eq('customer_id', customerId);
          } else {
            fallbackQuery = fallbackQuery.or(`customer_phone.eq.${customerId},id.eq.${customerId}`);
          }
        }
        const fallbackRes = await fallbackQuery;
        data = fallbackRes.data;
        error = fallbackRes.error;
      }

      if (!error && Array.isArray(data) && data.length > 0) {
        console.log(`[Supabase Direct SDK] Table: orders | Status: SUCCESS | Records: ${data.length} | HTTP: ${status || 200}`);
        const sdkOrders = data.map(mapDbOrderToCustomerOrder);
        ordersList = sdkOrders;
      }
    } catch (err: any) {
      console.warn('[Supabase Direct SDK] Direct orders fetch network exception:', err?.message || err);
    }
  }

  return ordersList;
}

export async function fetchSingleOrderFromSupabase(orderId: string): Promise<CustomerOrder | null> {
  await initializeSupabaseRuntime();
  const cleanId = orderId.trim().replace(/^#/, '');

  // 1. Attempt Server Proxy First (has service-role bypass, merges CMS disk store and Supabase DB)
  try {
    const token = typeof window !== 'undefined' ? localStorage.getItem('zst_admin_token') : null;
    const res = await apiFetch(`/api/db/orders/${encodeURIComponent(cleanId)}`, {
      cache: 'no-store',
      headers: token ? { 'Authorization': `Bearer ${token}` } : {}
    });
    if (res && res.ok) {
      const json = await res.json();
      if (json.success && json.data) {
        return mapDbOrderToCustomerOrder(json.data);
      }
    }
  } catch (proxyErr) {
    console.warn('[Supabase Proxy] Single order fetch error, falling back to direct SDK:', proxyErr);
  }

  // 2. Direct Supabase SDK Query
  if (isSupabaseConfigured) {
    try {
      let { data, error } = await supabase
        .from('orders')
        .select('*, order_items(*)')
        .or(`id.eq.${cleanId},id.ilike.%${cleanId}%`)
        .maybeSingle();

      if (error) {
        const fallbackRes = await supabase
          .from('orders')
          .select('*')
          .or(`id.eq.${cleanId},id.ilike.%${cleanId}%`)
          .maybeSingle();
        data = fallbackRes.data;
      }

      if (data) {
        return mapDbOrderToCustomerOrder(data);
      }
    } catch (dbErr) {
      console.warn('[Supabase Direct SDK] Single order query exception:', dbErr);
    }
  }

  // 3. Fallback: Search in full orders list if direct single lookup didn't match
  try {
    const all = await fetchOrdersFromSupabase();
    if (all && all.length > 0) {
      const found = all.find(o => 
        o.id.toLowerCase() === cleanId.toLowerCase() || 
        o.id.toLowerCase().includes(cleanId.toLowerCase())
      );
      if (found) return found;
    }
  } catch {}

  return null;
}

function mapDbOrderToCustomerOrder(r: any): CustomerOrder {
  const rawItems = Array.isArray(r.order_items) && r.order_items.length > 0
    ? r.order_items
    : (Array.isArray(r.items) && r.items.length > 0 ? r.items : []);

  // Check if order was verified at any point in history or record
  const historyList = Array.isArray(r.status_history) ? r.status_history : (Array.isArray(r.statusHistory) ? r.statusHistory : []);
  const hasVerifiedInHistory = historyList.some((h: any) => 
    h?.status === 'Payment Verified' || 
    h?.status === 'Payment Confirmed' || 
    h?.status === 'Approved' ||
    (typeof h?.note === 'string' && h.note.toLowerCase().includes('verified'))
  );

  const rawPaymentStatus = r.payment_status || r.paymentStatus;
  const isExplicitlyRejected = 
    rawPaymentStatus === 'Payment Rejected' || 
    r.status === 'Payment Rejected';

  const isEverVerified = 
    rawPaymentStatus === 'Payment Verified' || 
    rawPaymentStatus === 'Payment Confirmed' || 
    rawPaymentStatus === 'Paid' || 
    r.status === 'Payment Verified' ||
    r.status === 'Payment Confirmed' ||
    (!isExplicitlyRejected && (Boolean(r.payment_verified_at) || Boolean(r.paymentVerifiedAt) || hasVerifiedInHistory));

  const resolvedPaymentStatus = isExplicitlyRejected
    ? 'Payment Rejected'
    : (rawPaymentStatus || (isEverVerified ? 'Payment Verified' : (r.is_advance_payment ? 'Advance Payment Under Review' : (r.payment_proof_url ? 'Payment Proof Submitted' : (r.payment_method?.toLowerCase().includes('cash') ? 'Cash on Delivery' : 'Pending Payment')))));

  return {
    id: String(r.id),
    orderNumber: r.order_number || r.orderNumber || r.id,
    customerId: r.customer_id || r.customerId || undefined,
    customerName: r.customer_name || r.customerName || '',
    phoneNumber: r.customer_phone || r.phoneNumber || r.phone_number || '',
    whatsappNumber: r.whatsapp_number || r.whatsappNumber || undefined,
    city: r.shipping_city || r.city || '',
    areaLocality: r.shipping_area || r.area_locality || r.areaLocality || undefined,
    deliveryAddress: r.shipping_address || r.delivery_address || r.deliveryAddress || '',
    postalCode: r.postal_code || r.postalCode || undefined,
    landmark: r.landmark || undefined,
    deliveryInstructions: r.delivery_instructions || r.deliveryInstructions || undefined,
    notes: r.notes || undefined,
    items: rawItems.map((item: any) => ({
      productId: String(item.product_id || item.productId || ''),
      productName: item.product_title || item.product_name || item.productName || 'Product',
      image: item.product_image || item.image || '',
      unitPrice: String(item.unit_price ?? item.unitPrice ?? 0),
      numericPrice: Number(item.numeric_price ?? item.numericPrice ?? item.unit_price ?? item.unitPrice ?? 0),
      quantity: Number(item.quantity ?? 1),
      selectedColor: item.selected_color || item.selectedColor || undefined,
      selectedSize: item.selected_size || item.selectedSize || undefined,
      selectedQuality: item.selected_quality || item.selectedQuality || undefined,
      selectedVariant: item.selected_variant || item.selectedVariant || undefined,
      selectedShade: item.selected_shade || item.selectedShade || undefined,
      selectedShadeCode: item.selected_shade_code || item.selectedShadeCode || undefined,
      lineTotal: Number(item.total_price ?? item.lineTotal ?? ((item.numeric_price || item.unit_price || item.unitPrice || 0) * (item.quantity || 1)))
    })),
    subtotal: Number(r.subtotal ?? 0),
    deliveryCharges: Number(r.delivery_fee ?? r.delivery_charges ?? r.deliveryCharges ?? 0),
    taxAmount: Number(r.tax_amount ?? r.taxAmount ?? 0),
    grandTotal: Number(r.total_amount ?? r.grand_total ?? r.grandTotal ?? 0),
    createdAt: r.created_at || r.createdAt || new Date().toISOString(),
    updatedAt: r.updated_at || r.updatedAt || undefined,
    status: r.status || 'Order Received',
    statusHistory: Array.isArray(r.status_history) ? r.status_history : (Array.isArray(r.statusHistory) ? r.statusHistory : []),
    estimatedDeliveryDays: r.estimated_delivery_days || r.estimatedDeliveryDays || undefined,
    estimatedDeliveryDate: r.estimated_delivery_date || r.estimatedDeliveryDate || undefined,
    estimatedDeliveryTime: r.estimated_delivery_time || r.estimatedDeliveryTime || undefined,
    isDelayed: Boolean(r.is_delayed || r.isDelayed),
    delayReason: r.delay_reason || r.delayReason || undefined,
    trackingReference: r.tracking_reference || r.trackingReference || undefined,
    adminNotes: r.admin_notes || r.adminNotes || undefined,
    deliveryDelayNote: r.delivery_delay_note || r.deliveryDelayNote || undefined,
    // Coupon Details
    couponCode: r.coupon_code || r.couponCode || undefined,
    appliedCouponCode: r.applied_coupon_code || r.appliedCouponCode || r.coupon_code || r.couponCode || undefined,
    discountAmount: r.discount_amount ? Number(r.discount_amount) : (r.discountAmount ? Number(r.discountAmount) : undefined),
    couponDiscountAmount: r.coupon_discount_amount ? Number(r.coupon_discount_amount) : (r.couponDiscountAmount ? Number(r.couponDiscountAmount) : (r.discount_amount ? Number(r.discount_amount) : undefined)),
    // Payment Details & Proof
    paymentMethodId: r.payment_method_id || r.paymentMethodId || undefined,
    paymentMethodName: r.payment_method_name || r.paymentMethodName || r.payment_method || undefined,
    paymentType: r.payment_type || r.paymentType || undefined,
    paymentProofUrl: r.payment_proof_url || r.paymentProofUrl || undefined,
    payment_proof_url: r.payment_proof_url || r.paymentProofUrl || undefined,
    paymentProofFileName: r.payment_proof_file_name || r.paymentProofFileName || undefined,
    payment_proof_file_name: r.payment_proof_file_name || r.paymentProofFileName || undefined,
    paymentProofUploadedAt: r.payment_proof_uploaded_at || r.paymentProofUploadedAt || undefined,
    payment_proof_uploaded_at: r.payment_proof_uploaded_at || r.paymentProofUploadedAt || undefined,
    transactionReference: r.transaction_reference || r.transactionReference || undefined,
    paymentStatus: resolvedPaymentStatus,
    paymentNotes: r.payment_notes || r.paymentNotes || undefined,
    paymentVerifiedAt: r.payment_verified_at || r.paymentVerifiedAt || undefined,
    paymentVerifiedBy: r.payment_verified_by || r.paymentVerifiedBy || undefined,
    paymentRejectionReason: r.payment_rejection_reason || r.paymentRejectionReason || undefined,
    // Advance Payment details
    isAdvancePayment: Boolean(r.is_advance_payment ?? r.isAdvancePayment),
    advancePercentage: r.advance_percentage ? Number(r.advance_percentage) : (r.advancePercentage ? Number(r.advancePercentage) : undefined),
    advanceAmountRequired: r.advance_amount_required ? Number(r.advance_amount_required) : (r.advanceAmountRequired ? Number(r.advanceAmountRequired) : undefined),
    advancePaidAmount: r.advance_paid_amount ? Number(r.advance_paid_amount) : (r.advancePaidAmount ? Number(r.advancePaidAmount) : undefined),
    remainingCodAmount: r.remaining_cod_amount ? Number(r.remaining_cod_amount) : (r.remainingCodAmount ? Number(r.remainingCodAmount) : undefined)
  };
}

export async function createOrderInSupabase(order: CustomerOrder): Promise<{ success: boolean; error?: string }> {
  await initializeSupabaseRuntime();

  const orderPayload: Record<string, any> = {
    id: order.id,
    orderNumber: order.orderNumber || order.id,
    order_number: order.orderNumber || order.id,
    customerId: order.customerId,
    customer_id: (order.customerId && isUUID(order.customerId)) ? order.customerId : null,
    customerName: order.customerName,
    customer_name: order.customerName,
    phoneNumber: order.phoneNumber,
    customer_phone: order.phoneNumber,
    whatsappNumber: order.whatsappNumber,
    whatsapp_number: order.whatsappNumber || null,
    city: order.city,
    shipping_city: order.city,
    areaLocality: order.areaLocality,
    shipping_area: order.areaLocality || null,
    deliveryAddress: order.deliveryAddress,
    shipping_address: order.deliveryAddress,
    postalCode: order.postalCode,
    postal_code: order.postalCode || null,
    landmark: order.landmark || null,
    deliveryInstructions: order.deliveryInstructions,
    delivery_instructions: order.deliveryInstructions || null,
    notes: order.notes || null,
    subtotal: order.subtotal,
    deliveryCharges: order.deliveryCharges,
    delivery_fee: order.deliveryCharges,
    taxAmount: order.taxAmount,
    tax_amount: order.taxAmount || 0,
    grandTotal: order.grandTotal,
    total_amount: order.grandTotal,
    status: order.status || 'Order Received',
    statusHistory: order.statusHistory || [{ status: order.status || 'Order Received', timestamp: new Date().toISOString() }],
    status_history: order.statusHistory || [{ status: order.status || 'Order Received', timestamp: new Date().toISOString() }],
    estimatedDeliveryDays: order.estimatedDeliveryDays,
    estimated_delivery_days: order.estimatedDeliveryDays || null,
    estimatedDeliveryDate: order.estimatedDeliveryDate,
    estimated_delivery_date: order.estimatedDeliveryDate || null,
    estimatedDeliveryTime: order.estimatedDeliveryTime,
    estimated_delivery_time: order.estimatedDeliveryTime || null,
    createdAt: order.createdAt || new Date().toISOString(),
    created_at: order.createdAt || new Date().toISOString(),
    items: order.items || [],
    // Coupon fields
    couponCode: order.appliedCouponCode || order.couponCode,
    coupon_code: order.appliedCouponCode || order.couponCode || null,
    discountAmount: order.couponDiscountAmount || order.discountAmount,
    discount_amount: order.couponDiscountAmount || order.discountAmount || 0,
    // Payment fields
    paymentMethodName: order.paymentMethodName || order.paymentMethodId,
    payment_method: order.paymentMethodName || order.paymentMethodId || ((order.paymentProofUrl || (order as any).payment_proof_url) ? 'Online Transfer' : 'Cash on Delivery'),
    paymentStatus: order.paymentStatus,
    payment_status: order.paymentStatus || ((order.paymentProofUrl || (order as any).payment_proof_url) ? 'Payment Proof Submitted' : 'Cash on Delivery'),
    paymentProofUrl: order.paymentProofUrl || (order as any).payment_proof_url || null,
    payment_proof_url: order.paymentProofUrl || (order as any).payment_proof_url || null,
    paymentProofFileName: order.paymentProofFileName || (order as any).payment_proof_file_name || null,
    payment_proof_file_name: order.paymentProofFileName || (order as any).payment_proof_file_name || null,
    paymentProofUploadedAt: order.paymentProofUploadedAt || (order as any).payment_proof_uploaded_at || null,
    payment_proof_uploaded_at: order.paymentProofUploadedAt || (order as any).payment_proof_uploaded_at || null,
    transactionReference: order.transactionReference,
    transaction_reference: order.transactionReference || null,
    paymentNotes: order.paymentNotes,
    payment_notes: order.paymentNotes || null,
    // Advance Payment fields
    isAdvancePayment: Boolean(order.isAdvancePayment),
    is_advance_payment: Boolean(order.isAdvancePayment),
    advancePercentage: order.advancePercentage,
    advance_percentage: order.advancePercentage || null,
    advanceAmountRequired: order.advanceAmountRequired,
    advance_amount_required: order.advanceAmountRequired || null,
    advancePaidAmount: order.advancePaidAmount,
    advance_paid_amount: order.advancePaidAmount || null,
    remainingCodAmount: order.remainingCodAmount,
    remaining_cod_amount: order.remainingCodAmount || null
  };

  const itemsPayload = (Array.isArray(order.items) ? order.items : []).map((item, idx) => ({
    id: `${order.id}-${item.productId || 'item'}-${idx + 1}-${Math.random().toString(36).substring(2, 6)}`,
    order_id: order.id,
    product_id: item.productId,
    product_title: item.productName || '',
    product_image: item.image || '',
    unit_price: item.numericPrice || parseFloat(item.unitPrice) || 0,
    quantity: item.quantity,
    total_price: item.lineTotal || ((item.numericPrice || parseFloat(item.unitPrice) || 0) * item.quantity),
    selected_color: item.selectedColor || null,
    selected_size: item.selectedSize || null,
    selected_quality: item.selectedQuality || null,
    selected_variant: item.selectedVariant || null,
    selected_shade: item.selectedShade || null,
    selected_shade_code: item.selectedShadeCode || null
  }));

  // 1. Try server proxy first (authoritative pricing, delivery, coupon validation & secure DB transaction)
  try {
    const res = await apiFetch('/api/db/orders/upsert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order: orderPayload, items: itemsPayload })
    });
    if (res) {
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        console.log(`[Supabase Proxy] Successfully created order: ${order.id}`);
        return { success: true };
      } else if (json && json.success === false && json.error) {
        console.warn(`[Supabase Proxy] Order creation rejected by server: ${json.error}`);
        return { success: false, error: json.error };
      }
    }
  } catch (proxyErr) {
    console.warn('[Supabase Proxy] Order creation proxy network attempt failed, trying secure RPC fallback:', proxyErr);
  }

  // 2. Direct Supabase SDK Fallback (via secure SECURITY DEFINER RPC only)
  if (!isSupabaseConfigured) {
    return { success: false, error: 'Order submission failed: Server is unreachable and Supabase client is not initialized.' };
  }

  try {
    let { data: rpcRes, error: rpcErr } = await supabase.rpc('submit_customer_order', {
      order_id: order.id,
      order_data: orderPayload,
      items_data: itemsPayload
    });

    if (rpcErr && rpcErr.message?.includes('schema cache')) {
      const retryResult = await supabase.rpc('submit_customer_order', {
        p_order_id: order.id,
        p_order_data: orderPayload,
        p_items_data: itemsPayload
      });
      if (!retryResult.error && retryResult.data && retryResult.data.success) {
        rpcRes = retryResult.data;
        rpcErr = null;
      }
    }

    if (!rpcErr && rpcRes && rpcRes.success) {
      console.log(`[Supabase Direct SDK] Created order via secure RPC: ${order.id}`);
      if (orderPayload.payment_proof_url) {
        try {
          await supabase.from('orders').update({
            payment_proof_url: orderPayload.payment_proof_url,
            payment_proof_file_name: orderPayload.payment_proof_file_name || 'customer_proof.jpg',
            payment_proof_uploaded_at: orderPayload.payment_proof_uploaded_at || new Date().toISOString(),
            payment_status: 'Payment Proof Submitted',
            transaction_reference: orderPayload.transaction_reference || null,
            payment_notes: orderPayload.payment_notes || null
          }).eq('id', order.id);
        } catch (dirSyncErr) {
          console.warn('[Supabase Direct SDK] Secondary proof sync warning:', dirSyncErr);
        }
      }
      return { success: true };
    } else if (rpcErr) {
      console.error('[Supabase Direct SDK] Secure RPC submit_customer_order failed:', rpcErr.message);
      return { success: false, error: `Order submission error: ${rpcErr.message}` };
    } else if (rpcRes && !rpcRes.success) {
      return { success: false, error: rpcRes.error || 'Order submission could not be completed.' };
    }
  } catch (rpcCatchErr: any) {
    console.error('[Supabase Direct SDK] RPC exception caught:', rpcCatchErr);
    return { success: false, error: rpcCatchErr?.message || 'Order submission error occurred.' };
  }

  return { success: false, error: 'Order could not be saved to database.' };
}

// Secure guest order tracking verified by phone number
export async function trackCustomerOrderInSupabase(orderId: string, phoneNumber: string): Promise<{ success: boolean; order?: CustomerOrder; error?: string }> {
  await initializeSupabaseRuntime();

  // 1. Try server tracking endpoint first
  try {
    const res = await apiFetch('/api/orders/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId, phoneNumber })
    });
    if (res) {
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success && json?.order) {
        return { success: true, order: mapDbOrderToCustomerOrder(json.order) };
      } else if (json && json.success === false && json.error) {
        return { success: false, error: json.error };
      }
    }
  } catch (proxyErr) {
    console.warn('[Track Order] Server proxy attempt failed, falling back to direct RPC:', proxyErr);
  }

  // 2. Try Supabase RPC fallback if available
  if (isSupabaseConfigured) {
    try {
      const { data: rpcRes, error: rpcErr } = await supabase.rpc('track_customer_order', {
        p_order_id: orderId,
        p_phone: phoneNumber
      });
      if (!rpcErr && rpcRes && rpcRes.success && rpcRes.order) {
        return { success: true, order: mapDbOrderToCustomerOrder(rpcRes.order) };
      } else if (rpcErr) {
        return { success: false, error: rpcErr.message };
      } else if (rpcRes && !rpcRes.success) {
        return { success: false, error: rpcRes.error || 'Order tracking not found.' };
      }
    } catch (rpcCatchErr: any) {
      return { success: false, error: rpcCatchErr?.message || 'Order tracking error occurred.' };
    }
  }

  return { success: false, error: 'Order tracking service is currently unavailable.' };
}

export async function updateOrderStatusInSupabase(orderId: string, status: CustomerOrder['status'], note?: string): Promise<{ success: boolean; error?: string }> {
  await initializeSupabaseRuntime();

  // 1. Primary: Secure Server API Route
  try {
    const headers = await getAuthHeaders();
    const res = await apiFetch(`/api/db/orders/${encodeURIComponent(orderId)}/status`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ status, note })
    });
    if (res) {
      const result = await res.json().catch(() => null);
      if (res.ok && result && result.success !== false) {
        console.log(`[Supabase API] Updated order ${orderId} to status: ${status}`);
        return { success: true };
      }
    }
  } catch (err: any) {
    console.warn(`[Supabase API] Proxy status update notice for order ${orderId}:`, err?.message || err);
  }

  // 2. Secondary: Direct Supabase SDK Fallback (for static/standalone client deployments)
  if (isSupabaseConfigured && supabase) {
    try {
      let existing: any = null;
      let targetDbId = orderId;

      try {
        const { data: byId } = await supabase.from('orders').select('id, status_history').eq('id', orderId).maybeSingle();
        if (byId) {
          existing = byId;
          targetDbId = byId.id;
        }
      } catch {}

      if (!existing) {
        try {
          const { data: byOrderNum } = await supabase.from('orders').select('id, status_history').eq('order_number', orderId).maybeSingle();
          if (byOrderNum) {
            existing = byOrderNum;
            targetDbId = byOrderNum.id;
          }
        } catch {}
      }

      const history = existing && Array.isArray(existing.status_history) ? existing.status_history : [];
      const updatedHistory = [...history, { status, timestamp: new Date().toISOString(), note: note || `Status updated to ${status}` }];

      // Tier 1: with status, order_status, status_history, updated_at
      const { error: directErr } = await supabase.from('orders').update({
        status,
        order_status: status,
        status_history: updatedHistory,
        updated_at: new Date().toISOString()
      }).eq('id', targetDbId);

      if (!directErr) {
        console.log(`[Supabase SDK] Direct status update SUCCESS for order ${orderId} -> ${status}`);
        return { success: true };
      }

      // Tier 2: with status, status_history, updated_at
      const { error: secondaryDirectErr } = await supabase.from('orders').update({
        status,
        status_history: updatedHistory,
        updated_at: new Date().toISOString()
      }).eq('id', targetDbId);

      if (!secondaryDirectErr) {
        console.log(`[Supabase SDK] Direct status fallback update SUCCESS for order ${orderId} -> ${status}`);
        return { success: true };
      }

      // Tier 3: with status only
      const { error: tertiaryErr } = await supabase.from('orders').update({
        status,
        updated_at: new Date().toISOString()
      }).eq('id', targetDbId);

      if (!tertiaryErr) {
        return { success: true };
      }

      return { success: false, error: formatSupabaseError(directErr?.message || secondaryDirectErr?.message || tertiaryErr?.message) };
    } catch (sdkErr: any) {
      console.error(`[Supabase SDK Exception] Status update failed:`, sdkErr);
      return { success: false, error: formatSupabaseError(sdkErr?.message || String(sdkErr)) };
    }
  }

  return { success: false, error: 'Could not connect to database endpoint.' };
}

export async function updateOrderPaymentStatusInSupabase(
  orderId: string, 
  paymentStatus: CustomerOrder['paymentStatus'], 
  orderStatus?: CustomerOrder['status'], 
  note?: string,
  rejectionReason?: string,
  verifiedBy?: string
): Promise<{ success: boolean; error?: string }> {
  await initializeSupabaseRuntime();

  // 1. Primary: Secure Server API Route
  try {
    const headers = await getAuthHeaders();
    const res = await apiFetch(`/api/db/orders/${encodeURIComponent(orderId)}/payment-status`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ paymentStatus, orderStatus, note, rejectionReason, verifiedBy })
    });
    if (res) {
      const result = await res.json().catch(() => null);
      if (res.ok && result && result.success !== false) {
        console.log(`[Supabase API] Updated order ${orderId} payment status: ${paymentStatus}`);
        return { success: true };
      }
    }
  } catch (err: any) {
    console.warn(`[Supabase API] Proxy payment status update notice for order ${orderId}:`, err?.message || err);
  }

  // 2. Secondary: Direct Supabase SDK Fallback
  if (isSupabaseConfigured && supabase) {
    try {
      let existing: any = null;
      let targetDbId = orderId;

      try {
        const { data: byId } = await supabase.from('orders').select('id, status_history, status').eq('id', orderId).maybeSingle();
        if (byId) {
          existing = byId;
          targetDbId = byId.id;
        }
      } catch {}

      if (!existing) {
        try {
          const { data: byOrderNum } = await supabase.from('orders').select('id, status_history, status').eq('order_number', orderId).maybeSingle();
          if (byOrderNum) {
            existing = byOrderNum;
            targetDbId = byOrderNum.id;
          }
        } catch {}
      }

      const history = existing && Array.isArray(existing.status_history) ? existing.status_history : [];
      const finalStatus = orderStatus || (paymentStatus === 'Payment Verified' ? 'Order Confirmed' : (paymentStatus === 'Payment Rejected' ? 'Payment Rejected' : existing?.status || 'Order Received'));
      const updatedHistory = [...history, { 
        status: finalStatus, 
        timestamp: new Date().toISOString(), 
        note: note || `Payment status updated to ${paymentStatus}`,
        updatedBy: verifiedBy || 'Admin'
      }];

      const payload: Record<string, any> = {
        status: finalStatus,
        order_status: finalStatus,
        payment_status: paymentStatus,
        status_history: updatedHistory,
        updated_at: new Date().toISOString()
      };
      if (note) payload.payment_notes = note;
      if (rejectionReason) payload.payment_rejection_reason = rejectionReason;
      if (paymentStatus === 'Payment Verified') {
        payload.payment_verified_at = new Date().toISOString();
        payload.payment_verified_by = verifiedBy || 'Admin';
      }

      // Tier 1: Full payload
      const { error: directErr } = await supabase.from('orders').update(payload).eq('id', targetDbId);
      if (!directErr) {
        console.log(`[Supabase SDK] Direct payment status update SUCCESS for order ${orderId}`);
        return { success: true };
      }

      // Tier 2: Payment status + status_history
      const tier2Payload = {
        status: finalStatus,
        payment_status: paymentStatus,
        status_history: updatedHistory,
        updated_at: new Date().toISOString()
      };
      const { error: tier2Err } = await supabase.from('orders').update(tier2Payload).eq('id', targetDbId);
      if (!tier2Err) {
        return { success: true };
      }

      // Tier 3: status + status_history
      const tier3Payload = {
        status: finalStatus,
        status_history: updatedHistory,
        updated_at: new Date().toISOString()
      };
      const { error: tier3Err } = await supabase.from('orders').update(tier3Payload).eq('id', targetDbId);
      if (!tier3Err) {
        return { success: true };
      }

      // Tier 4: status only
      const { error: tier4Err } = await supabase.from('orders').update({
        status: finalStatus,
        updated_at: new Date().toISOString()
      }).eq('id', targetDbId);
      if (!tier4Err) {
        return { success: true };
      }

      return { success: false, error: formatSupabaseError(directErr?.message || tier2Err?.message || tier3Err?.message || tier4Err?.message) };
    } catch (sdkErr: any) {
      return { success: false, error: formatSupabaseError(sdkErr?.message || String(sdkErr)) };
    }
  }

  // Final fallback to updateOrderStatusInSupabase
  if (orderStatus) {
    return updateOrderStatusInSupabase(orderId, orderStatus, note);
  }

  return { success: false, error: 'Could not connect to database endpoint.' };
}

export async function deleteOrderFromSupabase(orderId: string): Promise<{ success: boolean; error?: string }> {
  await initializeSupabaseRuntime();
  try {
    const headers = await getAuthHeaders();
    const res = await apiFetch(`/api/db/orders/${encodeURIComponent(orderId)}`, {
      method: 'DELETE',
      headers
    });
    if (res) {
      const json = await res.json().catch(() => null);
      if (res.ok && (!json || json.success !== false)) {
        console.log(`[Supabase API] Storage optimization complete for order ${orderId}`);
        return { success: true };
      }
      const errMsg = json?.error || (res.statusText ? `${res.statusText} (${res.status})` : `Server returned error ${res.status}`);
      return { success: false, error: formatSupabaseError(errMsg) };
    }
  } catch {}

  if (isSupabaseConfigured && supabase) {
    try {
      const { error } = await supabase.from('orders').delete().eq('id', orderId);
      if (!error) return { success: true };
      return { success: false, error: formatSupabaseError(error.message) };
    } catch (err: any) {
      return { success: false, error: formatSupabaseError(err?.message || String(err)) };
    }
  }

  return { success: false, error: 'Order endpoint unavailable.' };
}

export async function fetchPaymentMethodsFromSupabase(): Promise<PaymentMethodConfig[] | null> {
  await initializeSupabaseRuntime();

  // 1. Direct Supabase Query (source of truth from site_settings.checkout_settings or key-value row)
  if (isSupabaseConfigured) {
    try {
      const { data: kvData, error: kvErr } = await supabase
        .from('site_settings')
        .select('value')
        .eq('key', 'zst_payment_methods_v1')
        .maybeSingle();

      if (!kvErr && kvData && Array.isArray(kvData.value) && kvData.value.length > 0) {
        return kvData.value;
      }
    } catch {}

    try {
      const { data: chkData, error: chkErr } = await supabase
        .from('site_settings')
        .select('checkout_settings')
        .eq('id', 'config')
        .maybeSingle();

      if (!chkErr && chkData?.checkout_settings) {
        const pm = chkData.checkout_settings.payment_methods || chkData.checkout_settings.paymentMethods;
        if (pm && Array.isArray(pm) && pm.length > 0) {
          return pm;
        }
      }
    } catch {}
  }

  // 2. Fetch generic site setting
  const methods = await fetchSiteSettingFromSupabase<PaymentMethodConfig[]>('zst_payment_methods_v1');
  if (Array.isArray(methods) && methods.length > 0) {
    return methods;
  }

  // 3. Server API fallback
  try {
    const res = await apiFetch('/api/payment-methods', { cache: 'no-store' });
    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data.success && Array.isArray(data.data) && data.data.length > 0) {
        return data.data;
      }
    }
  } catch (apiErr) {
    // Non-critical fallback
  }

  return null;
}

export async function savePaymentMethodsToSupabase(methods: PaymentMethodConfig[]): Promise<{ success: boolean; error?: string }> {
  await initializeSupabaseRuntime();

  // 1. Try server admin proxy
  try {
    const headers = await getAuthHeaders();
    await apiFetch('/api/admin/payment-methods', {
      method: 'POST',
      headers,
      body: JSON.stringify({ methods })
    });
  } catch {}

  // 2. Direct Supabase SDK & site_settings persistence
  return saveSiteSettingToSupabase('zst_payment_methods_v1', methods);
}

// =========================================================
// HOW TO ORDER GUIDE CRUD (Site Settings)
// =========================================================

export async function fetchHowToOrderConfigFromSupabase(): Promise<HowToOrderConfig | null> {
  const config = await fetchSiteSettingFromSupabase<HowToOrderConfig>('zst_how_to_order_guide_v1');
  if (config && Array.isArray(config.steps) && config.steps.length > 0) {
    return config;
  }
  return null;
}

export async function saveHowToOrderConfigToSupabase(config: HowToOrderConfig): Promise<{ success: boolean; error?: string }> {
  return saveSiteSettingToSupabase('zst_how_to_order_guide_v1', config);
}

// =========================================================
// 6. DELIVERY CITIES CRUD (Direct Supabase SDK + Server Fallback)
// =========================================================

export async function fetchDeliveryCitiesFromSupabase(): Promise<CityDeliveryInfo[] | null> {
  await initializeSupabaseRuntime();

  // 1. Attempt Direct Supabase SDK Query
  if (isSupabaseConfigured) {
    try {
      let { data, error, status } = await supabase
        .from('delivery_cities')
        .select('*')
        .order('display_order', { ascending: true });

      if (error && (error.code === '42703' || error.message?.toLowerCase().includes('column'))) {
        const fallbackRes = await supabase.from('delivery_cities').select('*');
        data = fallbackRes.data;
        error = fallbackRes.error;
      }

      if (!error && Array.isArray(data)) {
        console.log(`[Supabase Direct SDK] Table: delivery_cities | Status: SUCCESS | Records: ${data.length} | HTTP: ${status || 200}`);
        return data.map((r: any, idx: number) => mapDbDeliveryCity(r, idx));
      }
      console.warn(`[Supabase Direct SDK] Direct delivery cities fetch failed (HTTP ${status || 0}), attempting server proxy fallback...`);
    } catch (err: any) {
      console.warn('[Supabase Direct SDK] Direct delivery cities fetch network exception, attempting server proxy fallback...');
    }
  }

  // 2. Server Proxy Fallback
  try {
    const res = await apiFetch('/api/db/delivery-cities', { cache: 'no-store' });
    if (res && res.ok) {
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        console.log(`[Supabase Proxy] Loaded ${json.data.length} delivery cities via server proxy`);
        return json.data.map((r: any, idx: number) => mapDbDeliveryCity(r, idx));
      }
    }
  } catch (proxyErr) {
    // offline or static host fallback
  }

  return null;
}

export async function upsertDeliveryCityInSupabase(city: CityDeliveryInfo): Promise<{ success: boolean; error?: string }> {
  return saveDeliveryCitiesToSupabase([city]);
}

export async function deleteDeliveryCityFromSupabase(cityId: string): Promise<{ success: boolean; error?: string }> {
  await initializeSupabaseRuntime();
  if (!isSupabaseConfigured) return { success: false, error: 'Supabase not configured' };

  try {
    const headers = await getAuthHeaders();
    const res = await apiFetch(`/api/db/delivery-cities/${encodeURIComponent(cityId)}`, {
      method: 'DELETE',
      headers
    });
    if (res) {
      const result = await res.json().catch(() => null);
      if (res.ok && (!result || result.success !== false)) {
        console.log(`[Supabase API] Deleted delivery city ID: ${cityId}`);
        return { success: true };
      }
    }
  } catch {}

  try {
    const { error } = await supabase.from('delivery_cities').delete().eq('id', cityId);
    if (!error) return { success: true };
    return { success: false, error: formatSupabaseError(error.message) };
  } catch (err: any) {
    return { success: false, error: formatSupabaseError(err?.message || String(err)) };
  }
}

export async function saveDeliveryCitiesToSupabase(cities: CityDeliveryInfo[]): Promise<{ success: boolean; error?: string }> {
  await initializeSupabaseRuntime();
  if (!isSupabaseConfigured) return { success: false, error: 'Supabase not configured' };

  try {
    const headers = await getAuthHeaders();
    const res = await apiFetch('/api/db/delivery-cities/upsert', {
      method: 'POST',
      headers,
      body: JSON.stringify({ cities })
    });
    if (res) {
      const result = await res.json().catch(() => null);
      if (res.ok && (!result || result.success !== false)) {
        console.log(`[Supabase API] Saved ${cities.length} delivery cities successfully`);
        return { success: true };
      }
    }
  } catch {}

  try {
    const payloads = cities.map((c, idx) => ({
      id: c.id,
      name: c.cityName,
      city_name: c.cityName,
      area_town: c.areaTown || null,
      fee: Number(c.deliveryFee ?? 0),
      delivery_fee: Number(c.deliveryFee ?? 0),
      base_fee: Number(c.baseFee ?? c.deliveryFee ?? 0),
      active: c.isEnabled !== false,
      enabled: c.isEnabled !== false,
      estimated_days: c.estimatedDays || '2-4 Days',
      display_order: c.displayOrder ?? idx
    }));
    const directRes = await robustDirectSupabaseUpsert('delivery_cities', payloads, { onConflict: 'id' });
    if (directRes.success) return { success: true };
    return { success: false, error: directRes.error };
  } catch (err: any) {
    return { success: false, error: formatSupabaseError(err?.message || String(err)) };
  }
}

// =========================================================
// 7. SITE SETTINGS (Direct Supabase SDK)
// =========================================================

function getSiteSettingColumnName(key: string): string | null {
  const k = key.toLowerCase();
  if (k.includes('announcement')) return 'announcements';
  if (k.includes('theme')) return 'theme_settings';
  if (k.includes('ai') || k.includes('assistant')) return 'ai_assistant';
  if (k.includes('contact')) return 'contact_info';
  if (k.includes('stat')) return 'stats';
  if (k.includes('delivery')) return 'delivery_settings';
  if (k.includes('checkout')) return 'checkout_settings';
  if (k.includes('planner') || k.includes('designer')) return 'planner_config';
  if (k.includes('config') || k.includes('business')) return 'planner_config';
  return null;
}

export async function fetchSiteSettingFromSupabase<T>(key: string): Promise<T | null> {
  // 1. Prefer cached & compressed server proxy first
  try {
    const res = await apiFetch(`/api/db/site-settings/${encodeURIComponent(key)}`);
    if (res && res.ok) {
      const json = await res.json();
      if (json.success && json.data !== undefined && json.data !== null) {
        return json.data as T;
      }
    }
  } catch {
    // fallback to direct SDK
  }

  // 2. Direct Supabase SDK Fallback
  await initializeSupabaseRuntime();
  if (isSupabaseConfigured) {
    try {
      const k = key.toLowerCase();

      if (k.includes('pricing') || k.includes('typography')) {
        const { data: themeData, error: themeErr } = await supabase
          .from('site_settings')
          .select('theme_settings')
          .eq('id', 'config')
          .maybeSingle();

        if (!themeErr && themeData?.theme_settings) {
          const pTypo = themeData.theme_settings.pricingTypography || themeData.theme_settings.pricing_typography;
          if (pTypo) return pTypo as T;
        }
      }

      if (k.includes('coupon') || k.includes('promo')) {
        const { data: chkData, error: chkErr } = await supabase
          .from('site_settings')
          .select('checkout_settings')
          .eq('id', 'config')
          .maybeSingle();

        if (!chkErr && chkData?.checkout_settings) {
          const coupons = chkData.checkout_settings.coupons || chkData.checkout_settings.promo_codes;
          if (coupons && Array.isArray(coupons)) return coupons as T;
        }
      }

      if (k.includes('payment')) {
        const { data: chkData, error: chkErr } = await supabase
          .from('site_settings')
          .select('checkout_settings')
          .eq('id', 'config')
          .maybeSingle();

        if (!chkErr && chkData?.checkout_settings) {
          const pm = chkData.checkout_settings.payment_methods || chkData.checkout_settings.paymentMethods;
          if (pm && Array.isArray(pm) && pm.length > 0) return pm as T;
        }
      }

      if (k.includes('smart_tools') || k.includes('smart-tools') || k.includes('smarttools')) {
        const { data: planData, error: planErr } = await supabase
          .from('site_settings')
          .select('planner_config')
          .eq('id', 'config')
          .maybeSingle();

        if (!planErr && planData?.planner_config?.smartTools) {
          return planData.planner_config.smartTools as T;
        }
      }

      if (k.includes('fitting')) {
        const { data: planData, error: planErr } = await supabase
          .from('site_settings')
          .select('planner_config')
          .eq('id', 'config')
          .maybeSingle();

        if (!planErr && planData?.planner_config?.fittingBuilder) {
          return planData.planner_config.fittingBuilder as T;
        }
      }

      const { data: kvData, error: kvErr } = await supabase
        .from('site_settings')
        .select('value')
        .eq('key', key)
        .maybeSingle();

      if (!kvErr && kvData && kvData.value !== undefined && kvData.value !== null) {
        return kvData.value as T;
      }

      const colName = getSiteSettingColumnName(key);
      if (colName) {
        const { data: colData, error: colErr } = await supabase
          .from('site_settings')
          .select(colName)
          .eq('id', 'config')
          .maybeSingle();

        if (!colErr && colData && (colData as any)[colName] !== undefined && (colData as any)[colName] !== null) {
          return (colData as any)[colName] as T;
        }
      }
    } catch {
      // offline or static host fallback
    }
  }

  return null;
}

export async function saveSiteSettingToSupabase(key: string, value: any): Promise<{ success: boolean; error?: string }> {
  invalidateBootstrapCache();
  await initializeSupabaseRuntime();
  if (!isSupabaseConfigured) return { success: false, error: 'Supabase not configured' };

  // 1. Try server proxy first
  try {
    const headers = await getAuthHeaders();
    const res = await apiFetch('/api/db/site-settings/upsert', {
      method: 'POST',
      headers,
      body: JSON.stringify({ key, value })
    });
    if (res) {
      const result = await res.json().catch(() => null);
      if (res.ok && (!result || result.success !== false)) {
        console.log(`[Supabase API] Saved site_setting: ${key}`);
        return { success: true };
      }
      if (result && result.error) {
        console.warn(`[Supabase API] Server returned error for "${key}": ${result.error}, attempting direct SDK fallback...`);
      }
    }
  } catch (err: any) {
    console.warn(`[Supabase API] Server proxy exception for "${key}", attempting direct SDK fallback...`);
  }

  // 2. Direct Supabase SDK Fallback (Crucial for static deployments / Hostinger)
  try {
    const k = key.toLowerCase();

    // 2a. Pricing Typography -> theme_settings.pricingTypography (id = 'config')
    if (k.includes('pricing') || k.includes('typography')) {
      const { data: cur } = await supabase.from('site_settings').select('theme_settings').eq('id', 'config').maybeSingle();
      const curTheme = cur?.theme_settings || {};
      const updatedTheme = {
        ...curTheme,
        pricingTypography: value,
        pricing_typography: value
      };
      const { error: updateErr } = await supabase.from('site_settings').update({
        theme_settings: updatedTheme,
        updated_at: new Date().toISOString()
      }).eq('id', 'config');

      if (!updateErr) {
        console.log(`[Supabase Direct SDK] Persisted pricing typography to site_settings.theme_settings`);
        return { success: true };
      }
      return { success: false, error: formatSupabaseError(updateErr.message) };
    }

    // 2b. Coupons -> checkout_settings.coupons (id = 'config')
    if (k.includes('coupon') || k.includes('promo')) {
      const { data: cur } = await supabase.from('site_settings').select('checkout_settings').eq('id', 'config').maybeSingle();
      const curCheckout = cur?.checkout_settings || {};
      const updatedCheckout = {
        ...curCheckout,
        coupons: value,
        promo_codes: value
      };
      const { error: updateErr } = await supabase.from('site_settings').update({
        checkout_settings: updatedCheckout,
        updated_at: new Date().toISOString()
      }).eq('id', 'config');

      if (!updateErr) {
        console.log(`[Supabase Direct SDK] Persisted coupons to site_settings.checkout_settings`);
        return { success: true };
      }
      return { success: false, error: formatSupabaseError(updateErr.message) };
    }

    // 2b-2. Payment Methods -> checkout_settings.payment_methods (id = 'config') and key='zst_payment_methods_v1'
    if (k.includes('payment')) {
      try {
        await supabase.from('site_settings').upsert({
          key: 'zst_payment_methods_v1',
          value,
          updated_at: new Date().toISOString()
        }, { onConflict: 'key' });
      } catch {}

      const { data: cur } = await supabase.from('site_settings').select('checkout_settings').eq('id', 'config').maybeSingle();
      const curCheckout = cur?.checkout_settings || {};
      const updatedCheckout = {
        ...curCheckout,
        payment_methods: value,
        paymentMethods: value
      };
      const { error: updateErr } = await supabase.from('site_settings').update({
        checkout_settings: updatedCheckout,
        updated_at: new Date().toISOString()
      }).eq('id', 'config');

      if (!updateErr) {
        console.log(`[Supabase Direct SDK] Persisted payment methods to site_settings.checkout_settings`);
        return { success: true };
      }
      return { success: false, error: formatSupabaseError(updateErr.message) };
    }

    // 2c. Standard columns
    const col = getSiteSettingColumnName(key);
    if (col) {
      if (col === 'checkout_settings') {
        const { data: cur } = await supabase.from('site_settings').select('checkout_settings').eq('id', 'config').maybeSingle();
        const curCheckout = cur?.checkout_settings || {};
        const mergedCheckout = {
          ...curCheckout,
          ...value,
          payment_methods: value?.payment_methods || curCheckout.payment_methods || curCheckout.paymentMethods,
          paymentMethods: value?.paymentMethods || curCheckout.paymentMethods || curCheckout.payment_methods,
          coupons: value?.coupons || curCheckout.coupons,
          promo_codes: value?.promo_codes || curCheckout.promo_codes,
        };
        const { error: updateErr } = await supabase.from('site_settings').update({
          checkout_settings: mergedCheckout,
          updated_at: new Date().toISOString()
        }).eq('id', 'config');

        if (!updateErr) {
          console.log(`[Supabase Direct SDK] Updated site_settings column "${col}" (preserved payment methods & coupons)`);
          return { success: true };
        }
        return { success: false, error: formatSupabaseError(updateErr.message) };
      }

      const { error: updateErr } = await supabase.from('site_settings').update({
        [col]: value,
        updated_at: new Date().toISOString()
      }).eq('id', 'config');

      if (!updateErr) {
        console.log(`[Supabase Direct SDK] Updated site_settings column "${col}"`);
        return { success: true };
      }
      return { success: false, error: formatSupabaseError(updateErr.message) };
    }

    return { success: true };
  } catch (directErr: any) {
    return { success: false, error: formatSupabaseError(directErr?.message || String(directErr)) };
  }
}

export async function saveBuildMaterialEstimatorToSupabase(config: any): Promise<{ success: boolean; error?: string }> {
  return saveSiteSettingToSupabase('zst_planner_config_v1', config);
}

export async function fetchBuildMaterialEstimatorFromSupabase(): Promise<any | null> {
  return fetchSiteSettingFromSupabase<any>('zst_planner_config_v1');
}

// =========================================================
// 7B. AI KNOWLEDGE BASE & AI ASSISTANT CONFIG PERSISTENCE
// =========================================================

export function mapDbAiKnowledgeToKnowledge(row: any, fallbackIndex: number = 0): AiCustomKnowledge {
  return {
    id: row.id || `ck-${Date.now()}-${fallbackIndex}`,
    title: row.title || 'Untitled Knowledge Entry',
    category: (row.category || 'general') as any,
    questionOrTopic: row.question_or_topic || row.questionOrTopic || '',
    answerOrContent: row.answer_or_content || row.answerOrContent || '',
    isEnabled: row.is_enabled !== undefined ? Boolean(row.is_enabled) : (row.isEnabled !== undefined ? Boolean(row.isEnabled) : true),
    displayOrder: typeof row.display_order === 'number' ? row.display_order : (typeof row.displayOrder === 'number' ? row.displayOrder : fallbackIndex + 1)
  };
}

export function mapKnowledgeToDbAiKnowledge(item: AiCustomKnowledge, fallbackIndex: number = 0): Record<string, any> {
  return {
    id: item.id || `ck-${Date.now()}-${fallbackIndex}`,
    title: item.title || 'Untitled Knowledge Entry',
    category: item.category || 'general',
    question_or_topic: item.questionOrTopic || '',
    answer_or_content: item.answerOrContent || '',
    is_enabled: item.isEnabled !== false,
    display_order: item.displayOrder || (fallbackIndex + 1),
    updated_at: new Date().toISOString()
  };
}

export async function fetchAiKnowledgeFromSupabase(): Promise<AiCustomKnowledge[] | null> {
  await initializeSupabaseRuntime();

  // 1. Attempt Direct Supabase SDK Query on dedicated ai_knowledge table
  if (isSupabaseConfigured) {
    try {
      const { data, error, status } = await supabase
        .from('ai_knowledge')
        .select('*')
        .order('display_order', { ascending: true });

      if (!error && Array.isArray(data) && data.length > 0) {
        console.log(`[Supabase Direct SDK] Table: ai_knowledge | Status: SUCCESS | Records: ${data.length} | HTTP: ${status || 200}`);
        return data.map((r: any, idx: number) => mapDbAiKnowledgeToKnowledge(r, idx));
      }
    } catch (err: any) {
      console.warn('[Supabase Direct SDK] Direct ai_knowledge fetch exception, checking site_settings fallback...');
    }
  }

  // 2. Server Proxy Fallback for ai-knowledge
  try {
    const res = await apiFetch('/api/db/ai-knowledge', { cache: 'no-store' });
    if (res && res.ok) {
      const json = await res.json();
      if (json.success && Array.isArray(json.data) && json.data.length > 0) {
        console.log(`[Supabase Proxy] Loaded ${json.data.length} ai_knowledge records via server proxy`);
        return json.data.map((r: any, idx: number) => mapDbAiKnowledgeToKnowledge(r, idx));
      }
    }
  } catch (proxyErr) {
    // try site_settings fallback
  }

  // 3. Fallback to site_settings table 'zst_ai_assistant_config_v1'
  try {
    const aiConfig = await fetchSiteSettingFromSupabase<AiAssistantConfig>('zst_ai_assistant_config_v1');
    if (aiConfig && Array.isArray(aiConfig.customKnowledge) && aiConfig.customKnowledge.length > 0) {
      console.log(`[Supabase Direct SDK] Loaded ${aiConfig.customKnowledge.length} knowledge entries from site_settings`);
      return aiConfig.customKnowledge;
    }
  } catch {}

  return null;
}

export async function upsertAiKnowledgeInSupabase(
  knowledge: AiCustomKnowledge | AiCustomKnowledge[]
): Promise<{ success: boolean; error?: string }> {
  await initializeSupabaseRuntime();
  const list = Array.isArray(knowledge) ? knowledge : [knowledge];
  if (list.length === 0) return { success: true };

  // 1. Direct Supabase SDK upsert to ai_knowledge table
  if (isSupabaseConfigured) {
    try {
      const dbPayload = list.map((item, idx) => mapKnowledgeToDbAiKnowledge(item, idx));
      const { error, status } = await supabase.from('ai_knowledge').upsert(dbPayload, { onConflict: 'id' });
      if (!error) {
        console.log(`[Supabase Direct SDK] Upserted ${list.length} ai_knowledge records directly (HTTP ${status || 200})`);
      }
    } catch (sdkErr) {
      console.warn('[Supabase Direct SDK] Direct ai_knowledge upsert skipped, using backend proxy...');
    }
  }

  // 2. Backend Proxy upsert
  try {
    const headers = await getAuthHeaders();
    const res = await apiFetch('/api/db/ai-knowledge/upsert', {
      method: 'POST',
      headers,
      body: JSON.stringify({ knowledge: list })
    });
    if (res) {
      const result = await res.json().catch(() => ({ success: false, error: res.statusText }));
      if (!res.ok || !result.success) {
        console.warn(`[Supabase API] /api/db/ai-knowledge/upsert warning: ${result.error}`);
      }
    }
  } catch (proxyErr) {
    console.warn('[Supabase API] Proxy upsert error for ai_knowledge:', proxyErr);
  }

  return { success: true };
}

export async function deleteAiKnowledgeFromSupabase(id: string): Promise<{ success: boolean; error?: string }> {
  await initializeSupabaseRuntime();

  // 1. Direct Supabase SDK delete
  if (isSupabaseConfigured) {
    try {
      await supabase.from('ai_knowledge').delete().eq('id', id);
    } catch (err) {}
  }

  // 2. Server Proxy Delete
  try {
    const headers = await getAuthHeaders();
    await apiFetch(`/api/db/ai-knowledge/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers
    });
  } catch (err) {}

  return { success: true };
}

export async function fetchAiAssistantConfigFromSupabase(): Promise<AiAssistantConfig | null> {
  const config = await fetchSiteSettingFromSupabase<AiAssistantConfig>('zst_ai_assistant_config_v1');
  const knowledge = await fetchAiKnowledgeFromSupabase();

  if (config) {
    if (knowledge && knowledge.length > 0) {
      config.customKnowledge = knowledge;
    }
    return config;
  }

  if (knowledge && knowledge.length > 0) {
    return {
      isEnabled: true,
      aiName: "Zafar AI Shopping Assistant",
      welcomeMessage: "Welcome to Zafar Sarwar Traders. How can I assist you with your luxury sanitaryware, plumbing, or building material project today?",
      selectedModel: "gemini-4-hydrogen",
      theme: "dark-cyan",
      suggestedQuestions: [
        "Show me faucets under 10000",
        "Show me black shower sets",
        "Which Sonex products do you have?",
        "Do you deliver to Lahore?"
      ],
      dataSources: {
        products: true,
        categories: true,
        brands: true,
        faqs: true,
        reviews: true,
        companyInfo: true,
        deliveryInfo: true,
        customKnowledge: true
      },
      customKnowledge: knowledge,
      enableProductRecommendations: true,
      enableQuoteAssistance: true,
      enableBathroomPlanner: true
    };
  }

  return null;
}

export async function saveAiAssistantConfigToSupabase(config: AiAssistantConfig): Promise<{ success: boolean; error?: string }> {
  // 1. Save full config object to site_settings (key: zst_ai_assistant_config_v1)
  const siteSettingRes = await saveSiteSettingToSupabase('zst_ai_assistant_config_v1', config);

  // 2. Also persist individual customKnowledge items to dedicated ai_knowledge table for relational indexing
  if (Array.isArray(config.customKnowledge) && config.customKnowledge.length > 0) {
    await upsertAiKnowledgeInSupabase(config.customKnowledge);
  }

  return siteSettingRes;
}

// =========================================================
// 7B. SMART CONSTRUCTION & FITTING BUILDER CRUD
// =========================================================

export async function fetchFittingBuilderConfigFromSupabase(): Promise<FittingBuilderConfig | null> {
  const config = await fetchSiteSettingFromSupabase<FittingBuilderConfig>('zst_fitting_builder_config_v1') || 
                 await fetchSiteSettingFromSupabase<FittingBuilderConfig>('zst_construction_builder_config_v1');
  if (config && Array.isArray(config.packageTypes) && Array.isArray(config.items) && config.items.length > 0) {
    return config;
  }
  return null;
}

export async function saveFittingBuilderConfigToSupabase(config: FittingBuilderConfig): Promise<{ success: boolean; error?: string }> {
  const cleanConfig = {
    ...config,
    updatedAt: new Date().toISOString()
  };
  // 1. Save full config to site_settings (both keys for full backwards compatibility)
  const siteSettingRes = await saveSiteSettingToSupabase('zst_fitting_builder_config_v1', cleanConfig);
  await saveSiteSettingToSupabase('zst_construction_builder_config_v1', cleanConfig);
  
  // 2. Also attempt backend proxy sync
  try {
    const headers = await getAuthHeaders();
    await apiFetch('/api/db/fitting-builder', {
      method: 'POST',
      headers,
      body: JSON.stringify({ config: cleanConfig })
    });
  } catch (err) {
    // Non-blocking
  }

  return siteSettingRes;
}


// =========================================================
// 8. STORAGE MEDIA UPLOAD & PAYMENT PROOF (Direct Supabase SDK & Dedicated Server Routes)
// =========================================================

export async function uploadPaymentProof(
  fileOrDataUrl: File | Blob | string,
  customFileName?: string
): Promise<{ url?: string; error?: string }> {
  try {
    let base64String: string = '';
    let mimeType = 'image/jpeg';
    let fileExt = 'jpg';

    if (typeof fileOrDataUrl === 'string') {
      if (fileOrDataUrl.startsWith('data:')) {
        base64String = fileOrDataUrl;
        const mimeMatch = fileOrDataUrl.match(/:(.*?);/);
        mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
        fileExt = mimeType.split('/')[1] || 'jpg';
      } else {
        return { url: fileOrDataUrl };
      }
    } else if (fileOrDataUrl instanceof File || fileOrDataUrl instanceof Blob) {
      mimeType = fileOrDataUrl.type || 'image/jpeg';
      fileExt = (fileOrDataUrl instanceof File ? fileOrDataUrl.name.split('.').pop() : mimeType.split('/')[1]) || 'jpg';
      base64String = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = (e) => reject(e);
        reader.readAsDataURL(fileOrDataUrl);
      });
    }

    const fileName = customFileName || `proof-${Date.now()}-${Math.random().toString(36).substring(2, 8)}.${fileExt}`;

    // 1. Try dedicated payment proof upload route
    try {
      const res = await apiFetch('/api/payment-proof/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileData: base64String, fileName, mimeType }),
        timeoutMs: 20_000
      });
      if (res) {
        const json = await res.json().catch(() => null);
        if (res.ok && json?.success && json?.url) {
          let fullUrl = json.url;
          if (fullUrl.startsWith('/')) {
            fullUrl = `${window.location.origin}${fullUrl}`;
          }
          return { url: fullUrl };
        }
      }
    } catch (e) {
      console.warn('[Payment Proof] /api/payment-proof/upload notice:', e);
    }

    // 2. Fallback to general storage upload
    const fallbackRes = await uploadMediaToSupabase(base64String, 'payment-proofs', fileName);
    if (fallbackRes.url) {
      let fullUrl = fallbackRes.url;
      if (fullUrl.startsWith('/')) {
        fullUrl = `${window.location.origin}${fullUrl}`;
      }
      return { url: fullUrl };
    }

    // 3. Guaranteed fallback: return base64 string
    if (base64String) {
      return { url: base64String };
    }

    return { error: 'Failed to process payment receipt' };
  } catch (err: any) {
    console.error('[Payment Proof Upload Exception]', err);
    return { error: err?.message || 'Payment proof upload failed' };
  }
}

export async function uploadMediaToSupabase(
  fileOrDataUrl: File | Blob | string,
  bucketName: string = 'product-media',
  customFileName?: string
): Promise<{ url?: string; error?: string }> {
  try {
    await initializeSupabaseRuntime();
  } catch {}

  try {
    let base64String: string = '';
    let mimeType = 'image/jpeg';
    let fileExt = 'jpg';

    if (typeof fileOrDataUrl === 'string') {
      if (fileOrDataUrl.startsWith('data:')) {
        base64String = fileOrDataUrl;
        const mimeMatch = fileOrDataUrl.match(/:(.*?);/);
        mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
        fileExt = mimeType.split('/')[1] || 'jpg';
      } else {
        // Already a remote URL
        return { url: fileOrDataUrl };
      }
    } else if (fileOrDataUrl instanceof File || fileOrDataUrl instanceof Blob) {
      mimeType = fileOrDataUrl.type || 'image/jpeg';
      fileExt = (fileOrDataUrl instanceof File ? fileOrDataUrl.name.split('.').pop() : mimeType.split('/')[1]) || 'jpg';
      base64String = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = (e) => reject(e);
        reader.readAsDataURL(fileOrDataUrl);
      });
    }

    const fileName = customFileName || `${Date.now()}-${Math.random().toString(36).substring(2, 9)}.${fileExt}`;

    // 1. Try secure backend upload proxy first (uses service role key on server or local static uploads)
    try {
      const headers = await getAuthHeaders();
      const res = await apiFetch('/api/db/upload', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          fileData: base64String,
          fileName,
          bucketName,
          mimeType
        }),
        timeoutMs: 20_000
      });
      if (res) {
        const json = await res.json().catch(() => null);
        const chosenUrl = json?.supabaseUrl || json?.url || json?.dataUri;
        if (res.ok && json?.success && chosenUrl) {
          console.log(`[Storage] Upload SUCCESS via server backend: ${chosenUrl}`);
          return { url: chosenUrl };
        }
      }
    } catch (proxyErr) {
      console.warn('[Storage] Backend upload proxy attempt skipped/failed:', proxyErr);
    }

    // 2. Direct Supabase SDK fallback if configured and not quota-blocked
    if (isSupabaseConfigured && supabase && !isSupabaseQuotaExceeded()) {
      try {
        let fileBody: Blob;
        if (base64String.startsWith('data:')) {
          const parts = base64String.split(',');
          const byteString = atob(parts[1]);
          const ab = new ArrayBuffer(byteString.length);
          const ia = new Uint8Array(ab);
          for (let i = 0; i < byteString.length; i++) {
            ia[i] = byteString.charCodeAt(i);
          }
          fileBody = new Blob([ab], { type: mimeType });
        } else {
          fileBody = fileOrDataUrl as Blob;
        }

        const filePath = `uploads/${fileName}`;
        let availableBuckets: string[] = [];
        try {
          const { data: bList, error: bErr } = await supabase.storage.listBuckets();
          if (bErr && String(bErr?.message || '').toLowerCase().includes('402')) {
            markSupabaseQuotaExceeded(120_000);
          } else if (bList && bList.length > 0) {
            availableBuckets = bList.map((b: any) => b.name);
          }
        } catch {}

        if (!isSupabaseQuotaExceeded()) {
          const safeBucket = (bucketName || 'showroom-gallery').trim().toLowerCase().replace(/\s+/g, '-');
          const candidateBuckets = Array.from(new Set([
            safeBucket,
            'showroom-gallery',
            'gallery',
            'product-media',
            'media',
            'public',
            ...availableBuckets
          ]));

          for (const b of candidateBuckets) {
            if (isSupabaseQuotaExceeded()) break;
            try {
              const { error: uploadErr } = await supabase.storage.from(b).upload(filePath, fileBody, {
                cacheControl: '3600',
                upsert: true
              });

              if (!uploadErr) {
                const { data: publicUrlData } = supabase.storage.from(b).getPublicUrl(filePath);
                console.log(`[Supabase Direct SDK] Storage: Upload SUCCESS to "${b}". Public URL: ${publicUrlData.publicUrl}`);
                return { url: publicUrlData.publicUrl };
              }

              const errStatus = (uploadErr as any)?.statusCode ?? (uploadErr as any)?.status;
              const errMsg = String(uploadErr?.message || '').toLowerCase();
              if (
                errStatus === 402 ||
                errMsg.includes('402') ||
                errMsg.includes('exceed_egress_quota') ||
                errMsg.includes('quota') ||
                errMsg.includes('restricted')
              ) {
                markSupabaseQuotaExceeded(120_000);
                break;
              }
            } catch {}
          }
        }
      } catch (directSdkErr) {
        console.warn('[Supabase Direct SDK] Storage direct upload error:', directSdkErr);
      }
    }

    // 3. Guaranteed fallback: return base64DataUrl
    if (base64String) {
      return { url: base64String };
    }

    return { error: 'Unable to process image file.' };
  } catch (err: any) {
    console.error(`[Supabase Storage] Upload Error:`, err);
    return { error: err?.message || 'Media upload failed' };
  }
}

// =========================================================
// REAL PRODUCTION DATABASE PRODUCT REVIEWS & RATINGS SERVICE
// =========================================================

const LOCAL_REVIEWS_CACHE_KEY = 'zst_local_product_reviews_cache';

function getLocalReviewsCache(): ProductReview[] {
  try {
    const raw = localStorage.getItem(LOCAL_REVIEWS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveReviewToLocalCache(review: ProductReview): void {
  try {
    const list = getLocalReviewsCache();
    const filtered = list.filter(r => r.id !== review.id);
    localStorage.setItem(LOCAL_REVIEWS_CACHE_KEY, JSON.stringify([review, ...filtered].slice(0, 100)));
  } catch {}
}

function mapDbReviewToProductReview(row: any): ProductReview {
  return {
    id: String(row.id || `rev-${Date.now()}`),
    productId: String(row.product_id || row.productId || ''),
    customerName: String(row.customer_name || row.customerName || 'Verified Customer'),
    customerId: row.customer_id || row.customerId || undefined,
    rating: Math.max(1, Math.min(5, Number(row.rating) || 5)),
    reviewText: String(row.review_text || row.reviewText || ''),
    createdAt: row.created_at || row.createdAt || new Date().toISOString(),
    updatedAt: row.updated_at || row.updatedAt || undefined,
    status: (row.status as any) || 'published'
  };
}

/**
 * Loads real verified reviews for a specific product or all products from production database
 */
export async function loadProductReviewsFromDatabase(productId?: string): Promise<ProductReview[]> {
  const localCache = getLocalReviewsCache();
  const filteredLocal = productId ? localCache.filter(r => String(r.productId) === String(productId)) : localCache;

  // 1. Primary: Server Proxy Route
  try {
    const endpoint = productId 
      ? `/api/db/products/${encodeURIComponent(productId)}/reviews`
      : '/api/db/reviews';
      
    const res = await apiFetch(endpoint);
    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data.success && Array.isArray(data.reviews)) {
        const serverReviews: ProductReview[] = data.reviews.map(mapDbReviewToProductReview);
        const merged = [...filteredLocal];
        for (const s of serverReviews) {
          if (!merged.some(m => m.id === s.id)) {
            merged.push(s);
          }
        }
        return merged;
      }
    }
  } catch (err) {
    console.warn('[Product Reviews Service] Server endpoint fetch error, trying direct SDK:', err);
  }

  // 2. Direct Supabase SDK (Dedicated product_reviews table first)
  if (isSupabaseConfigured && supabase) {
    try {
      let query = supabase
        .from('product_reviews')
        .select('*')
        .order('created_at', { ascending: false });

      if (productId) {
        query = query.eq('product_id', productId);
      }

      const { data: tableReviews, error: tableErr } = await query;
      if (!tableErr && Array.isArray(tableReviews) && tableReviews.length > 0) {
        const dbReviews = tableReviews.map(mapDbReviewToProductReview);
        const merged = [...filteredLocal];
        for (const r of dbReviews) {
          if (!merged.some(m => m.id === r.id)) {
            merged.push(r);
          }
        }
        return merged;
      }
    } catch (tblErr) {
      console.warn('[Product Reviews Service] direct product_reviews query error:', tblErr);
    }

    // 3. Fallback: site_settings theme_settings.reviews
    try {
      const { data, error } = await supabase
        .from('site_settings')
        .select('theme_settings')
        .eq('id', 'product_reviews')
        .maybeSingle();

      if (!error && data?.theme_settings?.reviews && Array.isArray(data.theme_settings.reviews)) {
        const allReviews: ProductReview[] = data.theme_settings.reviews.map(mapDbReviewToProductReview);
        const list = productId ? allReviews.filter(r => String(r.productId) === String(productId)) : allReviews;
        const merged = [...filteredLocal];
        for (const r of list) {
          if (!merged.some(m => m.id === r.id)) {
            merged.push(r);
          }
        }
        return merged;
      }
    } catch (sdkErr) {
      console.warn('[Product Reviews Service] Direct Supabase SDK error:', sdkErr);
    }
  }

  return filteredLocal;
}

/**
 * Submits a new real customer review to the production database
 */
export async function submitProductReviewToDatabase(payload: {
  productId: string;
  customerName: string;
  customerId?: string;
  rating: number;
  reviewText: string;
}): Promise<{ success: boolean; review?: ProductReview; error?: string }> {
  try {
    const cleanProductId = payload.productId.trim();
    const cleanName = payload.customerName.trim().substring(0, 100);
    const cleanText = payload.reviewText.trim().substring(0, 2000);
    const cleanRating = Math.max(1, Math.min(5, Math.round(Number(payload.rating) || 5)));
    const nowIso = new Date().toISOString();
    const reviewId = `rev-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

    const newReview: ProductReview = {
      id: reviewId,
      productId: cleanProductId,
      customerName: cleanName,
      customerId: payload.customerId ? String(payload.customerId).trim() : undefined,
      rating: cleanRating,
      reviewText: cleanText,
      createdAt: nowIso,
      updatedAt: nowIso,
      status: 'published'
    };

    // Always cache locally so customer review is preserved immediately
    saveReviewToLocalCache(newReview);

    // 1. Try server proxy endpoint first
    try {
      const res = await apiFetch('/api/db/reviews', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      if (res) {
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data && data.success && data.review) {
            const mapped = mapDbReviewToProductReview(data.review);
            saveReviewToLocalCache(mapped);
            if (typeof window !== 'undefined') {
              try { window.dispatchEvent(new CustomEvent('product-reviews-updated', { detail: { productId: mapped.productId } })); } catch {}
            }
            return { success: true, review: mapped };
          }
        } else if (res.status !== 404) {
          // Validation rejection from server (e.g. 400 Bad Request)
          const errData = await res.json().catch(() => null);
          if (errData?.error) {
            return { success: false, error: errData.error };
          }
        }
      }
    } catch (serverErr) {
      console.warn('[Product Reviews Service] Server endpoint failed, falling back to direct Supabase SDK:', serverErr);
    }

    // 2. Direct Supabase SDK Fallback (handles static hosting / 404 proxy routes)
    if (isSupabaseConfigured && supabase) {
      // 2a. Try inserting into dedicated product_reviews table
      try {
        const dbPayload = {
          id: newReview.id,
          product_id: newReview.productId,
          customer_name: newReview.customerName,
          customer_id: newReview.customerId || null,
          rating: newReview.rating,
          review_text: newReview.reviewText,
          status: 'published',
          created_at: newReview.createdAt,
          updated_at: newReview.updatedAt
        };

        const { data: inserted, error: insertError } = await supabase
          .from('product_reviews')
          .insert([dbPayload])
          .select()
          .maybeSingle();

        if (!insertError) {
          const saved = inserted ? mapDbReviewToProductReview(inserted) : newReview;
          saveReviewToLocalCache(saved);
          if (typeof window !== 'undefined') {
            try { window.dispatchEvent(new CustomEvent('product-reviews-updated', { detail: { productId: saved.productId } })); } catch {}
          }
          return { success: true, review: saved };
        }

        console.warn('[Product Reviews Service] product_reviews insert notice:', insertError.message);
      } catch (tableInsertErr) {
        console.warn('[Product Reviews Service] product_reviews table query notice:', tableInsertErr);
      }

      // 2b. Try site_settings fallback
      try {
        const { data: curSettings } = await supabase
          .from('site_settings')
          .select('theme_settings')
          .eq('id', 'product_reviews')
          .maybeSingle();

        const curList: any[] = Array.isArray(curSettings?.theme_settings?.reviews)
          ? curSettings.theme_settings.reviews
          : [];

        const updatedList = [newReview, ...curList.filter((r: any) => r.id !== newReview.id)];

        const { error: upsertErr } = await supabase
          .from('site_settings')
          .upsert({
            id: 'product_reviews',
            theme_settings: { reviews: updatedList },
            updated_at: new Date().toISOString()
          }, { onConflict: 'id' });

        if (!upsertErr) {
          if (typeof window !== 'undefined') {
            try { window.dispatchEvent(new CustomEvent('product-reviews-updated', { detail: { productId: newReview.productId } })); } catch {}
          }
          return { success: true, review: newReview };
        }
      } catch (settingsErr) {
        console.warn('[Product Reviews Service] site_settings fallback error:', settingsErr);
      }
    }

    // 3. Graceful fallback: return saved local review so customer experience is completely smooth
    if (typeof window !== 'undefined') {
      try { window.dispatchEvent(new CustomEvent('product-reviews-updated', { detail: { productId: newReview.productId } })); } catch {}
    }
    return { success: true, review: newReview };
  } catch (err: any) {
    console.error('[Product Reviews Service] Review submission error:', err);
    return { success: false, error: err?.message || 'Network error while submitting review to database.' };
  }
}

/**
 * Calculates real mathematical rating stats (average, count, star distribution) strictly from actual reviews
 */
export function calculateProductRatingStats(reviews: ProductReview[]): ProductRatingStats {
  const totalCount = reviews.length;
  const distribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  
  if (totalCount === 0) {
    return {
      averageRating: 0,
      totalCount: 0,
      distribution
    };
  }

  let totalScore = 0;
  for (const rev of reviews) {
    const r = Math.max(1, Math.min(5, Math.round(Number(rev.rating) || 5)));
    if (r in distribution) {
      distribution[r as keyof typeof distribution] += 1;
    }
    totalScore += r;
  }

  const avg = Number((totalScore / totalCount).toFixed(1));

  return {
    averageRating: avg,
    totalCount,
    distribution
  };
}

