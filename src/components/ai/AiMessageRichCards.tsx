import React from 'react';
import {
  ArrowRight,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ExternalLink,
  ListTodo,
  Package,
  Pause,
  Play,
  RotateCcw,
  ShoppingBag,
  ShoppingCart,
  Sliders,
  Square,
  Truck,
  Volume2,
} from 'lucide-react';
import type {
  AiPlanDraft,
  CategoryCard,
  ChatMessage,
  ChatMessageProduct,
  Product,
} from '../../types';
import type { KorePlaybackStatus } from '../../services/aiAssistantService';
import { handleImageError, resolveProductImage } from '../../utils/imageUtils';

interface RichCardsProps {
  msg: ChatMessage;
  allProducts: Product[];
  isSignedIn: boolean;
  koreState: { status: KorePlaybackStatus; messageId: string | null; engine: string | null };
  onPlayVoice: (msg: ChatMessage) => void;
  onPauseVoice: () => void;
  onResumeVoice: () => void;
  onStopVoice: () => void;
  onNavigateProduct: (product: ChatMessageProduct) => void;
  onAddToCart: (product: Product, qty?: number, variantName?: string) => void;
  onConfirmCartProposal: (msgId: string, proposal: NonNullable<ChatMessage['cartActionProposal']>) => void;
  onDismissCartProposal: (msgId: string) => void;
  onSavePlanDraft: (draft: AiPlanDraft) => void;
  onAddPlanTasks: (draft: AiPlanDraft) => void;
  onSelectCategory?: (category: CategoryCard) => void;
  onOpenPlanner?: () => void;
  onLoadMoreCatalog?: (nextPage: number) => void;
  onQuickReply: (text: string) => void;
}

