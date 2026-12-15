import React from 'react';

const SUPABASE_STORAGE_ORIGIN = 'https://hdbqzhyaluwbktogbfvu.supabase.co';
const SUPABASE_STORAGE_PUBLIC_PREFIX = `${SUPABASE_STORAGE_ORIGIN}/storage/v1/object/public`;

export type ImageSubsystem =
  | 'category'
  | 'hero'
  | 'brand'
  | 'gallery'
  | 'about'
  | 'product'
  | 'global';

// Intended local AI-generated showroom imagery (for Hero, Categories, Brands, Gallery, About sections ONLY — never for product cards)
export const SHOWROOM_LOCAL_IMAGES = {
  hero: '/assets/images/luxury_showroom_hero_1785655655475.jpg',
  faucets: '/assets/images/luxury_faucet_shower_1785655667949.jpg',
  materials: '/assets/images/building_materials_display_1785655681621.jpg',
} as const;

// Scoped session-level failed image tracking to isolate subsystems and stop infinite retries
const failedImageUrlsByScope = new Map<ImageSubsystem, Set<string>>();
const failedSupabaseStorageUrls = new Set<string>();
const SUPABASE_BLOCKED_SESSION_KEY = 'zst_supa_storage_blocked_until';
const INLINE_API_UNAVAILABLE_SESSION_KEY = 'zst_inline_api_unavailable_until';

// Confirmed dead external image IDs (HEAD 404 text/html) so stale caches fall back immediately
const KNOWN_DEAD_IMAGE_SUBSTRINGS = [
  'photo-1585909692994-394e33917d0d',
  'photo-1541888946425-d0fbb186a5b7',
];

function readSessionTimestamp(key: string): number {
  try {
    if (typeof window !== 'undefined' && typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(key);
      const parsed = raw ? Number(raw) : 0;
      return Number.isFinite(parsed) && parsed > Date.now() ? parsed : 0;
    }
  } catch {}
  return 0;
}

function writeSessionTimestamp(key: string, untilTs: number): void {
  try {
    if (typeof window !== 'undefined' && typeof sessionStorage !== 'undefined') {
      if (untilTs > Date.now()) {
        sessionStorage.setItem(key, String(untilTs));
      } else {
        sessionStorage.removeItem(key);
      }
    }
  } catch {}
}

let supabaseStorageBlockedUntil = readSessionTimestamp(SUPABASE_BLOCKED_SESSION_KEY);
let inlineApiUnavailableUntil = readSessionTimestamp(INLINE_API_UNAVAILABLE_SESSION_KEY);
let supabaseProbeInFlight: Promise<boolean> | null = null;
let lastSupabaseProbeAt = 0;

const placeholderCache = new Map<string, string>();

function getScopeSet(scope: ImageSubsystem): Set<string> {
  let set = failedImageUrlsByScope.get(scope);
  if (!set) {
    set = new Set<string>();
    failedImageUrlsByScope.set(scope, set);
  }
  return set;
}

export function isShowroomLocalImage(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  return trimmed.startsWith('/assets/images/') || trimmed.includes('/assets/images/');
}

function canonicalizeUrlForCompare(val?: string | null): string {
  if (!val || typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return trimmed;
  try {
    const baseOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://localhost';
    const parsed = new URL(trimmed, baseOrigin);
    if (parsed.origin === baseOrigin) {
      return `${parsed.pathname}${parsed.search}`;
    }
    return parsed.href;
  } catch {
    return trimmed;
  }
}

const INVALID_IMAGE_TOKENS = new Set([
  'undefined',
  'null',
  'none',
  'n/a',
  'na',
  'false',
  'true',
  'placeholder',
  'no-image',
  'no_image',
  '[null]',
  '[undefined]',
  '{}',
  '[]',
  '""',
  "''",
]);

function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function safeDecodeURIComponent(value: string): string {
  if (!value) return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function isSupabaseStorageBlocked(): boolean {
  return Date.now() < supabaseStorageBlockedUntil;
}

export function markSupabaseStorageBlocked(cooldownMs: number = 60_000): void {
  const nextUntil = Date.now() + Math.max(5_000, cooldownMs);
  const wasBlocked = isSupabaseStorageBlocked();
  if (nextUntil > supabaseStorageBlockedUntil) {
    supabaseStorageBlockedUntil = nextUntil;
    writeSessionTimestamp(SUPABASE_BLOCKED_SESSION_KEY, nextUntil);
  }
  if (!wasBlocked && typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent('zst_supabase_storage_blocked'));
    } catch {}
  }
}

