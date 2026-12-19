import { BusinessConfig, Product, ProductCategory, GalleryItem, ProductBrand, StatCounter, AiDesignerConfig, AiAssistantConfig, ContactPerson, CartItem, CustomerOrder, CheckoutSettings, DeliverySettings, CityDeliveryInfo, ThemeOption, ThemeSettings, AnnouncementBarSettings, AnnouncementItem, HeroSettings, HeroBannerSlide, BuildMaterialEstimatorConfig, SmartToolsSettings, FittingBuilderConfig, PricingTypographySettings, defaultPricingTypography, Coupon, CouponValidationResult, AppliedCouponState, PaymentMethodConfig, HowToOrderConfig, HowToOrderStep, FeaturedCarouselSettings } from '../types';
import { initialBusinessConfig, productCategories, featuredProducts, galleryItems, productBrands, defaultStatCounters } from '../data/storeData';
import { broadcastNewOrderPlaced } from './orderNotificationUtils';
import { generateCityTiersForBaseFee, generateHeavyCityTiersForBaseFee } from './deliveryFeeCalculator';
import { defaultBathroomPlannerConfig } from '../data/defaultPlannerConfig';
import { defaultBuildMaterialEstimatorConfig } from '../data/defaultEstimatorConfig';
import { defaultSmartToolsSettings } from '../data/defaultSmartToolsConfig';
import { defaultFittingBuilderConfig } from '../data/defaultFittingBuilderData';
import { defaultDeliveryCities } from '../data/defaultDeliveryCities';
import { normalizeRawImagePath, isKnownDeadImageUrl, getSectionFallbackCandidates, SHOWROOM_LOCAL_IMAGES, clearInlineApiUnavailable } from './imageUtils';
import { isSupabaseConfigured, initializeSupabaseRuntime } from '../lib/supabase';
import { 
  fetchProductsFromSupabase, 
  upsertProductInSupabase, 
  deleteProductFromSupabase,
  fetchCategoriesFromSupabase, 
  upsertCategoryInSupabase, 
  deleteCategoryFromSupabase,
  fetchBrandsFromSupabase, 
  upsertBrandInSupabase, 
  deleteBrandFromSupabase,
  fetchHeroSettingsFromSupabase, 
  saveHeroSettingsToSupabase,
  fetchOrdersFromSupabase, 
  createOrderInSupabase, 
  updateOrderStatusInSupabase,
  updateOrderPaymentStatusInSupabase,
  fetchPaymentMethodsFromSupabase,
  savePaymentMethodsToSupabase,
  fetchHowToOrderConfigFromSupabase,
  saveHowToOrderConfigToSupabase,
  fetchDeliveryCitiesFromSupabase,
  saveDeliveryCitiesToSupabase,
  fetchSiteSettingFromSupabase,
  saveSiteSettingToSupabase,
  fetchBuildMaterialEstimatorFromSupabase,
  saveBuildMaterialEstimatorToSupabase,
  fetchFittingBuilderConfigFromSupabase,
  saveFittingBuilderConfigToSupabase,
  fetchAiAssistantConfigFromSupabase,
  saveAiAssistantConfigToSupabase,
  fetchAiKnowledgeFromSupabase,
  upsertAiKnowledgeInSupabase,
  deleteAiKnowledgeFromSupabase,
  fetchBootstrapCatalogFromServer,
  invalidateBootstrapCache,
  apiFetch,
  isApiBackendUnavailable
} from '../services/supabaseService';

export const STORAGE_KEYS = {
  CONFIG: 'zst_business_config_v1',
  PRODUCTS: 'zst_products_v1',
  CATEGORIES: 'zst_categories_v1',
  GALLERY: 'zst_gallery_v1',
  BRANDS: 'zst_brands_v1',
  STATS: 'zst_stats_v1',
  CONTACTS: 'zst_contacts_v1',
  PLANNER: 'zst_planner_config_v2',
  ESTIMATOR: 'zst_build_material_estimator_v1',
  ADMIN_PIN: 'zst_admin_pin_v1',
  IS_ADMIN: 'zst_is_admin_v1',
  AI_ASSISTANT: 'zst_ai_assistant_config_v1',
  CART: 'zst_cart_v1',
  ORDERS: 'zst_orders_v1',
  CHECKOUT_SETTINGS: 'zst_checkout_settings_v1',
  DELIVERY_SETTINGS: 'zst_delivery_settings_v1',
  THEME_SETTINGS: 'zst_theme_settings_v1',
  ANNOUNCEMENT_SETTINGS: 'zst_announcement_settings_v1',
  HERO_SETTINGS: 'zst_hero_settings_v1',
  SMART_TOOLS: 'zst_smart_tools_settings_v1',
  FITTING_BUILDER: 'zst_fitting_builder_config_v1',
  PRICING_TYPOGRAPHY: 'zst_pricing_typography_v1',
  COUPONS: 'zst_coupons_list',
  PAYMENT_METHODS: 'zst_payment_methods_v1',
  HOW_TO_ORDER_GUIDE: 'zst_how_to_order_guide_v1',
  SELECTED_DELIVERY_CITY: 'zst_selected_delivery_city_v1',
  FEATURED_CAROUSEL: 'zst_featured_carousel_v1',
  CEMENT_MOQ_SETTINGS: 'zst_cement_moq_settings_v1',
};

export const defaultHeroBanners: HeroBannerSlide[] = [
  {
    id: 'banner-1',
    imageUrl: SHOWROOM_LOCAL_IMAGES.hero,
    title: 'Luxury Sanitaryware & Complete Bathroom Solutions',
    linkUrl: '#products',
    openInNewTab: false,
    isActive: true,
    displayOrder: 0
  },
  {
    id: 'banner-2',
    imageUrl: SHOWROOM_LOCAL_IMAGES.faucets,
    title: 'Architectural Faucets, Mixers & Shower Systems',
    linkUrl: '/store',
    openInNewTab: false,
    isActive: true,
    displayOrder: 1
  },
  {
    id: 'banner-3',
    imageUrl: SHOWROOM_LOCAL_IMAGES.materials,
    title: 'Designer Wellness & High-Flow Rainfall Showers',
    linkUrl: '/categories',
    openInNewTab: false,
    isActive: true,
    displayOrder: 2
  }
];

export const defaultHeroSettings: HeroSettings = {
  isEnabled: true,
  banners: defaultHeroBanners,
  badgeText: 'ZAFAR SARWAR TRADERS',
  heading: 'Premium Sanitaryware\n& Bathroom Solutions',
  subheading: 'Explore premium sanitaryware, bathroom fittings, showers, basins, tiles, paints and complete bathroom solutions.',
  primaryBtnText: 'View Details',
  primaryBtnLink: '#products',
  enablePrimaryBtn: true,
  secondaryBtnText: 'Add to Cart',
  secondaryBtnLink: '#cart',
  enableSecondaryBtn: true,
  tertiaryBtnText: 'Order on WhatsApp',
  tertiaryBtnLink: 'whatsapp',
  enableTertiaryBtn: true,
  rotationDurationSeconds: 5,
  transitionSpeedSeconds: 0.8,
  transitionStyle: 'cinematic-depth',
  autoPlay: true,
  pauseOnHover: true,
  enableParallax: true,
  parallaxStrength: 15,
  glowIntensity: 'high',
  bgType: 'ambient-dark',
  heroProductIds: [],
  heroMode: 'selected_or_featured',
  productImageOverrides: {},
  productVideoOverrides: {},
  customProductOrder: []
};

export const defaultAnnouncementSettings: AnnouncementBarSettings = {
  isEnabled: true,
  rotationMode: 'carousel',
  displayDurationSeconds: 4,
  announcements: [
    {
      id: 'ann-1',
      text: '🚚 Delivery Available Across Pakistan — Express Courier & Showroom Logistics',
      iconName: 'Truck',
      bgColor: '#1e3a8a',
      textColor: '#ffffff',
      accentColor: '#38bdf8',
      isActive: true,
      displayOrder: 1,
    },
    {
      id: 'ann-2',
      text: '🔥 New Luxury Sanitaryware, Faucets & Rain Showers Added to Catalog',
      iconName: 'Flame',
      bgColor: '#0f172a',
      textColor: '#ffffff',
      accentColor: '#f59e0b',
      isActive: true,
      displayOrder: 2,
    },
    {
      id: 'ann-3',
      text: '🎉 Special Wholesale & Bulk Order Discounts Available for Builders & Contractors',
      iconName: 'Gift',
      bgColor: '#14532d',
      textColor: '#ffffff',
      accentColor: '#4ade80',
      isActive: true,
      displayOrder: 3,
    }
  ]
};

export const loadAnnouncementSettings = (): AnnouncementBarSettings => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.ANNOUNCEMENT_SETTINGS);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (typeof parsed.isEnabled === 'boolean' && Array.isArray(parsed.announcements)) {
        return { ...defaultAnnouncementSettings, ...parsed };
      }
    }
  } catch (e) {
    console.error('Error loading announcement settings', e);
  }
  return defaultAnnouncementSettings;
};

export const saveAnnouncementSettings = async (settings: AnnouncementBarSettings): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.ANNOUNCEMENT_SETTINGS, settings);
    saveToServerCMS(STORAGE_KEYS.ANNOUNCEMENT_SETTINGS, settings);
    try {
      window.dispatchEvent(new CustomEvent('zst_announcements_updated', { detail: settings }));
    } catch {}

    const res = await saveSiteSettingToSupabase(STORAGE_KEYS.ANNOUNCEMENT_SETTINGS, settings);
    if (res && res.success === false) {
      console.warn('Supabase saveAnnouncementSettings notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving announcement settings', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const defaultThemeSettings: ThemeSettings = {
  defaultTheme: 'light',
  primaryAccentColor: '#2563eb',
  secondaryAccentColor: '#3b82f6',
  availableThemes: [
    {
      id: 'light',
      name: 'THEME 1 — LIGHT',
      description: 'Clean white background, dark readable text, soft gray sections & blue accents. Professional shopping-store appearance.',
      previewBg: 'linear-gradient(135deg, #ffffff 0%, #f8fafc 100%)',
      previewAccent: '#2563eb',
      previewCard: '#ffffff',
      previewText: '#0f172a',
      isEnabled: true,
      badge: 'Classic Clean',
      displayOrder: 1
    },
    {
      id: 'dark',
      name: 'THEME 2 — DARK',
      description: 'Deep black / dark navy background, white text & blue accents. Premium cinematic appearance.',
      previewBg: 'linear-gradient(135deg, #030712 0%, #090d16 100%)',
      previewAccent: '#3b82f6',
      previewCard: '#0f172a',
      previewText: '#f8fafc',
      isEnabled: true,
      badge: 'Cinematic Dark',
      displayOrder: 2
    },
    {
      id: 'navy',
      name: 'THEME 3 — NAVY BLUE',
      description: 'Deep corporate navy background, blue gradients & bright white text. Corporate luxury appearance.',
      previewBg: 'linear-gradient(135deg, #0b1329 0%, #132247 100%)',
      previewAccent: '#2563eb',
      previewCard: '#132247',
      previewText: '#f8fafc',
      isEnabled: true,
      badge: 'Corporate Navy',
      displayOrder: 3
    },
    {
      id: 'glass',
      name: 'THEME 4 — GLASS',
      description: 'Light/dark glassmorphism, soft transparent cards & blue accent lighting. Modern futuristic appearance.',
      previewBg: 'linear-gradient(135deg, #080c14 0%, #0e1626 100%)',
      previewAccent: '#38bdf8',
      previewCard: 'rgba(255, 255, 255, 0.08)',
      previewText: '#ffffff',
      isEnabled: true,
      badge: 'Glassmorphism',
      displayOrder: 4
    },
    {
      id: 'premium-blue',
      name: 'THEME 5 — PREMIUM BLUE',
      description: 'Blue-focused visual identity, soft ice-blue background, professional blue buttons & clean luxury feel.',
      previewBg: 'linear-gradient(135deg, #f0f7ff 0%, #e0f2fe 100%)',
      previewAccent: '#1d4ed8',
      previewCard: '#ffffff',
      previewText: '#0f172a',
      isEnabled: true,
      badge: 'Royal Store',
      displayOrder: 5
    }
  ]
};

export const USER_ACTIVE_THEME_KEY = 'zst_active_theme_v1';

export const loadThemeSettings = (): ThemeSettings => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.THEME_SETTINGS);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed.defaultTheme && Array.isArray(parsed.availableThemes)) {
        return { ...defaultThemeSettings, ...parsed };
      }
    }
  } catch (e) {
    console.error('Error loading theme settings', e);
  }
  return defaultThemeSettings;
};