function renderFormattedLine(
  line: string,
  allProducts: Product[],
  onNavigateProduct: (prod: ChatMessageProduct) => void
): React.ReactNode[] {
  // Parse markdown links [label](url) and **bold** spans safely without dangerouslySetInnerHTML
  const tokenRegex = /(\[[^\]]+\]\((?:\/[^)\s]+|https?:\/\/[^)\s]+)\)|\*\*[^*]+\*\*)/g;
  const parts = line.split(tokenRegex);

  return parts.map((part, idx) => {
    const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      const [, label, href] = linkMatch;
      if (href.startsWith('/product/')) {
        const slugPart = href.replace(/^\/product\//, '').trim();
        const found = allProducts.find(
          (p) => (p.slug && p.slug === slugPart) || slugPart.endsWith(`-${p.id}`) || p.id === slugPart
        );
        return (
          <button
            key={idx}
            type="button"
            onClick={() =>
              onNavigateProduct({
                id: found?.id || slugPart,
                slug: slugPart,
                productUrl: href,
                name: found?.name || label,
                price: found?.price ? String(found.price) : undefined,
                image: found?.image || '',
                brand: found?.brand,
                category: found?.category,
              })
            }
            className="text-cyan-300 hover:text-cyan-200 underline underline-offset-2 font-semibold inline-flex items-center gap-0.5 mx-0.5 cursor-pointer"
          >
            <span>{label}</span>
          </button>
        );
      }
      if (href.startsWith('http://') || href.startsWith('https://')) {
        return (
          <a
            key={idx}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-cyan-300 hover:text-cyan-200 underline underline-offset-2 font-medium inline-flex items-center gap-0.5 mx-0.5"
          >
            <span>{label}</span>
            <ExternalLink className="w-2.5 h-2.5 inline" />
          </a>
        );
      }
      return <span key={idx}>{label}</span>;
    }

    const boldMatch = part.match(/^\*\*([^*]+)\*\*$/);
    if (boldMatch) {
      return (
        <strong key={idx} className="font-bold text-white">
          {boldMatch[1]}
        </strong>
      );
    }

    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const AiMessageRichCards: React.FC<RichCardsProps> = ({
  msg,
  allProducts,
  isSignedIn,
  koreState,
  onPlayVoice,
  onPauseVoice,
  onResumeVoice,
  onStopVoice,
  onNavigateProduct,
  onAddToCart,
  onConfirmCartProposal,
  onDismissCartProposal,
  onSavePlanDraft,
  onAddPlanTasks,
  onSelectCategory,
  onOpenPlanner,
  onLoadMoreCatalog,
  onQuickReply,
}) => {
  const isThisPlaying = koreState.messageId === msg.id && koreState.status === 'playing';
  const isThisPaused = koreState.messageId === msg.id && koreState.status === 'paused';
  const isThisLoading = koreState.messageId === msg.id && koreState.status === 'loading';

  const lines = String(msg.text || '').split('\n');

  const resolveMatchedStoreProduct = (p: ChatMessageProduct): Product | undefined =>
    allProducts.find((item) => item.id === p.id || (p.slug && item.slug === p.slug));

  return (
    <div className="space-y-2.5">
      {/* Structured Text Body */}
      <div className="space-y-1 text-xs leading-relaxed">
        {lines.map((line, idx) => {
          const trimmed = line.trim();
          if (!trimmed) return <div key={idx} className="h-1" />;
          if (trimmed.startsWith('### ')) {
            return (
              <h4 key={idx} className="text-[12px] font-bold text-cyan-300 pt-1">
                {renderFormattedLine(trimmed.slice(4), allProducts, onNavigateProduct)}
              </h4>
            );
          }
          if (trimmed.startsWith('## ')) {
            return (
              <h3 key={idx} className="text-[13px] font-bold text-white pt-1">
                {renderFormattedLine(trimmed.slice(3), allProducts, onNavigateProduct)}
              </h3>
            );
          }
          return (
            <p key={idx} className="whitespace-pre-wrap">
              {renderFormattedLine(line, allProducts, onNavigateProduct)}
            </p>
          );
        })}
        {msg.isStreaming && (
          <span className="inline-block w-1.5 h-3.5 bg-cyan-400 animate-pulse align-middle ml-1 rounded-xs" />
        )}
      </div>

      {/* Kore Voice Playback Controls Bar (Assistant Messages only) */}
      {msg.sender === 'assistant' && !msg.isStreaming && msg.text.trim().length > 0 && (
        <div className="flex items-center justify-between pt-1 border-t border-slate-800/80 gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            {!isThisPlaying && !isThisPaused && (
              <button
                type="button"
                onClick={() => onPlayVoice(msg)}
                disabled={isThisLoading}
                className="px-2 py-1 rounded-lg bg-slate-950 hover:bg-cyan-950/70 border border-slate-700/80 text-[10px] font-semibold text-cyan-300 flex items-center gap-1 transition-colors disabled:opacity-50"
                title="Listen in Kore voice"
              >
                <Volume2 className="w-3 h-3" />
                <span>{isThisLoading ? 'Preparing Kore...' : 'Listen (Kore)'}</span>
              </button>
            )}

            {isThisPlaying && (
              <>
                <button
                  type="button"
                  onClick={onPauseVoice}
                  className="px-2 py-1 rounded-lg bg-amber-950/60 border border-amber-500/40 text-[10px] font-semibold text-amber-300 flex items-center gap-1"
                >
                  <Pause className="w-3 h-3" />
                  <span>Pause</span>
                </button>
                <button
                  type="button"
                  onClick={onStopVoice}
                  className="px-2 py-1 rounded-lg bg-rose-950/60 border border-rose-500/40 text-[10px] font-semibold text-rose-300 flex items-center gap-1"
                >
                  <Square className="w-3 h-3" />
                  <span>Stop</span>
                </button>
              </>
            )}

            {isThisPaused && (
              <>
                <button
                  type="button"
                  onClick={onResumeVoice}
                  className="px-2 py-1 rounded-lg bg-emerald-950/60 border border-emerald-500/40 text-[10px] font-semibold text-emerald-300 flex items-center gap-1"
                >
                  <Play className="w-3 h-3" />
                  <span>Resume</span>
                </button>
                <button
                  type="button"
                  onClick={() => onPlayVoice(msg)}
                  className="px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-[10px] font-semibold text-slate-300 flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Replay</span>
                </button>
                <button
                  type="button"
                  onClick={onStopVoice}
                  className="px-2 py-1 rounded-lg bg-rose-950/60 border border-rose-500/40 text-[10px] font-semibold text-rose-300 flex items-center gap-1"
                >
                  <Square className="w-3 h-3" />
                  <span>Stop</span>
                </button>
              </>
            )}
          </div>

          <span className="text-[9px] text-slate-500 font-mono tabular-nums">{msg.timestamp}</span>
        </div>
      )}

      {/* Explicit Add-to-Cart Confirmation Card */}
      {msg.cartActionProposal && !msg.cartActionProposal.confirmed && (
        <div className="p-3 rounded-xl bg-emerald-950/50 border border-emerald-500/40 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold text-emerald-300 flex items-center gap-1.5">
              <ShoppingCart className="w-3.5 h-3.5" />
              Confirm Add to Cart
            </span>
            <span className="text-[10px] font-mono text-emerald-200 tabular-nums">
              Qty: {msg.cartActionProposal.quantity}
            </span>
          </div>
          <p className="text-[11px] text-slate-200">
            Add <strong>{msg.cartActionProposal.product.name}</strong>{' '}
            {msg.cartActionProposal.variantName ? `(${msg.cartActionProposal.variantName}) ` : ''}
            ({msg.cartActionProposal.product.price || 'Check price'}) to your cart?
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onConfirmCartProposal(msg.id, msg.cartActionProposal!)}
              className="flex-1 py-1.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold flex items-center justify-center gap-1"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Yes, Add to Cart</span>
            </button>
            <button
              type="button"
              onClick={() => onDismissCartProposal(msg.id)}
              className="py-1.5 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 text-[11px] font-medium"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Verified Products Cards */}
      {msg.recommendedProducts && msg.recommendedProducts.length > 0 && (
        <div className="space-y-2 pt-1">
          {msg.recommendedProducts.map((p, idx) => {
            const matchedStoreProd = resolveMatchedStoreProduct(p);
            const displayImage = resolveProductImage({
              ...p,
              ...(matchedStoreProd || {}),
              image: matchedStoreProd?.image || p.image,
            });
            return (
              <div
                key={`${p.id}-${idx}`}
                className="p-2.5 rounded-xl bg-slate-950/90 border border-slate-800 hover:border-cyan-500/50 transition-all flex items-center gap-2.5"
              >
                <button
                  type="button"
                  onClick={() => onNavigateProduct(p)}
                  className="w-12 h-12 rounded-lg bg-slate-900 overflow-hidden shrink-0 border border-slate-800"
                >
                  <img
                    src={displayImage}
                    alt={p.name}
                    onError={(e) => handleImageError(e, p.category, p.name)}
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                </button>
                <div className="flex-1 min-w-0">
                  <button
                    type="button"
                    onClick={() => onNavigateProduct(p)}
                    className="text-left block w-full"
                  >
                    <h4 className="text-[11px] font-bold text-white hover:text-cyan-300 truncate">
                      {p.name}
                    </h4>
                  </button>
                  <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                    <span className="text-[11px] font-bold text-cyan-400 font-mono tabular-nums">
                      {matchedStoreProd?.price || p.price}
                    </span>
                    <span
                      className={`text-[9px] px-1.5 py-0.5 rounded font-medium ${
                        (p.stockStatus || '').toLowerCase().includes('out')
                          ? 'bg-rose-950 text-rose-300 border border-rose-500/30'
                          : 'bg-emerald-950 text-emerald-300 border border-emerald-500/30'
                      }`}
                    >
                      {matchedStoreProd?.stockStatus || p.stockStatus || 'In Stock'}
                    </span>
                  </div>
                </div>
                <div className="flex flex-col gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => onNavigateProduct(p)}
                    className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-semibold"
                  >
                    View
                  </button>
                  {matchedStoreProd && (
                    <button
                      type="button"
                      onClick={() => onAddToCart(matchedStoreProd, 1)}
                      className="px-2 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-slate-950 text-[10px] font-bold flex items-center gap-1"
                      title="Add to Cart"
                    >
                      <ShoppingBag className="w-2.5 h-2.5" />
                      <span>Add</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}

          {msg.hasMoreCatalogMatches && msg.nextPage && onLoadMoreCatalog && (
            <button
              type="button"
              onClick={() => onLoadMoreCatalog(msg.nextPage!)}
              className="w-full py-1.5 rounded-lg bg-slate-950 hover:bg-slate-900 border border-slate-700 text-cyan-300 text-[11px] font-semibold transition-colors"
            >
              Show More Matching Products
            </button>
          )}
        </div>
      )}

      {/* Comparison Matrix */}
      {msg.comparisonTable && msg.comparisonTable.products.length > 0 && (
        <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2 overflow-x-auto">
          <div className="text-[11px] font-bold text-cyan-300 flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5" />
            <span>{msg.comparisonTable.title || 'Live Product Comparison'}</span>
          </div>
          <table className="w-full text-[10px] text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-1 pr-2">Model</th>
                <th className="py-1 pr-2">Price</th>
                <th className="py-1 pr-2">Brand</th>
                <th className="py-1">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {msg.comparisonTable.products.map((cp, i) => (
                <tr key={i} className="text-slate-200">
                  <td className="py-1.5 pr-2 font-semibold">{cp.name}</td>
                  <td className="py-1.5 pr-2 font-mono text-cyan-400 tabular-nums">{cp.price}</td>
                  <td className="py-1.5 pr-2 text-slate-400">{cp.brand}</td>
                  <td className="py-1.5 text-emerald-300">{cp.availability}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Delivery Estimate Card */}
      {msg.deliveryInfoCard && (
        <div className="p-2.5 rounded-xl bg-blue-950/40 border border-blue-500/40 flex items-start gap-2.5">
          <Truck className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
          <div className="space-y-0.5 text-[11px]">
            <div className="font-bold text-white">
              {msg.deliveryInfoCard.cityName} — Est. Delivery: PKR{' '}
              <span className="font-mono tabular-nums">{msg.deliveryInfoCard.deliveryFee}</span>
            </div>
            <p className="text-slate-300">ETA: {msg.deliveryInfoCard.estimatedDays}</p>
            {msg.deliveryInfoCard.notes && (
              <p className="text-[10px] text-slate-400">{msg.deliveryInfoCard.notes}</p>
            )}
          </div>
        </div>
      )}

      {/* Verified Order Summary Cards */}
      {msg.orderCards && msg.orderCards.length > 0 && (
        <div className="space-y-1.5">
          {msg.orderCards.map((ord) => (
            <div
              key={ord.id}
              className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-2 text-[11px]"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Package className="w-4 h-4 text-cyan-400 shrink-0" />
                <div className="min-w-0">
                  <p className="font-bold text-white truncate">#{ord.orderNumber}</p>
                  <p className="text-[10px] text-slate-400">
                    {ord.status} • Payment: {ord.paymentStatus}
                  </p>
                </div>
              </div>
              <span className="font-mono text-cyan-300 font-bold tabular-nums shrink-0">
                PKR {Number(ord.totalAmount || 0).toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Structured Action Plan Draft Card */}
      {msg.planDraft && (
        <div className="p-3 rounded-xl bg-slate-950 border border-cyan-500/40 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-bold text-white">{msg.planDraft.title}</p>
              {typeof msg.planDraft.budgetPkr === 'number' && (
                <p className="text-[10px] font-mono text-emerald-300 tabular-nums">
                  Target Budget: PKR {msg.planDraft.budgetPkr.toLocaleString()}
                </p>
              )}
            </div>
            <span className="text-[9px] uppercase px-1.5 py-0.5 rounded bg-cyan-950 text-cyan-300 font-mono">
              Action Plan
            </span>
          </div>
          {msg.planDraft.summary && <p className="text-[11px] text-slate-300">{msg.planDraft.summary}</p>}
          {Array.isArray(msg.planDraft.steps) && msg.planDraft.steps.length > 0 && (
            <ul className="space-y-1 text-[11px] text-slate-300">
              {msg.planDraft.steps.slice(0, 4).map((st, sIdx) => (
                <li key={sIdx} className="flex items-start gap-1.5">
                  <CheckCircle2 className="w-3 h-3 text-cyan-400 shrink-0 mt-0.5" />
                  <span>{st.title}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={() => onSavePlanDraft(msg.planDraft!)}
              className="px-2.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-slate-950 text-[10px] font-bold flex items-center gap-1"
            >
              <BookmarkPlus className="w-3 h-3" />
              <span>{isSignedIn ? 'Save to Saved Plans' : 'Sign In to Save Plan'}</span>
            </button>
            {Array.isArray(msg.planDraft.steps) && msg.planDraft.steps.length > 0 && (
              <button
                type="button"
                onClick={() => onAddPlanTasks(msg.planDraft!)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-semibold flex items-center gap-1"
              >
                <ListTodo className="w-3 h-3 text-amber-400" />
                <span>Add Steps to My Tasks</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Verified Tools & Resource Links */}
      {msg.verifiedLinks && msg.verifiedLinks.length > 0 && (
        <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Verified Resources
          </p>
          {msg.verifiedLinks.map((lnk, idx) => (
            <a
              key={idx}
              href={lnk.url}
              target={lnk.url.startsWith('/') ? undefined : '_blank'}
              rel={lnk.url.startsWith('/') ? undefined : 'noopener noreferrer'}
              className="flex items-center justify-between gap-2 p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-[11px] text-cyan-300"
            >
              <span className="truncate font-medium">{lnk.title}</span>
              <span className="text-[9px] uppercase font-mono px-1.5 py-0.5 rounded bg-slate-950 border border-slate-700 text-slate-300 shrink-0">
                {lnk.tier || 'verified'}
              </span>
            </a>
          ))}
        </div>
      )}

      {/* Category / Smart Tool Escalation */}
      {msg.recommendedCategory && onSelectCategory && (
        <button
          type="button"
          onClick={() => onSelectCategory(msg.recommendedCategory!)}
          className="w-full py-1.5 px-3 rounded-lg bg-slate-950 hover:bg-slate-900 border border-slate-800 text-cyan-300 text-[11px] font-semibold flex items-center justify-between"
        >
          <span>Browse {msg.recommendedCategory.name}</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      )}

      {msg.suggestedSmartTool === 'bathroom_planner' && onOpenPlanner && (
        <button
          type="button"
          onClick={onOpenPlanner}
          className="w-full py-1.5 px-3 rounded-lg bg-cyan-950/60 hover:bg-cyan-900/60 border border-cyan-500/40 text-cyan-200 text-[11px] font-bold flex items-center justify-between"
        >
          <span>Open ZST Easy Bathroom Planner</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      )}

      {/* Suggested Replies */}
      {msg.suggestedReplies && msg.suggestedReplies.length > 0 && !msg.isStreaming && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {msg.suggestedReplies.map((reply, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => onQuickReply(reply)}
              className="px-2.5 py-1 rounded-lg bg-slate-950 hover:bg-cyan-950 border border-slate-800 hover:border-cyan-500/40 text-slate-300 hover:text-cyan-200 text-[10px] font-medium transition-colors"
            >
              {reply}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