export function clearSupabaseStorageBlocked(): void {
  supabaseStorageBlockedUntil = 0;
  failedSupabaseStorageUrls.clear();
  lastSupabaseProbeAt = 0;
  writeSessionTimestamp(SUPABASE_BLOCKED_SESSION_KEY, 0);
}

export function isInlineMediaUrl(url?: string | null): boolean {
  return typeof url === 'string' && url.includes('/api/media/inline/');
}

export function markInlineApiUnavailable(cooldownMs: number = 180_000): void {
  const until = Date.now() + Math.max(5_000, cooldownMs);
  if (until > inlineApiUnavailableUntil) {
    inlineApiUnavailableUntil = until;
    writeSessionTimestamp(INLINE_API_UNAVAILABLE_SESSION_KEY, until);
  }
}

export function isKnownDeadImageUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  return KNOWN_DEAD_IMAGE_SUBSTRINGS.some(token => url.includes(token));
}

export function markImageUrlFailed(
  url?: string | null,
  scope: ImageSubsystem = 'global'
): void {
  if (!url || typeof url !== 'string') return;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('data:image/svg+xml')) return;
  // Local showroom imagery should never be permanently poisoned across cards or sections
  if (isShowroomLocalImage(trimmed)) return;
  getScopeSet(scope).add(trimmed);
}

export function isImageUrlFailed(
  url?: string | null,
  scope: ImageSubsystem = 'global'
): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || isShowroomLocalImage(trimmed)) return false;
  return getScopeSet(scope).has(trimmed);
}

export function resetFailedImageUrls(scope?: ImageSubsystem): void {
  if (scope) {
    failedImageUrlsByScope.delete(scope);
    return;
  }
  failedImageUrlsByScope.clear();
  failedSupabaseStorageUrls.clear();
}

export function isSupabaseStorageUrl(url?: string | null): boolean {
  return typeof url === 'string' && url.includes('.supabase.co/storage/');
}

export function isImageSourceUnusable(
  url?: string | null,
  scope: ImageSubsystem = 'global'
): boolean {
  if (!url || typeof url !== 'string') return true;
  const trimmed = url.trim();
  if (!trimmed) return true;
  if (isKnownDeadImageUrl(trimmed)) return true;
  if (isImageUrlFailed(trimmed, scope)) return true;
  if (isSupabaseStorageBlocked() && isSupabaseStorageUrl(trimmed)) return true;
  if (Date.now() < inlineApiUnavailableUntil && isInlineMediaUrl(trimmed)) return true;
  return false;
}

/**
 * Lightweight deduplicated probe when a Supabase Storage <img> fails in the browser,
 * so HTTP 402 quota exhaustion immediately pauses redundant Supabase image requests
 * without false-blocking on a single missing 404 file.
 */
