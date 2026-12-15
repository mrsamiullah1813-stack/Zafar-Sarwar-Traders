import React, { useState, useEffect, useRef, useMemo } from 'react';
import { 
  X, ShoppingBag, CheckCircle2, Truck, ShieldCheck, Phone, MapPin, 
  User, FileText, Send, Building2, Info, Compass, Mail, CreditCard, 
  Upload, Check, Copy, ArrowRight, ArrowLeft, Eye, ExternalLink, 
  AlertCircle, RefreshCw, Smartphone, QrCode, DollarSign, Wallet,
  BookOpen, ChevronDown, ChevronUp, Sparkles, HelpCircle
} from 'lucide-react';
import { 
  CartItem, BusinessConfig, CheckoutSettings, CustomerOrder, OrderItem, 
  DeliverySettings, AppliedCouponState, PaymentMethodConfig, OrderStatus, PaymentStatus,
  HowToOrderConfig
} from '../types';
import { 
  calculateCityDeliveryFee, 
  determineCartWeightClass,
  formatTierRange, 
  formatTierFee,
  formatWeightTierRange,
  formatWeightTierFee
} from '../utils/deliveryFeeCalculator';
import { loadDeliverySettings, generateNextOrderId, loadPaymentMethods, loadHowToOrderConfig, openWhatsAppLink, safeSetLocalStorage, STORAGE_KEYS, sanitizeAndDeduplicateCities, saveSelectedDeliveryCity, loadSelectedDeliveryCity, loadCementMoqSettings } from '../utils/storage';
import { getOrGenerateCustomerId } from '../utils/customerStorage';
import { getProductPricingDetails, getVariantPricingDetails, getActiveProductPrice } from '../utils/pricingUtils';
import { fetchPaymentMethodsFromSupabase, uploadMediaToSupabase, uploadPaymentProof, fetchHowToOrderConfigFromSupabase, fetchDeliveryCitiesFromSupabase } from '../services/supabaseService';
import { CouponPromoBox } from './CouponPromoBox';
import { pushNavigationState, replaceNavigationState, navigateBackSafe, addNavigationListener, resetToHome } from '../utils/navigationHistory';
import { normalizeProductImage, normalizeRawImagePath, resolveProductImage, getProductImageFallbacks, handleImageError } from '../utils/imageUtils';
import { calculateDeliveryEstimate } from '../utils/deliveryEstimationUtils';
import { validateCementCart, isCementProduct } from '../utils/cementMoqUtils';

type CheckoutStep = 'cart' | 'customer' | 'address' | 'payment_method' | 'payment_instructions' | 'payment_proof' | 'confirmation';

/**
 * Dynamic, professional payment brand visual emblem.
 * Accurately styles EasyPaisa, JazzCash, Cash on Delivery, Bank Transfer (Meezan, HBL, etc.), Card,
 * and dynamically handles any custom admin-created payment method without hardcoding.
 */
interface PaymentMethodLogoBadgeProps {
  method: PaymentMethodConfig;
  className?: string;
  size?: 'sm' | 'md' | 'lg' | 'card';
}

export const PaymentMethodLogoBadge: React.FC<PaymentMethodLogoBadgeProps> = ({ 
  method, 
  className = '',
  size = 'md'
}) => {
  const rawLogoUrl = (method as any).logoUrl || (method as any).imageUrl || (method as any).logo_url || (method as any).image_url;
  const customLogoUrl = normalizeRawImagePath(rawLogoUrl);

  if (customLogoUrl) {
    if (size === 'card') {
      return (
        <div className={`h-12 sm:h-14 w-full max-w-[140px] flex items-center justify-center p-0.5 select-none ${className}`}>
          <img 
            src={customLogoUrl} 
            alt={method.name} 
            className="max-h-full max-w-full object-contain pointer-events-none"
            referrerPolicy="no-referrer" 
            onError={(e) => handleImageError(e, 'Payment Method', method.name)}
          />
        </div>
      );
    }

    return (
      <div className={`rounded-xl overflow-hidden bg-white border border-slate-200 flex items-center justify-center shrink-0 shadow-2xs ${
        size === 'sm' ? 'w-8 h-8 p-1' : size === 'lg' ? 'w-14 h-14 p-1.5' : 'w-11 h-11 sm:w-12 sm:h-12 p-1.5'
      } ${className}`}>
        <img 
          src={customLogoUrl} 
          alt={method.name} 
          className="w-full h-full object-contain pointer-events-none"
          referrerPolicy="no-referrer" 
          onError={(e) => handleImageError(e, 'Payment Method', method.name)}
        />
      </div>
    );
  }

  const normalizedType = (method.type || '').toLowerCase();
  const normalizedId = (method.id || '').toLowerCase();
  const normalizedName = (method.name || '').toLowerCase();
  const normalizedBank = (method.bankName || '').toLowerCase();

  const isEasypaisa = normalizedType === 'easypaisa' || normalizedId.includes('easypaisa') || normalizedName.includes('easypaisa');
  const isJazzCash = normalizedType === 'jazzcash' || normalizedId.includes('jazzcash') || normalizedName.includes('jazzcash');
  const isCod = normalizedType === 'cod' || normalizedId === 'cod' || normalizedName.includes('cash on delivery') || normalizedName.includes('cod');
  const isBank = normalizedType === 'bank_transfer' || normalizedId.includes('bank') || normalizedName.includes('bank');
  const isCard = (normalizedType === 'custom' || normalizedType === 'bank_transfer') && (normalizedId.includes('card') || normalizedName.includes('card') || normalizedName.includes('visa') || normalizedName.includes('master'));
  const isMeezan = normalizedName.includes('meezan') || normalizedBank.includes('meezan') || normalizedId.includes('meezan');
  const isHbl = normalizedName.includes('hbl') || normalizedBank.includes('hbl') || normalizedId.includes('hbl');
  const isSadaPay = normalizedName.includes('sadapay') || normalizedId.includes('sadapay');
  const isNayaPay = normalizedName.includes('nayapay') || normalizedId.includes('nayapay');

  const containerSizeClasses = size === 'sm' 
    ? 'w-8 h-8 rounded-lg' 
    : size === 'lg' 
      ? 'w-14 h-14 rounded-2xl' 
      : size === 'card'
        ? 'w-12 h-12 sm:w-14 sm:h-14 rounded-xl sm:rounded-2xl'
        : 'w-11 h-11 sm:w-12 sm:h-12 rounded-xl';

  if (isEasypaisa) {
    return (
      <div 
        className={`${containerSizeClasses} shrink-0 bg-gradient-to-br from-[#00A950] via-[#009245] to-[#007F3B] text-white flex flex-col items-center justify-center shadow-xs border border-emerald-400/40 relative overflow-hidden select-none transition-transform duration-200 group-hover:scale-105 ${className}`}
        title="Easypaisa Mobile Account"
      >
        <div className="flex items-center justify-center">
          <Smartphone className={size === 'sm' ? 'w-3 h-3' : size === 'card' ? 'w-4 h-4 sm:w-5 sm:h-5' : 'w-4 h-4'} />
        </div>
        <span className={`${size === 'card' ? 'text-[8px] sm:text-[9px]' : 'text-[8.5px] sm:text-[9px]'} font-black tracking-tight leading-none text-white uppercase mt-0.5`}>
          easy<span className="text-emerald-200">paisa</span>
        </span>
      </div>
    );
  }

  if (isJazzCash) {
    return (
      <div 
        className={`${containerSizeClasses} shrink-0 bg-gradient-to-br from-[#E30613] via-[#C0040E] to-[#990008] text-white flex flex-col items-center justify-center shadow-xs border border-amber-400/40 relative overflow-hidden select-none transition-transform duration-200 group-hover:scale-105 ${className}`}
        title="JazzCash Mobile Account"
      >
        <div className="flex items-center justify-center">
          <Smartphone className={size === 'sm' ? 'w-3 h-3 text-amber-300' : size === 'card' ? 'w-4 h-4 sm:w-5 sm:h-5 text-amber-300' : 'w-4 h-4 text-amber-300'} />
        </div>
        <span className={`${size === 'card' ? 'text-[8px] sm:text-[9px]' : 'text-[8.5px] sm:text-[9px]'} font-black tracking-tight leading-none text-amber-300 uppercase mt-0.5`}>
          Jazz<span className="text-white">Cash</span>
        </span>
      </div>
    );
  }

  if (isCod) {
    return (
      <div 
        className={`${containerSizeClasses} shrink-0 bg-gradient-to-br from-emerald-600 via-teal-700 to-slate-900 text-white flex flex-col items-center justify-center shadow-xs border border-emerald-400/30 relative overflow-hidden select-none transition-transform duration-200 group-hover:scale-105 ${className}`}
        title="Cash on Delivery"
      >
        <Truck className={size === 'sm' ? 'w-3.5 h-3.5 text-emerald-100' : size === 'card' ? 'w-4 h-4 sm:w-5 sm:h-5 text-emerald-100' : 'w-4 h-4 text-emerald-100'} />
        <span className={`${size === 'card' ? 'text-[8px] sm:text-[9px]' : 'text-[8.5px] sm:text-[9px]'} font-black tracking-wider leading-none text-emerald-100 uppercase mt-0.5`}>
          COD
        </span>
      </div>
    );
  }

  if (isMeezan) {
    return (
      <div 
        className={`${containerSizeClasses} shrink-0 bg-gradient-to-br from-[#0B2545] via-[#133C55] to-[#0A192F] text-white flex flex-col items-center justify-center shadow-xs border border-amber-400/40 relative overflow-hidden select-none transition-transform duration-200 group-hover:scale-105 ${className}`}
        title="Meezan Bank"
      >
        <Building2 className={size === 'sm' ? 'w-3.5 h-3.5 text-amber-300' : size === 'card' ? 'w-4 h-4 sm:w-5 sm:h-5 text-amber-300' : 'w-4 h-4 text-amber-300'} />
        <span className={`${size === 'card' ? 'text-[7.5px] sm:text-[8.5px]' : 'text-[8px] sm:text-[8.5px]'} font-extrabold tracking-tight leading-none text-amber-300 uppercase mt-0.5`}>
          MEEZAN
        </span>
      </div>
    );
  }

  if (isHbl) {
    return (
      <div 
        className={`${containerSizeClasses} shrink-0 bg-gradient-to-br from-[#005B52] to-[#003831] text-white flex flex-col items-center justify-center shadow-xs border border-teal-300/40 relative overflow-hidden select-none transition-transform duration-200 group-hover:scale-105 ${className}`}
        title="Habib Bank Limited (HBL)"
      >
        <Building2 className={size === 'sm' ? 'w-3.5 h-3.5 text-teal-200' : size === 'card' ? 'w-4 h-4 sm:w-5 sm:h-5 text-teal-200' : 'w-4 h-4 text-teal-200'} />
        <span className={`${size === 'card' ? 'text-[8px] sm:text-[9px]' : 'text-[8.5px] sm:text-[9px]'} font-black tracking-wider leading-none text-white uppercase mt-0.5`}>
          HBL
        </span>
      </div>
    );
  }

  if (isSadaPay) {
    return (
      <div 
        className={`${containerSizeClasses} shrink-0 bg-gradient-to-br from-[#101010] to-[#252525] text-white flex flex-col items-center justify-center shadow-xs border border-teal-400/40 relative overflow-hidden select-none transition-transform duration-200 group-hover:scale-105 ${className}`}
        title="SadaPay"
      >
        <Wallet className={size === 'sm' ? 'w-3.5 h-3.5 text-teal-400' : size === 'card' ? 'w-4 h-4 sm:w-5 sm:h-5 text-teal-400' : 'w-4 h-4 text-teal-400'} />
        <span className={`${size === 'card' ? 'text-[7.5px] sm:text-[8.5px]' : 'text-[8px] sm:text-[8.5px]'} font-black tracking-tight leading-none text-teal-300 uppercase mt-0.5`}>
          SADAPAY
        </span>
      </div>
    );
  }

  if (isNayaPay) {
    return (
      <div 
        className={`${containerSizeClasses} shrink-0 bg-gradient-to-br from-[#F36F21] to-[#D05106] text-white flex flex-col items-center justify-center shadow-xs border border-orange-300/40 relative overflow-hidden select-none transition-transform duration-200 group-hover:scale-105 ${className}`}
        title="NayaPay"
      >
        <Wallet className={size === 'sm' ? 'w-3.5 h-3.5 text-white' : size === 'card' ? 'w-4 h-4 sm:w-5 sm:h-5 text-white' : 'w-4 h-4 text-white'} />
        <span className={`${size === 'card' ? 'text-[7.5px] sm:text-[8.5px]' : 'text-[8px] sm:text-[8.5px]'} font-black tracking-tight leading-none text-white uppercase mt-0.5`}>
          NAYAPAY
        </span>
      </div>
    );
  }

  if (isCard) {
    return (
      <div 
        className={`${containerSizeClasses} shrink-0 bg-gradient-to-br from-indigo-700 via-blue-700 to-indigo-900 text-white flex flex-col items-center justify-center shadow-xs border border-indigo-300/40 relative overflow-hidden select-none transition-transform duration-200 group-hover:scale-105 ${className}`}
        title="Credit / Debit Card"
      >
        <CreditCard className={size === 'sm' ? 'w-3.5 h-3.5 text-indigo-200' : size === 'card' ? 'w-4 h-4 sm:w-5 sm:h-5 text-indigo-200' : 'w-4 h-4 text-indigo-200'} />
        <span className={`${size === 'card' ? 'text-[8px] sm:text-[9px]' : 'text-[8.5px] sm:text-[9px]'} font-black tracking-wider leading-none text-white uppercase mt-0.5`}>
          CARD
        </span>
      </div>
    );
  }

  if (isBank) {
    const bankWords = (method.bankName || method.name || 'Bank').replace(/bank|ltd|limited/gi, '').trim().split(/\s+/);
    const acronym = (bankWords[0] || 'BANK').slice(0, 6).toUpperCase();

    return (
      <div 
        className={`${containerSizeClasses} shrink-0 bg-gradient-to-br from-blue-700 via-blue-800 to-slate-900 text-white flex flex-col items-center justify-center shadow-xs border border-blue-400/30 relative overflow-hidden select-none transition-transform duration-200 group-hover:scale-105 ${className}`}
        title={method.bankName || method.name}
      >
        <Building2 className={size === 'sm' ? 'w-3.5 h-3.5 text-blue-200' : size === 'card' ? 'w-4 h-4 sm:w-5 sm:h-5 text-blue-200' : 'w-4 h-4 text-blue-200'} />
        <span className={`${size === 'card' ? 'text-[7.5px] sm:text-[8.5px]' : 'text-[8px] sm:text-[8.5px]'} font-black tracking-wider leading-none text-blue-100 uppercase mt-0.5 truncate max-w-[48px]`}>
          {acronym}
        </span>
      </div>
    );
  }

  // Fallback for custom or future admin-created payment method
  const initials = method.name ? method.name.slice(0, 4).toUpperCase() : 'PAY';
  return (
    <div 
      className={`${containerSizeClasses} shrink-0 bg-gradient-to-br from-slate-700 to-slate-900 text-white flex flex-col items-center justify-center shadow-xs border border-slate-500/30 relative overflow-hidden select-none transition-transform duration-200 group-hover:scale-105 ${className}`}
      title={method.name}
    >
      <CreditCard className={size === 'sm' ? 'w-3.5 h-3.5 text-slate-300' : size === 'card' ? 'w-4 h-4 sm:w-5 sm:h-5 text-slate-300' : 'w-4 h-4 text-slate-300'} />
      <span className={`${size === 'card' ? 'text-[7.5px] sm:text-[8.5px]' : 'text-[8px] sm:text-[8.5px]'} font-black tracking-wider leading-none text-slate-200 uppercase mt-0.5 truncate max-w-[48px]`}>
        {initials}
      </span>
    </div>
  );
};