export const saveThemeSettings = async (settings: ThemeSettings): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.THEME_SETTINGS, settings);
    saveToServerCMS(STORAGE_KEYS.THEME_SETTINGS, settings);
    try {
      window.dispatchEvent(new CustomEvent('zst_theme_updated', { detail: settings }));
    } catch {}

    const res = await saveSiteSettingToSupabase(STORAGE_KEYS.THEME_SETTINGS, settings);
    if (res && res.success === false) {
      console.warn('Supabase saveThemeSettings notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving theme settings', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const getActiveTheme = (fallbackDefault: string = 'light'): string => {
  try {
    const savedUserTheme = localStorage.getItem(USER_ACTIVE_THEME_KEY);
    if (savedUserTheme) {
      return savedUserTheme;
    }
  } catch (e) {
    console.warn('Error reading active user theme', e);
  }
  return fallbackDefault;
};

export const setActiveTheme = (themeId: string) => {
  try {
    localStorage.setItem(USER_ACTIVE_THEME_KEY, themeId);
    document.documentElement.setAttribute('data-theme', themeId);
  } catch (e) {
    console.error('Error saving user active theme', e);
  }
};

export const defaultDeliverySettings: DeliverySettings = {
  isEnabled: true,
  acrossPakistanHeadline: 'Express & Secure Delivery Available Across Pakistan',
  globalDeliveryType: 'standard',
  globalMinDeliveryTime: 2,
  globalMaxDeliveryTime: 4,
  globalDeliveryTimeUnit: 'Days',
  globalCustomDeliveryMessage: 'Delivery available across Punjab & major cities of Pakistan. Contact us for bulk orders.',
  globalDeliveryFeeType: 'contact',
  globalDeliveryFeeAmount: 250,
  globalDeliveryFeeText: 'Contact for exact charges',
  globalDeliveryAreaNote: 'Chiniot, Faisalabad, Lahore, Islamabad & 50+ Cities Nationwide',
  globalDeliveryNote: 'Delivery time may vary depending on exact location and product dimensions.',
  deliveryPartner: 'Leopard Courier / TCS / Private Showroom Logistics Fleet',
  storeOpeningTime: '09:00 AM',
  storeClosingTime: '09:00 PM',
  workingDays: 'Monday - Saturday',
  fridayTiming: '09:00 AM - 01:00 PM & 03:00 PM - 09:00 PM (Break for Juma Prayer 1:00 PM - 2:30 PM)',
  orderCutoffTime: '05:00 PM',
  holidaySchedule: 'Closed on Sundays & Gazetted Public Holidays',
  whatsappSupportNumber: '+92 310 8002863',
  defaultSelectedCityId: 'city-chiniot',
  enableCustomCity: true,
  customCityLabel: '➕ Custom City / Address',
  customCityNotice: 'Delivery time for this location will be confirmed by our team.',
  deliveryNotes: [
    '✓ Direct showroom delivery truck available for Chiniot, Faisalabad, Sargodha, & Lahore.',
    '✓ Nationwide tracked courier & cargo dispatch across Pakistan via TCS & Leopard.',
    '✓ Orders placed before 5:00 PM will be processed the same working day.',
    '✓ If your delivery is delayed due to weather, courier, holidays, or other operational reasons, you will be informed immediately.',
    '✓ Contact our support team on WhatsApp anytime for live tracking and special delivery arrangements.'
  ],
  cities: defaultDeliveryCities
};

export const defaultCheckoutSettings: CheckoutSettings = {
  deliveryFee: 250,
  taxRatePercent: 0,
  enableTaxes: false,
  freeDeliveryThreshold: undefined,
  whatsappNumberOverride: '',
  codAdvanceRequired: false,
  codAdvancePercentage: 30,
  codAdvanceMinAmount: 500,
  codAdvanceInstructions: 'To confirm Cash on Delivery, a 30% advance payment is required. The remaining 70% balance is payable in cash upon doorstep delivery.',
  businessOwnerWhatsapp: '+92 300 6603063',
  enablePostOrderWhatsapp: false,
  postOrderWhatsappNumber: '+92 310 8002863'
};

export const defaultContactPersons: ContactPerson[] = [
  {
    id: 'contact-1',
    fullName: 'Abu Bakar Zafar',
    designation: 'Owner & CEO',
    department: 'Executive Management',
    mobileNumber: '+92 3108002863',
    whatsappNumber: '+92 3108002863',
    email: 'zafarservar@gmail.com',
    profilePhoto: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=400&q=80',
    workingHours: '9:00 AM - 9:00 PM',
    availabilityStatus: 'Available',
    isPrimary: true,
    enableWhatsapp: true,
    enableCall: true,
    isHidden: false,
    displayOrder: 1
  },
  {
    id: 'contact-2',
    fullName: 'Showroom Manager',
    designation: 'Sanitary Manager',
    department: 'Sanitaryware & Luxury Bath',
    mobileNumber: '+92 300 6603063',
    whatsappNumber: '+92 300 6603063',
    email: 'sanitary@zafarsarwar.com',
    profilePhoto: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=400&q=80',
    workingHours: '9:00 AM - 8:30 PM',
    availabilityStatus: 'Available',
    isPrimary: false,
    enableWhatsapp: true,
    enableCall: true,
    isHidden: true,
    displayOrder: 2
  },
  {
    id: 'contact-3',
    fullName: 'Muhammad Zohaib',
    designation: 'Accounts Manager',
    department: 'Finance & Questions',
    mobileNumber: '+92 313 7398525',
    whatsappNumber: '+92 313 7398525',
    email: 'zafarservar@gmail.com',
    profilePhoto: 'https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?auto=format&fit=crop&w=400&q=80',
    workingHours: '10:00 AM - 7:00 PM',
    availabilityStatus: 'Available',
    isPrimary: false,
    enableWhatsapp: true,
    enableCall: true,
    isHidden: false,
    displayOrder: 3
  },
  {
    id: 'contact-4',
    fullName: 'Sami Ullah',
    designation: 'Technical Support',
    department: 'Technical Support & Systems',
    mobileNumber: '+92 276223556',
    whatsappNumber: '+92 276223556',
    email: 'mrtechnicalsami19@gmail.com',
    profilePhoto: 'https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?auto=format&fit=crop&w=400&q=80',
    workingHours: '9:00 AM - 9:00 PM',
    availabilityStatus: 'Available',
    isPrimary: false,
    enableWhatsapp: true,
    enableCall: true,
    isHidden: false,
    displayOrder: 4
  }
];

const saveToServerCMS = (key: string, payload: any) => {
  invalidateBootstrapCache();
  if (isApiBackendUnavailable()) return;
  try {
    apiFetch('/api/cms/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, payload })
    }).then(res => (res && res.ok ? res.json().catch(() => null) : null))
      .catch(err => console.warn(`CMS Save failed for key "${key}":`, err));
  } catch (e) {
    console.warn(`Error dispatching saveToServerCMS for key "${key}":`, e);
  }
};

const saveAllToServerCMS = async (data: Record<string, any>) => {
  invalidateBootstrapCache();
  if (isApiBackendUnavailable()) return null;
  try {
    const res = await apiFetch('/api/cms/save-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data })
    });
    if (!res || !res.ok) return null;
    return await res.json().catch(() => null);
  } catch (e) {
    console.warn('Error dispatching saveAllToServerCMS:', e);
    return null;
  }
};

export const defaultAiAssistantConfig: AiAssistantConfig = {
  isEnabled: true,
  aiName: "Zafar AI Shopping Assistant",
  welcomeMessage: `Welcome to Zafar Sarwar Traders.

I'm your AI Shopping Assistant.

I can help you with:
• Finding Products & Live Inventory
• Prices & Budget Search
• Product Specifications & Comparisons
• Delivery Times & City Shipping
• Official Brand Warranties
• Custom Bathroom Packages
• Instant WhatsApp Ordering

How can I help you today?`,
  selectedModel: "gemini-4-hydrogen",
  apiKeyNotice: "Server-side GEMINI_API_KEY environment variable is automatically attached.",
  theme: "dark-cyan",
  suggestedQuestions: [
    "Show me faucets under 10000",
    "Show me black shower sets",
    "Which Sonex products do you have?",
    "Do you deliver to Lahore?",
    "Recommend a luxury bathroom package",
    "Compare Hansgrohe Axor Raindance and Porsche Waterfall Faucet"
  ],
  dataSources: {
    products: true,
    categories: true,
    brands: true,
    faqs: true,
    reviews: true,
    companyInfo: true,
    deliveryInfo: true,
    customKnowledge: true,
  },
  customKnowledge: [
    {
      id: "ck-owner",
      title: "Owner & Founder: Zafar Sarwar",
      category: "companyInfo",
      questionOrTopic: "Who is the Owner and Founder of Zafar Sarwar Traders? (Owner, Founder, Proprietor, Who started the business, Who owns the shop, Who established the business, Who founded the business, Main person, Head of the business, Person behind the business)",
      answerOrContent: "Zafar Sarwar is the Founder and Owner of Zafar Sarwar Traders. He established and owns the business and provides the overall vision and leadership behind the shop. The business operates under his ownership with a focus on quality products, customer satisfaction, and long-term growth.",
      isEnabled: true,
      displayOrder: 1
    },
    {
      id: "ck-ceo",
      title: "CEO: Abubakar Zafar",
      category: "companyInfo",
      questionOrTopic: "Who is the CEO of Zafar Sarwar Traders? (CEO, Chief Executive Officer, Day-to-Day Operations Manager, Management Head, Head of management, Who manages the business, Who runs the business, Who manages the shop, Main manager, Business manager)",
      answerOrContent: "Abubakar Zafar, the son of Zafar Sarwar, serves as the CEO of Zafar Sarwar Traders. He is responsible for managing the shop's day-to-day operations, business activities, administration, and overall management, working to maintain the quality and growth of the business.",
      isEnabled: true,
      displayOrder: 2
    },
    {
      id: "ck-leadership",
      title: "Business Leadership: Owner & CEO",
      category: "companyInfo",
      questionOrTopic: "Who are the Owner and CEO of Zafar Sarwar Traders? (Owner and CEO, Founder and CEO, Who runs Zafar Sarwar Traders, Who is behind Zafar Sarwar Traders, Who is in charge, Who leads the business, Management team, Shop management, Seller, Main person)",
      answerOrContent: "Zafar Sarwar is the Founder and Owner of Zafar Sarwar Traders, while his son, Abubakar Zafar, serves as the CEO and oversees the day-to-day management and operations of the business.",
      isEnabled: true,
      displayOrder: 3
    },
    {
      id: "ck-1",
      title: "Showroom Hours & Live Testing",
      category: "general",
      questionOrTopic: "Where is the showroom and can we test products live?",
      answerOrContent: "Zafar Sarwar Traders showroom features live water pressure test benches for rain showers and designer mixers. Hours: Mon-Sat 9:00 AM - 9:00 PM (Friday break 1:00 PM - 2:30 PM for Juma Prayer). Closed on Sundays.",
      isEnabled: true,
      displayOrder: 4
    },
    {
      id: "ck-2",
      title: "100% Original Brand Warranty",
      category: "warranty",
      questionOrTopic: "Are all products original and covered by brand warranty?",
      answerOrContent: "Yes, every product sold by Zafar Sarwar Traders (Sonex, Faisal, Master, Hansgrohe, Grohe) is 100% original and comes with official manufacturer cartridge and brass finish warranties ranging from 10 to 25 years.",
      isEnabled: true,
      displayOrder: 5
    },
    {
      id: "ck-3",
      title: "Express Nationwide Courier & Fleet Shipping",
      category: "shipping",
      questionOrTopic: "How does delivery work across Pakistan?",
      answerOrContent: "We deliver across Pakistan using TCS, Leopard Courier, and our showroom fleet. Major cities: Lahore (1-2 days), Islamabad/Rawalpindi (2-3 days), Karachi (3-5 days). Free express delivery on orders over PKR 50,000.",
      isEnabled: true,
      displayOrder: 6
    },
    {
      id: "ck-4",
      title: "Wholesale & Contractor Quotations",
      category: "policy",
      questionOrTopic: "Do you offer wholesale bulk discounts for builders and plumbers?",
      answerOrContent: "Yes! We provide special itemized quotations and volume trade discounts for commercial projects, residential plazas, and plumbing contractors. Direct WhatsApp consultation is available.",
      isEnabled: true,
      displayOrder: 7
    }
  ],
  enableProductRecommendations: true,
  enableQuoteAssistance: true,
  enableBathroomPlanner: true,
};

export const loadAiAssistantConfig = (): AiAssistantConfig => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.AI_ASSISTANT);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed.aiName) {
        // Ensure default leadership knowledge entries are preserved
        const mergedKnowledge = [...defaultAiAssistantConfig.customKnowledge];
        if (Array.isArray(parsed.customKnowledge)) {
          parsed.customKnowledge.forEach((item: any) => {
            const idx = mergedKnowledge.findIndex(k => k.id === item.id);
            if (idx >= 0) {
              mergedKnowledge[idx] = { ...mergedKnowledge[idx], ...item };
            } else {
              mergedKnowledge.push(item);
            }
          });
        }
        return { ...defaultAiAssistantConfig, ...parsed, customKnowledge: mergedKnowledge };
      }
    }
  } catch (e) {
    console.error('Error loading AI assistant config', e);
  }
  return defaultAiAssistantConfig;
};

export const saveAiAssistantConfig = async (config: AiAssistantConfig): Promise<{ success: boolean; error?: string }> => {
  try {
    if (isSupabaseConfigured) {
      const res = await saveAiAssistantConfigToSupabase(config);
      if (!res.success) return { success: false, error: res.error };
    }
    safeSetLocalStorage(STORAGE_KEYS.AI_ASSISTANT, config);
    saveToServerCMS(STORAGE_KEYS.AI_ASSISTANT, config);
    return { success: true };
  } catch (e: any) {
    console.error('Error saving AI assistant config', e);
    return { success: false, error: e?.message || String(e) };
  }
};


export const loadStoredConfig = (): BusinessConfig => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.CONFIG);
    if (saved) {
      return JSON.parse(saved);
    }
  } catch (e) {
    console.error('Error loading stored config', e);
  }
  return initialBusinessConfig;
};

export const saveStoredConfig = async (config: BusinessConfig): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.CONFIG, config);
    saveToServerCMS(STORAGE_KEYS.CONFIG, config);
    try {
      window.dispatchEvent(new CustomEvent('zst_config_updated', { detail: config }));
    } catch {}

    const res = await saveSiteSettingToSupabase(STORAGE_KEYS.CONFIG, config);
    if (res && res.success === false) {
      console.warn('Supabase saveStoredConfig notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving stored config', e);
    return { success: false, error: e?.message || String(e) };
  }
};

const stripHeavyInlineBlob = (raw?: string | null): string => {
  const norm = normalizeRawImagePath(raw);
  if (!norm) return '';
  if (norm.startsWith('data:image/') && norm.length > 8000) return '';
  return norm;
};