export async function probeSupabaseStorageStatus(sampleUrl: string): Promise<boolean> {
  if (isSupabaseStorageBlocked()) return true;
  if (typeof fetch !== 'function' || !isSupabaseStorageUrl(sampleUrl)) return false;

  const now = Date.now();
  if (supabaseProbeInFlight) return supabaseProbeInFlight;
  if (now - lastSupabaseProbeAt < 15_000) return isSupabaseStorageBlocked();

  lastSupabaseProbeAt = now;
  supabaseProbeInFlight = (async () => {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeoutId = controller ? setTimeout(() => controller.abort(), 3500) : null;
      const res = await fetch(sampleUrl, {
        method: 'HEAD',
        signal: controller?.signal,
      });
      if (timeoutId) clearTimeout(timeoutId);
      if (res.status === 402) {
        markSupabaseStorageBlocked(60_000);
        return true;
      }
      return false;
    } catch {
      return isSupabaseStorageBlocked();
    } finally {
      supabaseProbeInFlight = null;
    }
  })();

  return supabaseProbeInFlight;
}

/**
 * Generates a crisp, light studio SVG placeholder matching Zafar Sarwar Traders' storefront surfaces.
 * Works cleanly inside light cards (even with mix-blend-multiply) and dark modals without harsh black boxes.
 */
export function getNeutralImagePlaceholder(category?: string, name?: string): string {
  const rawLabel = (category || name || 'Zafar Sarwar Traders').trim();
  const shortLabel = rawLabel.length > 26 ? `${rawLabel.slice(0, 23).trim()}...` : rawLabel;
  const cacheKey = shortLabel.toLowerCase();

  const cached = placeholderCache.get(cacheKey);
  if (cached) return cached;

  const safeLabel = escapeXml(shortLabel || 'Product Display');
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600" role="img" aria-label="Product image unavailable">',
    '<defs>',
    '<linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">',
    '<stop offset="0%" stop-color="#f8fafc"/>',
    '<stop offset="100%" stop-color="#eef2f6"/>',
    '</linearGradient>',
    '</defs>',
    '<rect width="600" height="600" rx="24" fill="url(#bg)"/>',
    '<rect x="28" y="28" width="544" height="544" rx="18" fill="none" stroke="#cbd5e1" stroke-width="2" stroke-dasharray="8 6"/>',
    '<g transform="translate(240,206)" fill="none" stroke="#2563eb" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.78">',
    '<rect x="0" y="0" width="120" height="96" rx="16" fill="#ffffff" stroke="#94a3b8" stroke-width="2.5"/>',
    '<circle cx="38" cy="34" r="9"/>',
    '<path d="M14 78 L46 48 L72 72 L90 56 L106 78"/>',
    '</g>',
    `<text x="300" y="354" text-anchor="middle" fill="#0f172a" font-family="system-ui, -apple-system, sans-serif" font-size="21" font-weight="700">${safeLabel}</text>`,
    '<text x="300" y="388" text-anchor="middle" fill="#64748b" font-family="system-ui, -apple-system, sans-serif" font-size="14" font-weight="500">Product Image Updating Soon</text>',
    '</svg>'
  ].join('');

  const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  if (placeholderCache.size < 100) {
    placeholderCache.set(cacheKey, dataUri);
  }
  return dataUri;
}

export const NEUTRAL_IMAGE_PLACEHOLDER = getNeutralImagePlaceholder('Zafar Sarwar Traders');

// Kept for backwards compatibility with any legacy callers; maps strictly to neutral placeholder (no Unsplash)
export const CATEGORY_FALLBACK_IMAGES: Record<string, string> = {
  default: NEUTRAL_IMAGE_PLACEHOLDER
};

export function getCategoryFallbackImage(category?: string, name?: string): string {
  return getNeutralImagePlaceholder(category, name);
}

/**
 * Intended local AI-generated showroom fallback candidates ONLY for editorial/section placements
 * (Hero banners, Category cards, Brand visuals, Showroom Gallery, About section).
 * Never used as product card photography.
 */
