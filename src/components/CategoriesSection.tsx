import React, { useState, useMemo } from 'react';
import { 
  Sparkles, 
  MessageSquare, 
  Search, 
  Droplets, 
  ShowerHead, 
  Wrench, 
  Palette, 
  HardHat, 
  Layers,
  ArrowUpRight
} from 'lucide-react';
import { ProductCategory, BusinessConfig } from '../types';
import { resolveSectionImage, getSectionFallbackCandidates, handleImageError } from '../utils/imageUtils';

interface CategoriesSectionProps {
  categories: ProductCategory[];
  config: BusinessConfig;
  onSelectCategory: (categoryId: string) => void;
}

export const CategoriesSection: React.FC<CategoriesSectionProps> = ({
  categories,
  config,
  onSelectCategory
}) => {
  const [activeTab, setActiveTab] = useState<'all' | 'sanitary' | 'faucets_showers' | 'plumbing' | 'paints_materials' | 'construction'>('all');
  const [searchTerm, setSearchTerm] = useState('');

  const filterTabs = [
    { id: 'all', label: 'All Categories', icon: Layers },
    { id: 'sanitary', label: 'Sanitaryware & Vanities', icon: Droplets },
    { id: 'faucets_showers', label: 'Faucets & Showers', icon: ShowerHead },
    { id: 'plumbing', label: 'Pipes & Fittings', icon: Wrench },
    { id: 'paints_materials', label: 'Paints & Primers', icon: Palette },
    { id: 'construction', label: 'Hardware & Supplies', icon: HardHat },
  ];

  const safeCategories = Array.isArray(categories) ? categories : [];
  const query = (searchTerm || '').toLowerCase();

  const isMatchingTab = (cat: ProductCategory, tabId: string): boolean => {
    if (tabId === 'all') return true;
    const catGroup = (cat.group || '').toLowerCase().replace(/[^a-z0-9]/g, '_');
    const catName = (cat.name || '').toLowerCase();

    if (catGroup === tabId) return true;

    switch (tabId) {
      case 'sanitary':
        return catGroup.includes('sanitary') || catGroup.includes('bath') || catGroup.includes('vanit') ||
          catName.includes('sanitary') || catName.includes('vanit') || catName.includes('basin') || catName.includes('toilet') || catName.includes('commode');
      case 'faucets_showers':
        return catGroup.includes('faucet') || catGroup.includes('shower') || catGroup.includes('tap') || catGroup.includes('mixer') ||
          catName.includes('faucet') || catName.includes('shower') || catName.includes('tap') || catName.includes('mixer') || catName.includes('muslim');
      case 'plumbing':
        return catGroup.includes('plumb') || catGroup.includes('pipe') || catGroup.includes('fitting') || catGroup.includes('pvc') ||
          catName.includes('pipe') || catName.includes('fitting') || catName.includes('valve') || catName.includes('pvc');
      case 'paints_materials':
        return catGroup.includes('paint') || catGroup.includes('primer') || catGroup.includes('putty') || catGroup.includes('color') ||
          catName.includes('paint') || catName.includes('primer') || catName.includes('putty') || catName.includes('wall');
      case 'construction':
        return catGroup.includes('construct') || catGroup.includes('hardware') || catGroup.includes('cement') || catGroup.includes('suppl') ||
          catName.includes('cement') || catName.includes('hardware') || catName.includes('material') || catName.includes('steel');
      default:
        return catGroup === tabId;
    }
  };

  const filteredCategories = useMemo(() => {
    return safeCategories.filter((cat) => {
      if (!cat) return false;
      // Show active categories by default (or all if isActive is undefined)
      if (cat.isActive === false) return false;
      const matchesTab = isMatchingTab(cat, activeTab);
      const catName = (cat.name || '').toLowerCase();
      const catDesc = (cat.description || '').toLowerCase();
      const matchesSearch = catName.includes(query) || catDesc.includes(query);
      return matchesTab && matchesSearch;
    });
  }, [safeCategories, activeTab, query]);

  // Diagnostic log for storefront category rendering
  React.useEffect(() => {
    console.log(`[UI Diagnostics] CategoriesSection: received ${safeCategories.length} categories from state, displaying ${filteredCategories.length} categories on storefront (Tab: ${activeTab}, Search: "${searchTerm || 'none'}")`);
  }, [safeCategories.length, filteredCategories.length, activeTab, searchTerm]);

  const handleInquireCategory = (e: React.MouseEvent, categoryName: string) => {
    e.stopPropagation();
    const text = encodeURIComponent(`Hello ${config.name}, I am interested in exploring products in the "${categoryName}" category.`);
    window.open(`https://wa.me/${config.whatsapp.replace(/[^0-9]/g, '')}?text=${text}`, '_blank');
  };

  return (
    <section id="categories" className="py-12 sm:py-20 bg-slate-50 relative overflow-hidden border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 relative z-10 space-y-6 sm:space-y-12">
        
        {/* Section Header */}
        <div className="text-center max-w-3xl mx-auto">
          <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-blue-100 border border-blue-200 text-blue-700 text-xs font-bold uppercase tracking-wider mb-3">
            <Sparkles className="w-3.5 h-3.5 text-blue-600" />
            <span>Shop By Department</span>
          </div>

          <h2 className="text-2xl sm:text-4xl font-serif font-black text-slate-900 tracking-tight">
            Explore Product Categories
          </h2>

          <p className="mt-2 sm:mt-3 text-slate-600 text-xs sm:text-base font-normal leading-relaxed">
            Browse our comprehensive department collections designed for luxury bathrooms, piping infrastructure, paints, and hardware.
          </p>
        </div>

        {/* Filter Bar & Search */}
        <div className="flex flex-col md:flex-row items-center justify-between gap-3 sm:gap-4">
          
          <div className="flex items-center gap-2 overflow-x-auto w-full md:w-auto pb-1 md:pb-0 no-scrollbar">
            {filterTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id as any)}
                  className={`flex items-center gap-1.5 px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all ${
                    isActive
                      ? 'bg-blue-600 text-white shadow-md shadow-blue-600/20'
                      : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-white' : 'text-blue-600'}`} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full md:w-64">
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search category name..."
              className="w-full pl-9 pr-4 py-2 rounded-xl bg-white border border-slate-200 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-600 shadow-sm"
            />
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          </div>

        </div>

        {/* Grid Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-6">
          {filteredCategories.map((cat) => {
            const alternateUrls = cat.bannerImage ? [cat.bannerImage] : [];
            const resolvedSrc = resolveSectionImage(cat.image, 'category', cat.name, cat.name, alternateUrls);
            const fallbackCandidates = [
              ...(cat.bannerImage ? [cat.bannerImage] : []),
              ...getSectionFallbackCandidates('category', cat.name, cat.name),
            ];

            return (
              <div
                key={cat.id}
                onClick={() => onSelectCategory(cat.id)}
                className="group bg-white rounded-2xl border border-slate-200/85 shadow-sm hover:shadow-xl hover:border-blue-500/60 hover:-translate-y-1 transition-all duration-300 cursor-pointer flex flex-col justify-between overflow-hidden"
              >
                <div className="relative h-32 sm:h-48 w-full overflow-hidden bg-gradient-to-b from-slate-100 to-slate-200/60">
                  <img
                    key={`${cat.id}-${resolvedSrc}`}
                    src={resolvedSrc}
                    alt={`${cat.name} - Luxury Sanitaryware & Building Materials | Zafar Sarwar Traders Pakistan`}
                    referrerPolicy="no-referrer"
                    onError={(e) => handleImageError(e, cat.name, cat.name, fallbackCandidates, 'category')}
                    loading="eager"
                    decoding="async"
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                  />
                  {cat.badge && (
                    <div className="absolute top-2 left-2 sm:top-3 sm:left-3 px-2 py-0.5 sm:px-2.5 sm:py-1 rounded-md bg-blue-600 text-white text-[9px] sm:text-[10px] font-bold uppercase tracking-wider shadow-sm">
                      {cat.badge}
                    </div>
                  )}
                  <div className="absolute top-2 right-2 sm:top-3 sm:right-3 px-2 py-0.5 sm:px-2.5 sm:py-1 rounded-md bg-slate-900/85 backdrop-blur-sm text-white text-[9px] sm:text-[10px] font-medium font-mono">
                    {cat.itemCount}+ Items
                  </div>
                </div>

                <div className="p-3 sm:p-5 flex-1 flex flex-col justify-between space-y-2 sm:space-y-3">
                  <div>
                    <div className="flex items-center justify-between gap-1.5">
                      <h3 className="font-bold text-slate-900 text-xs sm:text-base group-hover:text-blue-600 transition-colors line-clamp-1 sm:line-clamp-none">
                        {cat.name}
                      </h3>
                      <ArrowUpRight className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-slate-400 group-hover:text-blue-600 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform shrink-0" />
                    </div>
                    <p className="mt-1 text-slate-500 text-xs line-clamp-2 leading-relaxed hidden sm:block">
                      {cat.description}
                    </p>
                  </div>

                  <div className="pt-2 sm:pt-3 border-t border-slate-100 flex items-center justify-between gap-1">
                    <span className="text-[11px] sm:text-xs font-bold text-blue-600 group-hover:underline">
                      Explore →
                    </span>

                    <button
                      onClick={(e) => handleInquireCategory(e, cat.name)}
                      className="flex items-center gap-1 px-2 py-0.5 sm:px-2.5 sm:py-1 rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-600 hover:text-white border border-emerald-200 text-[10px] sm:text-[11px] font-bold transition-all shrink-0"
                    >
                      <MessageSquare className="w-3 h-3" />
                      <span className="hidden sm:inline">WhatsApp</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

      </div>
    </section>
  );
};