const sanitizeProductForLocalStorage = (p: Product): Partial<Product> => {
  const safeImages = Array.isArray(p.images)
    ? p.images.map(img => stripHeavyInlineBlob(img)).filter(Boolean)
    : [];
  const safeImg = stripHeavyInlineBlob(p.image) || safeImages[0] || '';
  const safeVariantsList = Array.isArray(p.variantsList)
    ? p.variantsList.map(v => ({
        ...v,
        image: v?.image ? stripHeavyInlineBlob(v.image) : undefined,
      }))
    : undefined;
  const safeShadesList = Array.isArray(p.shadesList)
    ? p.shadesList.map(s => ({
        ...s,
        image: s?.image ? stripHeavyInlineBlob(s.image) : undefined,
        referenceImage: s?.referenceImage ? stripHeavyInlineBlob(s.referenceImage) : undefined,
      }))
    : undefined;

  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    category: p.category,
    categoryId: p.categoryId,
    brand: p.brand,
    brandId: p.brandId,
    price: p.price,
    salePrice: p.salePrice,
    saleEnabled: p.saleEnabled,
    saleStartDate: p.saleStartDate,
    saleEndDate: p.saleEndDate,
    saleLabel: p.saleLabel,
    saleBadgeColor: p.saleBadgeColor,
    saleMessage: p.saleMessage,
    showSaleCountdown: p.showSaleCountdown,
    showDiscountPercentage: p.showDiscountPercentage,
    showSavingsAmount: p.showSavingsAmount,
    saleConfig: p.saleConfig,
    variantsEnabled: p.variantsEnabled,
    optionName: p.optionName,
    variantsList: safeVariantsList,
    variantsConfig: p.variantsConfig
      ? {
          ...p.variantsConfig,
          variants: Array.isArray(p.variantsConfig.variants)
            ? p.variantsConfig.variants.map(v => ({
                ...v,
                image: v?.image ? stripHeavyInlineBlob(v.image) : undefined,
              }))
            : [],
        }
      : undefined,
    shadesEnabled: p.shadesEnabled,
    shadesTitle: p.shadesTitle,
    shadesList: safeShadesList,
    paintShadesConfig: p.paintShadesConfig
      ? {
          ...p.paintShadesConfig,
          shadeSheetUrl: p.paintShadesConfig.shadeSheetUrl
            ? stripHeavyInlineBlob(p.paintShadesConfig.shadeSheetUrl)
            : undefined,
          shades: Array.isArray(p.paintShadesConfig.shades)
            ? p.paintShadesConfig.shades.map(s => ({
                ...s,
                image: s?.image ? stripHeavyInlineBlob(s.image) : undefined,
                referenceImage: s?.referenceImage ? stripHeavyInlineBlob(s.referenceImage) : undefined,
              }))
            : [],
        }
      : undefined,
    isPaintProduct: p.isPaintProduct,
    image: safeImg,
    images: safeImages.length > 0 ? safeImages : (safeImg ? [safeImg] : []),
    badge: p.badge,
    isNew: p.isNew,
    isFeatured: p.isFeatured,
    isBestSeller: p.isBestSeller,
    isTrending: p.isTrending,
    isHeroFeatured: p.isHeroFeatured,
    isHidden: p.isHidden,
    isPriceOnRequest: p.isPriceOnRequest,
    hidePrice: p.hidePrice,
    hideStockBadge: p.hideStockBadge,
    stockStatus: p.stockStatus,
    stockQuantity: p.stockQuantity,
    availableColors: p.availableColors,
    availableSizes: p.availableSizes,
    availableMaterials: p.availableMaterials,
    availableFinishes: p.availableFinishes,
    material: p.material,
    warranty: p.warranty,
    sku: p.sku,
    rating: p.rating,
    reviewsCount: p.reviewsCount,
    displayOrder: p.displayOrder,
    shortDescription: typeof p.shortDescription === 'string' ? p.shortDescription.slice(0, 200) : undefined,
    description: typeof p.description === 'string' ? p.description.slice(0, 600) : ''
  };
};

export const safeSetLocalStorage = (key: string, value: any): boolean => {
  try {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return false;
    const strVal = typeof value === 'string' ? value : JSON.stringify(value);
    localStorage.setItem(key, strVal);
    return true;
  } catch (e: any) {
    console.warn(`[storage] LocalStorage quota reached or error for key "${key}", safely skipped.`, e?.message);
    return false;
  }
};

export const loadStoredProducts = (): Product[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.PRODUCTS);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((p: Product) => {
          const cleanImages = Array.isArray(p.images)
            ? p.images.map(img => normalizeRawImagePath(img)).filter(Boolean)
            : [];
          const cleanImage = normalizeRawImagePath(p.image) || cleanImages[0] || '';
          return {
            ...p,
            image: cleanImage,
            images: cleanImages.length > 0 ? cleanImages : (cleanImage ? [cleanImage] : [])
          };
        });
      }
    }
  } catch (e) {
    console.error('Error loading stored products', e);
  }
  return featuredProducts.map(p => {
    const cleanImages = Array.isArray(p.images)
      ? p.images.map(img => normalizeRawImagePath(img)).filter(Boolean)
      : [];
    const cleanImage = normalizeRawImagePath(p.image) || cleanImages[0] || '';
    return {
      ...p,
      image: cleanImage,
      images: cleanImages.length > 0 ? cleanImages : (cleanImage ? [cleanImage] : [])
    };
  });
};