export function getSectionFallbackCandidates(
  sectionType: 'hero' | 'category' | 'brand' | 'gallery' | 'about',
  category?: string,
  name?: string
): string[] {
  const hint = `${category || ''} ${name || ''}`.toLowerCase();

  if (
    hint.includes('faucet') ||
    hint.includes('shower') ||
    hint.includes('mixer') ||
    hint.includes('tap') ||
    hint.includes('faisal') ||
    hint.includes('grohe') ||
    hint.includes('hansgrohe')
  ) {
    return [
      SHOWROOM_LOCAL_IMAGES.faucets,
      SHOWROOM_LOCAL_IMAGES.hero,
      SHOWROOM_LOCAL_IMAGES.materials,
    ];
  }

  if (
    hint.includes('pipe') ||
    hint.includes('pvc') ||
    hint.includes('upvc') ||
    hint.includes('cpvc') ||
    hint.includes('ppr') ||
    hint.includes('cement') ||
    hint.includes('sand') ||
    hint.includes('crush') ||
    hint.includes('construction') ||
    hint.includes('building') ||
    hint.includes('material') ||
    hint.includes('plumb') ||
    hint.includes('paint') ||
    hint.includes('putty') ||
    hint.includes('pump') ||
    hint.includes('tank') ||
    hint.includes('valve') ||
    hint.includes('dura') ||
    hint.includes('popular') ||
    hint.includes('nippon')
  ) {
    return [
      SHOWROOM_LOCAL_IMAGES.materials,
      SHOWROOM_LOCAL_IMAGES.hero,
      SHOWROOM_LOCAL_IMAGES.faucets,
    ];
  }

  if (sectionType === 'hero' || sectionType === 'about') {
    return [
      SHOWROOM_LOCAL_IMAGES.hero,
      SHOWROOM_LOCAL_IMAGES.faucets,
      SHOWROOM_LOCAL_IMAGES.materials,
    ];
  }

  return [
    SHOWROOM_LOCAL_IMAGES.hero,
    SHOWROOM_LOCAL_IMAGES.faucets,
    SHOWROOM_LOCAL_IMAGES.materials,
  ];
}

/**
 * Resolves an image for non-product sections (hero banners, categories, brands, gallery, about)
 * falling back to intended local showroom assets if the primary URL is missing, failed, or quota-blocked.
 */
export function resolveSectionImage(
  primaryUrl?: string | null | unknown,
  sectionType: 'hero' | 'category' | 'brand' | 'gallery' | 'about' = 'category',
  category?: string,
  name?: string,
  alternateUrls: (string | null | undefined)[] = []
): string {
  const normalizedList: string[] = [];
  const pushValid = (raw?: unknown) => {
    const norm = normalizeRawImagePath(raw);
    if (
      norm &&
      !norm.startsWith('data:image/svg+xml') &&
      !isImageSourceUnusable(norm, sectionType) &&
      !normalizedList.includes(norm)
    ) {
      normalizedList.push(norm);
    }
  };

  pushValid(primaryUrl);
  for (const alt of alternateUrls) {
    pushValid(alt);
  }
  for (const showroomCand of getSectionFallbackCandidates(sectionType, category, name)) {
    pushValid(showroomCand);
  }

  return normalizedList[0] || getNeutralImagePlaceholder(category, name);
}

/**
 * Extracts and normalizes a raw image input WITHOUT substituting a placeholder for empty strings.
 * Ideal for persistence layers (localStorage/CMS) so empty images are never overwritten with placeholders.
 */
