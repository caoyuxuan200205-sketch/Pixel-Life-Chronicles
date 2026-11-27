import { useMemo, useRef, useState } from 'react';
import { Award, Check, Copy, Download, Scale, Sparkles } from 'lucide-react';
import {
  BELIEF_META,
  type BeliefSystem,
  type CompromiseAward,
  type ConflictResolution,
  type JointPlanResult,
  type MemberPersuasionCard,
} from '../store';

interface HarmonizerPanelProps {
  plan: JointPlanResult;
}

export const HarmonizerPanel = ({ plan }: HarmonizerPanelProps) => {
  const hasRealPersuasionCards = Boolean(plan.persuasionCards && plan.persuasionCards.length > 0);
  const hasRealConflicts = Boolean(plan.conflictResolutions && plan.conflictResolutions.length > 0);
  const hasRealAward = Boolean(plan.compromiseAward);

  // 仅当存在真实的跨信仰调和结果，或从深度规划页生成了多人行程时展示调和面板；
  // 单人行程或普通对话导入的行程不伪造无关成员的冲突与说服卡
  const isMultiMember = plan.members.length >= 2;
  const shouldShowHarmonyCard = isMultiMember && (hasRealConflicts || hasRealAward);
  const shouldShowPersuasion = hasRealPersuasionCards;

  const persuasionCards = useMemo<MemberPersuasionCard[]>(() => {
    return shouldShowPersuasion ? (plan.persuasionCards || []) : [];
  }, [plan, shouldShowPersuasion]);

  const conflictResolutions = useMemo<ConflictResolution[]>(() => {
    return hasRealConflicts ? (plan.conflictResolutions || []) : [];
  }, [plan, hasRealConflicts]);

  const compromiseAward = useMemo<CompromiseAward | null>(() => {
    return plan.compromiseAward || null;
  }, [plan]);

  const [activeIndex, setActiveIndex] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [exportingCompare, setExportingCompare] = useState(false);
  const compareSheetRef = useRef<HTMLDivElement>(null);
  const carouselRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  if (!shouldShowHarmonyCard && !shouldShowPersuasion) {
    return null;
  }

  const safeIndex = Math.min(activeIndex, Math.max(0, persuasionCards.length - 1));
  const harmonyScore = plan.harmonyScore ?? 92;

  const scrollToCard = (idx: number) => {
    setActiveIndex(idx);
    const track = carouselRef.current;
    if (track) {
      const slide = track.children[idx] as HTMLElement | undefined;
      if (slide) {
        track.scrollTo({ left: slide.offsetLeft, behavior: 'smooth' });
      }
    }
    tabRefs.current[idx]?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  };

  const handleCarouselScroll = () => {
    const track = carouselRef.current;
    if (!track || persuasionCards.length <= 1) return;
    const firstSlide = track.children[0] as HTMLElement | undefined;
    if (!firstSlide) return;
    const step = firstSlide.offsetWidth + 12; // slide width + gap
    if (step <= 0) return;
    const nextIdx = Math.max(0, Math.min(persuasionCards.length - 1, Math.round(track.scrollLeft / step)));
    if (nextIdx !== activeIndex) {
      setActiveIndex(nextIdx);
      tabRefs.current[nextIdx]?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    }
  };

  const uniqueBeliefCount = useMemo(() => {
    return new Set(plan.members.map((m) => m.divinationMethod)).size;
  }, [plan.members]);

  const handleCopyWechat = async (card: MemberPersuasionCard) => {
    try {
      await navigator.clipboard.writeText(card.wechatShareText || card.persuasionCopy);
      setCopiedId(card.memberId);
      setTimeout(() => setCopiedId((prev) => (prev === card.memberId ? null : prev)), 2200);
    } catch {
      // fallback
    }
  };

  const handleExportComparison = async () => {
    if (!compareSheetRef.current || exportingCompare) return;
    setExportingCompare(true);
    try {
      const { default: html2canvas } = await import('html2canvas');
      const canvas = await html2canvas(compareSheetRef.current, {
        useCORS: true,
        backgroundColor: '#0e121b',
        scale: 2,
      });
      const link = document.createElement('a');
      link.download = `玄途一程多译对比卡-${plan.id.slice(-6)}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    } catch (err) {
      console.error('Export comparison card failed:', err);
    } finally {
      setExportingCompare(false);
    }
  };

  return (
    <section className="harmonizer-shell" aria-label="跨信仰群体调和与一程多译说服卡">
      {/* 1. 群体磁场调和报告（仅真实存在多成员调和数据时展示） */}
      {shouldShowHarmonyCard && (
      <div className="harmonizer-card">
        <div className="harmonizer-header">
          <div>
            <div className="harmonizer-eyebrow">CROSS-BELIEF HARMONIZER</div>
            <h3 className="harmonizer-title">
              <Scale size={17} /> 跨信仰群体调和报告
            </h3>
            <p className="harmonizer-subtitle">
              已为 {plan.members.length} 位成员调和 {uniqueBeliefCount} 套决策体系
            </p>
          </div>
          <div className="harmonizer-score-badge" aria-label={`调和指数 ${harmonyScore} 分`}>
            <span className="harmonizer-score-num">{harmonyScore}</span>
            <span className="harmonizer-score-label">调和度</span>
          </div>
        </div>

        {conflictResolutions.length > 0 && (
          <div className="conflict-list">
            {conflictResolutions.map((item, idx) => (
              <div key={idx} className="conflict-item">
                <div className="conflict-pair">{item.conflictPair}</div>
                <div className="conflict-detail">
                  <span className="conflict-tag is-tension">冲突</span>
                  <span>{item.conflictDetail}</span>
                </div>
                <div className="conflict-resolution">
                  <span className="conflict-tag is-solved">调和解</span>
                  <span>{item.compromisePlan}</span>
                </div>
              </div>
            ))}
          </div>
        )}

        {compromiseAward && (
          <div className="compromise-ticket">
            <div className="compromise-ticket-icon" aria-hidden="true">
              <Award size={18} />
            </div>
            <div className="compromise-ticket-body">
              <div className="compromise-ticket-top">
                <span className="compromise-ticket-label">同行功德补偿券</span>
                <span className="compromise-ticket-winner">{compromiseAward.memberName}</span>
              </div>
              <div className="compromise-ticket-reward">{compromiseAward.rewardTitle}</div>
              <div className="compromise-ticket-reason">{compromiseAward.reason}</div>
            </div>
          </div>
        )}
      </div>
      )}

      {/* 2. 一程多译 · 专属说服卡（横向可滑动） */}
      {persuasionCards.length > 0 && (
        <div className="harmonizer-card">
          <div className="persuasion-section-head">
            <div className="persuasion-head-row">
              <div>
                <div className="harmonizer-eyebrow">ONE ROUTE · MULTI-BELIEF TRANSLATION</div>
                <h3 className="harmonizer-title">
                  <Sparkles size={17} /> 一程多译 · 专属说服卡
                </h3>
              </div>
              {persuasionCards.length > 1 && (
                <span className="persuasion-swipe-hint">
                  左右滑动 · {safeIndex + 1}/{persuasionCards.length}
                </span>
              )}
            </div>
            <p className="harmonizer-subtitle">
              同一份行程，自动翻译成每位成员最信服的语言，一键发群不再扯皮
            </p>
          </div>

          {/* 成员切换胶囊（单行横向可滑动） */}
          <div className="persuasion-tabs" role="tablist" aria-label="切换成员专属说服卡">
            {persuasionCards.map((card, idx) => {
              const meta = BELIEF_META[card.beliefSystem] || BELIEF_META.tarot;
              const isSelected = idx === safeIndex;
              return (
                <button
                  key={`${card.memberId}-${idx}`}
                  ref={(el) => { tabRefs.current[idx] = el; }}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`persuasion-tab ${isSelected ? 'is-active' : ''}`}
                  style={{ '--belief-accent': meta.accent } as React.CSSProperties}
                  onClick={() => scrollToCard(idx)}
                >
                  <span className="persuasion-tab-dot" aria-hidden="true" />
                  <span className="persuasion-tab-name">{card.memberName}</span>
                  <span className="persuasion-tab-sys">{meta.shortLabel}</span>
                </button>
              );
            })}
          </div>

          {/* 横向可滑动说服卡轨道（支持触控滑动与吸附） */}
          <div
            ref={carouselRef}
            className="persuasion-carousel"
            onScroll={handleCarouselScroll}
          >
            {persuasionCards.map((card, idx) => {
              const meta = BELIEF_META[card.beliefSystem] || BELIEF_META.tarot;
              const isCopied = copiedId === card.memberId;
              return (
                <div
                  key={`${card.memberId}-slide-${idx}`}
                  className={`persuasion-stage persuasion-slide theme-${card.beliefSystem}`}
                  style={{ '--belief-accent': meta.accent } as React.CSSProperties}
                >
                  <div className="persuasion-stage-meta">
                    <span className="persuasion-belief-pill">
                      {meta.label} · {meta.badge}
                    </span>
                    <span className="persuasion-hook-pill">{card.keyHook}</span>
                  </div>

                  <h4 className="persuasion-headline">{card.headline}</h4>
                  <p className="persuasion-copy">{card.persuasionCopy}</p>

                  <div className="persuasion-wechat-box">
                    <div className="persuasion-wechat-label">发给 {card.memberName} 的微信话术</div>
                    <div className="persuasion-wechat-text">“{card.wechatShareText}”</div>
                  </div>

                  <div className="persuasion-actions">
                    <button
                      type="button"
                      className={`persuasion-action-btn is-primary ${isCopied ? 'is-copied' : ''}`}
                      onClick={() => handleCopyWechat(card)}
                    >
                      {isCopied ? <Check size={15} /> : <Copy size={15} />}
                      <span>{isCopied ? '已复制，去微信粘贴' : `复制给 ${card.memberName}`}</span>
                    </button>
                    <button
                      type="button"
                      className="persuasion-action-btn"
                      onClick={handleExportComparison}
                      disabled={exportingCompare}
                    >
                      <Download size={15} />
                      <span>{exportingCompare ? '生成对比图中...' : '导出对比海报'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {persuasionCards.length > 1 && (
            <div className="persuasion-dots" aria-hidden="true">
              {persuasionCards.map((card, idx) => (
                <button
                  key={`dot-${idx}`}
                  type="button"
                  className={`persuasion-dot ${idx === safeIndex ? 'is-active' : ''}`}
                  style={{ '--belief-accent': (BELIEF_META[card.beliefSystem] || BELIEF_META.tarot).accent } as React.CSSProperties}
                  onClick={() => scrollToCard(idx)}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* 隐藏离屏渲染区：用于一键导出「AI 两副面孔」9:16 对比长图 */}
      <div className="compare-export-offscreen" aria-hidden="true">
        <div ref={compareSheetRef} className="compare-export-sheet">
          <div className="compare-export-top">
            <div className="harmonizer-eyebrow">XUANTU AGENT · 一程多译</div>
            <div className="compare-export-title">为了哄全家一起出门，AI 居然学会了见人说人话</div>
            <div className="compare-export-sub">
              跨信仰调和指数 {harmonyScore}% · 共 {persuasionCards.length} 套话术指向同一份行程
            </div>
          </div>
          <div className="compare-export-list">
            {persuasionCards.map((card, i) => {
              const meta = BELIEF_META[card.beliefSystem] || BELIEF_META.tarot;
              return (
                <div
                  key={i}
                  className={`compare-export-item theme-${card.beliefSystem}`}
                  style={{ '--belief-accent': meta.accent } as React.CSSProperties}
                >
                  <div className="compare-export-item-head">
                    <strong>给 {card.memberName}</strong>
                    <span>{meta.label}</span>
                  </div>
                  <div className="compare-export-item-copy">“{card.wechatShareText || card.persuasionCopy}”</div>
                </div>
              );
            })}
          </div>
          <div className="compare-export-foot">玄途 Agent · 跨信仰群体出行决策调解官</div>
        </div>
      </div>
    </section>
  );
};