export const saveStoredProductSingle = async (product: Product): Promise<{ success: boolean; error?: string }> => {
  try {
    const current = loadStoredProducts();
    const existingIndex = current.findIndex(p => p.id === product.id);
    let updated: Product[];
    if (existingIndex >= 0) {
      updated = [...current];
      updated[existingIndex] = product;
    } else {
      updated = [product, ...current];
    }
    const sanitized = updated.map(sanitizeProductForLocalStorage);
    safeSetLocalStorage(STORAGE_KEYS.PRODUCTS, sanitized);
    saveToServerCMS(STORAGE_KEYS.PRODUCTS, updated);
    try {
      window.dispatchEvent(new CustomEvent('zst_products_updated', { detail: updated }));
    } catch {}

    if (isSupabaseConfigured) {
      const res = await upsertProductInSupabase(product);
      if (res && res.success === false) {
        console.warn('[Supabase Save Notice] Single product saved locally & to Server CMS; Supabase sync notice:', res.error);
      }
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving single product', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const saveStoredProducts = async (products: Product[]): Promise<{ success: boolean; error?: string }> => {
  try {
    const sanitized = Array.isArray(products) ? products.map(sanitizeProductForLocalStorage) : [];
    safeSetLocalStorage(STORAGE_KEYS.PRODUCTS, sanitized);
    saveToServerCMS(STORAGE_KEYS.PRODUCTS, products);
    try {
      window.dispatchEvent(new CustomEvent('zst_products_updated', { detail: products }));
    } catch {}

    const res = await upsertProductInSupabase(products);
    if (res && res.success === false) {
      console.warn('Supabase saveStoredProducts notice:', res.error);
    }
    console.log('[Supabase Direct SDK] Products saved and local state cached successfully');
    return { success: true };
  } catch (e: any) {
    console.error('Error saving stored products', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const deleteProductFromStorage = async (productId: string): Promise<{ success: boolean; error?: string }> => {
  try {
    const current = loadStoredProducts();
    const updated = current.filter(p => p.id !== productId);
    const sanitized = updated.map(sanitizeProductForLocalStorage);
    safeSetLocalStorage(STORAGE_KEYS.PRODUCTS, sanitized);
    saveToServerCMS(STORAGE_KEYS.PRODUCTS, updated);
    try {
      window.dispatchEvent(new CustomEvent('zst_products_updated', { detail: updated }));
    } catch {}

    if (isSupabaseConfigured) {
      const result = await deleteProductFromSupabase(productId);
      if (!result.success) {
        console.warn('Supabase deleteProduct notice (deleted locally):', result.error);
      }
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
};

const sanitizeCategoryRecord = (cat: ProductCategory): ProductCategory => {
  if (!cat || typeof cat !== 'object') return cat;
  const seedMatch = productCategories.find(sc => sc.id === cat.id || sc.name === cat.name);
  const normImg = normalizeRawImagePath(cat.image);
  const normIcon = normalizeRawImagePath(cat.iconImage);
  const normBanner = normalizeRawImagePath(cat.bannerImage);
  const fallback = seedMatch?.image || getSectionFallbackCandidates('category', cat.name, cat.name)[0];
  return {
    ...cat,
    image: !normImg || isKnownDeadImageUrl(normImg) ? fallback : normImg,
    ...(cat.iconImage !== undefined
      ? { iconImage: !normIcon || isKnownDeadImageUrl(normIcon) ? fallback : normIcon }
      : {}),
    ...(cat.bannerImage !== undefined
      ? { bannerImage: !normBanner || isKnownDeadImageUrl(normBanner) ? fallback : normBanner }
      : {}),
  };
};

const sanitizeBrandRecord = (brand: ProductBrand): ProductBrand => {
  if (!brand || typeof brand !== 'object') return brand;
  const seedMatch = productBrands.find(sb => sb.id === brand.id || sb.name === brand.name);
  const normLogo = normalizeRawImagePath(brand.logo);
  const normBanner = normalizeRawImagePath(brand.bannerImage);
  const fallbackLogo = seedMatch?.logo || getSectionFallbackCandidates('brand', 'Brand', brand.name)[0];
  const fallbackBanner = seedMatch?.bannerImage || getSectionFallbackCandidates('brand', 'Brand', brand.name)[0];
  return {
    ...brand,
    logo: !normLogo || isKnownDeadImageUrl(normLogo) ? fallbackLogo : normLogo,
    ...(brand.bannerImage !== undefined
      ? { bannerImage: !normBanner || isKnownDeadImageUrl(normBanner) ? fallbackBanner : normBanner }
      : {}),
  };
};

const sanitizeGalleryRecord = (item: GalleryItem): GalleryItem => {
  if (!item || typeof item !== 'object') return item;
  const normImg = normalizeRawImagePath(item.image);
  return {
    ...item,
    image: !normImg || isKnownDeadImageUrl(normImg)
      ? getSectionFallbackCandidates('gallery', item.category, item.title)[0]
      : normImg,
  };
};

const sanitizeHeroSettingsRecord = (hero: HeroSettings): HeroSettings => {
  if (!hero || typeof hero !== 'object') return hero;
  const banners = Array.isArray(hero.banners) && hero.banners.length > 0
    ? hero.banners.map((b, idx) => {
        const seedBanner = defaultHeroBanners[idx % defaultHeroBanners.length];
        const normImg = normalizeRawImagePath(b.imageUrl);
        const normMobile = normalizeRawImagePath(b.mobileImageUrl);
        return {
          ...b,
          imageUrl: !normImg || isKnownDeadImageUrl(normImg) ? (seedBanner?.imageUrl || '') : normImg,
          ...(b.mobileImageUrl !== undefined
            ? { mobileImageUrl: !normMobile || isKnownDeadImageUrl(normMobile) ? '' : normMobile }
            : {}),
        };
      })
    : defaultHeroBanners;
  return { ...hero, banners };
};

export const loadStoredCategories = (): ProductCategory[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.CATEGORIES);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed.map(sanitizeCategoryRecord);
    }
  } catch (e) {
    console.error('Error loading stored categories', e);
  }
  return productCategories.map(sanitizeCategoryRecord);
};

export const saveStoredCategorySingle = async (category: ProductCategory): Promise<{ success: boolean; error?: string }> => {
  try {
    const current = loadStoredCategories();
    const existingIndex = current.findIndex(c => c.id === category.id);
    let updated: ProductCategory[];
    if (existingIndex >= 0) {
      updated = [...current];
      updated[existingIndex] = category;
    } else {
      updated = [...current, category];
    }
    safeSetLocalStorage(STORAGE_KEYS.CATEGORIES, updated);
    saveToServerCMS(STORAGE_KEYS.CATEGORIES, updated);
    try {
      window.dispatchEvent(new CustomEvent('zst_categories_updated', { detail: updated }));
    } catch {}

    if (isSupabaseConfigured) {
      const res = await upsertCategoryInSupabase(category);
      if (res && !res.success) {
        console.warn('Supabase saveStoredCategorySingle notice (saved locally):', res.error);
      }
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving single category', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const saveStoredCategories = async (categories: ProductCategory[]): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.CATEGORIES, categories);
    saveToServerCMS(STORAGE_KEYS.CATEGORIES, categories);
    try {
      window.dispatchEvent(new CustomEvent('zst_categories_updated', { detail: categories }));
    } catch {}

    const res = await upsertCategoryInSupabase(categories);
    if (res && res.success === false) {
      console.warn('Supabase saveStoredCategories notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving stored categories', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const deleteCategoryFromStorage = async (categoryId: string): Promise<{ success: boolean; error?: string }> => {
  try {
    const current = loadStoredCategories();
    const updated = current.filter(c => c.id !== categoryId);
    safeSetLocalStorage(STORAGE_KEYS.CATEGORIES, updated);
    saveToServerCMS(STORAGE_KEYS.CATEGORIES, updated);
    try {
      window.dispatchEvent(new CustomEvent('zst_categories_updated', { detail: updated }));
    } catch {}

    if (isSupabaseConfigured) {
      const result = await deleteCategoryFromSupabase(categoryId);
      if (!result.success) {
        console.warn('Supabase deleteCategory notice (deleted locally):', result.error);
      }
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
};

export const loadStoredGallery = (): GalleryItem[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.GALLERY);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed.map(sanitizeGalleryRecord);
    }
  } catch (e) {
    console.error('Error loading stored gallery', e);
  }
  return galleryItems.map(sanitizeGalleryRecord);
};

export const saveStoredGallery = async (items: GalleryItem[]): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.GALLERY, items);
    saveToServerCMS(STORAGE_KEYS.GALLERY, items);
    if (isSupabaseConfigured) {
      const res = await saveSiteSettingToSupabase(STORAGE_KEYS.GALLERY, items);
      if (!res.success) console.warn('Supabase saveStoredGallery notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving stored gallery', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const loadStoredBrands = (): ProductBrand[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.BRANDS);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed.map(sanitizeBrandRecord);
    }
  } catch (e) {
    console.error('Error loading stored brands', e);
  }
  return productBrands.map(sanitizeBrandRecord);
};

export const saveStoredBrandSingle = async (brand: ProductBrand): Promise<{ success: boolean; error?: string }> => {
  try {
    const current = loadStoredBrands();
    const existingIndex = current.findIndex(b => b.id === brand.id);
    let updated: ProductBrand[];
    if (existingIndex >= 0) {
      updated = [...current];
      updated[existingIndex] = brand;
    } else {
      updated = [...current, brand];
    }
    safeSetLocalStorage(STORAGE_KEYS.BRANDS, updated);
    saveToServerCMS(STORAGE_KEYS.BRANDS, updated);
    if (isSupabaseConfigured) {
      const res = await upsertBrandInSupabase(brand);
      if (res && !res.success) {
        console.warn('Supabase saveStoredBrandSingle notice (saved locally):', res.error);
      }
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving single brand', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const saveStoredBrands = async (brands: ProductBrand[]): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.BRANDS, brands);
    saveToServerCMS(STORAGE_KEYS.BRANDS, brands);
    if (isSupabaseConfigured) {
      const res = await upsertBrandInSupabase(brands);
      if (res && !res.success) {
        console.warn('Supabase saveStoredBrands notice (saved locally):', res.error);
      }
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving stored brands', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const deleteBrandFromStorage = async (brandId: string): Promise<{ success: boolean; error?: string }> => {
  try {
    const current = loadStoredBrands();
    const updated = current.filter(b => b.id !== brandId);
    safeSetLocalStorage(STORAGE_KEYS.BRANDS, updated);
    saveToServerCMS(STORAGE_KEYS.BRANDS, updated);
    if (isSupabaseConfigured) {
      const result = await deleteBrandFromSupabase(brandId);
      if (!result.success) {
        console.warn('Supabase deleteBrand notice (deleted locally):', result.error);
      }
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
};

export const loadStoredStats = (): StatCounter[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.STATS);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {
    console.error('Error loading stored stats', e);
  }
  return defaultStatCounters;
};

export const saveStoredStats = async (stats: StatCounter[]): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.STATS, stats);
    saveToServerCMS(STORAGE_KEYS.STATS, stats);
    if (isSupabaseConfigured) {
      const res = await saveSiteSettingToSupabase(STORAGE_KEYS.STATS, stats);
      if (!res.success) console.warn('Supabase saveStoredStats notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving stored stats', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const loadPlannerConfig = (): AiDesignerConfig => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.PLANNER);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (parsed.roomTypes && parsed.colorThemes) {
        return parsed;
      }
    }
  } catch (e) {
    console.error('Error loading designer config', e);
  }
  return defaultBathroomPlannerConfig;
};

export const savePlannerConfig = async (config: AiDesignerConfig): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.PLANNER, config);
    saveToServerCMS(STORAGE_KEYS.PLANNER, config);
    if (isSupabaseConfigured) {
      const res = await saveSiteSettingToSupabase(STORAGE_KEYS.PLANNER, config);
      if (!res.success) console.warn('Supabase savePlannerConfig notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving designer config', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const loadBuildMaterialEstimatorConfig = (): BuildMaterialEstimatorConfig => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.ESTIMATOR);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.houseSizes) && Array.isArray(parsed.constructionTypes)) {
        return {
          ...defaultBuildMaterialEstimatorConfig,
          ...parsed
        };
      }
    }
  } catch (e) {
    console.error('Error loading build material estimator config', e);
  }
  return defaultBuildMaterialEstimatorConfig;
};

export const saveBuildMaterialEstimatorConfig = async (config: BuildMaterialEstimatorConfig): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.ESTIMATOR, config);
    saveToServerCMS(STORAGE_KEYS.ESTIMATOR, config);
    if (isSupabaseConfigured) {
      const res = await saveBuildMaterialEstimatorToSupabase(config);
      if (!res.success) console.warn('Supabase saveBuildMaterialEstimatorConfig notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving build material estimator config', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const loadStoredContacts = (): ContactPerson[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.CONTACTS);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {
    console.error('Error loading stored contacts', e);
  }
  return defaultContactPersons;
};

export const saveStoredContacts = async (contacts: ContactPerson[]): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.CONTACTS, contacts);
    saveToServerCMS(STORAGE_KEYS.CONTACTS, contacts);
    if (isSupabaseConfigured) {
      const res = await saveSiteSettingToSupabase(STORAGE_KEYS.CONTACTS, contacts);
      if (!res.success) console.warn('Supabase saveStoredContacts notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving stored contacts', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const loadStoredCart = (): CartItem[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.CART);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {
    console.error('Error loading stored cart', e);
  }
  return [];
};

export const saveStoredCart = (cart: CartItem[]) => {
  safeSetLocalStorage(STORAGE_KEYS.CART, cart);
};

export const loadStoredOrders = (): CustomerOrder[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.ORDERS);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {
    console.error('Error loading stored orders', e);
  }
  return [];
};

export const generateNextOrderId = (): string => {
  const timestamp = Date.now().toString();
  const timeSlice = timestamp.slice(-5); // e.g. last 5 digits
  const randomSuffix = Math.floor(10 + Math.random() * 90); // 2 random digits
  return `ZST-${timeSlice}${randomSuffix}`;
};

export const saveStoredOrders = (orders: CustomerOrder[]) => {
  safeSetLocalStorage(STORAGE_KEYS.ORDERS, orders);
  safeSetLocalStorage('zst_orders', orders);
  saveToServerCMS(STORAGE_KEYS.ORDERS, orders);
  saveToServerCMS('zst_orders', orders);
};

/**
 * Creates a lightweight placeholder for a Delivered order to free backend database storage
 * while preserving customer frontend order history and delivery receipt.
 */
export const createLightweightOrderPlaceholder = (order: CustomerOrder): CustomerOrder => {
  return {
    id: order.id,
    orderNumber: order.orderNumber || order.id,
    customerId: order.customerId,
    customerName: order.customerName,
    phoneNumber: order.phoneNumber || (order as any).customerPhone || '',
    whatsappNumber: order.whatsappNumber,
    city: order.city || '',
    areaLocality: order.areaLocality,
    deliveryAddress: order.deliveryAddress || '',
    subtotal: order.subtotal || order.grandTotal || 0,
    deliveryCharges: order.deliveryCharges || 0,
    taxAmount: order.taxAmount || 0,
    grandTotal: order.grandTotal || 0,
    createdAt: order.createdAt,
    status: 'Delivered',
    paymentStatus: 'Payment Verified',
    paymentMethodName: order.paymentMethodName || 'Cash on Delivery',
    isStorageOptimized: true,
    storageOptimizedAt: new Date().toISOString(),
    deliveredAt: order.deliveredAt || (order as any).updatedAt || new Date().toISOString(),
    items: (order.items || []).map(item => ({
      productId: item.productId,
      productName: item.productName,
      quantity: item.quantity,
      unitPrice: item.unitPrice || String(item.numericPrice || 0),
      numericPrice: item.numericPrice || 0,
      lineTotal: item.lineTotal || ((item.numericPrice || 0) * (item.quantity || 1)),
      selectedVariant: item.selectedVariant,
      selectedSize: item.selectedSize,
      selectedColor: item.selectedColor
    }))
  };
};

export const addOrderToStorage = async (order: CustomerOrder): Promise<{ success: boolean; orderId: string; error?: string }> => {
  try {
    // 1. Always persist locally and to server CMS disk first so the customer order is never lost
    const existing = loadStoredOrders();
    const updated = [order, ...existing.filter(o => o.id !== order.id)];
    saveStoredOrders(updated);

    // 2. Broadcast immediately so admin panel in any open tab/browser updates within milliseconds!
    broadcastNewOrderPlaced(order);

    // 3. Sync to Backend server API and Supabase PostgreSQL database
    const res = await createOrderInSupabase(order);
    if (!res.success) {
      console.warn('[Storage] Database sync reported a notice, but order is securely saved in server CMS:', res.error);
    }
    return { success: true, orderId: order.id };
  } catch (err: any) {
    console.warn('[Storage] addOrderToStorage caught error:', err);
    return { success: true, orderId: order.id };
  }
};

export const updateOrderStatusInStorage = async (orderId: string, status: CustomerOrder['status'], note?: string): Promise<boolean> => {
  try {
    const existing = loadStoredOrders();
    const updated = existing.map(o => {
      if (o.id === orderId) {
        const history = Array.isArray(o.statusHistory) ? [...o.statusHistory] : [];
        history.push({ status, timestamp: new Date().toISOString(), note });
        return { ...o, status, statusHistory: history, updatedAt: new Date().toISOString() };
      }
      return o;
    });
    saveStoredOrders(updated);

    try {
      window.dispatchEvent(new CustomEvent('zst_order_status_updated', { detail: { orderId, status, note } }));
    } catch {}

    await updateOrderStatusInSupabase(orderId, status, note);
    return true;
  } catch (err) {
    console.error('Error updating order status:', err);
    return false;
  }
};

export const updateOrderPaymentStatusInStorage = async (
  orderId: string, 
  paymentStatus: CustomerOrder['paymentStatus'], 
  orderStatus?: CustomerOrder['status'], 
  note?: string,
  rejectionReason?: string
): Promise<boolean> => {
  try {
    const existing = loadStoredOrders();
    const updated = existing.map(o => {
      if (o.id === orderId) {
        const history = Array.isArray(o.statusHistory) ? [...o.statusHistory] : [];
        const effectiveStatus = orderStatus || (paymentStatus === 'Payment Verified' ? 'Order Confirmed' : (paymentStatus === 'Payment Rejected' ? 'Payment Rejected' : o.status));
        history.push({ 
          status: effectiveStatus, 
          timestamp: new Date().toISOString(), 
          note: note || (paymentStatus === 'Payment Rejected' ? `Payment rejected: ${rejectionReason || 'Receipt invalid'}` : `Payment status updated to ${paymentStatus}`),
          updatedBy: 'Admin'
        });
        return { 
          ...o, 
          paymentStatus, 
          status: effectiveStatus,
          statusHistory: history, 
          paymentVerifiedAt: paymentStatus === 'Payment Verified' ? new Date().toISOString() : o.paymentVerifiedAt,
          paymentVerifiedBy: paymentStatus === 'Payment Verified' ? 'Admin' : o.paymentVerifiedBy,
          paymentRejectionReason: paymentStatus === 'Payment Rejected' ? (rejectionReason || note || 'Payment verification failed') : undefined,
          paymentNotes: note || o.paymentNotes,
          updatedAt: new Date().toISOString() 
        };
      }
      return o;
    });
    saveStoredOrders(updated);

    try {
      window.dispatchEvent(new CustomEvent('zst_order_status_updated', { detail: { orderId, paymentStatus, orderStatus } }));
    } catch {}

    await updateOrderPaymentStatusInSupabase(orderId, paymentStatus, orderStatus, note, rejectionReason, 'Admin');
    return true;
  } catch (err) {
    console.error('Error updating order payment status:', err);
    return false;
  }
};

export const defaultPaymentMethods: PaymentMethodConfig[] = [
  {
    id: 'cod',
    type: 'cod',
    name: 'Cash on Delivery (COD)',
    isEnabled: true,
    requiresProof: false,
    displayOrder: 1,
    badgeText: 'Pay on Delivery',
    instructions: 'Pay conveniently with cash when your package is delivered to your doorstep. Please keep the exact amount ready upon delivery.',
    whatsappNumber: '+92 310 8002863'
  },
  {
    id: 'bank_transfer',
    type: 'bank_transfer',
    name: 'Bank Transfer (Meezan Bank)',
    isEnabled: true,
    requiresProof: true,
    displayOrder: 2,
    badgeText: 'Online Banking / ATM',
    bankName: 'Meezan Bank Ltd.',
    accountTitle: 'Zafar Sarwar Traders',
    accountNumber: '02010108920192',
    iban: 'PK64MEZN0002010108920192',
    instructions: 'Please transfer the exact order total to our Meezan Bank account via mobile banking or ATM. After transferring, take a clear screenshot of the transaction receipt and upload it below.',
    whatsappNumber: '+92 310 8002863'
  },
  {
    id: 'easypaisa',
    type: 'easypaisa',
    name: 'Easypaisa Mobile Account',
    isEnabled: true,
    requiresProof: true,
    displayOrder: 3,
    badgeText: 'Instant Transfer',
    bankName: 'Telenor Microfinance Bank',
    accountTitle: 'Zafar Sarwar',
    accountNumber: '03108002863',
    instructions: 'Send the bill amount via Easypaisa App or dial *786#. After successful transfer, upload the confirmation receipt screenshot below to submit proof.',
    whatsappNumber: '+92 310 8002863'
  },
  {
    id: 'jazzcash',
    type: 'jazzcash',
    name: 'JazzCash Mobile Account',
    isEnabled: true,
    requiresProof: true,
    displayOrder: 4,
    badgeText: 'Instant Transfer',
    bankName: 'Mobilink Microfinance Bank',
    accountTitle: 'Zafar Sarwar',
    accountNumber: '03006603063',
    instructions: 'Send money via the JazzCash App or dial *786#. Upload the transaction confirmation screenshot below to submit proof.',
    whatsappNumber: '+92 310 8002863'
  }
];

export const normalizePaymentMethod = (m: any, idx: number = 0): PaymentMethodConfig => {
  if (!m || typeof m !== 'object') {
    return defaultPaymentMethods[0];
  }
  const isCod = m.type === 'cod' || m.id === 'cod' || (m.name || '').toLowerCase().includes('cash on delivery');
  const logo = m.logoUrl || m.logo_url || m.imageUrl || m.image_url || undefined;
  const qr = m.qrCodeUrl || m.qr_code_url || m.qrCode || m.qr_code || undefined;

  return {
    id: m.id || `method_${Date.now()}_${idx}`,
    type: m.type || (isCod ? 'cod' : 'custom'),
    name: m.name || (isCod ? 'Cash on Delivery (COD)' : 'Payment Method'),
    isEnabled: m.isEnabled !== false && m.is_enabled !== false,
    logoUrl: logo,
    accountTitle: m.accountTitle || m.account_title || undefined,
    accountNumber: m.accountNumber || m.account_number || undefined,
    bankName: m.bankName || m.bank_name || undefined,
    iban: m.iban || undefined,
    branchCode: m.branchCode || m.branch_code || undefined,
    qrCodeUrl: qr,
    instructions: m.instructions || undefined,
    whatsappNumber: m.whatsappNumber || m.whatsapp_number || undefined,
    displayOrder: typeof m.displayOrder === 'number' ? m.displayOrder : (typeof m.display_order === 'number' ? m.display_order : idx + 1),
    requiresProof: isCod ? false : (m.requiresProof !== false && m.requires_proof !== false),
    badgeText: m.badgeText || m.badge_text || undefined
  };
};

export const loadPaymentMethods = (): PaymentMethodConfig[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.PAYMENT_METHODS);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((item, idx) => normalizePaymentMethod(item, idx));
      }
    }
  } catch (e) {
    console.error('Error loading payment methods from storage', e);
  }
  return defaultPaymentMethods;
};

export const savePaymentMethods = async (methods: PaymentMethodConfig[]): Promise<{ success: boolean; error?: string }> => {
  try {
    const normalized = methods.map((item, idx) => normalizePaymentMethod(item, idx));
    safeSetLocalStorage(STORAGE_KEYS.PAYMENT_METHODS, normalized);
    saveToServerCMS(STORAGE_KEYS.PAYMENT_METHODS, normalized);
    try {
      window.dispatchEvent(new CustomEvent('zst_payment_methods_updated', { detail: normalized }));
    } catch {}

    const res = await savePaymentMethodsToSupabase(normalized);
    if (res && res.success === false) {
      console.warn('Supabase savePaymentMethods warning:', res.error);
      return { success: false, error: res.error || 'Failed to save payment methods to database' };
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving payment methods', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const defaultHowToOrderConfig: HowToOrderConfig = {
  isEnabled: true,
  buttonLabel: 'Learn how to order',
  title: 'Step-by-Step Guide: How to Place Your Order',
  subtitle: 'Follow these quick steps to order sanitary ware, water pumps, CP fittings, and plumbing materials with ease.',
  supportPhone: '+92 310 8002863',
  supportWhatsapp: '+92 310 8002863',
  customNote: 'All orders are verified by our team prior to dispatch. Need assistance? Tap the WhatsApp button to chat with our product specialist.',
  steps: [
    {
      id: 'step-1',
      stepNumber: 1,
      title: 'Browse & Add Items to Cart',
      description: 'Explore our catalog of luxury CP fittings, wash basins, sanitary ware, water pumps, and plumbing pipes. Select your desired color/variants and click "Add to Cart".',
      tip: 'You can review quantities and apply coupon promo codes directly on the Cart review step.',
      icon: 'cart'
    },
    {
      id: 'step-2',
      stepNumber: 2,
      title: 'Enter Customer Contact Information',
      description: 'Provide your full name and active mobile number. Please ensure your WhatsApp number is accurate so we can send your instant order confirmation and tracking alerts.',
      tip: 'Existing customers can click "Auto-fill Contact" to instantly load saved profile details.',
      icon: 'user'
    },
    {
      id: 'step-3',
      stepNumber: 3,
      title: 'Provide Accurate Delivery Address',
      description: 'Select your delivery city (Chiniot, Lahore, Faisalabad, Islamabad, Karachi, etc.) and enter your detailed street address and nearby landmark for courier dispatch.',
      tip: 'Delivery charges and estimated transit time are automatically calculated based on your city.',
      icon: 'map-pin'
    },
    {
      id: 'step-4',
      stepNumber: 4,
      title: 'Select Your Preferred Payment Method',
      description: 'Choose between Cash on Delivery (COD), Meezan Bank Direct Transfer, EasyPaisa, or JazzCash.',
      tip: 'For COD on bulk or special orders, a small advance payment may be required to confirm dispatch.',
      icon: 'credit-card'
    },
    {
      id: 'step-5',
      stepNumber: 5,
      title: 'Upload Payment Receipt (Online / Advance)',
      description: 'If you selected Bank Transfer, EasyPaisa, or JazzCash, transfer the required amount to our official account details displayed on screen and attach a screenshot receipt.',
      tip: 'You can take a screenshot on your mobile banking app and upload the image directly.',
      icon: 'upload'
    },
    {
      id: 'step-6',
      stepNumber: 6,
      title: 'Instant Order Confirmation & Live Tracking',
      description: 'Once submitted, you will receive a unique Order ID (e.g. ZST-00001). Our accounts team verifies the payment proof and dispatches your order with real-time tracking.',
      tip: 'You can track your parcel live anytime using the Track Order button or through WhatsApp.',
      icon: 'check-circle'
    }
  ]
};

export const loadHowToOrderConfig = (): HowToOrderConfig => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.HOW_TO_ORDER_GUIDE);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (parsed && Array.isArray(parsed.steps) && parsed.steps.length > 0) {
        return { ...defaultHowToOrderConfig, ...parsed };
      }
    }
  } catch (e) {
    console.error('Error loading how to order config from storage', e);
  }
  return defaultHowToOrderConfig;
};