export function normalizeRawImagePath(image?: unknown): string {
  if (!image) return '';

  if (typeof image === 'object') {
    if (Array.isArray(image)) {
      for (const item of image) {
        const res = normalizeRawImagePath(item);
        if (res) return res;
      }
      return '';
    }
    const obj = image as Record<string, unknown>;
    for (const key of ['url', 'image', 'src', 'publicUrl', 'imageUrl']) {
      if (typeof obj[key] === 'string') {
        const res = normalizeRawImagePath(obj[key]);
        if (res) return res;
      }
    }
    return '';
  }

  if (typeof image !== 'string') return '';

  let trimmed = image.trim();

  // Unwrap JSON-encoded image arrays like '["/uploads/a.jpg"]'
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const res = normalizeRawImagePath(item);
          if (res) return res;
        }
        return '';
      }
    } catch {
      // Keep original string if not valid JSON
    }
  }

  if (trimmed === '' || trimmed.length < 3 || INVALID_IMAGE_TOKENS.has(trimmed.toLowerCase())) {
    return '';
  }

  // Keep inline data URIs (data:image/*) and blob URIs intact
  if (trimmed.startsWith('data:image/') || trimmed.startsWith('blob:')) {
    return trimmed;
  }
  if (trimmed.startsWith('data:')) {
    return '';
  }

  // Convert accidental Windows backslashes
  if (trimmed.includes('\\')) {
    trimmed = trimmed.replace(/\\/g, '/');
  }

  // Rewrite legacy Vite `/src/assets/` path to served `/assets/` path
  if (trimmed.startsWith('/src/assets/')) {
    return trimmed.replace('/src/assets/', '/assets/').replace(/ /g, '%20');
  }
  if (trimmed.startsWith('src/assets/')) {
    return `/${trimmed.replace('src/assets/', 'assets/').replace(/ /g, '%20')}`;
  }
  if (trimmed.startsWith('assets/')) {
    return `/${trimmed.replace(/ /g, '%20')}`;
  }

  // Keep local inline media proxy URLs untouched (ensure leading slash)
  if (trimmed.startsWith('/api/media/inline/')) {
    return trimmed;
  }
  if (trimmed.startsWith('api/media/inline/')) {
    return `/${trimmed}`;
  }

  // Resolve explicit relative Supabase bucket paths ONLY (never rewrite /uploads/)
  if (trimmed.startsWith('project media/')) {
    return `${SUPABASE_STORAGE_PUBLIC_PREFIX}/${trimmed.replace(/^project media\//, 'project%20media/').replace(/ /g, '%20')}`;
  }
  if (trimmed.startsWith('project-media/')) {
    return `${SUPABASE_STORAGE_PUBLIC_PREFIX}/${trimmed.replace(/ /g, '%20')}`;
  }
  if (trimmed.startsWith('/storage/v1/object/public/')) {
    return `${SUPABASE_STORAGE_ORIGIN}${trimmed.replace(/ /g, '%20')}`;
  }

  // Preserve full http(s) URLs untouched except space encoding
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    const encodedUrl = trimmed.includes(' ') ? trimmed.replace(/ /g, '%20') : trimmed;
    try {
      const parsed = new URL(encodedUrl);
      if (!parsed.hostname || (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost')) {
        return '';
      }
      return encodedUrl;
    } catch {
      return '';
    }
  }

  // Preserve local `/uploads/` paths (do NOT rewrite to supabase.co)
  if (trimmed.startsWith('/uploads/') || trimmed.startsWith('uploads/') || trimmed.includes('/uploads/')) {
    const rawTail = trimmed.includes('/uploads/')
      ? trimmed.split('/uploads/').pop() || ''
      : trimmed.replace(/^uploads\//, '');
    const [rawFilePart, queryPart] = rawTail.split('?');
    const cleanFile = rawFilePart.replace(/^\/+/, '');
    if (!cleanFile) return '';
    const encodedSegments = cleanFile
      .split('/')
      .filter(Boolean)
      .map(seg => encodeURIComponent(safeDecodeURIComponent(seg)));
    if (encodedSegments.length === 0) return '';
    return `/uploads/${encodedSegments.join('/')}${queryPart ? `?${queryPart}` : ''}`;
  }

  // Relative root paths
  if (trimmed.startsWith('/')) {
    return trimmed.includes(' ') ? trimmed.replace(/ /g, '%20') : trimmed;
  }

  // Reject bare malformed non-URL strings without slash or image extension (e.g. "none", "bad_url")
  const hasImageExt = /\.(avif|gif|jpe?g|png|svg|webp)(\?.*)?$/i.test(trimmed);
  if (!trimmed.includes('/') && !hasImageExt) {
    return '';
  }

  return trimmed.startsWith('/') || trimmed.includes('/')
    ? `/${trimmed.replace(/^\/+/, '').replace(/ /g, '%20')}`
    : (trimmed.includes(' ') ? trimmed.replace(/ /g, '%20') : trimmed);
}