interface OrderCheckoutModalProps {
  isOpen: boolean;
  cartItems: CartItem[];
  directItem?: CartItem | null;
  config: BusinessConfig;
  checkoutSettings: CheckoutSettings;
  onClose: () => void;
  onOrderPlaced: (order: CustomerOrder) => Promise<{ success: boolean; error?: string } | any> | any;
  onReturnHome?: () => void;
}

export const OrderCheckoutModal: React.FC<OrderCheckoutModalProps> = ({
  isOpen,
  cartItems,
  directItem,
  config,
  checkoutSettings,
  onClose,
  onOrderPlaced,
  onReturnHome,
}) => {
  const [currentStep, setCurrentStep] = useState<CheckoutStep>('cart');
  const [deliverySettings, setDeliverySettings] = useState<DeliverySettings>(() => loadDeliverySettings());

  const goToStep = (step: CheckoutStep) => {
    setCurrentStep(step);
    replaceNavigationState('checkout', { checkoutStep: step }, { checkout: step });
  };

  const goBackStep = (prevStep: CheckoutStep) => {
    setCurrentStep(prevStep);
    replaceNavigationState('checkout', { checkoutStep: prevStep }, { checkout: prevStep });
  };

  const handleDoneToHome = () => {
    setCurrentStep('cart');
    setPlacedOrder(null);
    if (onReturnHome) {
      onReturnHome();
    } else {
      navigateBackSafe(() => {
        onClose();
      }, { checkout: null, cart: null });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  // Sync with Android Native Back button and edge-swipe gestures
  useEffect(() => {
    if (!isOpen) return;

    const unsubscribe = addNavigationListener((state) => {
      if (state.view === 'checkout') {
        if (state.checkoutStep) {
          setCurrentStep(state.checkoutStep as CheckoutStep);
        } else {
          setCurrentStep('cart');
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [isOpen]);

  // Listen to delivery settings updates and sync from Supabase
  useEffect(() => {
    if (!isOpen) return;
    setDeliverySettings(loadDeliverySettings());

    fetchDeliveryCitiesFromSupabase().then(cities => {
      if (cities && Array.isArray(cities) && cities.length > 0) {
        setDeliverySettings(prev => ({
          ...prev,
          cities
        }));
      }
    }).catch(err => {
      console.warn('Could not fetch delivery cities from Supabase:', err);
    });

    const handleDeliveryUpdated = () => {
      setDeliverySettings(loadDeliverySettings());
    };
    window.addEventListener('zst_delivery_settings_updated', handleDeliveryUpdated);
    return () => window.removeEventListener('zst_delivery_settings_updated', handleDeliveryUpdated);
  }, [isOpen]);

  const activeCities = useMemo(() => {
    const list = (deliverySettings.cities || []).filter(c => c && c.isEnabled);
    return sanitizeAndDeduplicateCities(list);
  }, [deliverySettings.cities]);

  const customCityOptionValue = 'CUSTOM_CITY_OPTION';
  const customCityLabelText = deliverySettings.customCityLabel || '➕ Custom City / Address';

  // Customer Details Form State
  const [customerName, setCustomerName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');

  // Delivery Address State
  const [selectedCityId, setSelectedCityId] = useState<string>(() => {
    const saved = loadSelectedDeliveryCity();
    if (saved) {
      const matched = activeCities.find(c => c.cityName?.toLowerCase() === saved.toLowerCase() || c.id === saved);
      if (matched) return matched.cityName;
      if (saved === customCityOptionValue || saved === 'Other') return customCityOptionValue;
      return saved;
    }
    return activeCities[0]?.cityName || 'Lahore';
  });
  const [customCityName, setCustomCityName] = useState(() => {
    const saved = loadSelectedDeliveryCity();
    if (saved && !activeCities.some(c => c.cityName?.toLowerCase() === saved.toLowerCase() || c.id === saved)) {
      return saved;
    }
    return '';
  });
  const [areaLocality, setAreaLocality] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [landmark, setLandmark] = useState('');
  const [deliveryInstructions, setDeliveryInstructions] = useState('');
  const [notes, setNotes] = useState('');

  // Payment Methods State
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodConfig[]>([]);
  const [selectedPaymentMethodId, setSelectedPaymentMethodId] = useState<string>('cod');
  const [selectedAdvanceTransferMethodId, setSelectedAdvanceTransferMethodId] = useState<string>('');
  const [isLoadingPaymentMethods, setIsLoadingPaymentMethods] = useState(true);

  // Payment Proof State
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofPreviewUrl, setProofPreviewUrl] = useState<string>('');
  const [proofUploadedUrl, setProofUploadedUrl] = useState<string>('');
  const [transactionReference, setTransactionReference] = useState('');
  const [paymentNotes, setPaymentNotes] = useState('');
  const [isUploadingProof, setIsUploadingProof] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState('');
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [zoomQrCode, setZoomQrCode] = useState(false);

  // Order & Submission State
  const [placedOrder, setPlacedOrder] = useState<CustomerOrder | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [appliedCoupon, setAppliedCoupon] = useState<AppliedCouponState | null>(null);

  // "How to Order" Step-by-Step Guide State
  const [howToOrderConfig, setHowToOrderConfig] = useState<HowToOrderConfig>(() => loadHowToOrderConfig());
  const [isHowToOrderOpen, setIsHowToOrderOpen] = useState(false);

  // Sync "How to Order" config from local storage, Supabase, and real-time event
  useEffect(() => {
    if (!isOpen) return;
    const local = loadHowToOrderConfig();
    setHowToOrderConfig(local);

    fetchHowToOrderConfigFromSupabase().then(remote => {
      if (remote) setHowToOrderConfig(remote);
    }).catch(err => {
      console.warn('Could not fetch how-to-order guide from Supabase:', err);
    });

    const handleGuideUpdate = () => {
      setHowToOrderConfig(loadHowToOrderConfig());
    };
    window.addEventListener('zst_how_to_order_updated', handleGuideUpdate);
    return () => window.removeEventListener('zst_how_to_order_updated', handleGuideUpdate);
  }, [isOpen]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Reset steps and form when modal is reopened
  useEffect(() => {
    if (isOpen) {
      setCurrentStep('cart');
      setPlacedOrder(null);
      setErrors({});

      const saved = loadSelectedDeliveryCity();
      if (saved) {
        const matched = activeCities.find(c => c.cityName?.toLowerCase() === saved.toLowerCase() || c.id === saved);
        if (matched) {
          setSelectedCityId(matched.cityName);
        } else if (saved === customCityOptionValue || saved === 'Other') {
          setSelectedCityId(customCityOptionValue);
        } else {
          const exists = activeCities.some(c => c.cityName?.toLowerCase() === saved.toLowerCase());
          if (exists) {
            setSelectedCityId(saved);
          } else {
            setSelectedCityId(customCityOptionValue);
            setCustomCityName(saved);
          }
        }
      }
    }
  }, [isOpen, activeCities]);

  // Load configured payment methods instantly from local storage, then sync with Supabase in background
  useEffect(() => {
    let isMounted = true;
    const fetchMethods = async () => {
      setIsLoadingPaymentMethods(true);
      // 1. Instant load from local storage
      const localMethods = loadPaymentMethods().filter(m => m.isEnabled);
      if (isMounted && localMethods.length > 0) {
        setPaymentMethods(localMethods);
        if (!selectedPaymentMethodId || !localMethods.find(m => m.id === selectedPaymentMethodId)) {
          setSelectedPaymentMethodId(localMethods[0].id);
        }
      }

      // 2. Background sync from Supabase
      try {
        const methods = await fetchPaymentMethodsFromSupabase();
        if (isMounted && methods && Array.isArray(methods) && methods.length > 0) {
          safeSetLocalStorage(STORAGE_KEYS.PAYMENT_METHODS, methods);
          const enabled = methods.filter(m => m.isEnabled);
          if (enabled.length > 0) {
            setPaymentMethods(enabled);
            if (!selectedPaymentMethodId || !enabled.find(m => m.id === selectedPaymentMethodId)) {
              setSelectedPaymentMethodId(enabled[0].id);
            }
          }
        }
      } catch (err) {
        console.warn('Supabase fetch payment methods background notice:', err);
      } finally {
        if (isMounted) setIsLoadingPaymentMethods(false);
      }
    };

    const handleMethodsUpdated = (e: any) => {
      const updated = e.detail || loadPaymentMethods();
      if (Array.isArray(updated)) {
        const enabled = updated.filter((m: PaymentMethodConfig) => m.isEnabled);
        setPaymentMethods(enabled);
      }
    };

    if (isOpen) {
      fetchMethods();
      window.addEventListener('zst_payment_methods_updated', handleMethodsUpdated);
    }
    return () => {
      isMounted = false;
      window.removeEventListener('zst_payment_methods_updated', handleMethodsUpdated);
    };
  }, [isOpen]);

  const rawItems = directItem ? [directItem] : (Array.isArray(cartItems) ? cartItems : []);
  const items = rawItems.filter(item => Boolean(item && item.product));

  const totalCartWeightKg = useMemo(() => {
    return items.reduce((sum, item) => {
      const w = Number(item.product?.weightKg ?? item.product?.deliveryConfig?.weightKg ?? 0);
      return sum + (w * (Number(item.quantity) || 1));
    }, 0);
  }, [items]);

  const cartWeightClassification = useMemo(() => {
    return determineCartWeightClass(
      items.map(item => ({ product: item.product, quantity: item.quantity })),
      deliverySettings.heavyWeightThresholdKg ?? 10
    );
  }, [items, deliverySettings.heavyWeightThresholdKg]);

  const safeSelectedCityId = String(selectedCityId || '');
  const isCustomCitySelected = safeSelectedCityId === customCityOptionValue || safeSelectedCityId === 'Other';

  // Find city info if predefined
  const matchedCity = activeCities.find(
    c => (c.cityName && c.cityName.toLowerCase() === safeSelectedCityId.toLowerCase()) || c.id === safeSelectedCityId
  );

  const finalCityName = isCustomCitySelected 
    ? (customCityName.trim() || 'Custom Location')
    : (matchedCity ? matchedCity.cityName : (selectedCityId || 'Lahore'));

  const checkoutEstimate = useMemo(() => {
    return calculateDeliveryEstimate(
      isCustomCitySelected ? customCityName.trim() : (matchedCity || finalCityName),
      deliverySettings
    );
  }, [isCustomCitySelected, customCityName, matchedCity, finalCityName, deliverySettings]);

  const [cementSettings, setCementSettings] = useState(() => loadCementMoqSettings());

  useEffect(() => {
    const handleMoqUpdate = (e: any) => {
      setCementSettings(e.detail || loadCementMoqSettings());
    };
    window.addEventListener('zst_cement_moq_updated', handleMoqUpdate);
    return () => window.removeEventListener('zst_cement_moq_updated', handleMoqUpdate);
  }, []);

  const cementValidation = useMemo(() => {
    return validateCementCart(items, finalCityName, cementSettings);
  }, [items, finalCityName, cementSettings]);

  if (!isOpen) return null;

  const getItemPricing = (item: CartItem) => {
    if (!item?.product) return { effectivePriceNumeric: 0, isSaleActive: false, discountPercentage: 0, regularPriceNumeric: 0, effectivePriceString: 'Price on Request', formattedSalePrice: '', formattedRegularPrice: '', variantSku: undefined };
    const p = item.product;
    const pricing = getActiveProductPrice(p, item.selectedVariant || item.selectedVariantId);
    const variants = p.variantsList || p.variantsConfig?.variants || [];
    const matched = variants.find(v => v.name === item.selectedVariant || v.id === item.selectedVariantId || v.id === item.selectedVariant);
    return { ...pricing, variantSku: matched?.sku || p.sku };
  };

  // Calculations
  const calculateSubtotal = () => {
    return items.reduce((acc, item) => {
      if (!item?.product) return acc;
      const pricing = getItemPricing(item);
      return acc + pricing.effectivePriceNumeric * (item.quantity || 1);
    }, 0);
  };

  const subtotal = calculateSubtotal();

  const couponDiscountAmount = appliedCoupon 
    ? Math.round((subtotal * appliedCoupon.discountPercentage) / 100) 
    : 0;
  const discountedSubtotal = Math.max(0, subtotal - couponDiscountAmount);
  const effectiveSubtotal = appliedCoupon ? discountedSubtotal : subtotal;

  const effectiveFallbackFee = deliverySettings.globalFallbackFee ?? deliverySettings.globalDeliveryFeeAmount ?? checkoutSettings.deliveryFee ?? 250;
  const effectiveFreeThreshold = deliverySettings.globalFreeDeliveryThreshold ?? deliverySettings.freeDeliveryThreshold ?? checkoutSettings.freeDeliveryThreshold;
  const globalMinFee = deliverySettings.minDeliveryFee;
  const globalMaxFee = deliverySettings.maxDeliveryFee;

  const deliveryCalculation = calculateCityDeliveryFee(
    matchedCity,
    effectiveSubtotal,
    effectiveFallbackFee,
    undefined,
    globalMinFee,
    globalMaxFee,
    totalCartWeightKg,
    cartWeightClassification.weightClass,
    cartWeightClassification.totalItemCount,
    cartWeightClassification.heavyItemCount,
    items
  );

  const deliveryCharges = effectiveSubtotal > 0 
    ? Math.min(400, Math.max(250, deliveryCalculation.deliveryFee || effectiveFallbackFee || 250)) 
    : 0;
  const isFreeDelivery = false;
  
  const taxAmount = checkoutSettings.enableTaxes && checkoutSettings.taxRatePercent > 0
    ? Math.round((effectiveSubtotal * checkoutSettings.taxRatePercent) / 100)
    : 0;

  const grandTotal = Math.max(0, Math.round(Number(effectiveSubtotal || 0) + Number(deliveryCharges || 0) + Number(taxAmount || 0)));

  const fallbackPaymentMethod: PaymentMethodConfig = {
    id: 'cod',
    name: 'Cash on Delivery',
    type: 'cod',
    isEnabled: true,
    instructions: 'Pay in cash upon doorstep delivery.'
  };

  const activePaymentMethod: PaymentMethodConfig = paymentMethods.find(m => m.id === selectedPaymentMethodId) || paymentMethods[0] || fallbackPaymentMethod;

  const isCashOnDelivery = activePaymentMethod.type === 'cod' || activePaymentMethod.id === 'cod';
  const isCodAdvanceRequired = isCashOnDelivery && Boolean(checkoutSettings.codAdvanceRequired || activePaymentMethod.codAdvanceRequired);
  const codAdvancePercentage = activePaymentMethod.codAdvancePercentage || checkoutSettings.codAdvancePercentage || 30;
  const codAdvanceAmountRequired = isCodAdvanceRequired 
    ? Math.max(checkoutSettings.codAdvanceMinAmount || 0, Math.round((grandTotal * codAdvancePercentage) / 100)) 
    : 0;
  const codRemainingAmount = isCodAdvanceRequired 
    ? Math.max(0, grandTotal - codAdvanceAmountRequired) 
    : (isCashOnDelivery ? grandTotal : 0);
  const requiresPaymentProof = !isCashOnDelivery || isCodAdvanceRequired;

  const onlinePaymentMethods = paymentMethods.filter(m => m.type !== 'cod' && m.isEnabled);
  const activeAdvanceTransferMethod = onlinePaymentMethods.find(m => m.id === selectedAdvanceTransferMethodId) || onlinePaymentMethods[0] || fallbackPaymentMethod;

  // Copy helper with iframe and browser permission fallback
  const handleCopy = async (text: string, label: string) => {
    if (!text) return;
    let copied = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      // Fallback for iframe / strict permission environments
    }
    if (!copied && typeof document !== 'undefined') {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
        copied = true;
      } catch {}
    }
    setCopiedField(label);
    setTimeout(() => setCopiedField(null), 2500);
  };

  // Helper to downscale large camera pictures (e.g. 10MB phone screenshots) to crisp ~300KB JPEG
  const prepareOptimizedImage = async (file: File): Promise<string> => {
    return new Promise((resolve) => {
      if (file.type === 'application/pdf') {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => resolve('');
        reader.readAsDataURL(file);
        return;
      }

      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 1600;
          let width = img.width;
          let height = img.height;
          if (width > maxDim || height > maxDim) {
            if (width > height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, width, height);
            const compressed = canvas.toDataURL('image/jpeg', 0.88);
            resolve(compressed);
          } else {
            resolve(e.target?.result as string);
          }
        };
        img.onerror = () => resolve(e.target?.result as string);
        img.src = e.target?.result as string;
      };
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
  };

  // Seamless file selection & immediate background upload
  const processSelectedProofFile = async (file: File) => {
    if (!file) return;

    if (file.size > 15 * 1024 * 1024) {
      setUploadError('File size exceeds 15MB limit. Please choose a smaller image.');
      return;
    }

    const validTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg', 'image/gif', 'application/pdf'];
    const isValidType = validTypes.some(t => file.type.toLowerCase().includes(t.split('/')[1])) || file.type.startsWith('image/');
    if (!isValidType) {
      setUploadError('Please upload a valid image (PNG, JPG, WEBP) or PDF receipt.');
      return;
    }

    setProofFile(file);
    setUploadError('');
    setErrors(prev => {
      const copy = { ...prev };
      delete copy.paymentProof;
      delete copy.submit;
      return copy;
    });

    const preview = URL.createObjectURL(file);
    setProofPreviewUrl(preview);
    setIsUploadingProof(true);
    setUploadProgress(20);

    try {
      const optimizedBase64 = await prepareOptimizedImage(file);
      setUploadProgress(60);

      const res = await uploadPaymentProof(optimizedBase64 || file, file.name);
      setUploadProgress(100);

      if (res?.url) {
        let fullUrl = res.url;
        if (fullUrl.startsWith('/')) {
          fullUrl = `${window.location.origin}${fullUrl}`;
        }
        setProofUploadedUrl(fullUrl);
      } else if (optimizedBase64) {
        setProofUploadedUrl(optimizedBase64);
      }
    } catch (err: any) {
      console.warn('[Proof Upload Background Warning]', err);
      try {
        const fallbackBase64 = await prepareOptimizedImage(file);
        if (fallbackBase64) {
          setProofUploadedUrl(fallbackBase64);
        }
      } catch {}
    } finally {
      setIsUploadingProof(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      processSelectedProofFile(file);
    }
  };

  // Upload proof image fallback/finalizer
  const handleUploadProof = async (): Promise<string | null> => {
    if (proofUploadedUrl && !proofUploadedUrl.startsWith('blob:')) return proofUploadedUrl;
    if (!proofFile) return null;

    setIsUploadingProof(true);
    setUploadProgress(30);
    setUploadError('');

    try {
      const optimized = await prepareOptimizedImage(proofFile);
      setUploadProgress(70);

      const uploadResult = await uploadPaymentProof(optimized || proofFile, proofFile.name);
      setUploadProgress(100);
      if (uploadResult?.url && !uploadResult.url.startsWith('blob:')) {
        let fullUrl = uploadResult.url;
        if (fullUrl.startsWith('/')) {
          fullUrl = `${window.location.origin}${fullUrl}`;
        }
        setProofUploadedUrl(fullUrl);
        setIsUploadingProof(false);
        return fullUrl;
      }

      if (optimized) {
        setProofUploadedUrl(optimized);
        setIsUploadingProof(false);
        return optimized;
      }

      // Fallback: Read as raw data URL
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => resolve('');
        reader.readAsDataURL(proofFile);
      });

      if (dataUrl) {
        setProofUploadedUrl(dataUrl);
        setIsUploadingProof(false);
        return dataUrl;
      }
    } catch (err: any) {
      console.error('Failed to upload proof image:', err);
    } finally {
      setIsUploadingProof(false);
    }

    return null;
  };

  // Validation functions per step
  const validateCustomerStep = () => {
    const errs: Record<string, string> = {};
    if (!customerName.trim()) errs.customerName = 'Please enter your full name';
    if (!phoneNumber.trim()) {
      errs.phoneNumber = 'Please enter phone number';
    } else if (phoneNumber.trim().replace(/[^0-9]/g, '').length < 10) {
      errs.phoneNumber = 'Please enter a valid 11-digit mobile number';
    }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const validateAddressStep = () => {
    const errs: Record<string, string> = {};
    if (isCustomCitySelected && !customCityName.trim()) {
      errs.customCityName = 'Please enter your city or area';
    }
    if (!areaLocality.trim()) {
      errs.areaLocality = 'Please enter your area or locality (e.g. DHA Phase 6, Model Town)';
    }
    if (!deliveryAddress.trim()) {
      errs.deliveryAddress = 'Please enter complete delivery address';
    }
    if (!cementValidation.isValid) {
      errs.cementMoq = cementValidation.errorMessage;
    }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const validatePaymentProofStep = () => {
    if (isCashOnDelivery && !isCodAdvanceRequired) return true;
    const errs: Record<string, string> = {};
    if (!proofFile && !proofUploadedUrl && !transactionReference.trim()) {
      errs.paymentProof = isCodAdvanceRequired 
        ? 'Please upload an advance payment screenshot or enter your Transaction ID/Ref #' 
        : 'Please upload a payment screenshot or enter your Transaction ID/Ref #';
    }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  // Order Placement
  const handleFinalizeOrder = async () => {
    if (!cementValidation.isValid) {
      setErrors(prev => ({
        ...prev,
        cementMoq: cementValidation.errorMessage,
        submit: cementValidation.errorMessage
      }));
      goToStep('address');
      return;
    }

    setIsSubmitting(true);
    setErrors(prev => {
      const copy = { ...prev };
      delete copy.submit;
      return copy;
    });

    let finalProofUrl = (proofUploadedUrl && !proofUploadedUrl.startsWith('blob:')) ? proofUploadedUrl : '';

    if (proofFile && (!finalProofUrl || isUploadingProof)) {
      finalProofUrl = await handleUploadProof() || '';
    }

    // Direct fallback if still empty: read proofFile to optimized base64
    if (proofFile && !finalProofUrl) {
      try {
        finalProofUrl = await prepareOptimizedImage(proofFile) || await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string || '');
          reader.onerror = () => resolve('');
          reader.readAsDataURL(proofFile);
        });
      } catch (e) {
        console.warn('Direct proof conversion notice:', e);
      }
    }

    const orderId = generateNextOrderId();

    const orderItems: OrderItem[] = items.map(item => {
      const p = item.product;
      const pricing = getItemPricing(item);
      const numericPrice = pricing.effectivePriceNumeric;
      let unitPriceText = pricing.effectivePriceString;
      if (pricing.isSaleActive && pricing.discountPercentage > 0) {
        unitPriceText = `${pricing.formattedSalePrice} (Sale ${pricing.discountPercentage}% OFF)`;
      }
      return {
        productId: p.id,
        productName: p.name,
        brand: p.brand || p.category,
        image: p.images?.[0] || p.image,
        sku: pricing.variantSku || p.sku,
        unitPrice: unitPriceText,
        numericPrice: numericPrice,
        quantity: item.quantity,
        selectedColor: item.selectedColor,
        selectedSize: item.selectedSize,
        selectedQuality: item.selectedQuality,
        selectedVariant: item.selectedVariant,
        selectedVariantId: item.selectedVariantId,
        selectedVariantName: item.selectedVariantName,
        selectedOptionName: item.selectedOptionName,
        selectedVariantSku: item.selectedVariantSku,
        selectedShade: item.selectedShade,
        selectedShadeId: item.selectedShadeId,
        selectedShadeCode: item.selectedShadeCode,
        selectedShadeColor: item.selectedShadeColor,
        selectedShadeImage: item.selectedShadeImage,
        selectedShadePriceAdjustment: item.selectedShadePriceAdjustment,
        lineTotal: numericPrice * item.quantity,
      };
    });

    const custId = getOrGenerateCustomerId();
    const cleanOrderId = orderId.replace('#', '');

    let paymentStatus: PaymentStatus = 'Payment Proof Submitted';
    let orderStatus: OrderStatus = 'Payment Verification Pending';

    if (isCashOnDelivery) {
      if (isCodAdvanceRequired) {
        paymentStatus = 'Advance Payment Under Review';
        orderStatus = 'Advance Payment Under Review';
      } else {
        paymentStatus = 'Cash on Delivery';
        orderStatus = 'Order Received';
      }
    } else {
      paymentStatus = 'Payment Proof Submitted';
      orderStatus = 'Payment Verification Pending';
    }

    const newOrder: CustomerOrder = {
      id: orderId,
      orderNumber: `ZFT-${orderId.replace(/^(ZST-|#)/i, '')}`,
      customerId: custId,
      customerName: customerName.trim(),
      phoneNumber: phoneNumber.trim(),
      email: customerEmail.trim() || undefined,
      city: finalCityName,
      areaLocality: areaLocality.trim(),
      deliveryAddress: deliveryAddress.trim(),
      postalCode: postalCode.trim() || undefined,
      landmark: landmark.trim() || undefined,
      deliveryInstructions: deliveryInstructions.trim() || undefined,
      notes: notes.trim() || undefined,
      items: orderItems,
      subtotal,
      appliedCouponCode: appliedCoupon?.code,
      couponDiscountPercentage: appliedCoupon?.discountPercentage,
      couponDiscountAmount: couponDiscountAmount,
      deliveryCharges,
      deliveryTierDescription: deliveryCalculation.tierDescription || deliveryCalculation.matchedTier?.label,
      weightClass: cartWeightClassification.weightClass,
      totalWeightKg: totalCartWeightKg > 0 ? totalCartWeightKg : undefined,
      taxAmount,
      grandTotal,
      createdAt: new Date().toISOString(),
      status: orderStatus,
      paymentStatus: paymentStatus,
      paymentMethodId: activePaymentMethod.id,
      paymentMethodName: isCodAdvanceRequired 
        ? `Cash on Delivery (${codAdvancePercentage}% Advance via ${activeAdvanceTransferMethod?.name || 'Online Transfer'})` 
        : activePaymentMethod.name,
      paymentProofUrl: finalProofUrl || undefined,
      payment_proof_url: finalProofUrl || undefined,
      paymentProofFileName: proofFile?.name || (finalProofUrl ? 'payment_proof.jpg' : undefined),
      payment_proof_file_name: proofFile?.name || (finalProofUrl ? 'payment_proof.jpg' : undefined),
      transactionReference: transactionReference.trim() || undefined,
      paymentNotes: paymentNotes.trim() || undefined,
      paymentProofUploadedAt: (finalProofUrl || requiresPaymentProof) ? new Date().toISOString() : undefined,
      payment_proof_uploaded_at: (finalProofUrl || requiresPaymentProof) ? new Date().toISOString() : undefined,
      isAdvancePayment: isCodAdvanceRequired,
      advancePercentage: isCodAdvanceRequired ? codAdvancePercentage : undefined,
      advanceAmountRequired: isCodAdvanceRequired ? codAdvanceAmountRequired : undefined,
      advancePaidAmount: isCodAdvanceRequired ? codAdvanceAmountRequired : undefined,
      remainingCodAmount: isCodAdvanceRequired ? codRemainingAmount : (isCashOnDelivery ? grandTotal : 0),
      estimatedDeliveryDays: checkoutEstimate.rangeDaysLabel,
      estimatedDeliveryDate: checkoutEstimate.formattedDateRange,
      estimatedDeliveryTime: '10:00 AM – 6:00 PM',
    };

    // 1. Save order locally and in Supabase first
    try {
      const res = await onOrderPlaced(newOrder);
      if (res && res.success === false) {
        setErrors(prev => ({
          ...prev,
          submit: res.error || 'The system could not save your order in the database. Please try again or contact us via WhatsApp.'
        }));
        setIsSubmitting(false);
        return;
      }
    } catch (orderSaveErr: any) {
      console.warn('Order save warning:', orderSaveErr);
      setErrors(prev => ({
        ...prev,
        submit: orderSaveErr?.message || 'A network error occurred while submitting your order. Please try again.'
      }));
      setIsSubmitting(false);
      return;
    }

    // 2. Dispatch real WhatsApp Business notification via secure server backend
    try {
      fetch('/api/notifications/whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order: newOrder })
      }).then(res => res.json()).then(data => {
        if (data?.success) {
          console.log('[WhatsApp Notification] Server dispatched order notification:', data);
        }
      }).catch(err => {
        console.warn('[WhatsApp Notification Dispatch Exception]:', err);
      });
    } catch (waErr) {
      console.warn('[WhatsApp Notification Exception]:', waErr);
    }

    setPlacedOrder(newOrder);
    setIsSubmitting(false);
    setCurrentStep('confirmation');
  };

  // WhatsApp Order Confirmation Messenger
  const handleSendWhatsAppOrder = (orderToUse?: CustomerOrder) => {
    const order = orderToUse || placedOrder;
    if (!order) return;

    // 1. Product Information Section
    const productInfoSections: string[] = [];
    order.items.forEach((item, index) => {
      const variantName = (item.selectedVariant || item.selectedVariantName || item.selectedSize || '').trim();
      const hasVariant = Boolean(variantName && variantName.length > 0);
      
      const lines: string[] = [];
      if (order.items.length > 1) {
        lines.push(`${index + 1}. Product Name: ${item.productName}`);
      } else {
        lines.push(`- Product Name: ${item.productName}`);
      }

      if (item.brand && item.brand.trim()) {
        lines.push(`- Brand: ${item.brand.trim()}`);
      }
      if (item.category && item.category.trim()) {
        lines.push(`- Category: ${item.category.trim()}`);
      }
      if (hasVariant) {
        lines.push(`- Size / Variant: ${variantName}`);
      }
      if (item.selectedShade) {
        lines.push(`- Color / Finish: ${item.selectedShade}${item.selectedShadeCode ? ` (Code: ${item.selectedShadeCode})` : ''}`);
      } else if (item.selectedColor) {
        lines.push(`- Color / Finish: ${item.selectedColor}`);
      }
      if (item.selectedQuality) {
        lines.push(`- Material: ${item.selectedQuality}`);
      } else if (item.material && item.material.trim()) {
        lines.push(`- Material: ${item.material.trim()}`);
      }

      productInfoSections.push(lines.join('\n'));
    });

    // 2. Pricing Breakdown Table
    const tableRows = [
      '| Item Name | Size / Variant | Qty | Unit Price | Total Price |'
    ];

    order.items.forEach(item => {
      const variantOrSize = (item.selectedVariant || item.selectedVariantName || item.selectedSize || 'Standard').trim();
      const lineTotalFormatted = item.lineTotal > 0 ? `Rs. ${item.lineTotal.toLocaleString('en-PK')}` : item.unitPrice;
      tableRows.push(`| ${item.productName} | ${variantOrSize} | ${item.quantity} | ${item.unitPrice} | ${lineTotalFormatted} |`);
    });

    if (order.appliedCouponCode) {
      tableRows.push(`\n- Original Subtotal: Rs. ${order.subtotal.toLocaleString('en-PK')}`);
      tableRows.push(`- Applied Coupon: ${order.appliedCouponCode} (${order.couponDiscountPercentage}% OFF)`);
      tableRows.push(`- Coupon Discount: -Rs. ${(order.couponDiscountAmount || 0).toLocaleString('en-PK')}`);
    }

    const pricingBreakdownTable = tableRows.join('\n');

    // 3. Delivery Details Section
    const deliveryLines: string[] = [];
    deliveryLines.push(`- Customer Name: ${order.customerName}`);
    deliveryLines.push(`- Contact Phone: ${order.phoneNumber}`);
    deliveryLines.push(`- Delivery City: ${order.city}`);
    deliveryLines.push(`- Delivery Address: ${order.deliveryAddress}${order.areaLocality ? `, ${order.areaLocality}` : ''}${order.landmark ? ` (Near: ${order.landmark})` : ''}`);
    
    let deliveryFeeText = 'Delivery fee confirmation required';
    if (order.deliveryCharges > 0) {
      deliveryFeeText = `Rs. ${order.deliveryCharges.toLocaleString('en-PK')}`;
    }
    deliveryLines.push(`- Delivery Charges: ${deliveryFeeText}`);

    // 4. Payment Details Section
    const paymentLines: string[] = [];
    paymentLines.push(`- Selected Method: ${order.paymentMethodName || 'Cash on Delivery'}`);
    paymentLines.push(`- Payment Status: ${order.paymentStatus || 'Pending'}`);
    if (order.transactionReference) {
      paymentLines.push(`- Transaction Reference / ID: ${order.transactionReference}`);
    }
    
    // Always include exact payment proof receipt URL (Supabase or server storage)
    const rawProof = order.paymentProofUrl || proofUploadedUrl;
    if (rawProof) {
      const formattedProofUrl = rawProof.startsWith('/') 
        ? `${window.location.origin}${rawProof}` 
        : rawProof;
      paymentLines.push(`- Payment Proof Receipt (Supabase / Media URL):\n${formattedProofUrl}`);
    }

    if (order.paymentNotes) {
      paymentLines.push(`- Payment Notes: ${order.paymentNotes}`);
    }

    // 5. Grand Total
    const grandTotalText = `Rs. ${order.grandTotal.toLocaleString('en-PK')}`;

    // Construct Full Message adhering strictly to requested order format
    const messageParts: string[] = [
      `Hello, Assalam-o-Alaikum ${config.name || 'Zafar Sarwar Traders'},\nI have placed an order #${order.orderNumber}:`,
      `**Product Information**\n${productInfoSections.join('\n\n')}`,
      `**Pricing Breakdown**\n\n${pricingBreakdownTable}`,
      `**Delivery Details**\n${deliveryLines.join('\n')}`,
      `**Payment Information**\n${paymentLines.join('\n')}`,
      `**Grand Total**\n${grandTotalText}`
    ];

    if (order.deliveryInstructions) {
      messageParts.push(`**Delivery Instructions**\n${order.deliveryInstructions}`);
    }
    if (order.notes) {
      messageParts.push(`**Customer Notes**\n${order.notes}`);
    }

    const msg = messageParts.join('\n\n');

    // Target WhatsApp: Specific payment method override or store whatsapp
    const targetWhatsapp = activePaymentMethod.whatsappNumber || 
      checkoutSettings.postOrderWhatsappNumber ||
      checkoutSettings.whatsappNumberOverride || 
      checkoutSettings.whatsappNumber ||
      deliverySettings.whatsappSupportNumber || 
      config.whatsapp || 
      config.phone || 
      '923006603063';
    
    const cleanNum = targetWhatsapp.replace(/[^0-9]/g, '');
    const waUrl = `https://wa.me/${cleanNum}?text=${encodeURIComponent(msg)}`;
    openWhatsAppLink(waUrl);
  };

  // Steps Configuration for Stepper Header
  const stepsList: { id: CheckoutStep; label: string; number: number }[] = [
    { id: 'cart', label: 'Cart', number: 1 },
    { id: 'customer', label: 'Customer', number: 2 },
    { id: 'address', label: 'Delivery', number: 3 },
    { id: 'payment_method', label: 'Payment', number: 4 },
    { id: 'payment_instructions', label: 'Instructions', number: 5 },
    { id: 'payment_proof', label: isCodAdvanceRequired ? 'Advance Proof' : (isCashOnDelivery ? 'Confirm' : 'Payment Proof'), number: 6 },
    { id: 'confirmation', label: 'Done', number: 7 }
  ];

  const currentStepIndex = stepsList.findIndex(s => s.id === currentStep);

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-2 sm:p-4 md:p-6 bg-slate-950/85 backdrop-blur-md animate-fadeIn overflow-y-auto">
      <div className="relative w-full max-w-4xl bg-white rounded-2xl sm:rounded-3xl shadow-2xl overflow-hidden border border-slate-200 my-auto flex flex-col max-h-[94vh]">
        
        {/* Header with Title & Stepper */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 bg-slate-900 text-white shrink-0 border-b border-slate-800">
          <div className="flex items-center justify-between mb-3 gap-2">
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
              {currentStep !== 'cart' && currentStep !== 'confirmation' && (
                <button
                  type="button"
                  onClick={() => {
                    const stepOrder: CheckoutStep[] = ['cart', 'customer', 'address', 'payment_method', 'payment_instructions', 'payment_proof'];
                    const idx = stepOrder.indexOf(currentStep);
                    if (idx > 0) {
                      goBackStep(stepOrder[idx - 1]);
                    }
                  }}
                  className="p-1.5 sm:p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors cursor-pointer border border-slate-700/80 shrink-0"
                  title="Back to previous step"
                  aria-label="Back to previous step"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
              )}
              <div className="p-2 sm:p-2.5 rounded-xl bg-blue-600 text-white shadow-md shadow-blue-900/40 shrink-0">
                <ShoppingBag className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="font-serif font-bold text-base sm:text-lg text-white leading-tight truncate">
                  {currentStep === 'cart' && 'Review Your Shopping Cart'}
                  {currentStep === 'customer' && 'Customer Contact Details'}
                  {currentStep === 'address' && 'Delivery Address & Shipping'}
                  {currentStep === 'payment_method' && 'Choose Payment Method'}
                  {currentStep === 'payment_instructions' && (isCodAdvanceRequired ? 'COD Advance Payment Instructions' : 'Payment Instructions & Account Details')}
                  {currentStep === 'payment_proof' && (isCodAdvanceRequired ? 'Upload Advance Payment Proof' : (isCashOnDelivery ? 'Order Final Review' : 'Upload Payment Proof Receipt'))}
                  {currentStep === 'confirmation' && 'Order Received Successfully!'}
                </h3>
                <p className="text-[11px] sm:text-xs text-slate-300 truncate">
                  {currentStep === 'confirmation'
                    ? 'Your order has been recorded in our system'
                    : 'Step ' + (currentStepIndex + 1) + ' of ' + stepsList.length + ' • Professional Fast Checkout'}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={currentStep === 'confirmation' ? handleDoneToHome : onClose}
              className="p-1.5 sm:p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
              title="Close Checkout"
              aria-label="Close Checkout"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Stepper Navigation Progress Indicator */}
          {currentStep !== 'confirmation' && (
            <div className="pt-2 border-t border-slate-800/80">
              {/* Desktop Stepper */}
              <div className="hidden sm:flex items-center justify-between">
                {stepsList.slice(0, 6).map((step, idx) => {
                  const isPassed = currentStepIndex > idx;
                  const isCurrent = currentStepIndex === idx;
                  return (
                    <React.Fragment key={step.id}>
                      <div className="flex items-center gap-1.5">
                        <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold font-mono transition-all ${
                          isPassed 
                            ? 'bg-emerald-500 text-white' 
                            : isCurrent 
                              ? 'bg-blue-600 text-white shadow-[0_0_12px_rgba(37,99,235,0.6)]' 
                              : 'bg-slate-800 text-slate-500'
                        }`}>
                          {isPassed ? <Check className="w-3.5 h-3.5 stroke-[3]" /> : step.number}
                        </div>
                        <span className={`text-xs font-medium whitespace-nowrap ${
                          isCurrent ? 'text-white font-bold' : isPassed ? 'text-slate-300' : 'text-slate-500'
                        }`}>
                          {step.label}
                        </span>
                      </div>
                      {idx < 5 && (
                        <div className={`flex-1 h-0.5 mx-2 rounded transition-colors ${
                          currentStepIndex > idx ? 'bg-emerald-500/80' : 'bg-slate-800'
                        }`} />
                      )}
                    </React.Fragment>
                  );
                })}
              </div>

              {/* Mobile Stepper Bar */}
              <div className="sm:hidden flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-[11px] text-slate-300 font-medium">
                  <span>Step {currentStepIndex + 1} of 6: <strong className="text-white">{stepsList[currentStepIndex]?.label}</strong></span>
                  <span className="text-slate-400 font-mono">{Math.round(((currentStepIndex + 1) / 6) * 100)}%</span>
                </div>
                <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                  <div 
                    className="h-full bg-gradient-to-r from-blue-500 to-cyan-400 transition-all duration-300"
                    style={{ width: `${((currentStepIndex + 1) / 6) * 100}%` }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Content Body Grid */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          
          {/* ============================================================ */}
          {/* STEP 1: CART REVIEW */}
          {/* ============================================================ */}
          {currentStep === 'cart' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 animate-fadeIn">
              <div className="lg:col-span-7 space-y-4">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                  <h4 className="font-serif font-bold text-slate-900 text-sm flex items-center gap-2">
                    <ShoppingBag className="w-4 h-4 text-blue-600" />
                    <span>Items in Your Order ({items.reduce((s, i) => s + i.quantity, 0)})</span>
                  </h4>
                  <span className="text-xs text-slate-500 font-medium">Quality Guaranteed</span>
                </div>

                {/* Items List */}
                {items.length === 0 ? (
                  <div className="p-8 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200 space-y-3">
                    <ShoppingBag className="w-10 h-10 text-slate-300 mx-auto" />
                    <p className="text-xs text-slate-600 font-medium">Your order list is empty</p>
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 cursor-pointer"
                    >
                      Browse Store Catalog
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2.5 max-h-[360px] overflow-y-auto pr-1 divide-y divide-slate-100">
                    {items.map((item, idx) => {
                      const p = item.product;
                      const pricing = getItemPricing(item);
                      const lineTot = pricing.effectivePriceNumeric * item.quantity;

                      return (
                        <div key={idx} className="pt-2.5 first:pt-0 flex items-center gap-3">
                          <img
                            src={resolveProductImage(p)}
                            alt={p.name}
                            referrerPolicy="no-referrer"
                            onError={(e) => handleImageError(e, p.category, p.name, getProductImageFallbacks(p))}
                            className="w-14 h-14 rounded-xl object-cover border border-slate-200 bg-white shrink-0"
                          />
                          <div className="flex-1 min-w-0 text-xs">
                            <h5 className="font-bold text-slate-900 truncate leading-snug">{p.name}</h5>
                            <p className="text-[11px] text-slate-500 truncate mt-0.5">
                              {p.brand && `${p.brand} • `}Qty: {item.quantity}
                              {item.selectedVariant && ` • ${p.optionName || 'Option'}: ${item.selectedVariant}`}
                              {item.selectedShade && ` • Shade: ${item.selectedShade}`}
                              {item.selectedColor && !item.selectedShade && ` • ${item.selectedColor}`}
                              {item.selectedSize && !item.selectedVariant && ` • ${item.selectedSize}`}
                            </p>
                            <div className="text-slate-600 text-[11px] mt-0.5">
                              Unit: <span className="font-medium text-slate-900">{pricing.effectivePriceString}</span>
                            </div>
                          </div>
                          <div className="text-right text-xs shrink-0 font-bold text-slate-900 font-mono">
                            {lineTot > 0 ? `PKR ${lineTot.toLocaleString('en-PK')}` : pricing.effectivePriceString}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Coupon Box */}
                <div className="pt-2">
                  <CouponPromoBox
                    subtotalNumeric={subtotal}
                    appliedCoupon={appliedCoupon ? {
                      ...appliedCoupon,
                      originalTotal: subtotal,
                      discountAmount: couponDiscountAmount,
                      finalTotal: discountedSubtotal
                    } : null}
                    onApplyCoupon={setAppliedCoupon}
                    onRemoveCoupon={() => setAppliedCoupon(null)}
                  />
                </div>
              </div>

              {/* Order Calculation Sidebar */}
              <div className="lg:col-span-5 bg-slate-50 rounded-2xl border border-slate-200 p-4 space-y-4 flex flex-col justify-between">
                <div className="space-y-3">
                  <h4 className="font-serif font-bold text-slate-900 text-sm pb-2 border-b border-slate-200">
                    Pricing Summary
                  </h4>

                  <div className="space-y-2 text-xs text-slate-600">
                    <div className="flex justify-between items-center">
                      <span>Subtotal:</span>
                      <span className="font-bold text-slate-900 font-mono">
                        {subtotal > 0 ? `PKR ${subtotal.toLocaleString('en-PK')}` : 'Price on Request'}
                      </span>
                    </div>

                    {appliedCoupon && (
                      <div className="flex justify-between items-center text-emerald-600 font-medium">
                        <span>Coupon Discount ({appliedCoupon.code}):</span>
                        <span className="font-bold font-mono">-PKR {couponDiscountAmount.toLocaleString('en-PK')}</span>
                      </div>
                    )}

                    <div className="flex justify-between items-center">
                      <span className="flex items-center gap-1">
                        <Truck className="w-3.5 h-3.5 text-blue-500" />
                        <span>Delivery Fee:</span>
                      </span>
                      <span className="font-bold font-mono">
                        {deliveryCharges > 0 ? (
                          `PKR ${deliveryCharges.toLocaleString('en-PK')}`
                        ) : (
                          <span className="text-amber-700 font-semibold text-[11px] bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                            Delivery fee confirmation required
                          </span>
                        )}
                      </span>
                    </div>

                    {/* Dynamic Expected Delivery Timeline */}
                    <div className="flex justify-between items-center text-[11px] text-emerald-800 font-semibold bg-emerald-50/90 px-2.5 py-1.5 rounded-lg border border-emerald-200/70 -mt-1">
                      <span>Expected by ({checkoutEstimate.rangeDaysLabel}):</span>
                      <span>{checkoutEstimate.formattedDateRange}</span>
                    </div>

                    {/* Tier information notice */}
                    {matchedCity && deliveryCalculation.tierDescription && !isCustomCitySelected && (
                      <div className="text-[11px] flex flex-col items-end -mt-1 pb-1">
                        <span className="font-medium text-slate-500">
                          {deliveryCalculation.tierDescription}
                        </span>
                      </div>
                    )}

                    {taxAmount > 0 && (
                      <div className="flex justify-between items-center">
                        <span>Taxes ({checkoutSettings.taxRatePercent}%):</span>
                        <span className="font-bold font-mono">PKR {taxAmount.toLocaleString('en-PK')}</span>
                      </div>
                    )}

                    <div className="pt-2 border-t border-slate-200 flex justify-between items-center font-extrabold text-sm text-slate-900">
                      <span>Grand Total:</span>
                      <span className="text-emerald-600 font-mono text-base">
                        {grandTotal > 0 ? `PKR ${grandTotal.toLocaleString('en-PK')}` : 'Price on Request'}
                      </span>
                    </div>
                  </div>

                  <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-[11px] text-blue-900 flex items-start gap-2">
                    <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                    <span>Free replacements for transit damage. Real human support via WhatsApp.</span>
                  </div>
                </div>

                <div className="pt-3">
                  <button
                    type="button"
                    disabled={items.length === 0}
                    onClick={() => {
                      if (items.length > 0) goToStep('customer');
                    }}
                    className={`w-full py-3.5 px-4 rounded-xl font-bold text-xs shadow-lg flex items-center justify-center gap-2 transition-all duration-200 ${
                      items.length === 0 
                        ? 'bg-slate-200 text-slate-400 cursor-not-allowed shadow-none' 
                        : 'bg-blue-600 hover:bg-blue-500 text-white shadow-blue-600/25 active:scale-98 cursor-pointer'
                    }`}
                  >
                    <span>Proceed to Customer Details</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* ============================================================ */}
          {/* STEP 2: CUSTOMER DETAILS */}
          {/* ============================================================ */}
          {currentStep === 'customer' && (
            <div className="max-w-xl mx-auto space-y-5 animate-fadeIn">
              <div className="text-center pb-2">
                <h4 className="font-serif font-bold text-slate-900 text-base">Enter Your Contact Information</h4>
                <p className="text-xs text-slate-500 mt-0.5">We will send your order confirmation and tracking details to this mobile number</p>
              </div>

              <div className="bg-slate-50/80 border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
                {/* Full Name */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Full Name *</label>
                  <div className="relative">
                    <input
                      type="text"
                      placeholder="e.g. Muhammad Ali"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      className={`w-full pl-9 pr-3 py-2.5 text-xs font-medium rounded-xl border bg-white text-slate-900 transition-all outline-none ${
                        errors.customerName ? 'border-rose-500 ring-1 ring-rose-500' : 'border-slate-200 focus:border-blue-500'
                      }`}
                    />
                    <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                  {errors.customerName && <p className="text-[11px] text-rose-500 mt-1 font-semibold">{errors.customerName}</p>}
                </div>

                {/* Phone Number */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Mobile / WhatsApp Number *</label>
                  <div className="relative">
                    <input
                      type="tel"
                      placeholder="e.g. 0300 1234567"
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value)}
                      className={`w-full pl-9 pr-3 py-2.5 text-xs font-medium rounded-xl border bg-white text-slate-900 transition-all outline-none ${
                        errors.phoneNumber ? 'border-rose-500 ring-1 ring-rose-500' : 'border-slate-200 focus:border-blue-500'
                      }`}
                    />
                    <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                  {errors.phoneNumber && <p className="text-[11px] text-rose-500 mt-1 font-semibold">{errors.phoneNumber}</p>}
                  <p className="text-[10px] text-slate-400 mt-1">Format: 03XX XXXXXXX (active WhatsApp preferred)</p>
                </div>

                {/* Email (Optional) */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Email Address (Optional)</label>
                  <div className="relative">
                    <input
                      type="email"
                      placeholder="e.g. customer@example.com"
                      value={customerEmail}
                      onChange={(e) => setCustomerEmail(e.target.value)}
                      className="w-full pl-9 pr-3 py-2.5 text-xs font-medium rounded-xl border border-slate-200 bg-white text-slate-900 transition-all outline-none focus:border-blue-500"
                    />
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>
              </div>

              {/* Navigation buttons */}
              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => goBackStep('cart')}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back to Cart</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (validateCustomerStep()) {
                      goToStep('address');
                    }
                  }}
                  className="px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs shadow-md shadow-blue-600/25 flex items-center gap-2 transition-all cursor-pointer"
                >
                  <span>Continue to Delivery Address</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* ============================================================ */}
          {/* STEP 3: DELIVERY ADDRESS */}
          {/* ============================================================ */}
          {currentStep === 'address' && (
            <div className="max-w-xl mx-auto space-y-4 animate-fadeIn">
              <div className="text-center pb-1">
                <h4 className="font-serif font-bold text-slate-900 text-base">Delivery Location & Shipping Details</h4>
                <p className="text-xs text-slate-500 mt-0.5">Please provide an accurate doorstep delivery address</p>
              </div>

              <div className="bg-slate-50/80 border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3.5">
                {/* City Selection */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1 flex items-center justify-between">
                    <span>Select Delivery City *</span>
                    {matchedCity && !isCustomCitySelected && (
                      <span className="text-[11px] text-emerald-600 font-bold">
                        ⚡ {matchedCity.estimatedDays}
                      </span>
                    )}
                  </label>

                  <div className="relative">
                    <select
                      value={selectedCityId}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSelectedCityId(val);
                        if (val !== customCityOptionValue) {
                          saveSelectedDeliveryCity(val);
                        }
                      }}
                      className="w-full pl-9 pr-8 py-2.5 text-xs font-semibold rounded-xl border border-slate-200 bg-white text-slate-900 focus:border-blue-500 outline-none transition-all cursor-pointer appearance-none"
                    >
                      {activeCities.map((c, idx) => {
                        const feeCalc = calculateCityDeliveryFee(
                          c,
                          effectiveSubtotal,
                          effectiveFallbackFee,
                          undefined,
                          globalMinFee,
                          globalMaxFee,
                          totalCartWeightKg,
                          cartWeightClassification.weightClass,
                          cartWeightClassification.totalItemCount,
                          cartWeightClassification.heavyItemCount,
                          items
                        );
                        const finalCityFee = Math.min(400, Math.max(250, feeCalc.deliveryFee || 250));
                        const feeDisplay = `PKR ${finalCityFee.toLocaleString('en-PK')}`;
                        return (
                          <option key={c.id ? `${c.id}-${idx}` : `checkout-city-${c.cityName}-${idx}`} value={c.cityName}>
                            📍 {c.cityName} ({c.estimatedDays} • {feeDisplay})
                          </option>
                        );
                      })}
                      {deliverySettings.enableCustomCity !== false && (
                        <option value={customCityOptionValue}>
                          {customCityLabelText}
                        </option>
                      )}
                    </select>
                    <MapPin className="w-4 h-4 text-blue-600 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>

                  {/* City Delivery Details Banner */}
                  {matchedCity && !isCustomCitySelected && (
                    <div className="mt-2 p-2.5 rounded-xl bg-blue-50/70 border border-blue-200/80 text-xs space-y-1.5 animate-fadeIn">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-blue-950 flex items-center gap-1.5">
                          <Truck className="w-3.5 h-3.5 text-blue-600" />
                          <span>{matchedCity.cityName} Delivery Details:</span>
                        </span>
                        <span className="text-[11px] font-bold">
                          <span className="text-blue-900 font-mono font-bold">
                            Fee: PKR {deliveryCalculation.deliveryFee.toLocaleString('en-PK')}
                          </span>
                        </span>
                      </div>

                      <div className="flex flex-wrap gap-2 text-[11px] text-slate-600 pt-0.5">
                        <span className="bg-white px-2 py-0.5 rounded border border-slate-200 font-medium text-emerald-800">
                          ⏱ {checkoutEstimate.rangeDaysLabel} (Expected by: {checkoutEstimate.formattedDateRange})
                        </span>
                        <span className="bg-white px-2 py-0.5 rounded border border-slate-200 font-medium text-slate-700">
                          📍 {checkoutEstimate.originText}
                        </span>
                        <span className="bg-white px-2 py-0.5 rounded border border-slate-200 font-medium">
                          📦 {cartWeightClassification.weightClass === 'heavy' ? 'Heavy / Bulky Cargo' : 'Standard Parcel'}
                        </span>
                        {totalCartWeightKg > 0 && (
                          <span className="bg-white px-2 py-0.5 rounded border border-slate-200 font-medium font-mono">
                            ⚖️ {totalCartWeightKg} kg
                          </span>
                        )}
                        {cartWeightClassification.totalItemCount > 1 && (
                          <span className="bg-white px-2 py-0.5 rounded border border-slate-200 font-medium font-mono">
                            🔢 {cartWeightClassification.totalItemCount} Items
                          </span>
                        )}
                      </div>
                      {checkoutEstimate.isProvisional && (
                        <p className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-0.5">
                          ⚠️ {checkoutEstimate.provisionalNote}
                        </p>
                      )}
                      {matchedCity.notes && (
                        <p className="text-[10px] text-slate-500 italic">
                          ℹ️ {matchedCity.notes}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Cement Minimum Order Quantity (MOQ) Alert Banner */}
                  {cementValidation.hasCement && (
                    <div className={`mt-2.5 p-3 rounded-2xl border text-xs space-y-1.5 transition-all ${
                      cementValidation.isValid
                        ? 'bg-emerald-50/90 border-emerald-300 text-emerald-950'
                        : 'bg-amber-50 border-2 border-amber-400 text-amber-950 shadow-sm animate-fadeIn'
                    }`}>
                      <div className="flex items-start gap-2.5">
                        {cementValidation.isValid ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        ) : (
                          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        )}
                        <div className="flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-extrabold text-xs">
                              {cementValidation.isValid ? '✓ Cement Quantity Verified' : '⚠️ Cement Minimum Order Required'}
                            </span>
                            <span className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full ${
                              cementValidation.isValid ? 'bg-emerald-200 text-emerald-900' : 'bg-amber-200 text-amber-950'
                            }`}>
                              {cementValidation.totalCementQuantity} / {cementValidation.requiredMinQuantity} Bags
                            </span>
                          </div>
                          <p className={`text-[11px] mt-1 leading-snug font-medium ${cementValidation.isValid ? 'text-emerald-800' : 'text-amber-950'}`}>
                            {cementValidation.isValid
                              ? `Your order of ${cementValidation.totalCementQuantity} bags qualifies for freight delivery to ${finalCityName} (${cementValidation.zoneName}).`
                              : cementValidation.errorMessage}
                          </p>
                          {!cementValidation.isValid && (
                            <p className="text-[10.5px] text-amber-800/90 mt-1">
                              🚚 Minimum order: {cementValidation.requiredMinQuantity} bags for your selected delivery destination ({finalCityName}). Dispatched in direct factory truckloads across Pakistan.
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {errors.cementMoq && (
                    <p className="mt-1.5 text-xs text-rose-600 font-bold flex items-center gap-1.5 bg-rose-50 border border-rose-200 p-2 rounded-xl">
                      <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                      <span>{errors.cementMoq}</span>
                    </p>
                  )}
                </div>

                {/* Custom City Manual Input Field */}
                {isCustomCitySelected && (
                  <div className="p-3 rounded-xl bg-amber-50/90 border border-amber-200 space-y-2 animate-fadeIn">
                    <label className="block text-xs font-bold text-amber-900 flex items-center gap-1.5">
                      <Building2 className="w-4 h-4 text-amber-600" />
                      <span>Custom City / Area *</span>
                    </label>
                    <input
                      type="text"
                      placeholder="Enter your city or area (e.g. Kasur, Swat, Daska, Rahim Yar Khan)"
                      value={customCityName}
                      onChange={(e) => setCustomCityName(e.target.value)}
                      className={`w-full px-3.5 py-2 text-xs font-medium rounded-xl border bg-white text-slate-900 outline-none ${
                        errors.customCityName ? 'border-rose-500 ring-1 ring-rose-500' : 'border-amber-300 focus:border-amber-600'
                      }`}
                    />
                    {errors.customCityName && <p className="text-[11px] text-rose-600 font-semibold">{errors.customCityName}</p>}
                    <p className="text-[10px] text-amber-800 font-medium flex items-center gap-1">
                      <Info className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span>{deliverySettings.customCityNotice || 'Delivery time for this location will be confirmed by our team on WhatsApp.'}</span>
                    </p>
                  </div>
                )}

                {/* Area / Locality */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Area / Locality *</label>
                  <div className="relative">
                    <input
                      type="text"
                      placeholder="e.g. DHA Phase 6, Sector F-7, Gulberg III, Model Town"
                      value={areaLocality}
                      onChange={(e) => setAreaLocality(e.target.value)}
                      className={`w-full pl-9 pr-3 py-2.5 text-xs font-medium rounded-xl border bg-white text-slate-900 transition-all outline-none ${
                        errors.areaLocality ? 'border-rose-500 ring-1 ring-rose-500' : 'border-slate-200 focus:border-blue-500'
                      }`}
                    />
                    <Compass className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                  {errors.areaLocality && <p className="text-[11px] text-rose-500 mt-1 font-semibold">{errors.areaLocality}</p>}
                </div>

                {/* Complete Address */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Complete Address *</label>
                  <div className="relative">
                    <textarea
                      rows={2}
                      placeholder="House/Plot #, Street Number, Block/Sector, Building/Apartment Name"
                      value={deliveryAddress}
                      onChange={(e) => setDeliveryAddress(e.target.value)}
                      className={`w-full pl-9 pr-3 py-2 text-xs font-medium rounded-xl border bg-white text-slate-900 transition-all outline-none resize-none ${
                        errors.deliveryAddress ? 'border-rose-500 ring-1 ring-rose-500' : 'border-slate-200 focus:border-blue-500'
                      }`}
                    />
                    <MapPin className="w-4 h-4 text-slate-400 absolute left-3 top-3 pointer-events-none" />
                  </div>
                  {errors.deliveryAddress && <p className="text-[11px] text-rose-500 mt-1 font-semibold">{errors.deliveryAddress}</p>}
                </div>

                {/* Landmark & Instructions Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Nearest Landmark (Optional)</label>
                    <input
                      type="text"
                      placeholder="e.g. Near ABC Mosque / Park"
                      value={landmark}
                      onChange={(e) => setLandmark(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-medium rounded-xl border border-slate-200 bg-white text-slate-900 outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Delivery Instructions (Optional)</label>
                    <input
                      type="text"
                      placeholder="e.g. Call before arrival"
                      value={deliveryInstructions}
                      onChange={(e) => setDeliveryInstructions(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-medium rounded-xl border border-slate-200 bg-white text-slate-900 outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              </div>

              {/* Navigation buttons */}
              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => goBackStep('customer')}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back to Customer</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (validateAddressStep()) {
                      goToStep('payment_method');
                    }
                  }}
                  className="px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs shadow-md shadow-blue-600/25 flex items-center gap-2 transition-all cursor-pointer"
                >
                  <span>Continue to Payment Method</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* ============================================================ */}
          {/* STEP 4: PAYMENT METHOD SELECTION */}
          {/* ============================================================ */}
          {currentStep === 'payment_method' && (
            <div className="max-w-2xl sm:max-w-3xl mx-auto space-y-4 sm:space-y-5 animate-fadeIn">
              {/* Header & Security Trust Ribbon */}
              <div className="text-center pb-1 space-y-1.5">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 border border-slate-200/80 text-slate-700 text-[11px] font-medium shadow-2xs">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  <span>256-Bit SSL Encrypted & Verified Checkout</span>
                </div>
                <h4 className="font-serif font-bold text-slate-900 text-lg sm:text-xl tracking-tight">Select Payment Method</h4>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Choose your preferred payment gateway to safely complete your purchase
                </p>
              </div>

              {isLoadingPaymentMethods ? (
                <div className="p-8 text-center space-y-2 bg-slate-50/60 rounded-2xl border border-slate-200">
                  <RefreshCw className="w-6 h-6 animate-spin text-blue-600 mx-auto" />
                  <p className="text-xs text-slate-500 font-medium">Loading available payment options...</p>
                </div>
              ) : paymentMethods.length === 0 ? (
                <div className="p-6 bg-amber-50 border border-amber-200 rounded-2xl text-center space-y-2">
                  <AlertCircle className="w-8 h-8 text-amber-600 mx-auto" />
                  <h5 className="font-bold text-slate-900 text-sm">Cash on Delivery Available</h5>
                  <p className="text-xs text-slate-600">Standard Cash on Delivery will be applied to your order.</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Card-Based Logo Grid Layout */}
                  <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
                    {paymentMethods.map((method) => {
                      const isSelected = selectedPaymentMethodId === method.id;
                      const isCod = method.type === 'cod' || method.id === 'cod';
                      const methodRequiresAdvance = isCod && Boolean(checkoutSettings.codAdvanceRequired || method.codAdvanceRequired);
                      const methodAdvancePct = method.codAdvancePercentage || checkoutSettings.codAdvancePercentage || 30;
                      const methodAdvanceAmt = methodRequiresAdvance 
                        ? Math.max(checkoutSettings.codAdvanceMinAmount || 0, Math.round((grandTotal * methodAdvancePct) / 100)) 
                        : 0;

                      return (
                        <div
                          key={method.id}
                          role="radio"
                          aria-checked={isSelected}
                          tabIndex={0}
                          onClick={() => setSelectedPaymentMethodId(method.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedPaymentMethodId(method.id);
                            }
                          }}
                          className={`group relative flex flex-col items-center justify-between rounded-xl sm:rounded-2xl border-2 p-3 sm:p-4 transition-all duration-200 cursor-pointer select-none text-center bg-white min-h-[145px] sm:min-h-[155px] ${
                            isSelected
                              ? 'border-blue-600 ring-2 ring-blue-600/15 shadow-md shadow-blue-500/10'
                              : 'border-slate-200/90 hover:border-slate-300 hover:bg-slate-50/50 hover:shadow-xs'
                          }`}
                        >
                          {/* Selection Checkmark Indicator in top corner */}
                          <div className="absolute top-2.5 right-2.5 z-10">
                            {isSelected ? (
                              <div className="w-4 h-4 sm:w-5 sm:h-5 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-xs ring-2 ring-blue-600/20">
                                <Check className="w-2.5 h-2.5 sm:w-3 sm:h-3 stroke-[3]" />
                              </div>
                            ) : (
                              <div className="w-4 h-4 sm:w-5 sm:h-5 rounded-full border-2 border-slate-300 group-hover:border-slate-400 bg-white transition-colors" />
                            )}
                          </div>

                          {/* Top QR or Badge Pill if available */}
                          {method.badgeText && !isCod && (
                            <div className="absolute top-2 left-2 z-10">
                              <span className="inline-block text-[8.5px] sm:text-[9px] font-bold px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-200 max-w-[85px] truncate">
                                {method.badgeText}
                              </span>
                            </div>
                          )}

                          {/* Center: Prominently Displayed Payment Logo */}
                          <div className="w-full flex-1 flex items-center justify-center py-2">
                            <PaymentMethodLogoBadge method={method} size="card" />
                          </div>

                          {/* Bottom: Payment Method Name & Subtitle below logo */}
                          <div className="w-full mt-2 flex flex-col items-center justify-end">
                            <h5 className={`font-bold text-xs sm:text-[13px] leading-snug line-clamp-2 ${
                              isSelected ? 'text-blue-950 font-bold' : 'text-slate-900'
                            }`}>
                              {method.name}
                            </h5>

                            {isCod ? (
                              <span className="text-[10px] sm:text-[11px] font-medium text-slate-500 mt-0.5 truncate max-w-full">
                                {methodRequiresAdvance ? `${methodAdvancePct}% Adv + COD` : 'Cash on Delivery'}
                              </span>
                            ) : method.bankName ? (
                              <span className="text-[10px] sm:text-[11px] font-medium text-slate-500 mt-0.5 truncate max-w-full">
                                {method.bankName}
                              </span>
                            ) : method.accountTitle ? (
                              <span className="text-[10px] sm:text-[11px] font-medium text-slate-500 mt-0.5 truncate max-w-full">
                                {method.accountTitle}
                              </span>
                            ) : (
                              <span className="text-[10px] sm:text-[11px] font-medium text-slate-400 mt-0.5 truncate max-w-full">
                                Direct Payment
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Active Selected Payment Method Details & Instructions Strip */}
                  {activePaymentMethod && (
                    <div className="rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4 shadow-xs space-y-3 transition-all">
                      <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <PaymentMethodLogoBadge method={activePaymentMethod} size="sm" />
                          <div className="min-w-0">
                            <h6 className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                              Selected: <span className="text-blue-600">{activePaymentMethod.name}</span>
                            </h6>
                          </div>
                        </div>
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-full shrink-0">
                          <Check className="w-2.5 h-2.5 text-blue-600" /> Selected
                        </span>
                      </div>

                      {/* Details & Instructions Content */}
                      {isCashOnDelivery ? (
                        <div className={`p-2.5 rounded-xl border text-xs leading-relaxed ${
                          isCodAdvanceRequired 
                            ? 'bg-amber-50/70 border-amber-200 text-amber-950' 
                            : 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                        }`}>
                          {isCodAdvanceRequired ? (
                            <div className="flex items-start gap-1.5">
                              <ShieldCheck className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                              <span>
                                Pay <strong className="text-slate-900 font-mono">PKR {codAdvanceAmountRequired.toLocaleString('en-PK')}</strong> ({codAdvancePercentage}%) advance online to confirm booking. The remaining <strong className="text-slate-900 font-mono">PKR {codRemainingAmount.toLocaleString('en-PK')}</strong> will be collected in cash upon doorstep delivery.
                              </span>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                              <span>Standard Cash on Delivery. Pay 100% in cash directly to the courier upon doorstep delivery.</span>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {(activePaymentMethod.bankName || activePaymentMethod.accountTitle || activePaymentMethod.accountNumber) && (
                            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                {activePaymentMethod.bankName && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-slate-200/90 text-slate-800 font-semibold text-[11px] shadow-2xs">
                                    <Building2 className="w-3 h-3 text-blue-600" />
                                    {activePaymentMethod.bankName}
                                  </span>
                                )}
                                {activePaymentMethod.accountTitle && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-slate-200/90 text-slate-700 text-[11px] shadow-2xs">
                                    <User className="w-3 h-3 text-slate-400" />
                                    <span className="text-slate-500">Title:</span>
                                    <strong className="text-slate-800 font-medium">{activePaymentMethod.accountTitle}</strong>
                                  </span>
                                )}
                                {activePaymentMethod.accountNumber && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-slate-200/90 text-slate-800 font-mono text-[11px] font-semibold shadow-2xs">
                                    <span className="text-slate-500 font-sans font-normal">A/C:</span>
                                    {activePaymentMethod.accountNumber}
                                  </span>
                                )}
                              </div>
                            </div>
                          )}

                          {activePaymentMethod.instructions && (
                            <div className="p-2.5 rounded-xl bg-blue-50/50 border border-blue-100 text-xs text-slate-700 flex items-start gap-1.5">
                              <Info className="w-3.5 h-3.5 text-blue-600 shrink-0 mt-0.5" />
                              <p className="leading-relaxed">{activePaymentMethod.instructions}</p>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Confidence & Security Micro-Banner */}
              <div className="pt-1">
                <div className="p-3 rounded-2xl bg-slate-50/90 border border-slate-200/80 flex flex-wrap items-center justify-center gap-y-2 gap-x-6 text-[11px] text-slate-600 font-medium">
                  <div className="flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Encrypted Transaction</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-blue-600" />
                    <span>Official Verified Channels</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-slate-500" />
                    <span>Order Support Assistance</span>
                  </div>
                </div>
              </div>

              {/* Navigation buttons */}
              <div className="flex items-center justify-between pt-2 gap-3">
                <button
                  type="button"
                  onClick={() => goBackStep('address')}
                  className="px-4 sm:px-5 py-2.5 sm:py-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 font-bold text-xs sm:text-sm flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back to Delivery</span>
                </button>

                <button
                  type="button"
                  onClick={() => goToStep('payment_instructions')}
                  className="px-5 sm:px-7 py-2.5 sm:py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs sm:text-sm shadow-md shadow-blue-600/25 flex items-center gap-2 transition-all cursor-pointer hover:shadow-lg hover:shadow-blue-600/35"
                >
                  <span>Continue to Payment Details</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* ============================================================ */}
          {/* STEP 5: PAYMENT INSTRUCTIONS & ACCOUNT DETAILS */}
          {/* ============================================================ */}
          {currentStep === 'payment_instructions' && (
            <div className="max-w-xl mx-auto space-y-4 animate-fadeIn">
              <div className="text-center pb-1">
                <h4 className="font-serif font-bold text-slate-900 text-base">
                  {isCodAdvanceRequired 
                    ? 'COD Advance Deposit Instructions' 
                    : `Payment Details for ${activePaymentMethod.name}`}
                </h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  {isCodAdvanceRequired 
                    ? 'Transfer the advance amount to confirm your Cash on Delivery booking' 
                    : 'Please review the payment details below to complete your transfer'}
                </p>
              </div>

              {isCashOnDelivery && isCodAdvanceRequired ? (
                /* Cash on Delivery with Advance Protection */
                <div className="space-y-4">
                  {/* Advance Required Highlight Card */}
                  <div className="bg-amber-50/80 border border-amber-300 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
                    <div className="flex items-center justify-between pb-3 border-b border-amber-200/80">
                      <div className="flex items-center gap-2">
                        <div className="w-9 h-9 rounded-xl bg-amber-200 text-amber-900 flex items-center justify-center font-bold">
                          🛡️
                        </div>
                        <div>
                          <span className="text-[10px] text-amber-800 font-bold tracking-wider uppercase">Order Confirmation Policy</span>
                          <h5 className="text-sm font-bold text-slate-900">Cash on Delivery with Advance Deposit</h5>
                        </div>
                      </div>
                      <div className="text-right">
                        <span className="text-[10px] text-slate-500 block">Required Advance:</span>
                        <span className="text-sm font-bold text-amber-700 font-mono">
                          PKR {codAdvanceAmountRequired.toLocaleString('en-PK')} ({codAdvancePercentage}%)
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="bg-white/80 p-2.5 rounded-xl border border-amber-200">
                        <span className="text-[10px] text-slate-500 block">Total Order Value</span>
                        <span className="font-bold text-slate-900 font-mono">PKR {grandTotal.toLocaleString('en-PK')}</span>
                      </div>
                      <div className="bg-white/80 p-2.5 rounded-xl border border-amber-200">
                        <span className="text-[10px] text-slate-500 block">Remaining on Delivery</span>
                        <span className="font-bold text-emerald-700 font-mono">PKR {codRemainingAmount.toLocaleString('en-PK')}</span>
                      </div>
                    </div>

                    <p className="text-[11px] text-amber-900 leading-relaxed">
                      {checkoutSettings.codAdvanceInstructions || 
                        `To confirm your Cash on Delivery order, a ${codAdvancePercentage}% advance deposit (PKR ${codAdvanceAmountRequired.toLocaleString('en-PK')}) is required. The remaining PKR ${codRemainingAmount.toLocaleString('en-PK')} will be collected in cash upon doorstep delivery.`}
                    </p>
                  </div>

                  {/* Select Account to Transfer Advance */}
                  {onlinePaymentMethods.length > 0 && (
                    <div className="space-y-2">
                      <label className="block text-xs font-bold text-slate-700">
                        Choose Receiving Account to Transfer Advance (PKR {codAdvanceAmountRequired.toLocaleString('en-PK')}):
                      </label>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {onlinePaymentMethods.map((m) => {
                          const isAccSelected = (activeAdvanceTransferMethod?.id || onlinePaymentMethods[0]?.id) === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => setSelectedAdvanceTransferMethodId(m.id)}
                              className={`p-2.5 rounded-xl border text-left transition-all text-xs font-medium cursor-pointer ${
                                isAccSelected
                                  ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                                  : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-700'
                              }`}
                            >
                              <span className="font-bold block truncate">{m.name}</span>
                              <span className={`text-[10px] truncate block ${isAccSelected ? 'text-blue-100' : 'text-slate-400'}`}>
                                {m.bankName || m.type}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Active Account Details for Advance */}
                  {activeAdvanceTransferMethod && (
                    <div className="bg-slate-900 text-white rounded-2xl p-4 sm:p-5 shadow-xl space-y-3.5">
                      <div className="flex items-center justify-between pb-2.5 border-b border-slate-800">
                        <div>
                          <span className="text-[10px] text-cyan-400 font-bold tracking-wider uppercase">Transfer Advance Here</span>
                          <h5 className="text-sm font-bold text-white">{activeAdvanceTransferMethod.name}</h5>
                        </div>
                        <div className="text-right">
                          <span className="text-[10px] text-slate-400">Advance Amount:</span>
                          <p className="text-sm font-bold text-amber-400 font-mono">PKR {codAdvanceAmountRequired.toLocaleString('en-PK')}</p>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        {activeAdvanceTransferMethod.accountTitle && (
                          <div className="bg-slate-800/80 p-2.5 rounded-xl border border-slate-700/60 flex items-center justify-between">
                            <div>
                              <span className="text-[10px] text-slate-400 block">Account Title</span>
                              <span className="font-bold text-white text-xs">{activeAdvanceTransferMethod.accountTitle}</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleCopy(activeAdvanceTransferMethod.accountTitle || '', 'Account Title')}
                              className="p-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-cyan-400 transition-colors"
                              title="Copy Account Title"
                            >
                              {copiedField === 'Account Title' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        )}

                        {activeAdvanceTransferMethod.accountNumber && (
                          <div className="bg-slate-800/80 p-2.5 rounded-xl border border-slate-700/60 flex items-center justify-between">
                            <div>
                              <span className="text-[10px] text-slate-400 block">Account / Mobile Number</span>
                              <span className="font-bold text-cyan-300 font-mono text-xs">{activeAdvanceTransferMethod.accountNumber}</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleCopy(activeAdvanceTransferMethod.accountNumber || '', 'Account Number')}
                              className="p-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-cyan-400 transition-colors"
                              title="Copy Account Number"
                            >
                              {copiedField === 'Account Number' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        )}

                        {activeAdvanceTransferMethod.bankName && (
                          <div className="bg-slate-800/80 p-2.5 rounded-xl border border-slate-700/60">
                            <span className="text-[10px] text-slate-400 block">Bank / Institution</span>
                            <span className="font-bold text-white text-xs">{activeAdvanceTransferMethod.bankName}</span>
                          </div>
                        )}

                        {activeAdvanceTransferMethod.iban && (
                          <div className="bg-slate-800/80 p-2.5 rounded-xl border border-slate-700/60 flex items-center justify-between">
                            <div className="truncate pr-2">
                              <span className="text-[10px] text-slate-400 block">IBAN Number</span>
                              <span className="font-mono text-[11px] text-white truncate block">{activeAdvanceTransferMethod.iban}</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleCopy(activeAdvanceTransferMethod.iban || '', 'IBAN')}
                              className="p-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-cyan-400 shrink-0 transition-colors"
                              title="Copy IBAN"
                            >
                              {copiedField === 'IBAN' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        )}
                      </div>

                      {activeAdvanceTransferMethod.qrCodeUrl && (
                        <div className="pt-2 border-t border-slate-800 flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <img
                              src={normalizeRawImagePath(activeAdvanceTransferMethod.qrCodeUrl) || undefined}
                              alt="Payment QR"
                              referrerPolicy="no-referrer"
                              onError={(e) => handleImageError(e, 'Payment QR', activeAdvanceTransferMethod.name)}
                              className="w-12 h-12 rounded-lg bg-white p-1 object-contain border border-slate-700 cursor-pointer hover:scale-105 transition-transform"
                              onClick={() => setZoomQrCode(true)}
                            />
                            <div>
                              <span className="text-xs font-bold text-white block">Scan & Pay via Mobile App</span>
                              <span className="text-[10px] text-slate-400">Click QR to enlarge & scan</span>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => setZoomQrCode(true)}
                            className="text-xs font-bold text-cyan-400 hover:text-cyan-300 flex items-center gap-1 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" /> Enlarge QR
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Quick Copy Notification */}
                  {copiedField && (
                    <div className="p-2 bg-emerald-100 border border-emerald-300 rounded-xl text-center text-xs font-bold text-emerald-800 animate-fadeIn">
                      ✓ Copied {copiedField} to clipboard!
                    </div>
                  )}
                </div>
              ) : isCashOnDelivery && !isCodAdvanceRequired ? (
                /* Standard 100% Cash on Delivery Notice */
                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-5 text-center space-y-3">
                  <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 mx-auto flex items-center justify-center">
                    <Truck className="w-6 h-6" />
                  </div>
                  <div>
                    <h5 className="font-bold text-emerald-950 text-sm">No Advance Payment Required</h5>
                    <p className="text-xs text-emerald-800 mt-1 max-w-sm mx-auto">
                      Your order will be processed and dispatched for delivery. You can pay the total amount of <strong>PKR {grandTotal.toLocaleString('en-PK')}</strong> in cash to the delivery courier.
                    </p>
                  </div>
                  <div className="p-3 bg-white/80 rounded-xl border border-emerald-100 text-xs text-slate-700 flex items-center justify-between font-mono">
                    <span>Total Due on Delivery:</span>
                    <span className="font-bold text-emerald-700 text-sm">PKR {grandTotal.toLocaleString('en-PK')}</span>
                  </div>
                </div>
              ) : (
                /* Online / Bank Transfer Details */
                <div className="space-y-4">
                  <div className="bg-slate-900 text-white rounded-2xl p-4 sm:p-5 shadow-xl space-y-3.5">
                    <div className="flex items-center justify-between pb-2.5 border-b border-slate-800">
                      <div>
                        <span className="text-[10px] text-cyan-400 font-bold tracking-wider uppercase">Official Payment Account</span>
                        <h5 className="text-sm font-bold text-white">{activePaymentMethod.name}</h5>
                      </div>
                      <div className="text-right">
                        <span className="text-[10px] text-slate-400">Total Payable:</span>
                        <p className="text-sm font-bold text-emerald-400 font-mono">PKR {grandTotal.toLocaleString('en-PK')}</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      {/* Account Title */}
                      {activePaymentMethod.accountTitle && (
                        <div className="bg-slate-800/80 p-2.5 rounded-xl border border-slate-700/60 flex items-center justify-between">
                          <div>
                            <span className="text-[10px] text-slate-400 block">Account Title</span>
                            <span className="font-bold text-white text-xs">{activePaymentMethod.accountTitle}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleCopy(activePaymentMethod.accountTitle || '', 'Account Title')}
                            className="p-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-cyan-400 transition-colors"
                            title="Copy Account Title"
                          >
                            {copiedField === 'Account Title' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      )}

                      {/* Account Number */}
                      {activePaymentMethod.accountNumber && (
                        <div className="bg-slate-800/80 p-2.5 rounded-xl border border-slate-700/60 flex items-center justify-between">
                          <div>
                            <span className="text-[10px] text-slate-400 block">Account Number</span>
                            <span className="font-bold text-cyan-300 font-mono text-xs">{activePaymentMethod.accountNumber}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleCopy(activePaymentMethod.accountNumber || '', 'Account Number')}
                            className="p-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-cyan-400 transition-colors"
                            title="Copy Account Number"
                          >
                            {copiedField === 'Account Number' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      )}

                      {/* Bank Name */}
                      {activePaymentMethod.bankName && (
                        <div className="bg-slate-800/80 p-2.5 rounded-xl border border-slate-700/60">
                          <span className="text-[10px] text-slate-400 block">Bank / Institution</span>
                          <span className="font-bold text-white text-xs">{activePaymentMethod.bankName}</span>
                        </div>
                      )}

                      {/* IBAN */}
                      {activePaymentMethod.iban && (
                        <div className="bg-slate-800/80 p-2.5 rounded-xl border border-slate-700/60 flex items-center justify-between">
                          <div className="truncate pr-2">
                            <span className="text-[10px] text-slate-400 block">IBAN Number</span>
                            <span className="font-mono text-[11px] text-white truncate block">{activePaymentMethod.iban}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleCopy(activePaymentMethod.iban || '', 'IBAN')}
                            className="p-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-cyan-400 shrink-0 transition-colors"
                            title="Copy IBAN"
                          >
                            {copiedField === 'IBAN' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      )}
                    </div>

                    {/* QR Code Section */}
                    {activePaymentMethod.qrCodeUrl && (
                      <div className="pt-2 border-t border-slate-800 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <img
                            src={normalizeRawImagePath(activePaymentMethod.qrCodeUrl) || undefined}
                            alt="Payment QR"
                            referrerPolicy="no-referrer"
                            onError={(e) => handleImageError(e, 'Payment QR', activePaymentMethod.name)}
                            className="w-12 h-12 rounded-lg bg-white p-1 object-contain border border-slate-700 cursor-pointer hover:scale-105 transition-transform"
                            onClick={() => setZoomQrCode(true)}
                          />
                          <div>
                            <span className="text-xs font-bold text-white block">Scan & Pay via Mobile App</span>
                            <span className="text-[10px] text-slate-400">Click QR to enlarge & scan</span>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => setZoomQrCode(true)}
                          className="text-xs font-bold text-cyan-400 hover:text-cyan-300 flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" /> Enlarge QR
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Payment Instructions Note */}
                  {activePaymentMethod.instructions && (
                    <div className="p-3.5 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-950 space-y-1">
                      <div className="flex items-center gap-1.5 font-bold text-blue-900">
                        <Info className="w-4 h-4 text-blue-600" />
                        <span>Payment Instructions:</span>
                      </div>
                      <p className="text-blue-800 text-[11px] leading-relaxed whitespace-pre-line pl-5">
                        {activePaymentMethod.instructions}
                      </p>
                    </div>
                  )}

                  {/* Quick Copy Notification */}
                  {copiedField && (
                    <div className="p-2 bg-emerald-100 border border-emerald-300 rounded-xl text-center text-xs font-bold text-emerald-800 animate-fadeIn">
                      ✓ Copied {copiedField} to clipboard!
                    </div>
                  )}
                </div>
              )}

              {/* Navigation buttons */}
              <div className="flex items-center justify-between pt-3">
                <button
                  type="button"
                  onClick={() => goBackStep('payment_method')}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Choose Another Method</span>
                </button>

                <button
                  type="button"
                  onClick={() => goToStep('payment_proof')}
                  className="px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs shadow-md shadow-blue-600/25 flex items-center gap-2 transition-all cursor-pointer"
                >
                  <span>
                    {isCashOnDelivery && !isCodAdvanceRequired 
                      ? 'Review & Place Order' 
                      : (isCodAdvanceRequired ? 'Upload Advance Proof' : 'Proceed to Payment Proof')}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* ============================================================ */}
          {/* STEP 6: PAYMENT PROOF UPLOAD / ORDER REVIEW */}
          {/* ============================================================ */}
          {currentStep === 'payment_proof' && (
            <div className="max-w-xl mx-auto space-y-4 animate-fadeIn">
              <div className="text-center pb-1">
                <h4 className="font-serif font-bold text-slate-900 text-base">
                  {isCodAdvanceRequired
                    ? 'Upload Advance Payment Screenshot'
                    : isCashOnDelivery
                      ? 'Review & Confirm Your Order'
                      : 'Submit Payment Proof Receipt'}
                </h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  {isCodAdvanceRequired
                    ? `Upload the PKR ${codAdvanceAmountRequired.toLocaleString('en-PK')} advance payment screenshot to confirm booking`
                    : isCashOnDelivery 
                      ? 'Verify your delivery details before final confirmation'
                      : 'Upload your transaction screenshot or enter the transaction reference ID'}
                </p>
              </div>

              {isCashOnDelivery && !isCodAdvanceRequired ? (
                /* Standard Cash on Delivery Summary Review (No Advance) */
                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3 text-xs">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                    <span className="font-bold text-slate-900">Payment Option:</span>
                    <span className="font-bold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">Cash on Delivery (100% at Doorstep)</span>
                  </div>

                  <div className="space-y-1 text-slate-600">
                    <p><strong>Customer:</strong> {customerName} ({phoneNumber})</p>
                    <p><strong>Destination:</strong> {finalCityName}</p>
                    <p><strong>Address:</strong> {deliveryAddress}, {areaLocality}</p>
                    <p><strong>Items:</strong> {items.reduce((s, i) => s + i.quantity, 0)} item(s)</p>
                  </div>

                  <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-sm font-bold text-slate-900">
                    <span>Total Amount Due on Delivery:</span>
                    <span className="font-mono text-emerald-600 text-base">PKR {grandTotal.toLocaleString('en-PK')}</span>
                  </div>
                </div>
              ) : (
                /* Payment Proof Upload (for Advance or 100% Online Payment) */
                <div className="space-y-4">
                  {/* Summary Card for Advance or Full Amount */}
                  {isCodAdvanceRequired && (
                    <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 text-xs text-slate-800 space-y-2">
                      <div className="flex items-center justify-between font-bold pb-2 border-b border-amber-200">
                        <span>Advance Payment Required:</span>
                        <span className="text-amber-700 font-mono text-sm">PKR {codAdvanceAmountRequired.toLocaleString('en-PK')} ({codAdvancePercentage}%)</span>
                      </div>
                      <div className="flex items-center justify-between text-slate-600">
                        <span>Remaining Balance Due upon Delivery:</span>
                        <span className="font-bold font-mono text-emerald-700">PKR {codRemainingAmount.toLocaleString('en-PK')}</span>
                      </div>
                    </div>
                  )}

                  {/* File Upload Drop Zone */}
                  <div className="space-y-2">
                    <label className="block text-xs font-bold text-slate-700">
                      {isCodAdvanceRequired 
                        ? `Advance Payment Receipt Screenshot (PKR ${codAdvanceAmountRequired.toLocaleString('en-PK')}) *`
                        : 'Payment Screenshot / Receipt Image *'}
                    </label>

                    {proofPreviewUrl ? (
                      /* Preview Box with remove and upload status */
                      <div className="relative rounded-2xl border-2 border-slate-200 bg-slate-50 p-3.5 flex items-center gap-4">
                        <img
                          src={normalizeRawImagePath(proofPreviewUrl) || proofPreviewUrl || undefined}
                          alt="Payment Receipt Preview"
                          referrerPolicy="no-referrer"
                          onError={(e) => handleImageError(e, 'Payment Proof', 'Receipt Preview')}
                          className="w-20 h-20 rounded-xl object-cover border border-slate-300 bg-white shadow-sm flex-shrink-0"
                        />
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-bold text-slate-900 truncate">
                            {proofFile?.name || 'Payment Receipt Screenshot'}
                          </p>
                          <p className="text-[10px] text-slate-500 mt-0.5">
                            {proofFile ? `${(proofFile.size / 1024).toFixed(1)} KB` : 'Ready to submit'}
                          </p>
                          
                          {isUploadingProof ? (
                            <div className="mt-1.5 space-y-1">
                              <div className="flex items-center gap-1.5 text-[11px] text-blue-600 font-bold">
                                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                <span>Attaching receipt ({uploadProgress}%)...</span>
                              </div>
                              <div className="w-full bg-slate-200 h-1.5 rounded-full overflow-hidden">
                                <div 
                                  className="bg-blue-600 h-full transition-all duration-300 rounded-full"
                                  style={{ width: `${uploadProgress}%` }}
                                />
                              </div>
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 font-bold mt-1">
                              <CheckCircle2 className="w-3.5 h-3.5" /> Receipt Attached & Verified
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={isUploadingProof}
                          onClick={() => {
                            setProofFile(null);
                            setProofPreviewUrl('');
                            setProofUploadedUrl('');
                            setUploadError('');
                            setUploadProgress(0);
                            if (fileInputRef.current) fileInputRef.current.value = '';
                          }}
                          className="p-2 rounded-xl text-rose-500 hover:bg-rose-50 transition-colors cursor-pointer disabled:opacity-40"
                          title="Remove Screenshot"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    ) : (
                      /* Drag and drop / Click to browse */
                      <div
                        onClick={() => fileInputRef.current?.click()}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          const file = e.dataTransfer.files?.[0];
                          if (file) {
                            processSelectedProofFile(file);
                          }
                        }}
                        className={`border-2 border-dashed rounded-2xl p-6 text-center cursor-pointer transition-all hover:bg-blue-50/40 hover:border-blue-400 ${
                          errors.paymentProof || uploadError ? 'border-rose-400 bg-rose-50/20' : 'border-slate-300 bg-slate-50/60'
                        }`}
                      >
                        <Upload className="w-8 h-8 text-blue-600 mx-auto mb-2" />
                        <p className="text-xs font-bold text-slate-800">
                          Click to upload or drag & drop payment screenshot
                        </p>
                        <p className="text-[10px] text-slate-400 mt-1">
                          PNG, JPG, JPEG, WEBP or PDF (Max 15MB)
                        </p>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/jpg,application/pdf"
                          onChange={handleFileChange}
                          className="hidden"
                        />
                      </div>
                    )}

                    {uploadError && (
                      <div className="flex items-center gap-1.5 p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-[11px] text-rose-600 font-semibold">
                        <AlertCircle className="w-4 h-4 flex-shrink-0" />
                        <span>{uploadError}</span>
                      </div>
                    )}

                    {errors.paymentProof && (
                      <div className="flex items-center gap-1.5 p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-[11px] text-rose-600 font-semibold">
                        <AlertCircle className="w-4 h-4 flex-shrink-0" />
                        <span>{errors.paymentProof}</span>
                      </div>
                    )}
                  </div>

                  {/* Transaction ID / Reference Number */}
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Transaction ID / Reference Number (Optional)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. TID-9823412 or TRX-48291"
                      value={transactionReference}
                      onChange={(e) => setTransactionReference(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-xs font-medium rounded-xl border border-slate-200 bg-white text-slate-900 outline-none focus:border-blue-500 transition-all font-mono"
                    />
                    <p className="text-[10px] text-slate-400 mt-1">Found in your bank app confirmation SMS or receipt</p>
                  </div>

                  {/* Payment Notes */}
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Payment Notes / Remarks (Optional)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Paid via mobile banking app, sender name..."
                      value={paymentNotes}
                      onChange={(e) => setPaymentNotes(e.target.value)}
                      className="w-full px-3.5 py-2 text-xs font-medium rounded-xl border border-slate-200 bg-white text-slate-900 outline-none focus:border-blue-500"
                    />
                  </div>

                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-600 space-y-1">
                    <p className="font-bold text-slate-800 flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-emerald-600" />
                      <span>Security & Verification Notice</span>
                    </p>
                    <p>
                      {isCodAdvanceRequired
                        ? 'We will verify your advance payment and confirm your order shortly. We will update you on your provided WhatsApp number.'
                        : 'Your payment receipt will be verified by our team. We will confirm your order and keep you updated via WhatsApp.'}
                    </p>
                  </div>
                </div>
              )}

              {/* Submission error feedback */}
              {errors.submit && (
                <div className="p-3 bg-rose-50 border border-rose-100 rounded-xl text-rose-700 text-[11px] font-semibold text-center mt-3 animate-fadeIn flex items-center justify-center gap-1.5">
                  <AlertCircle className="w-4.5 h-4.5 text-rose-600 flex-shrink-0" />
                  <span>{errors.submit}</span>
                </div>
              )}

              {/* Navigation buttons */}
              <div className="flex items-center justify-between pt-3">
                <button
                  type="button"
                  onClick={() => goBackStep('payment_instructions')}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back</span>
                </button>

                <button
                  type="button"
                  disabled={isSubmitting || isUploadingProof}
                  onClick={() => {
                    if (validatePaymentProofStep()) {
                      handleFinalizeOrder();
                    }
                  }}
                  className="px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs shadow-lg shadow-emerald-600/25 flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting || isUploadingProof ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Recording Order...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4" />
                      <span>
                        {isCodAdvanceRequired 
                          ? 'Submit Advance Proof & Confirm Booking' 
                          : isCashOnDelivery 
                            ? 'Place Cash on Delivery Order' 
                            : 'Submit & Place Order'}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* ============================================================ */}
          {/* STEP 7: ORDER CONFIRMATION & SUCCESS SCREEN */}
          {/* ============================================================ */}
          {currentStep === 'confirmation' && placedOrder && (
            <div className="max-w-xl mx-auto text-center space-y-4 py-3 animate-fadeIn">
              {/* REALISTIC HIGH-QUALITY ANIMATED GREEN CHECKMARK */}
              <div className="relative inline-flex items-center justify-center my-3">
                {/* Expanding Pulse Ring Background */}
                <div className="absolute inset-0 rounded-full bg-emerald-400/30 animate-success-pulse-wave pointer-events-none" />
                <div className="absolute -inset-4 rounded-full bg-gradient-to-tr from-emerald-500/20 via-green-400/10 to-teal-400/20 blur-xl animate-pulse pointer-events-none" />

                {/* 3D Realistic Glowing Emerald Badge */}
                <div className="relative w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-gradient-to-tr from-emerald-600 via-emerald-500 to-green-400 p-1 shadow-[0_12px_35px_rgba(16,185,129,0.45)] flex items-center justify-center animate-checkmark-pop">
                  <div className="w-full h-full rounded-full bg-white/10 backdrop-blur-xs flex items-center justify-center border border-white/40 shadow-inner">
                    <svg
                      className="w-11 h-11 sm:w-13 sm:h-13 text-white filter drop-shadow-[0_3px_8px_rgba(0,0,0,0.25)]"
                      viewBox="0 0 52 52"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                    >
                      <circle
                        cx="26"
                        cy="26"
                        r="23"
                        stroke="rgba(255,255,255,0.25)"
                        strokeWidth="3"
                      />
                      <path
                        className="animate-checkmark-stroke"
                        d="M14 27L22 35L38 17"
                        stroke="currentColor"
                        strokeWidth="4.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </div>
                </div>
              </div>

              {/* SUCCESS TEXT BANNER */}
              <div className="animate-success-text-appear space-y-1">
                <div className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-emerald-100 border border-emerald-300 text-emerald-800 font-extrabold text-[11px] uppercase tracking-wider shadow-2xs mb-1">
                  <Check className="w-3.5 h-3.5 text-emerald-600 stroke-[3]" />
                  <span>Order Confirmation</span>
                </div>

                <h4 className="font-serif font-black text-2xl sm:text-3xl text-slate-900 tracking-tight">
                  Your order submitted successfully.
                </h4>

                <p className="text-xs text-slate-600 max-w-md mx-auto">
                  Thank you, <strong className="text-slate-900">{placedOrder.customerName}</strong>. Your order (<span className="font-mono font-bold text-slate-800">#{placedOrder.orderNumber}</span>) has been registered in our system.
                </p>
              </div>

              {/* Order Verification Notice Box */}
              <div className="p-3.5 bg-blue-50 border border-blue-200 rounded-2xl text-xs text-blue-900 text-left space-y-1">
                <div className="flex items-center gap-1.5 font-bold text-blue-950">
                  <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
                  <span>Order Confirmation & Verification:</span>
                </div>
                <p className="text-blue-800 text-[11px] leading-relaxed">
                  We will verify your payment and confirm your order shortly. We will update you on your provided WhatsApp number (<strong>{placedOrder.phoneNumber}</strong>) or contact you if needed.
                </p>
              </div>

              {/* Order Card */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 sm:p-5 text-left text-xs space-y-3">
                <div className="flex items-center justify-between pb-2.5 border-b border-slate-200">
                  <div>
                    <span className="text-[10px] text-slate-400 block">Order Number</span>
                    <span className="font-mono font-bold text-slate-900 text-sm">#{placedOrder.orderNumber}</span>
                  </div>
                  <div className="text-right">
                    <span className="text-[10px] text-slate-400 block">Payment Status</span>
                    <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${
                      placedOrder.paymentStatus === 'Payment Verified' || placedOrder.paymentStatus === 'Paid'
                        ? 'bg-emerald-100 text-emerald-800'
                        : placedOrder.paymentStatus === 'Advance Payment Under Review' || placedOrder.paymentStatus === 'Payment Proof Submitted'
                          ? 'bg-blue-100 text-blue-800'
                          : 'bg-amber-100 text-amber-800'
                    }`}>
                      {placedOrder.paymentStatus || 'Pending'}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-slate-600">
                  <div>
                    <span className="text-[10px] text-slate-400 block">Payment Method</span>
                    <span className="font-bold text-slate-900">{placedOrder.paymentMethodName || 'Cash on Delivery'}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 block">Delivery City</span>
                    <span className="font-bold text-slate-900">{placedOrder.city}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 block">Estimated Arrival</span>
                    <span className="font-bold text-emerald-600">{placedOrder.estimatedDeliveryDays || '2-4 Days'}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 block">Grand Total</span>
                    <span className="font-bold text-slate-900 font-mono">PKR {placedOrder.grandTotal.toLocaleString('en-PK')}</span>
                  </div>
                </div>

                {placedOrder.isAdvancePayment && (
                  <div className="pt-2 border-t border-slate-200 grid grid-cols-2 gap-2 bg-amber-50/50 p-2 rounded-xl">
                    <div>
                      <span className="text-[10px] text-slate-500 block">Advance Paid (Under Review)</span>
                      <span className="font-bold font-mono text-amber-700">PKR {placedOrder.advancePaidAmount?.toLocaleString('en-PK')}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 block">Remaining on Delivery</span>
                      <span className="font-bold font-mono text-emerald-700">PKR {placedOrder.remainingCodAmount?.toLocaleString('en-PK')}</span>
                    </div>
                  </div>
                )}

                {placedOrder.transactionReference && (
                  <div className="pt-2 border-t border-slate-200 text-slate-600">
                    <span className="text-[10px] text-slate-400 block">Transaction Reference ID</span>
                    <span className="font-mono font-bold text-slate-900">{placedOrder.transactionReference}</span>
                  </div>
                )}
              </div>

              {/* Action Buttons: Open WhatsApp & Close */}
              <div className="space-y-2 pt-2">
                {checkoutSettings.enablePostOrderWhatsapp && (
                  <button
                    type="button"
                    onClick={() => handleSendWhatsAppOrder(placedOrder)}
                    className="w-full py-3.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs shadow-lg shadow-emerald-600/25 flex items-center justify-center gap-2 transition-all cursor-pointer"
                  >
                    <Send className="w-4 h-4" />
                    <span>Send Order & Tracking via WhatsApp</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleDoneToHome}
                  className="w-full py-2.5 px-4 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-600 font-semibold text-xs transition-colors cursor-pointer"
                >
                  Done & Close
                </button>
              </div>
            </div>
          )}

          {/* ============================================================ */}
          {/* HOW TO ORDER STEP-BY-STEP GUIDE (DYNAMIC ADMIN CONFIGURABLE) */}
          {/* ============================================================ */}
          {howToOrderConfig.isEnabled !== false && (
            <div className="mt-8 pt-5 border-t border-slate-200">
              {/* Expand/Collapse Toggle Button */}
              <button
                type="button"
                onClick={() => setIsHowToOrderOpen(!isHowToOrderOpen)}
                className="w-full py-3 px-4 rounded-2xl bg-gradient-to-r from-blue-50/90 via-indigo-50/50 to-blue-50/90 hover:from-blue-100 hover:to-indigo-100 border border-blue-200 text-blue-900 transition-all flex items-center justify-between shadow-2xs group cursor-pointer"
                aria-expanded={isHowToOrderOpen}
              >
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-sm group-hover:scale-105 transition-transform">
                    <BookOpen className="w-4 h-4" />
                  </div>
                  <div className="text-left">
                    <span className="text-xs font-bold text-slate-900 group-hover:text-blue-700 block">
                      {howToOrderConfig.buttonLabel || 'Learn how to order (Step-by-step guide)'}
                    </span>
                    <span className="text-[10px] text-slate-500 font-medium">
                      Need help placing your order? Click to see instructions
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-semibold text-blue-600 hidden sm:inline">
                    {isHowToOrderOpen ? 'Hide Guide' : 'View Steps'}
                  </span>
                  <div className="w-7 h-7 rounded-lg bg-white/90 border border-blue-200 flex items-center justify-center text-blue-600 shadow-2xs">
                    {isHowToOrderOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </div>
                </div>
              </button>

              {/* Expandable Step-by-Step Instructions */}
              {isHowToOrderOpen && (
                <div className="mt-3.5 p-5 rounded-3xl bg-slate-50 border border-slate-200 space-y-4 animate-fadeIn shadow-inner">
                  <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 pb-3">
                    <div>
                      <h4 className="font-serif font-bold text-slate-900 text-sm flex items-center gap-2">
                        <Sparkles className="w-4 h-4 text-blue-600" />
                        <span>{howToOrderConfig.title || 'How to Order from Zafar Sarwar Traders'}</span>
                      </h4>
                      {howToOrderConfig.subtitle && (
                        <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                          {howToOrderConfig.subtitle}
                        </p>
                      )}
                    </div>
                    {howToOrderConfig.supportWhatsapp && (
                      <a
                        href={`https://wa.me/${howToOrderConfig.supportWhatsapp.replace(/\D/g, '')}?text=${encodeURIComponent('Hello ZST, I need assistance placing an order.')}`}
                        target="_blank"
                        rel="noreferrer"
                        className="shrink-0 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] flex items-center gap-1.5 shadow-sm transition-colors"
                      >
                        <Phone className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Order via WhatsApp</span>
                      </a>
                    )}
                  </div>

                  {/* Steps Grid */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                    {howToOrderConfig.steps.map((step) => (
                      <div
                        key={step.id}
                        className="p-3.5 rounded-2xl bg-white border border-slate-200 space-y-2 shadow-2xs hover:border-blue-300 transition-colors"
                      >
                        <div className="flex items-center gap-2.5">
                          <span className="w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold font-mono flex items-center justify-center shrink-0 shadow-sm">
                            {step.stepNumber}
                          </span>
                          <h5 className="text-xs font-bold text-slate-900 line-clamp-1">
                            {step.title}
                          </h5>
                        </div>

                        <p className="text-xs text-slate-600 pl-8 leading-relaxed">
                          {step.description}
                        </p>

                        {step.tip && (
                          <div className="ml-8 p-2 rounded-xl bg-amber-50/80 border border-amber-200/80 text-[11px] text-amber-900 font-medium flex items-start gap-1.5">
                            <span className="shrink-0">💡</span>
                            <span>{step.tip}</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Bottom Assurance Note */}
                  {howToOrderConfig.customNote && (
                    <div className="p-3 rounded-2xl bg-blue-50/80 border border-blue-200/80 text-xs text-blue-900 font-medium flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
                      <span>{howToOrderConfig.customNote}</span>
                    </div>
                  )}

                  <div className="flex justify-end pt-1">
                    <button
                      type="button"
                      onClick={() => setIsHowToOrderOpen(false)}
                      className="text-xs font-semibold text-slate-500 hover:text-slate-800 underline decoration-slate-300 hover:decoration-slate-600 cursor-pointer"
                    >
                      Close instructions
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

        </div>

      </div>

      {/* Full-Screen Zoom QR Modal */}
      {zoomQrCode && activePaymentMethod.qrCodeUrl && (
        <div 
          className="fixed inset-0 z-[150] bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn"
          onClick={() => setZoomQrCode(false)}
        >
          <div 
            className="bg-white rounded-3xl p-6 max-w-sm w-full text-center space-y-4 shadow-2xl relative"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setZoomQrCode(false)}
              className="absolute top-4 right-4 p-2 rounded-full bg-slate-100 text-slate-500 hover:text-slate-900"
            >
              <X className="w-5 h-5" />
            </button>

            <h4 className="font-bold text-slate-900 text-base">{activePaymentMethod.name} QR Code</h4>
            <p className="text-xs text-slate-500">Scan this QR code using your banking or wallet app to pay</p>

            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 inline-block">
              <img
                src={normalizeRawImagePath(activePaymentMethod.qrCodeUrl) || undefined}
                alt="Enlarged Payment QR"
                referrerPolicy="no-referrer"
                onError={(e) => handleImageError(e, 'Payment QR', activePaymentMethod.name)}
                className="w-64 h-64 object-contain mx-auto"
              />
            </div>

            <div className="text-xs font-mono font-bold text-slate-800">
              Total: PKR {grandTotal.toLocaleString('en-PK')}
            </div>

            <button
              onClick={() => setZoomQrCode(false)}
              className="w-full py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800"
            >
              Close QR Preview
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