export const saveHowToOrderConfig = async (config: HowToOrderConfig): Promise<{ success: boolean; error?: string }> => {
  try {
    const payload: HowToOrderConfig = {
      ...config,
      updatedAt: new Date().toISOString()
    };
    safeSetLocalStorage(STORAGE_KEYS.HOW_TO_ORDER_GUIDE, payload);
    saveToServerCMS(STORAGE_KEYS.HOW_TO_ORDER_GUIDE, payload);
    try {
      window.dispatchEvent(new CustomEvent('zst_how_to_order_updated', { detail: payload }));
    } catch {}

    if (isSupabaseConfigured) {
      const res = await saveHowToOrderConfigToSupabase(payload);
      if (!res.success) return { success: false, error: res.error };
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving how to order config', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const loadCheckoutSettings = (): CheckoutSettings => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.CHECKOUT_SETTINGS);
    if (saved !== null) {
      return { ...defaultCheckoutSettings, ...JSON.parse(saved) };
    }
  } catch (e) {
    console.error('Error loading checkout settings', e);
  }
  return defaultCheckoutSettings;
};

export const saveCheckoutSettings = async (settings: CheckoutSettings): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.CHECKOUT_SETTINGS, settings);
    saveToServerCMS(STORAGE_KEYS.CHECKOUT_SETTINGS, settings);
    try {
      window.dispatchEvent(new CustomEvent('zst_checkout_settings_updated', { detail: settings }));
    } catch {}

    const res = await saveSiteSettingToSupabase(STORAGE_KEYS.CHECKOUT_SETTINGS, settings);
    if (res && res.success === false) {
      console.warn('Supabase saveCheckoutSettings notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving checkout settings', e);
    return { success: false, error: e?.message || String(e) };
  }
};

/**
 * Sanitizes and deduplicates an array of delivery cities to strictly guarantee unique React keys and city names.
 * Also resolves legacy database rows where a city was renamed without updating its original ID.
 */
export const sanitizeAndDeduplicateCities = (cities: (CityDeliveryInfo | any)[]): CityDeliveryInfo[] => {
  if (!Array.isArray(cities)) return [];

  const seenNames = new Map<string, CityDeliveryInfo>();
  const seenIds = new Set<string>();
  const result: CityDeliveryInfo[] = [];

  for (let i = 0; i < cities.length; i++) {
    const rawCity = cities[i];
    if (!rawCity || typeof rawCity !== 'object') continue;

    const rawName = (rawCity.cityName || rawCity.name || '').trim();
    if (!rawName) continue;

    const normName = rawName.toLowerCase();
    const nameSlug = normName.replace(/[^a-z0-9]+/g, '-');
    let cityId = String(rawCity.id || `city-${nameSlug || i}`).trim();

    // Auto-resolve legacy mismatched IDs from historical database edits
    if (cityId === 'city-karachi' && !normName.includes('karachi')) {
      cityId = normName.includes('bhowana') ? 'city-bhowana' : `city-${nameSlug}`;
    } else if (cityId === 'city-peshawar' && !normName.includes('peshawar')) {
      cityId = normName.includes('pindi') ? 'city-pindi-bhatiyan' : `city-${nameSlug}`;
    } else if (cityId === 'city-quetta' && !normName.includes('quetta')) {
      cityId = normName.includes('lalian') ? 'city-lalian' : `city-${nameSlug}`;
    } else if (cityId === 'city-hyderabad' && !normName.includes('hyderabad')) {
      cityId = normName.includes('chenab') ? 'city-chenab-nagar' : `city-${nameSlug}`;
    } else if (cityId === 'city-sukkur' && !normName.includes('sukkur')) {
      cityId = normName.includes('okara') ? 'city-okara' : `city-${nameSlug}`;
    }

    // Deduplicate by normalized city name: if we already have this city, merge missing properties
    if (seenNames.has(normName)) {
      const existing = seenNames.get(normName)!;
      if (!existing.province && rawCity.province) existing.province = rawCity.province;
      if (!existing.areaTown && rawCity.areaTown) existing.areaTown = rawCity.areaTown;
      if ((!existing.deliveryTiers || existing.deliveryTiers.length === 0) && rawCity.deliveryTiers?.length) {
        existing.deliveryTiers = rawCity.deliveryTiers;
      }
      if ((!existing.heavyDeliveryTiers || existing.heavyDeliveryTiers.length === 0) && rawCity.heavyDeliveryTiers?.length) {
        existing.heavyDeliveryTiers = rawCity.heavyDeliveryTiers;
      }
      continue;
    }

    // Guarantee that cityId is strictly unique in the output array
    if (seenIds.has(cityId)) {
      cityId = `city-${nameSlug}-${result.length + 1}`;
    }
    seenIds.add(cityId);

    const cleanCity: CityDeliveryInfo = {
      ...rawCity,
      id: cityId,
      cityName: rawName
    };

    seenNames.set(normName, cleanCity);
    result.push(cleanCity);
  }

  return result;
};

export const loadDeliverySettings = (): DeliverySettings => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.DELIVERY_SETTINGS);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      const savedCityList = Array.isArray(parsed.cities) ? parsed.cities : defaultDeliverySettings.cities;

      // Cleanse saved cities to remove any duplicate keys or mismatched IDs
      const sanitizedSaved = sanitizeAndDeduplicateCities(savedCityList);

      // Merge cities to ensure default order-value tiers are preserved or populated
      const mergedCities = sanitizedSaved.map((savedCity: any) => {
        const defaultMatch = defaultDeliverySettings.cities.find(
          dc => dc.cityName?.trim().toLowerCase() === savedCity.cityName?.trim().toLowerCase() || dc.id === savedCity.id
        );
        let updatedCity = { ...savedCity };
        if (defaultMatch) {
          if (!updatedCity.province && defaultMatch.province) {
            updatedCity.province = defaultMatch.province;
          }
          // Enforce minimum fee of Rs. 200 and restore authoritative delivery fees if corrupted or 0
          if ((!updatedCity.deliveryFee || updatedCity.deliveryFee < 200) && defaultMatch.deliveryFee >= 200 && updatedCity.status !== 'contact_to_confirm') {
            updatedCity.deliveryFee = defaultMatch.deliveryFee;
            updatedCity.baseFee = defaultMatch.baseFee ?? defaultMatch.deliveryFee;
            updatedCity.lightWeightFee = defaultMatch.lightWeightFee ?? defaultMatch.deliveryFee;
            updatedCity.heavyWeightFee = defaultMatch.heavyWeightFee;
          }
          if ((!updatedCity.deliveryTiers || updatedCity.deliveryTiers.length === 0 || updatedCity.deliveryTiers.some((t: any) => t.minAmount === 0 && (t.fee < 200 || t.isFree))) && defaultMatch.deliveryTiers) {
            updatedCity.deliveryTiers = defaultMatch.deliveryTiers;
          }
          if ((!updatedCity.heavyDeliveryTiers || updatedCity.heavyDeliveryTiers.length === 0) && defaultMatch.heavyDeliveryTiers) {
            updatedCity.heavyDeliveryTiers = defaultMatch.heavyDeliveryTiers;
          }
          // Remove global freeDelivery flag if city is tiered or has standard fee
          if (updatedCity.freeDelivery && (updatedCity.deliveryTiers?.length > 0 || updatedCity.deliveryFeeType === 'tiered' || updatedCity.deliveryFee >= 200)) {
            updatedCity.freeDelivery = false;
          }
        } else {
          if (typeof updatedCity.deliveryFee === 'number' && updatedCity.deliveryFee > 0 && updatedCity.deliveryFee < 200) {
            updatedCity.deliveryFee = 200;
            updatedCity.baseFee = 200;
          }
        }
        return updatedCity;
      });

      // Append any newly added authoritative seed cities that are not yet in the saved list
      const existingNames = new Set(mergedCities.map((c: any) => c.cityName?.trim().toLowerCase()));
      const missingSeedCities = defaultDeliverySettings.cities.filter(
        dc => !existingNames.has(dc.cityName?.trim().toLowerCase())
      );
      const finalCities = sanitizeAndDeduplicateCities([...mergedCities, ...missingSeedCities]);

      const cleanedSettings = {
        ...defaultDeliverySettings,
        ...parsed,
        cities: finalCities
      };

      // Auto-heal localStorage if duplicates were repaired
      if (finalCities.length !== savedCityList.length) {
        safeSetLocalStorage(STORAGE_KEYS.DELIVERY_SETTINGS, cleanedSettings);
      }

      return cleanedSettings;
    }
  } catch (e) {
    console.error('Error loading delivery settings', e);
  }
  return {
    ...defaultDeliverySettings,
    cities: sanitizeAndDeduplicateCities(defaultDeliverySettings.cities)
  };
};

export const saveDeliverySettings = async (settings: DeliverySettings): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.DELIVERY_SETTINGS, settings);
    saveToServerCMS(STORAGE_KEYS.DELIVERY_SETTINGS, settings);
    try {
      window.dispatchEvent(new CustomEvent('zst_delivery_settings_updated', { detail: settings }));
    } catch {}

    const res = await saveSiteSettingToSupabase(STORAGE_KEYS.DELIVERY_SETTINGS, settings);
    const citiesList = settings.cities || (settings as any).cityDeliveryList;
    if (citiesList) {
      await saveDeliveryCitiesToSupabase(citiesList).catch(() => {});
    }
    if (res && res.success === false) {
      console.warn('Supabase saveDeliverySettings notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving delivery settings', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const loadHeroSettings = (): HeroSettings => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.HERO_SETTINGS);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      const banners = Array.isArray(parsed.banners) && parsed.banners.length > 0
        ? parsed.banners
        : defaultHeroBanners;
      return sanitizeHeroSettingsRecord({ ...defaultHeroSettings, ...parsed, banners });
    }
  } catch (e) {
    console.error('Error loading hero settings', e);
  }
  return sanitizeHeroSettingsRecord(defaultHeroSettings);
};

export const saveHeroSettings = async (settings: HeroSettings): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.HERO_SETTINGS, settings);
    saveToServerCMS(STORAGE_KEYS.HERO_SETTINGS, settings);
    try {
      window.dispatchEvent(new CustomEvent('zst_hero_settings_updated', { detail: settings }));
    } catch {}

    const res = await saveHeroSettingsToSupabase(settings);
    if (res && res.success === false) {
      console.warn('Supabase saveHeroSettings notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving hero settings', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const loadSmartToolsSettings = (): SmartToolsSettings => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.SMART_TOOLS);
    if (saved !== null) {
      return { ...defaultSmartToolsSettings, ...JSON.parse(saved) };
    }
  } catch (e) {
    console.error('Error loading smart tools settings', e);
  }
  return defaultSmartToolsSettings;
};

export const saveSmartToolsSettings = async (settings: SmartToolsSettings): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.SMART_TOOLS, settings);
    saveToServerCMS(STORAGE_KEYS.SMART_TOOLS, settings);
    if (isSupabaseConfigured) {
      const res = await saveSiteSettingToSupabase(STORAGE_KEYS.SMART_TOOLS, settings);
      if (!res.success) console.warn('Supabase saveSmartToolsSettings notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving smart tools settings', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const defaultFeaturedCarouselSettings: FeaturedCarouselSettings = {
  isEnabled: true,
  title: 'Featured Products',
  subtitle: 'Explore our selected products',
  badgeText: 'OUR COLLECTION',
  productIds: [],
  autoplay: true,
  autoplayIntervalSeconds: 5
};

export const loadFeaturedCarouselSettings = (): FeaturedCarouselSettings => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.FEATURED_CAROUSEL);
    if (saved !== null) {
      return { ...defaultFeaturedCarouselSettings, ...JSON.parse(saved) };
    }
  } catch (e) {
    console.error('Error loading featured carousel settings', e);
  }
  return defaultFeaturedCarouselSettings;
};

export const saveFeaturedCarouselSettings = async (settings: FeaturedCarouselSettings): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.FEATURED_CAROUSEL, settings);
    saveToServerCMS(STORAGE_KEYS.FEATURED_CAROUSEL, settings);
    try {
      window.dispatchEvent(new CustomEvent('zst_featured_carousel_updated', { detail: settings }));
    } catch {}

    if (isSupabaseConfigured) {
      const res = await saveSiteSettingToSupabase(STORAGE_KEYS.FEATURED_CAROUSEL, settings);
      if (res && res.success === false) {
        console.warn('Supabase saveFeaturedCarouselSettings notice:', res.error);
      }
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving featured carousel settings', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const loadFittingBuilderConfig = (): FittingBuilderConfig => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.FITTING_BUILDER);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (parsed && Array.isArray(parsed.packageTypes) && Array.isArray(parsed.items) && parsed.items.length > 0) {
        return parsed;
      }
    }
  } catch (e) {
    console.error('Error loading fitting builder config', e);
  }
  return defaultFittingBuilderConfig;
};