/**
 * Cleans and normalizes an image URL for UI display, returning a clean neutral SVG placeholder if missing.
 */
export function normalizeProductImage(image?: string | null | any, category?: string, name?: string): string {
  const normalized = normalizeRawImagePath(image);
  if (normalized) return normalized;
  return getNeutralImagePlaceholder(category, name);
}

/**
 * Collects all deduplicated legitimate candidate image URLs from a product record
 * (primary -> gallery -> legacy aliases -> variant images -> paint shade images).
 */
export function getProductImageFallbacks(product: any): string[] {
  if (!product || typeof product !== 'object') return [];

  const rawCandidates: unknown[] = [];

  if (product.image) rawCandidates.push(product.image);

  if (Array.isArray(product.images)) {
    rawCandidates.push(...product.images);
  } else if (typeof product.images === 'string' && product.images.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(product.images);
      if (Array.isArray(parsed)) rawCandidates.push(...parsed);
    } catch {}
  }

  rawCandidates.push(
    product.imageUrl,
    product.image_url,
    product.coverImage,
    product.cover_image,
    product.main_image,
    product.thumbnail,
    product.photo
  );

  // Legitimate product variant photos belonging to this product
  const variantLists = [product.variantsList, product.variantsConfig?.variants];
  for (const list of variantLists) {
    if (Array.isArray(list)) {
      for (const v of list) {
        if (v && v.image) rawCandidates.push(v.image);
      }
    }
  }

  // Legitimate paint shade / shade-sheet images belonging to this product
  rawCandidates.push(product.shadeSheetUrl, product.paintShadesConfig?.shadeSheetUrl);
  const shadeLists = [product.shadesList, product.paintShadesConfig?.shades];
  for (const list of shadeLists) {
    if (Array.isArray(list)) {
      for (const s of list) {
        if (s && (s.referenceImage || s.image)) {
          rawCandidates.push(s.referenceImage || s.image);
        }
      }
    }
  }

  const seen = new Set<string>();
  const result: string[] = [];

  for (const cand of rawCandidates) {
    const norm = normalizeRawImagePath(cand);
    if (norm && !norm.startsWith('data:image/svg+xml') && !seen.has(norm)) {
      seen.add(norm);
      result.push(norm);
    }
  }

  return result;
}

/**
 * Resolves the best available primary image URL from a Product record, honoring strict priority:
 * 1) Valid original product image -> 2) Existing local (/assets/, /uploads/) ->
 * 3) Existing inline (/api/media/inline/, data:) -> 4) Legitimate gallery/variant/shade ->
 * 5) Neutral SVG placeholder ONLY if all legitimate sources are missing or unusable.
 */
export function resolveProductImage(product: any): string {
  if (!product) return NEUTRAL_IMAGE_PLACEHOLDER;
  if (typeof product === 'string') {
    const norm = normalizeRawImagePath(product);
    if (!norm || isImageSourceUnusable(norm, 'product')) return NEUTRAL_IMAGE_PLACEHOLDER;
    return norm;
  }

  const candidates = getProductImageFallbacks(product);
  const workingCandidates = candidates.filter(url => !isImageSourceUnusable(url, 'product'));

  if (workingCandidates.length === 0) {
    return getNeutralImagePlaceholder(product.category, product.name);
  }

  // Primary candidate (workingCandidates[0]) is already valid & neither failed nor quota-blocked
  return workingCandidates[0];
}

/**
 * Normalizes an array of product gallery images for UI display,
 * automatically filtering out empty/failed/quota-blocked URLs so valid alternates move first.
 */
