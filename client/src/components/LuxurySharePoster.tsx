import { useRef, useState } from 'react';
import { Check, Copy, Download, Orbit, Share2, Sparkles, X } from 'lucide-react';
import { BELIEF_META, type JointPlanResult } from '../store';

interface LuxurySharePosterProps {
  plan: JointPlanResult;
}

export const LuxurySharePoster = ({ plan }: LuxurySharePosterProps) => {
  const posterRef = useRef<HTMLDivElement>(null);
  const [generating, setGenerating] = useState(false);
  const [posterUrl, setPosterUrl] = useState<string | null>(null);
  const [copiedCaption, setCopiedCaption] = useState(false);

  const stops = plan.itinerary.filter((e) => e.poi?.id !== 'transit').slice(0, 4);
  const harmonyScore = plan.harmonyScore ?? 92;
  const uniqueBeliefs = Array.from(new Set(plan.members.map((m) => m.divinationMethod)));

  const shareCaption = `为了哄全家/死党一起出门，让玄途 AI 用 ${uniqueBeliefs.map((b) => BELIEF_META[b]?.shortLabel || b).join(' + ')} 调和出了一条契合度 ${harmonyScore}% 的路线：${stops.map((s) => s.poi.name).join(' → ')}，每个人居然都心服口服！`;

  const handleGeneratePoster = async () => {
    if (!posterRef.current || generating) return;
    setGenerating(true);
    try {
      const { default: html2canvas } = await import('html2canvas');
      const canvas = await html2canvas(posterRef.current, {
        useCORS: true,
        allowTaint: false,
        backgroundColor: '#0c1018',
        scale: 2,
      });
      setPosterUrl(canvas.toDataURL('image/png'));
    } catch (err) {
      console.error('Luxury share poster export failed:', err);
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyCaption = async () => {
    try {
      await navigator.clipboard.writeText(shareCaption);
      setCopiedCaption(true);
      setTimeout(() => setCopiedCaption(false), 2200);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <section className="luxury-share-section" aria-label="专属行程分享海报">
      {/* 页面内的「炫耀级明信片预览与分享激励卡」 */}
      <div className="luxury-share-invite">
        <div className="luxury-share-invite-bg" aria-hidden="true" />
        <div className="luxury-share-invite-content">
          <div className="luxury-share-top-row">
            <span className="luxury-share-eyebrow">COLLECTIBLE ITINERARY CARD</span>
            <span className="luxury-share-score-pill">调和度 {harmonyScore}%</span>
          </div>

          <h3 className="luxury-share-title">把这份跨信仰行程，装裱成一张高级明信片</h3>
          <p className="luxury-share-desc">
            自动排版星轨封面、路线节点、实时天气与「一程多译」金句，一键保存 9:16 高清长图，晒朋友圈或小红书极有质感。
          </p>

          {/* 迷你预览条 */}
          <div className="luxury-share-preview-strip">
            <div className="luxury-share-preview-route">
              {stops.map((s, idx) => (
                <span key={s.id} className="luxury-share-stop-chip">
                  <span className="luxury-share-stop-num">{idx + 1}</span>
                  <span>{s.poi.name}</span>
                </span>
              ))}
            </div>
            <div className="luxury-share-belief-row">
              {plan.members.map((m) => {
                const meta = BELIEF_META[m.divinationMethod] || BELIEF_META.tarot;
                return (
                  <span
                    key={m.id}
                    className="luxury-share-member-pill"
                    style={{ '--belief-accent': meta.accent } as React.CSSProperties}
                  >
                    <i aria-hidden="true" />
                    {m.name} · {meta.shortLabel}
                  </span>
                );
              })}
            </div>
          </div>

          <div className="luxury-share-cta-row">
            <button
              type="button"
              className="luxury-share-btn-primary"
              onClick={handleGeneratePoster}
              disabled={generating}
            >
              <Share2 size={15} />
              <span>{generating ? '正在装裱高清海报...' : '生成 9:16 高级行程海报'}</span>
            </button>
            <button
              type="button"
              className={`luxury-share-btn-ghost ${copiedCaption ? 'is-copied' : ''}`}
              onClick={handleCopyCaption}
            >
              {copiedCaption ? <Check size={14} /> : <Copy size={14} />}
              <span>{copiedCaption ? '配文已复制' : '复制晒图文案'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* 离屏 9:16 杂志风奢华海报模板（用于导出高清 PNG） */}
      <div className="compare-export-offscreen" aria-hidden="true">
        <div ref={posterRef} className="luxury-poster-canvas">
          {/* 顶部定制星轨山水视觉封面 */}
          <div className="luxury-poster-hero">
            <img
              src="/assets/plan-hero-luxury.webp"
              alt=""
              className="luxury-poster-hero-img"
              crossOrigin="anonymous"
            />
            <div className="luxury-poster-hero-scrim" />
            <div className="luxury-poster-hero-body">
              <div className="luxury-poster-brand">
                <Orbit size={14} />
                <span>XUANTU AGENT · 跨信仰出行契约</span>
              </div>
              <div className="luxury-poster-headline">今日命定行程画卷</div>
              <div className="luxury-poster-meta">
                <span>调和指数 {harmonyScore}%</span>
                <span>·</span>
                <span>{plan.members.length} 人同行</span>
                <span>·</span>
                <span>{stops.length} 处精选节点</span>
              </div>
            </div>
          </div>

          {/* 判词与天气 */}
          <div className="luxury-poster-body">
            <div className="luxury-poster-quote">“{plan.divinationSynthesis}”</div>

            {plan.weatherInfo && (
              <div className="luxury-poster-weather">
                <span>实时气象参考</span>
                <strong>{plan.weatherInfo.summary}</strong>
              </div>
            )}

            {/* 路线节点 */}
            <div className="luxury-poster-section-label">CURATED ROUTE · 行程轨迹</div>
            <div className="luxury-poster-stops">
              {stops.map((ev, idx) => (
                <div key={ev.id} className="luxury-poster-stop">
                  <div className="luxury-poster-stop-index">{String(idx + 1).padStart(2, '0')}</div>
                  <div className="luxury-poster-stop-info">
                    <div className="luxury-poster-stop-top">
                      <strong>{ev.poi.name}</strong>
                      <span>{ev.timeSlot}</span>
                    </div>
                    <p>{ev.mysticReasoning}</p>
                  </div>
                </div>
              ))}
            </div>

            {/* 一程多译亮点 */}
            {plan.persuasionCards && plan.persuasionCards.length > 0 && (
              <>
                <div className="luxury-poster-section-label">ONE ROUTE · 一程多译金句</div>
                <div className="luxury-poster-quotes-grid">
                  {plan.persuasionCards.slice(0, 3).map((card, i) => {
                    const meta = BELIEF_META[card.beliefSystem] || BELIEF_META.tarot;
                    return (
                      <div
                        key={i}
                        className="luxury-poster-quote-chip"
                        style={{ '--belief-accent': meta.accent } as React.CSSProperties}
                      >
                        <div className="luxury-poster-quote-chip-head">
                          <span>给 {card.memberName}</span>
                          <em>{meta.shortLabel}</em>
                        </div>
                        <div className="luxury-poster-quote-chip-text">
                          “{card.wechatShareText || card.keyHook}”
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {/* 底部落款金印 */}
            <div className="luxury-poster-footer">
              <div className="luxury-poster-seal">
                <Sparkles size={13} />
                <span>玄途 AGENT</span>
              </div>
              <div className="luxury-poster-footer-note">
                八字 · 塔罗 · MBTI · 唯物科学 跨信仰群体决策调解官
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 生成后的高清海报预览弹窗 */}
      {posterUrl && (
        <div
          className="luxury-poster-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="行程海报预览"
          onClick={() => setPosterUrl(null)}
        >
          <div className="luxury-poster-modal" onClick={(e) => e.stopPropagation()}>
            <div className="luxury-poster-modal-head">
              <div>
                <h4>专属行程海报已装裱完成</h4>
                <p>长按或点击下方按钮保存高清原图，直接分享至朋友圈 / 小红书</p>
              </div>
              <button
                type="button"
                className="luxury-poster-modal-close"
                aria-label="关闭预览"
                onClick={() => setPosterUrl(null)}
              >
                <X size={18} />
              </button>
            </div>

            <div className="luxury-poster-modal-preview">
              <img src={posterUrl} alt="玄途专属行程海报" />
            </div>

            <div className="luxury-poster-modal-actions">
              <a
                href={posterUrl}
                download={`玄途行程画卷-${plan.id.slice(-6)}.png`}
                className="luxury-share-btn-primary"
                style={{ textDecoration: 'none' }}
              >
                <Download size={15} />
                <span>保存高清海报</span>
              </a>
              <button
                type="button"
                className={`luxury-share-btn-ghost ${copiedCaption ? 'is-copied' : ''}`}
                onClick={handleCopyCaption}
              >
                {copiedCaption ? <Check size={14} /> : <Copy size={14} />}
                <span>{copiedCaption ? '配文已复制' : '复制晒图文案'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