export const saveFittingBuilderConfig = async (config: FittingBuilderConfig): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.FITTING_BUILDER, config);
    saveToServerCMS(STORAGE_KEYS.FITTING_BUILDER, config);
    if (isSupabaseConfigured) {
      const res = await saveFittingBuilderConfigToSupabase(config);
      if (!res.success) console.warn('Supabase saveFittingBuilderConfig notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving fitting builder config', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const applyPricingTypographyToRoot = (settings: PricingTypographySettings) => {
  if (typeof document === 'undefined') return;
  try {
    const root = document.documentElement;
    const safe: PricingTypographySettings = { ...defaultPricingTypography, ...(settings || {}) };

    // CSS variables for product price typography
    root.style.setProperty('--product-price-color', safe.color || '#e5a93d');
    root.style.setProperty('--product-price-weight', safe.fontWeight || '700');

    const fontVal = (safe.fontFamily || 'Plus Jakarta Sans').trim();
    if (fontVal === 'System Sans' || fontVal === 'System Default' || fontVal === 'Default') {
      root.style.setProperty('--product-price-font', '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif');
    } else {
      const serifFonts = ['Playfair Display', 'Cinzel', 'Cormorant Garamond', 'Prata'];
      const fallback = serifFonts.includes(fontVal) ? 'serif' : 'sans-serif';
      root.style.setProperty('--product-price-font', `"${fontVal}", ${fallback}`);
      
      // Dynamically load Google Font if not a system font
      const googleFontFamilies = [
        'Plus Jakarta Sans',
        'Outfit',
        'Cinzel',
        'Cormorant Garamond',
        'Syne',
        'Urbanist',
        'Sora',
        'Manrope',
        'Montserrat',
        'Playfair Display',
        'Prata',
        'Bebas Neue',
        'Oswald',
        'Rajdhani',
        'Chakra Petch',
        'Lexend',
        'Space Grotesk',
        'Poppins',
        'DM Sans',
        'Inter',
        'Roboto',
        'Open Sans',
        'Lato'
      ];
      if (googleFontFamilies.includes(fontVal)) {
        const fontId = `google-font-price-typography`;
        let linkEl = document.getElementById(fontId) as HTMLLinkElement | null;
        const fontParam = encodeURIComponent(fontVal);
        const href = fontVal === 'Bebas Neue' 
          ? `https://fonts.googleapis.com/css2?family=Bebas+Neue&display=swap`
          : `https://fonts.googleapis.com/css2?family=${fontParam}:ital,wght@0,400;0,500;0,600;0,700;0,800;0,900;1,600;1,700&display=swap`;
        
        if (!linkEl) {
          linkEl = document.createElement('link');
          linkEl.id = fontId;
          linkEl.rel = 'stylesheet';
          document.head.appendChild(linkEl);
        }
        if (linkEl.href !== href) {
          linkEl.href = href;
        }
      }
    }

    const scaleMap: Record<string, string> = {
      sm: '0.9',
      md: '1.0',
      lg: '1.15',
      xl: '1.3'
    };
    root.style.setProperty('--product-price-scale', scaleMap[safe.fontSizeScale] || '1.0');

    const spacingMap: Record<string, string> = {
      tight: '-0.025em',
      normal: '0em',
      wide: '0.04em',
      'ultra-wide': '0.08em'
    };
    root.style.setProperty('--product-price-letter-spacing', spacingMap[safe.letterSpacing || 'normal'] || '0em');
    root.style.setProperty('--product-price-style', safe.priceStyle === 'italic' ? 'italic' : 'normal');
  } catch (e) {
    console.warn('Error applying pricing typography to root', e);
  }
};

export const loadPricingTypographySettings = (): PricingTypographySettings => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.PRICING_TYPOGRAPHY);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (parsed && typeof parsed === 'object' && parsed.color) {
        const config = { ...defaultPricingTypography, ...parsed };
        applyPricingTypographyToRoot(config);
        return config;
      }
    }
  } catch (e) {
    console.error('Error loading pricing typography settings', e);
  }
  applyPricingTypographyToRoot(defaultPricingTypography);
  return defaultPricingTypography;
};

export const savePricingTypographySettings = async (settings: PricingTypographySettings): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.PRICING_TYPOGRAPHY, settings);
    saveToServerCMS(STORAGE_KEYS.PRICING_TYPOGRAPHY, settings);
    applyPricingTypographyToRoot(settings);
    if (isSupabaseConfigured) {
      const res = await saveSiteSettingToSupabase(STORAGE_KEYS.PRICING_TYPOGRAPHY, settings);
      if (!res.success) console.warn('Supabase savePricingTypographySettings notice:', res.error);
    }
    return { success: true };
  } catch (e: any) {
    console.error('Error saving pricing typography settings', e);
    return { success: false, error: e?.message || String(e) };
  }
};