export function normalizeProductImages(
  images?: (string | null | undefined)[],
  primaryImage?: string | null,
  category?: string,
  name?: string
): string[] {
  const result: string[] = [];
  const primary = normalizeRawImagePath(primaryImage);

  if (primary && !primary.startsWith('data:image/svg+xml') && !isImageSourceUnusable(primary, 'product')) {
    result.push(primary);
  }

  if (Array.isArray(images)) {
    for (const img of images) {
      const norm = normalizeRawImagePath(img);
      if (
        norm &&
        !norm.startsWith('data:image/svg+xml') &&
        !isImageSourceUnusable(norm, 'product') &&
        !result.includes(norm)
      ) {
        result.push(norm);
      }
    }
  }

  if (result.length === 0) {
    result.push(getNeutralImagePlaceholder(category, name));
  }

  return result;
}

/**
 * Resilient multi-step image error handler:
 * 1. Marks the failed URL in session memory (prevents repeat spam across renders)
 * 2. Probes Supabase Storage HEAD on .supabase.co/storage/ errors to detect HTTP 402 quota exhaustion
 * 3. Clears failing <source> elements inside a parent <picture> so <img> fallback actually displays
 * 4. Resets attempt tracking cleanly when React reuses an <img> DOM node with a new src
 * 5. Cycles through unattempted legitimate candidateUrls (and single `/uploads/` -> Supabase fallback if non-blocked)
 * 6. Terminates cleanly at neutral SVG placeholder with zero infinite loops
 */