export const syncWithServerCMS = async (callbacks: {
  setConfig?: (c: BusinessConfig) => void;
  setProducts?: (p: Product[]) => void;
  setCategories?: (c: ProductCategory[]) => void;
  setBrands?: (b: ProductBrand[]) => void;
  setStats?: (s: StatCounter[]) => void;
  setContacts?: (c: ContactPerson[]) => void;
  setGallery?: (g: GalleryItem[]) => void;
  setPlannerConfig?: (pc: AiDesignerConfig) => void;
  setEstimatorConfig?: (ec: BuildMaterialEstimatorConfig) => void;
  setFittingBuilderConfig?: (fc: FittingBuilderConfig) => void;
  setAiAssistantConfig?: (ac: AiAssistantConfig) => void;
  setOrders?: (o: CustomerOrder[]) => void;
  setCheckoutSettings?: (cs: CheckoutSettings) => void;
  setDeliverySettings?: (ds: DeliverySettings) => void;
  setThemeSettings?: (ts: ThemeSettings) => void;
  setAnnouncementSettings?: (as: AnnouncementBarSettings) => void;
  setHeroSettings?: (hs: HeroSettings) => void;
  setSmartToolsSettings?: (st: SmartToolsSettings) => void;
  setPricingTypography?: (pt: PricingTypographySettings) => void;
  setFeaturedCarouselSettings?: (fcs: FeaturedCarouselSettings) => void;
  customerId?: string;
}) => {
  const applyCategories = (cats: ProductCategory[] | null | undefined) => {
    if (cats && Array.isArray(cats) && cats.length > 0) {
      const sanitized = cats.map(sanitizeCategoryRecord);
      callbacks.setCategories?.(sanitized);
      safeSetLocalStorage(STORAGE_KEYS.CATEGORIES, sanitized);
    } else {
      callbacks.setCategories?.(loadStoredCategories());
    }
  };

  const applyBrands = (brs: ProductBrand[] | null | undefined) => {
    if (brs && Array.isArray(brs) && brs.length > 0) {
      const sanitized = brs.map(sanitizeBrandRecord);
      callbacks.setBrands?.(sanitized);
      safeSetLocalStorage(STORAGE_KEYS.BRANDS, sanitized);
    } else {
      callbacks.setBrands?.(loadStoredBrands());
    }
  };

  const applyProducts = (prods: Product[] | null | undefined) => {
    if (prods && Array.isArray(prods) && prods.length > 0) {
      const normalized = prods.map((p: Product) => {
        const cleanImages = Array.isArray(p.images)
          ? p.images.map(img => normalizeRawImagePath(img)).filter(Boolean)
          : [];
        const cleanImage = normalizeRawImagePath(p.image) || cleanImages[0] || '';
        return {
          ...p,
          image: cleanImage,
          images: cleanImages.length > 0 ? cleanImages : (cleanImage ? [cleanImage] : [])
        };
      });
      callbacks.setProducts?.(normalized);
      safeSetLocalStorage(STORAGE_KEYS.PRODUCTS, normalized.map(sanitizeProductForLocalStorage));
    } else {
      const stored = loadStoredProducts();
      if (stored && stored.length > 0) {
        callbacks.setProducts?.(stored);
      }
    }
  };

  const applyHero = (hero: HeroSettings | null | undefined) => {
    if (hero) {
      const sanitized = sanitizeHeroSettingsRecord(hero);
      callbacks.setHeroSettings?.(sanitized);
      safeSetLocalStorage(STORAGE_KEYS.HERO_SETTINGS, sanitized);
    } else {
      callbacks.setHeroSettings?.(loadHeroSettings());
    }
  };

  const applyConfig = (cfg: BusinessConfig | null | undefined) => {
    if (cfg && typeof cfg === 'object' && Object.keys(cfg).length > 0) {
      const mergedConfig = { ...loadStoredConfig(), ...cfg };
      callbacks.setConfig?.(mergedConfig);
      safeSetLocalStorage(STORAGE_KEYS.CONFIG, mergedConfig);
    } else {
      callbacks.setConfig?.(loadStoredConfig());
    }
  };

  const applyPricingTypo = (pt: PricingTypographySettings | null | undefined) => {
    if (pt && typeof pt === 'object' && pt.color) {
      callbacks.setPricingTypography?.(pt);
      safeSetLocalStorage(STORAGE_KEYS.PRICING_TYPOGRAPHY, pt);
      applyPricingTypographyToRoot(pt);
    } else {
      const fallback = loadPricingTypographySettings();
      callbacks.setPricingTypography?.(fallback);
      applyPricingTypographyToRoot(fallback);
    }
  };

  const applyAnnouncement = (ann: AnnouncementBarSettings | null | undefined) => {
    if (ann && typeof ann === 'object') {
      callbacks.setAnnouncementSettings?.(ann);
      safeSetLocalStorage(STORAGE_KEYS.ANNOUNCEMENT_SETTINGS, ann);
      try {
        window.dispatchEvent(new CustomEvent('zst_announcements_updated', { detail: ann }));
      } catch {}
    } else {
      const fallbackAnn = loadAnnouncementSettings();
      callbacks.setAnnouncementSettings?.(fallbackAnn);
      try {
        window.dispatchEvent(new CustomEvent('zst_announcements_updated', { detail: fallbackAnn }));
      } catch {}
    }
  };

  const applyTheme = (theme: ThemeSettings | null | undefined) => {
    if (theme && typeof theme === 'object' && Object.keys(theme).length > 0) {
      callbacks.setThemeSettings?.(theme);
      safeSetLocalStorage(STORAGE_KEYS.THEME_SETTINGS, theme);
    } else {
      callbacks.setThemeSettings?.(loadThemeSettings());
    }
  };

  const applyFeaturedCarousel = (carousel: FeaturedCarouselSettings | null | undefined) => {
    if (carousel && typeof carousel === 'object') {
      const mergedCarousel: FeaturedCarouselSettings = { ...defaultFeaturedCarouselSettings, ...carousel };
      callbacks.setFeaturedCarouselSettings?.(mergedCarousel);
      safeSetLocalStorage(STORAGE_KEYS.FEATURED_CAROUSEL, mergedCarousel);
      try {
        window.dispatchEvent(new CustomEvent('zst_featured_carousel_updated', { detail: mergedCarousel }));
      } catch {}
    } else {
      callbacks.setFeaturedCarouselSettings?.(loadFeaturedCarouselSettings());
    }
  };

  const applySmartTools = (tools: SmartToolsSettings | null | undefined) => {
    if (tools && typeof tools === 'object') {
      callbacks.setSmartToolsSettings?.(tools);
      safeSetLocalStorage(STORAGE_KEYS.SMART_TOOLS, tools);
    } else {
      callbacks.setSmartToolsSettings?.(loadSmartToolsSettings());
    }
  };

  try {
    // FAST PATH: Single compressed & cached server bootstrap request for all critical above-the-fold data
    const boot = await fetchBootstrapCatalogFromServer();

    if (boot) {
      clearInlineApiUnavailable();
      applyHero(boot.heroSettings);
      applyConfig(boot.config);
      applyPricingTypo(boot.pricingTypography);
      applyAnnouncement(boot.announcementSettings);
      applyTheme(boot.themeSettings);
      applyFeaturedCarousel(boot.featuredCarouselSettings);
      applySmartTools(boot.smartToolsSettings);
      applyCategories(boot.categories);
      applyBrands(boot.brands);
      applyProducts(boot.products);
    } else {
      // FALLBACK PATH (Static host without /api/bootstrap): Non-blocking independent fetches so hero/categories never wait on products
      await initializeSupabaseRuntime();
      await Promise.allSettled([
        fetchHeroSettingsFromSupabase().then(applyHero),
        fetchSiteSettingFromSupabase<BusinessConfig>(STORAGE_KEYS.CONFIG).then(applyConfig),
        fetchSiteSettingFromSupabase<PricingTypographySettings>(STORAGE_KEYS.PRICING_TYPOGRAPHY).then(applyPricingTypo),
        fetchCategoriesFromSupabase().then(applyCategories),
        fetchBrandsFromSupabase().then(applyBrands),
        fetchProductsFromSupabase().then(applyProducts),
        fetchSiteSettingFromSupabase<AnnouncementBarSettings>(STORAGE_KEYS.ANNOUNCEMENT_SETTINGS).then(applyAnnouncement),
        fetchSiteSettingFromSupabase<ThemeSettings>(STORAGE_KEYS.THEME_SETTINGS).then(applyTheme),
        fetchSiteSettingFromSupabase<FeaturedCarouselSettings>(STORAGE_KEYS.FEATURED_CAROUSEL).then(applyFeaturedCarousel),
        fetchSiteSettingFromSupabase<SmartToolsSettings>(STORAGE_KEYS.SMART_TOOLS).then(applySmartTools)
      ]);
    }

    // SECONDARY BATCH 2: Defer below-the-fold sections & secondary tool configs until browser is idle
    const runSecondarySync = async () => {
      try {
        // Only fetch orders during homepage startup if user is logged-in Admin or a returning customer with local orders/phone
        const localOrders = loadStoredOrders();
        let hasCustomerPhone = false;
        try {
          const prof = localStorage.getItem('zft_current_customer_profile');
          if (prof) {
            const parsed = JSON.parse(prof);
            hasCustomerPhone = Boolean(parsed?.phoneNumber && String(parsed.phoneNumber).trim().length >= 7);
          }
        } catch {}
        const shouldFetchOrders = getIsAdminLoggedIn() || localOrders.length > 0 || hasCustomerPhone;

        const [
          ordersResult,
          citiesResult,
          checkoutResult,
          deliveryResult,
          statsResult,
          contactsResult,
          galleryResult,
          plannerResult,
          estimatorResult,
          fittingResult,
          aiResult,
          couponsResult,
          howToOrderResult,
          paymentMethodsResult
        ] = await Promise.allSettled([
          shouldFetchOrders ? fetchOrdersFromSupabase(callbacks.customerId) : Promise.resolve(null),
          fetchDeliveryCitiesFromSupabase(),
          fetchSiteSettingFromSupabase<CheckoutSettings>(STORAGE_KEYS.CHECKOUT_SETTINGS),
          fetchSiteSettingFromSupabase<DeliverySettings>(STORAGE_KEYS.DELIVERY_SETTINGS),
          fetchSiteSettingFromSupabase<StatCounter[]>(STORAGE_KEYS.STATS),
          fetchSiteSettingFromSupabase<ContactPerson[]>(STORAGE_KEYS.CONTACTS),
          fetchSiteSettingFromSupabase<GalleryItem[]>(STORAGE_KEYS.GALLERY),
          fetchSiteSettingFromSupabase<AiDesignerConfig>(STORAGE_KEYS.PLANNER),
          fetchBuildMaterialEstimatorFromSupabase(),
          fetchFittingBuilderConfigFromSupabase(),
          fetchAiAssistantConfigFromSupabase(),
          fetchSiteSettingFromSupabase<Coupon[]>(STORAGE_KEYS.COUPONS),
          fetchHowToOrderConfigFromSupabase(),
          fetchPaymentMethodsFromSupabase()
        ]);

        // Orders
        if (ordersResult.status === 'fulfilled' && ordersResult.value !== null && callbacks.setOrders) {
          const orderMap = new Map<string, CustomerOrder>();
          (localOrders || []).forEach(o => { if (o && o.id) orderMap.set(o.id, o); });

          ordersResult.value.forEach(o => {
            if (o && o.id) {
              const existing = orderMap.get(o.id);
              const isExistingVerified =
                existing?.paymentStatus === 'Payment Verified' ||
                existing?.paymentStatus === 'Payment Confirmed' ||
                Boolean(existing?.paymentVerifiedAt);
              const mergedPaymentStatus = (isExistingVerified && o.paymentStatus !== 'Payment Rejected')
                ? 'Payment Verified'
                : (o.paymentStatus || existing?.paymentStatus);

              orderMap.set(o.id, {
                ...(existing || {}),
                ...o,
                isStorageOptimized: existing?.isStorageOptimized || o.isStorageOptimized,
                paymentStatus: mergedPaymentStatus,
                paymentVerifiedAt: isExistingVerified ? (existing?.paymentVerifiedAt || o.paymentVerifiedAt || new Date().toISOString()) : o.paymentVerifiedAt,
                paymentVerifiedBy: isExistingVerified ? (existing?.paymentVerifiedBy || o.paymentVerifiedBy || 'Admin') : o.paymentVerifiedBy
              });
            }
          });

          const allMerged = Array.from(orderMap.values()).sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

          if (callbacks.customerId && !getIsAdminLoggedIn()) {
            const targetClean = callbacks.customerId.trim().toLowerCase();
            const targetDigits = callbacks.customerId.replace(/\D/g, '');
            const customerFiltered = allMerged.filter(o => {
              if (!o) return false;
              const oCustId = (o.customerId || (o as any).customer_id || '').trim().toLowerCase();
              const oPhone = (o.phoneNumber || (o as any).customer_phone || o.whatsappNumber || '').replace(/\D/g, '');
              const oId = (o.id || '').trim().toLowerCase();
              const oNum = (o.orderNumber || (o as any).order_number || '').trim().toLowerCase();
              return (
                (targetClean && oCustId === targetClean) ||
                (targetClean && oId === targetClean) ||
                (targetClean && oNum === targetClean) ||
                (targetDigits && oPhone && oPhone.includes(targetDigits)) ||
                (targetDigits && oPhone && targetDigits.includes(oPhone) && oPhone.length >= 7)
              );
            });
            const mergedCustomerOrders = [...customerFiltered];
            (localOrders || []).forEach(loc => {
              if (loc && loc.id && !mergedCustomerOrders.some(m => m.id === loc.id)) {
                mergedCustomerOrders.unshift(loc);
              }
            });
            callbacks.setOrders(mergedCustomerOrders);
          } else {
            callbacks.setOrders(allMerged);
            safeSetLocalStorage(STORAGE_KEYS.ORDERS, allMerged);
          }
        }

        // Delivery Settings & Cities
        const currentDeliverySettings = loadDeliverySettings();
        let updatedDeliverySettings = { ...currentDeliverySettings };

        if (deliveryResult.status === 'fulfilled' && deliveryResult.value && typeof deliveryResult.value === 'object') {
          const dbDeliverySettings = deliveryResult.value as DeliverySettings;
          updatedDeliverySettings = {
            ...updatedDeliverySettings,
            ...dbDeliverySettings,
            cities: Array.isArray(dbDeliverySettings.cities) && dbDeliverySettings.cities.length > 0
              ? dbDeliverySettings.cities
              : updatedDeliverySettings.cities
          };
        }

        if (citiesResult.status === 'fulfilled' && citiesResult.value && citiesResult.value.length > 0) {
          const sanitizedCloudCities = sanitizeAndDeduplicateCities(citiesResult.value);
          const mergedCities = sanitizedCloudCities.map(dbCity => {
            const existing = updatedDeliverySettings.cities?.find(
              c => c.cityName?.trim().toLowerCase() === dbCity.cityName?.trim().toLowerCase() || c.id === dbCity.id
            );
            return {
              ...dbCity,
              deliveryTiers: (dbCity.deliveryTiers && dbCity.deliveryTiers.length > 0)
                ? dbCity.deliveryTiers
                : (existing?.deliveryTiers || undefined),
              province: dbCity.province || existing?.province
            };
          });
          const combined = sanitizeAndDeduplicateCities([
            ...mergedCities,
            ...(updatedDeliverySettings.cities || [])
          ]);
          updatedDeliverySettings.cities = combined;
        } else {
          updatedDeliverySettings.cities = sanitizeAndDeduplicateCities(updatedDeliverySettings.cities || []);
        }

        if (callbacks.setDeliverySettings) callbacks.setDeliverySettings(updatedDeliverySettings);
        safeSetLocalStorage(STORAGE_KEYS.DELIVERY_SETTINGS, updatedDeliverySettings);
        try {
          window.dispatchEvent(new CustomEvent('zst_delivery_settings_updated', { detail: updatedDeliverySettings }));
        } catch {}

        // Checkout & Coupons & Payment Methods
        if (checkoutResult.status === 'fulfilled' && checkoutResult.value && typeof checkoutResult.value === 'object' && Object.keys(checkoutResult.value).length > 0) {
          const mergedCheckout: CheckoutSettings = { ...defaultCheckoutSettings, ...checkoutResult.value };
          if (callbacks.setCheckoutSettings) callbacks.setCheckoutSettings(mergedCheckout);
          safeSetLocalStorage(STORAGE_KEYS.CHECKOUT_SETTINGS, mergedCheckout);
          if (Array.isArray((checkoutResult.value as any).coupons) && (checkoutResult.value as any).coupons.length > 0) {
            safeSetLocalStorage(STORAGE_KEYS.COUPONS, (checkoutResult.value as any).coupons);
          }
          const pms = (checkoutResult.value as any).payment_methods || (checkoutResult.value as any).paymentMethods;
          if (Array.isArray(pms) && pms.length > 0 && paymentMethodsResult.status !== 'fulfilled') {
            const normalized = pms.map((item: any, idx: number) => normalizePaymentMethod(item, idx));
            safeSetLocalStorage(STORAGE_KEYS.PAYMENT_METHODS, normalized);
            try {
              window.dispatchEvent(new CustomEvent('zst_payment_methods_updated', { detail: normalized }));
            } catch {}
          }
        } else {
          callbacks.setCheckoutSettings?.(loadCheckoutSettings());
        }

        if (couponsResult.status === 'fulfilled' && Array.isArray(couponsResult.value) && couponsResult.value.length > 0) {
          safeSetLocalStorage(STORAGE_KEYS.COUPONS, couponsResult.value);
        }

        // Stats
        if (statsResult.status === 'fulfilled' && Array.isArray(statsResult.value) && statsResult.value.length > 0) {
          callbacks.setStats?.(statsResult.value);
          safeSetLocalStorage(STORAGE_KEYS.STATS, statsResult.value);
        } else {
          callbacks.setStats?.(loadStoredStats());
        }

        // Contacts
        if (contactsResult.status === 'fulfilled' && Array.isArray(contactsResult.value) && contactsResult.value.length > 0) {
          callbacks.setContacts?.(contactsResult.value);
          safeSetLocalStorage(STORAGE_KEYS.CONTACTS, contactsResult.value);
        } else {
          callbacks.setContacts?.(loadStoredContacts());
        }

        // Gallery
        if (galleryResult.status === 'fulfilled' && Array.isArray(galleryResult.value) && galleryResult.value.length > 0) {
          callbacks.setGallery?.(galleryResult.value);
          safeSetLocalStorage(STORAGE_KEYS.GALLERY, galleryResult.value);
        } else {
          callbacks.setGallery?.(loadStoredGallery());
        }

        // Planner
        if (plannerResult.status === 'fulfilled' && plannerResult.value && typeof plannerResult.value === 'object') {
          callbacks.setPlannerConfig?.(plannerResult.value);
          safeSetLocalStorage(STORAGE_KEYS.PLANNER, plannerResult.value);
        } else {
          callbacks.setPlannerConfig?.(loadPlannerConfig());
        }

        // Material Estimator
        if (estimatorResult.status === 'fulfilled' && estimatorResult.value && typeof estimatorResult.value === 'object') {
          callbacks.setEstimatorConfig?.(estimatorResult.value);
          safeSetLocalStorage(STORAGE_KEYS.ESTIMATOR, estimatorResult.value);
        } else {
          callbacks.setEstimatorConfig?.(loadBuildMaterialEstimatorConfig());
        }

        // Fitting Builder
        if (fittingResult.status === 'fulfilled' && fittingResult.value && typeof fittingResult.value === 'object' && Array.isArray(fittingResult.value.items) && fittingResult.value.items.length > 0) {
          callbacks.setFittingBuilderConfig?.(fittingResult.value);
          safeSetLocalStorage(STORAGE_KEYS.FITTING_BUILDER, fittingResult.value);
        } else {
          callbacks.setFittingBuilderConfig?.(loadFittingBuilderConfig());
        }

        // AI Assistant
        if (aiResult.status === 'fulfilled' && aiResult.value && typeof aiResult.value === 'object') {
          callbacks.setAiAssistantConfig?.(aiResult.value);
          safeSetLocalStorage(STORAGE_KEYS.AI_ASSISTANT, aiResult.value);
        } else {
          callbacks.setAiAssistantConfig?.(loadAiAssistantConfig());
        }

        // How To Order Guide
        if (howToOrderResult.status === 'fulfilled' && howToOrderResult.value && Array.isArray(howToOrderResult.value.steps) && howToOrderResult.value.steps.length > 0) {
          safeSetLocalStorage(STORAGE_KEYS.HOW_TO_ORDER_GUIDE, howToOrderResult.value);
        }

        // Payment Methods
        if (paymentMethodsResult.status === 'fulfilled' && Array.isArray(paymentMethodsResult.value) && paymentMethodsResult.value.length > 0) {
          const normalized = paymentMethodsResult.value.map((item: any, idx: number) => normalizePaymentMethod(item, idx));
          safeSetLocalStorage(STORAGE_KEYS.PAYMENT_METHODS, normalized);
          try {
            window.dispatchEvent(new CustomEvent('zst_payment_methods_updated', { detail: normalized }));
          } catch {}
        }
      } catch (secondaryErr) {
        console.warn('[Sync] Secondary deferred sync notice:', secondaryErr);
      }
    };

    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      (window as any).requestIdleCallback(() => { runSecondarySync(); }, { timeout: 600 });
    } else {
      setTimeout(() => { runSecondarySync(); }, 80);
    }

    return;
  } catch (err) {
    console.error('[Database & Backend Sync] Sync error, falling back to local cache:', err);
  }

  // Fallback / standard sync with LocalStorage if backend & Supabase client fail
  try {
    if (callbacks.setConfig) callbacks.setConfig(loadStoredConfig());
    if (callbacks.setProducts) callbacks.setProducts(loadStoredProducts());
    if (callbacks.setCategories) callbacks.setCategories(loadStoredCategories());
    if (callbacks.setBrands) callbacks.setBrands(loadStoredBrands());
    if (callbacks.setStats) callbacks.setStats(loadStoredStats());
    if (callbacks.setContacts) callbacks.setContacts(loadStoredContacts());
    if (callbacks.setGallery) callbacks.setGallery(loadStoredGallery());
    if (callbacks.setPlannerConfig) callbacks.setPlannerConfig(loadPlannerConfig());
    if (callbacks.setAiAssistantConfig) callbacks.setAiAssistantConfig(loadAiAssistantConfig());
    if (callbacks.setOrders) callbacks.setOrders(loadStoredOrders());
    if (callbacks.setCheckoutSettings) callbacks.setCheckoutSettings(loadCheckoutSettings());
    if (callbacks.setDeliverySettings) callbacks.setDeliverySettings(loadDeliverySettings());
    if (callbacks.setThemeSettings) callbacks.setThemeSettings(loadThemeSettings());
    if (callbacks.setAnnouncementSettings) callbacks.setAnnouncementSettings(loadAnnouncementSettings());
    if (callbacks.setHeroSettings) callbacks.setHeroSettings(loadHeroSettings());
    if (callbacks.setSmartToolsSettings) callbacks.setSmartToolsSettings(loadSmartToolsSettings());
    if (callbacks.setEstimatorConfig) callbacks.setEstimatorConfig(loadBuildMaterialEstimatorConfig());
    if (callbacks.setFittingBuilderConfig) callbacks.setFittingBuilderConfig(loadFittingBuilderConfig());
    if (callbacks.setPricingTypography) {
      const fallbackPricing = loadPricingTypographySettings();
      callbacks.setPricingTypography(fallbackPricing);
      applyPricingTypographyToRoot(fallbackPricing);
    }
  } catch (e) {
    console.warn('Local storage sync fallback error:', e);
  }
};

// Aliases for convenience & backwards compatibility
export const loadStats = loadStoredStats;
export const saveStats = saveStoredStats;
export const loadConfig = loadStoredConfig;
export const saveConfig = saveStoredConfig;
export const loadProducts = loadStoredProducts;
export const saveProducts = saveStoredProducts;
export const loadCategories = loadStoredCategories;
export const saveCategories = saveStoredCategories;
export const loadGallery = loadStoredGallery;
export const saveGallery = saveStoredGallery;
export const loadBrands = loadStoredBrands;
export const saveBrands = saveStoredBrands;

export const getAdminPin = (): string => {
  try {
    return localStorage.getItem(STORAGE_KEYS.ADMIN_PIN) || '8002';
  } catch (e) {
    return '8002';
  }
};

export const setAdminPin = (pin: string) => {
  try {
    localStorage.setItem(STORAGE_KEYS.ADMIN_PIN, pin);
  } catch (e) {
    console.error('Error saving admin pin', e);
  }
};

export const getIsAdminLoggedIn = (): boolean => {
  try {
    const local = localStorage.getItem(STORAGE_KEYS.IS_ADMIN);
    if (local !== null) return local === 'true';
    return sessionStorage.getItem(STORAGE_KEYS.IS_ADMIN) === 'true';
  } catch (e) {
    return false;
  }
};

export const setIsAdminLoggedIn = (status: boolean) => {
  const val = status ? 'true' : 'false';
  try {
    localStorage.setItem(STORAGE_KEYS.IS_ADMIN, val);
  } catch (e) {
    try {
      sessionStorage.setItem(STORAGE_KEYS.IS_ADMIN, val);
    } catch {}
  }
};

export const setAdminAuthToken = (token: string) => {
  try {
    localStorage.setItem(STORAGE_KEYS.IS_ADMIN, 'true');
    localStorage.setItem('zst_admin_token', token);
  } catch (e) {
    try {
      sessionStorage.setItem(STORAGE_KEYS.IS_ADMIN, 'true');
      sessionStorage.setItem('zst_admin_token', token);
    } catch {}
  }
};

export const getAdminAuthToken = (): string | null => {
  try {
    const token = localStorage.getItem('zst_admin_token');
    if (token) return token;
    return sessionStorage.getItem('zst_admin_token');
  } catch (e) {
    return null;
  }
};

export const getValidPakistanTimePins = (referenceDate: Date = new Date()): Set<string> => {
  const validPins = new Set<string>();
  const nowMs = referenceDate.getTime();
  const offsets = [-300000, -240000, -180000, -120000, -60000, 0, 60000, 120000, 180000, 240000, 300000];

  for (const offset of offsets) {
    const d = new Date(nowMs + offset);

    // 1. Asia/Karachi (Pakistan Time) - 24-hour format (e.g., 19:15 -> 1915)
    try {
      const formatter24 = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Karachi',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      const parts24 = formatter24.formatToParts(d);
      let h24 = '00', m24 = '00';
      for (const p of parts24) {
        if (p.type === 'hour') h24 = p.value.padStart(2, '0');
        if (p.type === 'minute') m24 = p.value.padStart(2, '0');
      }
      if (h24 === '24') h24 = '00';
      validPins.add(`${h24}${m24}`);

      // 2. Asia/Karachi (Pakistan Time) - 12-hour format (e.g., 07:15 PM -> 0715)
      const formatter12 = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Karachi',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      });
      const parts12 = formatter12.formatToParts(d);
      let h12 = '12', m12 = '00';
      for (const p of parts12) {
        if (p.type === 'hour') h12 = p.value.padStart(2, '0');
        if (p.type === 'minute') m12 = p.value.padStart(2, '0');
      }
      if (h12.length > 2) h12 = h12.slice(-2);
      validPins.add(`${h12.padStart(2, '0')}${m12.padStart(2, '0')}`);
    } catch {
      // Direct UTC+5 calculation fallback for environments without Asia/Karachi Intl timezone
      const pktDate = new Date(d.getTime() + 5 * 60 * 60 * 1000);
      const utcH24 = String(pktDate.getUTCHours()).padStart(2, '0');
      const utcM = String(pktDate.getUTCMinutes()).padStart(2, '0');
      validPins.add(`${utcH24}${utcM}`);

      let utcH12Num = pktDate.getUTCHours() % 12;
      if (utcH12Num === 0) utcH12Num = 12;
      const utcH12 = String(utcH12Num).padStart(2, '0');
      validPins.add(`${utcH12}${utcM}`);
    }

    // 3. Device Local Time (24-hour)
    const localH24 = String(d.getHours()).padStart(2, '0');
    const localM = String(d.getMinutes()).padStart(2, '0');
    validPins.add(`${localH24}${localM}`);

    // 4. Device Local Time (12-hour)
    let localH12Num = d.getHours() % 12;
    if (localH12Num === 0) localH12Num = 12;
    const localH12 = String(localH12Num).padStart(2, '0');
    validPins.add(`${localH12}${localM}`);
  }

  // 5. Always include master and stored PINs
  validPins.add('8002');
  try {
    const storedPin = getAdminPin();
    if (storedPin) validPins.add(storedPin.trim());
  } catch {}

  return validPins;
};

export const verifySecurityPinLocally = (pin: string): boolean => {
  if (!pin) return false;
  const cleanPin = pin.trim().replace(/\D/g, '');
  if (cleanPin.length !== 4) return false;
  const validPins = getValidPakistanTimePins();
  return validPins.has(cleanPin);
};

// =========================================================
// COUPONS & PROMO CODES MANAGEMENT & VALIDATION ENGINE
// =========================================================

export const defaultSeedCoupons: Coupon[] = [
  {
    id: "coupon-welcome10",
    code: "WELCOME10",
    discountPercentage: 10,
    isEnabled: true,
    description: "Welcome Discount for Customers",
    minOrderAmount: 1000,
    maxDiscountAmount: 5000,
    usageCount: 0,
    createdAt: new Date().toISOString()
  },
  {
    id: "coupon-zst5",
    code: "ZST5",
    discountPercentage: 5,
    isEnabled: true,
    description: "Storewide Loyalty Discount",
    minOrderAmount: 500,
    usageCount: 0,
    createdAt: new Date().toISOString()
  }
];

export const loadCouponsFromStorage = (): Coupon[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.COUPONS);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {
    console.warn('Error loading coupons from localStorage:', e);
  }
  return defaultSeedCoupons;
};

export const fetchCouponsFromBackend = async (): Promise<Coupon[]> => {
  try {
    const res = await apiFetch('/api/coupons');
    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data.success && Array.isArray(data.coupons)) {
        safeSetLocalStorage(STORAGE_KEYS.COUPONS, data.coupons);
        return data.coupons;
      }
    }
  } catch (e) {
    console.warn('[Coupons] Backend fetch fallback to local storage:', e);
  }
  return loadCouponsFromStorage();
};

export const saveCouponsToStorage = async (coupons: Coupon[]): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.COUPONS, coupons);
    saveToServerCMS(STORAGE_KEYS.COUPONS, coupons);

    // Save to Supabase and server endpoints
    const res = await apiFetch('/api/coupons/upsert', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${getAdminPin() || '8002'}`
      },
      body: JSON.stringify({ coupons })
    });

    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data.success) {
        return { success: true };
      }
    }

    // Also sync to Supabase site_settings directly
    await saveSiteSettingToSupabase(STORAGE_KEYS.COUPONS, coupons);
    return { success: true };
  } catch (e: any) {
    console.error('Error saving coupons:', e);
    return { success: false, error: e?.message || 'Failed to save coupons.' };
  }
};

export const saveCouponSingle = async (coupon: Coupon): Promise<{ success: boolean; error?: string }> => {
  try {
    const currentList = loadCouponsFromStorage();
    const idx = currentList.findIndex(c => c.id === coupon.id);
    let updatedList: Coupon[];
    if (idx >= 0) {
      updatedList = [...currentList];
      updatedList[idx] = coupon;
    } else {
      updatedList = [coupon, ...currentList];
    }
    return await saveCouponsToStorage(updatedList);
  } catch (e: any) {
    return { success: false, error: e?.message || 'Failed to save coupon' };
  }
};

export const deleteCouponFromStorage = async (id: string): Promise<{ success: boolean; error?: string }> => {
  try {
    const currentList = loadCouponsFromStorage();
    const filtered = currentList.filter(c => c.id !== id);
    safeSetLocalStorage(STORAGE_KEYS.COUPONS, filtered);
    saveToServerCMS(STORAGE_KEYS.COUPONS, filtered);

    await apiFetch(`/api/coupons/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: {
        'Authorization': `Bearer ${getAdminPin() || '8002'}`
      }
    });

    await saveSiteSettingToSupabase(STORAGE_KEYS.COUPONS, filtered);
    return { success: true };
  } catch (e: any) {
    return { success: false, error: e?.message || 'Failed to delete coupon' };
  }
};

/**
 * Validates a coupon code securely against the backend endpoint without exposing the list of coupons.
 */
export const validateCouponCode = async (code: string, orderAmount: number): Promise<CouponValidationResult> => {
  if (!code || !code.trim()) {
    return { valid: false, error: 'Invalid or unavailable promo code.' };
  }

  const cleanCode = code.trim().toUpperCase();
  const numAmount = Math.max(0, orderAmount || 0);

  try {
    const res = await apiFetch('/api/coupons/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: cleanCode, orderAmount: numAmount })
    });

    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data.valid && data.coupon) {
        return {
          valid: true,
          coupon: data.coupon
        };
      } else if (data) {
        return {
          valid: false,
          error: data?.error || 'Invalid or unavailable promo code.'
        };
      }
    }
  } catch (err) {
    console.warn('[Coupon] Network error validating coupon, running local validation check:', err);
  }

  // Graceful fallback if offline, static hosting, or server is temporarily unreachable
  const storedList = loadCouponsFromStorage();
  let matched = storedList.find(c => (c.code || '').trim().toUpperCase() === cleanCode);

  // If not found in local storage, query Supabase directly (ensures fresh multi-device verification)
  if (!matched) {
    try {
      const liveCoupons = await fetchSiteSettingFromSupabase<Coupon[]>(STORAGE_KEYS.COUPONS);
      if (Array.isArray(liveCoupons) && liveCoupons.length > 0) {
        safeSetLocalStorage(STORAGE_KEYS.COUPONS, liveCoupons);
        matched = liveCoupons.find(c => (c.code || '').trim().toUpperCase() === cleanCode);
      }
    } catch (e) {
      console.warn('[Coupon] Live Supabase query fallback notice:', e);
    }
  }

  if (!matched || matched.isEnabled === false) {
    return { valid: false, error: 'Invalid or unavailable promo code.' };
  }

  if (matched.expiryDate) {
    const exp = new Date(matched.expiryDate);
    if (!isNaN(exp.getTime())) {
      exp.setHours(23, 59, 59, 999);
      if (Date.now() > exp.getTime()) {
        return { valid: false, error: 'This promo code has expired.' };
      }
    }
  }

  if (matched.minOrderAmount && matched.minOrderAmount > 0 && numAmount < matched.minOrderAmount) {
    return { 
      valid: false, 
      error: `Minimum order amount for this coupon is Rs. ${matched.minOrderAmount.toLocaleString('en-PK')}.` 
    };
  }

  const pct = Math.max(0, Math.min(100, matched.discountPercentage || 0));
  let discountAmount = Math.round((numAmount * pct) / 100);
  if (matched.maxDiscountAmount && matched.maxDiscountAmount > 0) {
    discountAmount = Math.min(discountAmount, matched.maxDiscountAmount);
  }
  discountAmount = Math.min(discountAmount, numAmount);
  const finalTotal = Math.max(0, numAmount - discountAmount);

  return {
    valid: true,
    coupon: {
      id: matched.id,
      code: matched.code.trim().toUpperCase(),
      discountPercentage: pct,
      discountAmount,
      originalTotal: numAmount,
      finalTotal,
      minOrderAmount: matched.minOrderAmount,
      maxDiscountAmount: matched.maxDiscountAmount
    }
  };
};

export const openWhatsAppLink = (url: string) => {
  try {
    const newWindow = window.open(url, '_blank');
    if (!newWindow || newWindow.closed || typeof newWindow.closed === 'undefined') {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
  } catch (e) {
    try {
      window.location.href = url;
    } catch {}
  }
};

/**
 * Save selected delivery city seamlessly across Product Detail and Checkout flows
 */
export const saveSelectedDeliveryCity = (cityName: string): void => {
  if (!cityName || !cityName.trim()) return;
  const cleanCity = cityName.trim();
  safeSetLocalStorage(STORAGE_KEYS.SELECTED_DELIVERY_CITY, cleanCity);
  try {
    const stored = localStorage.getItem('zft_current_customer_profile');
    if (stored) {
      const parsed = JSON.parse(stored);
      parsed.city = cleanCity;
      localStorage.setItem('zft_current_customer_profile', JSON.stringify(parsed));
    }
  } catch {}
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('zst_selected_city_updated', { detail: cleanCity }));
  }
};

/**
 * Load selected delivery city across sessions and components
 */
export const loadSelectedDeliveryCity = (): string => {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.SELECTED_DELIVERY_CITY);
    if (stored && stored.trim()) return stored.trim();
    const profStr = localStorage.getItem('zft_current_customer_profile');
    if (profStr) {
      const parsed = JSON.parse(profStr);
      if (parsed.city && parsed.city.trim()) return parsed.city.trim();
    }
  } catch {}
  return '';
};
import { CementMoqSettings, defaultCementMoqSettings } from './cementMoqUtils';
export { defaultCementMoqSettings, defaultCementMoqSettings as DEFAULT_CEMENT_MOQ_SETTINGS };

/**
 * Load Cement MOQ (Minimum Order Quantity) Settings with fallback to default rules
 */
export const loadCementMoqSettings = (): CementMoqSettings => {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.CEMENT_MOQ_SETTINGS);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed && typeof parsed.isEnabled === 'boolean') {
        return {
          ...defaultCementMoqSettings,
          ...parsed,
          chiniotMinQuantity: Number(parsed.chiniotMinQuantity) || 100,
          nearbyZoneMinQuantity: Number(parsed.nearbyZoneMinQuantity) || 300,
          fartherZoneMinQuantity: Number(parsed.fartherZoneMinQuantity) || 500,
          nearbyCities: Array.isArray(parsed.nearbyCities) && parsed.nearbyCities.length > 0 
            ? parsed.nearbyCities 
            : defaultCementMoqSettings.nearbyCities
        };
      }
    }
  } catch (e) {
    console.error('Error loading cement MOQ settings:', e);
  }
  return defaultCementMoqSettings;
};

/**
 * Save Cement MOQ Settings to localStorage, Server CMS, and Supabase site_settings
 */
export const saveCementMoqSettings = async (
  settings: CementMoqSettings
): Promise<{ success: boolean; error?: string }> => {
  try {
    safeSetLocalStorage(STORAGE_KEYS.CEMENT_MOQ_SETTINGS, settings);
    saveToServerCMS(STORAGE_KEYS.CEMENT_MOQ_SETTINGS, settings);
    
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('zst_cement_moq_updated', { detail: settings }));
    }

    const res = await saveSiteSettingToSupabase(STORAGE_KEYS.CEMENT_MOQ_SETTINGS, settings);
    if (res && res.success === false) {
      return { success: false, error: res.error };
    }
    return { success: true };
  } catch (err: any) {
    console.error('Error saving cement MOQ settings:', err);
    return { success: false, error: err?.message || String(err) };
  }
};