export function handleImageError(
  e: React.SyntheticEvent<HTMLImageElement, Event>,
  category?: string,
  name?: string,
  candidateUrls?: string[],
  scope: ImageSubsystem = 'global'
): void {
  const target = e.currentTarget;
  const rawAttrSrc = target.getAttribute('src') || '';
  const currentSrc = rawAttrSrc || target.src || '';
  const canonicalCurrent = canonicalizeUrlForCompare(currentSrc);

  // Never retry placeholder SVGs
  if (currentSrc.startsWith('data:image/svg+xml')) {
    target.onerror = null;
    return;
  }

  const effectiveScope: ImageSubsystem =
    scope !== 'global'
      ? scope
      : Array.isArray(candidateUrls) && candidateUrls.some(isShowroomLocalImage)
      ? category === 'Hero'
        ? 'hero'
        : category === 'Brand'
        ? 'brand'
        : 'category'
      : 'global';

  // Disable failing <source> siblings inside <picture> so the fallback <img> takes effect immediately
  const parentEl = target.parentElement;
  if (parentEl && parentEl.tagName === 'PICTURE') {
    const sources = parentEl.querySelectorAll('source');
    sources.forEach((sourceEl) => {
      const srcSetVal = sourceEl.getAttribute('srcset') || '';
      if (srcSetVal) {
        markImageUrlFailed(srcSetVal, effectiveScope);
        if (isSupabaseStorageUrl(srcSetVal)) {
          void probeSupabaseStorageStatus(srcSetVal);
        }
      }
      sourceEl.removeAttribute('srcset');
      sourceEl.setAttribute('media', 'not all');
    });
  }

  // If React recycled this DOM <img> node for a new primary src, reset attempted list cleanly
  const lastFallbackAssigned = target.dataset.fallbackAssignedSrc || '';
  const canonicalLastAssigned = canonicalizeUrlForCompare(lastFallbackAssigned);
  const canonicalTargetSrc = canonicalizeUrlForCompare(target.src);
  const isReactSwappedSrc = Boolean(
    canonicalLastAssigned &&
    canonicalCurrent &&
    canonicalCurrent !== canonicalLastAssigned &&
    canonicalTargetSrc !== canonicalLastAssigned
  );

  let attempted: string[] = [];
  if (!isReactSwappedSrc) {
    try {
      if (target.dataset.attemptedUrls) {
        const parsed = JSON.parse(target.dataset.attemptedUrls);
        if (Array.isArray(parsed)) attempted = parsed;
      }
    } catch {}
  } else {
    delete target.dataset.fallbackAssignedSrc;
    delete target.dataset.attemptedUrls;
  }

  markImageUrlFailed(currentSrc, effectiveScope);
  if (target.src && target.src !== currentSrc) {
    markImageUrlFailed(target.src, effectiveScope);
  }

  // If `/api/media/inline/` fails (e.g., static hosting without Node /api routes), avoid retrying inline routes in session
  if (isInlineMediaUrl(currentSrc)) {
    const until = Date.now() + 180_000;
    if (until > inlineApiUnavailableUntil) {
      inlineApiUnavailableUntil = until;
      writeSessionTimestamp(INLINE_API_UNAVAILABLE_SESSION_KEY, until);
    }
  }

  // Detect Supabase Storage 402 quota exhaustion via deduplicated lightweight probe + failure counter
  const currentIsSupabase = isSupabaseStorageUrl(currentSrc);
  if (currentIsSupabase) {
    failedSupabaseStorageUrls.add(currentSrc);
    void probeSupabaseStorageStatus(currentSrc);
    if (failedSupabaseStorageUrls.size >= 3) {
      markSupabaseStorageBlocked(60_000);
    }
  }

  const addAttempted = (val: string) => {
    if (val && !attempted.includes(val)) attempted.push(val);
    const canon = canonicalizeUrlForCompare(val);
    if (canon && !attempted.includes(canon)) attempted.push(canon);
  };
  addAttempted(currentSrc);
  if (target.src) addAttempted(target.src);

  const tryAssign = (candidate?: string): boolean => {
    const norm = normalizeRawImagePath(candidate);
    if (!norm || norm.startsWith('data:image/svg+xml')) return false;
    const canonNorm = canonicalizeUrlForCompare(norm);
    if (attempted.includes(norm) || (canonNorm && attempted.includes(canonNorm))) return false;
    if (isImageUrlFailed(norm, effectiveScope)) return false;
    if ((isSupabaseStorageBlocked() || currentIsSupabase) && isSupabaseStorageUrl(norm)) {
      return false;
    }

    addAttempted(norm);
    target.dataset.attemptedUrls = JSON.stringify(attempted);
    target.dataset.fallbackAssignedSrc = norm;
    target.src = norm;
    return true;
  };

  // Step 1: Fix legacy `/src/assets/` path
  if (currentSrc.includes('/src/assets/')) {
    const fixed = currentSrc.replace('/src/assets/', '/assets/');
    if (tryAssign(fixed)) return;
  }

  // Step 2: Try supplied candidate alternate/gallery URLs
  if (Array.isArray(candidateUrls) && candidateUrls.length > 0) {
    for (const cand of candidateUrls) {
      if (tryAssign(cand)) return;
    }
  }

  // Step 3: If a local `/uploads/` image 404s (e.g. static host without `/uploads` folder), try Supabase Storage ONCE unless quota-blocked
  if (
    currentSrc.includes('/uploads/') &&
    !currentSrc.includes('supabase.co') &&
    !isSupabaseStorageBlocked()
  ) {
    const filename = currentSrc.split('/uploads/').pop()?.split('?')[0];
    if (filename) {
      const supaUrl = `${SUPABASE_STORAGE_PUBLIC_PREFIX}/product-media/uploads/${encodeURIComponent(safeDecodeURIComponent(filename))}`;
      if (tryAssign(supaUrl)) return;
    }
  }

  // Step 4: Terminal neutral placeholder (never loops)
  const placeholder = getNeutralImagePlaceholder(category, name);
  target.dataset.attemptedUrls = JSON.stringify(attempted);
  target.dataset.fallbackAssignedSrc = placeholder;
  target.onerror = null;
  target.src = placeholder;
}
