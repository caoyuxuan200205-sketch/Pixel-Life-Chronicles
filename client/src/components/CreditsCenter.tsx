import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  CalendarCheck2,
  Check,
  Coins,
  Crown,
  Gift,
  History,
  Info,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Ticket,
  X,
  Zap,
} from 'lucide-react';
import { getCurrentUser } from '../store';
import { getAuthHeaders, getBackendBaseUrl } from '../lib/authHeaders';
import './credits.css';

export interface CreditPlan {
  id: string;
  category: 'pack' | 'subscription';
  name: string;
  priceYuan: number;
  firstMonthYuan?: number;
  credits: number;
  bonusCredits: number;
  validity: string;
  approxCalls: number;
  tagline: string;
  badge: string;
}

export interface CreditLedgerEntry {
  id: string;
  kind: string;
  deltaUnits: number;
  balanceAfterUnits: number;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  model: string | null;
  note: string;
  createdAt: number;
}

export interface CreditWallet {
  totalUnits: number;
  dailyUnits: number;
  monthlyUnits: number;
  permanentUnits: number;
  dailyDay: string | null;
  today: string;
  checkedInToday: boolean;
  planTier: string;
  monthlyExpiresAt: number | null;
  ledger: CreditLedgerEntry[];
  plans: CreditPlan[];
  rules: {
    tokensPerCredit: number;
    welcomeCredits: number;
    dailyCheckinCredits: number;
    reservePlanCredits: number;
    reserveChatCredits: number;
    reserveReadingCredits: number;
    standardCallTokens: number;
    standardCallCredits: number;
  };
}

export type CreditsTab = 'ledger' | 'plans' | 'rules';

interface CreditsContextValue {
  wallet: CreditWallet | null;
  loading: boolean;
  busy: boolean;
  error: string;
  modalOpen: boolean;
  activeTab: CreditsTab;
  setActiveTab: (tab: CreditsTab) => void;
  openCenter: (tab?: CreditsTab) => void;
  closeCenter: () => void;
  refresh: () => Promise<void>;
  checkin: () => Promise<void>;
  redeem: (code: string) => Promise<number>;
}

export function formatCreditUnits(units: number): string {
  return (units / 100).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatSignedCreditUnits(units: number): string {
  const prefix = units > 0 ? '+' : units < 0 ? '-' : '';
  return `${prefix}${formatCreditUnits(Math.abs(units))}`;
}

function formatLedgerTime(ts: number): string {
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

const CreditsContext = createContext<CreditsContextValue | null>(null);

export function CreditsProvider({ children }: { children: ReactNode }) {
  const [wallet, setWallet] = useState<CreditWallet | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<CreditsTab>('ledger');
  const seqRef = useRef(0);

  const refresh = useCallback(async () => {
    const user = getCurrentUser();
    const seq = ++seqRef.current;
    if (!user) {
      setWallet(null);
      setLoading(false);
      setError('');
      return;
    }
    setLoading(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(`${getBackendBaseUrl()}/api/credits/wallet`, { headers });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || '暂时无法读取积分余额');
      }
      const data = (await res.json()) as CreditWallet;
      if (seq === seqRef.current) {
        setWallet(data);
        setError('');
      }
    } catch (e: any) {
      if (seq === seqRef.current) {
        setError(e?.message || '暂时无法读取积分余额');
      }
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, []);

  const openCenter = useCallback(
    (tab: CreditsTab = 'ledger') => {
      setActiveTab(tab);
      setModalOpen(true);
      void refresh();
    },
    [refresh]
  );

  const closeCenter = useCallback(() => {
    setModalOpen(false);
  }, []);

  const checkin = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(`${getBackendBaseUrl()}/api/credits/checkin`, {
        method: 'POST',
        headers,
        body: '{}',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || '签到失败');
      if (body.wallet) setWallet(body.wallet);
      else await refresh();
    } catch (e: any) {
      setError(e?.message || '签到失败');
      throw e;
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const redeem = useCallback(
    async (code: string) => {
      setBusy(true);
      setError('');
      try {
        const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
        const res = await fetch(`${getBackendBaseUrl()}/api/credits/redeem`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ code }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || '兑换失败');
        if (body.wallet) setWallet(body.wallet);
        else await refresh();
        return Number(body.grantedUnits || 0);
      } catch (e: any) {
        setError(e?.message || '兑换失败');
        throw e;
      } finally {
        setBusy(false);
      }
    },
    [refresh]
  );

  useEffect(() => {
    void refresh();
    const onUpdated = () => void refresh();
    const onOpen = (evt: Event) => {
      const detail = (evt as CustomEvent<{ tab?: CreditsTab }>).detail;
      openCenter(detail?.tab || 'plans');
    };
    const onFocus = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('freeweek:credits-updated', onUpdated);
    window.addEventListener('freeweek:open-credits', onOpen);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('freeweek:credits-updated', onUpdated);
      window.removeEventListener('freeweek:open-credits', onOpen);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [refresh, openCenter]);

  return (
    <CreditsContext.Provider
      value={{
        wallet,
        loading,
        busy,
        error,
        modalOpen,
        activeTab,
        setActiveTab,
        openCenter,
        closeCenter,
        refresh,
        checkin,
        redeem,
      }}
    >
      {children}
      {modalOpen && <CreditsCenterModal />}
    </CreditsContext.Provider>
  );
}

export function useCredits() {
  const ctx = useContext(CreditsContext);
  if (!ctx) throw new Error('CreditsProvider missing');
  return ctx;
}

export function CreditsFloatingPill() {
  const { wallet, loading, openCenter } = useCredits();
  if (!getCurrentUser()) return null;

  const totalText = wallet ? formatCreditUnits(wallet.totalUnits) : loading ? '...' : '2,000.00';
  const canCheckin = wallet ? !wallet.checkedInToday : false;

  return (
    <button
      type="button"
      className="fw-credits-pill"
      onClick={() => openCenter('ledger')}
      title="查看 AI 积分余额与 Token 消耗明细"
    >
      <Coins size={14} className="fw-credits-pill-icon" />
      <span className="fw-credits-pill-value">{totalText}</span>
      {canCheckin && <span className="fw-credits-pill-checkin">可签到</span>}
    </button>
  );
}

function CreditsCenterModal() {
  const { wallet, loading, busy, error, activeTab, setActiveTab, closeCenter, refresh, checkin, redeem } = useCredits();
  const [code, setCode] = useState('');
  const [toast, setToast] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 3200);
  };

  const handleCheckin = async () => {
    try {
      await checkin();
      showToast('已领取今日签到 500.00 积分（当日有效）');
    } catch {
      // error displayed inline
    }
  };

  const handleRedeem = async (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    try {
      const units = await redeem(code.trim());
      setCode('');
      showToast(`兑换成功！已到账 +${formatCreditUnits(units)} 永久积分`);
    } catch {
      // error displayed inline
    }
  };

  const packs = (wallet?.plans || []).filter((p) => p.category === 'pack');
  const subs = (wallet?.plans || []).filter((p) => p.category === 'subscription');

  return (
    <div className="fw-credits-backdrop" onClick={closeCenter} role="dialog" aria-modal="true" aria-label="AI 积分中心">
      <div className="fw-credits-modal" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="fw-credits-header">
          <div className="fw-credits-title-wrap">
            <Sparkles size={16} className="fw-credits-gold" />
            <div>
              <h3>玄途 AI 积分中心</h3>
              <p>100 token = 1.00 积分 · 按量实扣 · 失败必退</p>
            </div>
          </div>
          <div className="fw-credits-header-actions">
            <button
              type="button"
              className="fw-credits-icon-btn"
              onClick={() => void refresh()}
              disabled={loading}
              title="刷新余额"
            >
              <RefreshCw size={14} className={loading ? 'fw-spin' : ''} />
            </button>
            <button type="button" className="fw-credits-icon-btn" onClick={closeCenter} title="关闭">
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Balance + Checkin */}
        <div className="fw-credits-summary">
          <div className="fw-credits-balance-card">
            <div className="fw-credits-balance-label">当前可用总积分</div>
            <div className="fw-credits-balance-num">
              {wallet ? formatCreditUnits(wallet.totalUnits) : '—'}
            </div>
            <div className="fw-credits-buckets">
              <div className="fw-credits-bucket">
                <span>今日签到</span>
                <strong>{wallet ? formatCreditUnits(wallet.dailyUnits) : '0.00'}</strong>
              </div>
              <div className="fw-credits-bucket">
                <span>月度订阅</span>
                <strong>{wallet ? formatCreditUnits(wallet.monthlyUnits) : '0.00'}</strong>
              </div>
              <div className="fw-credits-bucket">
                <span>永久积分</span>
                <strong>{wallet ? formatCreditUnits(wallet.permanentUnits) : '0.00'}</strong>
              </div>
            </div>
            <div className="fw-credits-order-tip">优先扣除：今日签到 → 月度订阅 → 永久积分</div>
          </div>

          <div className="fw-credits-checkin-card">
            <div className="fw-credits-checkin-info">
              <span className="fw-credits-checkin-badge">
                <CalendarCheck2 size={13} /> 每日签到
              </span>
              <strong>+500.00 积分</strong>
              <p>约 5 万 token · 当日 24:00 清零</p>
            </div>
            <button
              type="button"
              className={`fw-credits-checkin-btn ${wallet?.checkedInToday ? 'done' : ''}`}
              disabled={busy || Boolean(wallet?.checkedInToday)}
              onClick={handleCheckin}
            >
              {wallet?.checkedInToday ? (
                <>
                  <Check size={14} /> 今日已领
                </>
              ) : (
                <>
                  <Gift size={14} /> 立即领取
                </>
              )}
            </button>
          </div>
        </div>

        {(toast || error) && (
          <div className={`fw-credits-banner ${error ? 'error' : 'ok'}`}>
            {error || toast}
          </div>
        )}

        {/* Tabs */}
        <div className="fw-credits-tabs">
          <button
            type="button"
            className={`fw-credits-tab ${activeTab === 'ledger' ? 'active' : ''}`}
            onClick={() => setActiveTab('ledger')}
          >
            <History size={14} /> 积分明细
          </button>
          <button
            type="button"
            className={`fw-credits-tab ${activeTab === 'plans' ? 'active' : ''}`}
            onClick={() => setActiveTab('plans')}
          >
            <Crown size={14} /> 获取积分
          </button>
          <button
            type="button"
            className={`fw-credits-tab ${activeTab === 'rules' ? 'active' : ''}`}
            onClick={() => setActiveTab('rules')}
          >
            <Info size={14} /> 计费说明
          </button>
        </div>

        {/* Tab Body */}
        <div className="fw-credits-body">
          {activeTab === 'ledger' && (
            <div className="fw-credits-ledger">
              {!wallet || wallet.ledger.length === 0 ? (
                <div className="fw-credits-empty">暂无积分变动记录，完成首次 AI 对话或规划后将在此展示精确 Token 消耗。</div>
              ) : (
                wallet.ledger.map((item) => {
                  const positive = item.deltaUnits >= 0;
                  return (
                    <div key={item.id} className="fw-credits-ledger-row">
                      <div className="fw-credits-ledger-left">
                        <div className="fw-credits-ledger-note">{item.note}</div>
                        <div className="fw-credits-ledger-meta">
                          <span>{formatLedgerTime(item.createdAt)}</span>
                          {item.totalTokens !== null && (
                            <span>
                              {item.totalTokens.toLocaleString('zh-CN')} token
                              {item.promptTokens !== null && item.completionTokens !== null
                                ? `（入 ${item.promptTokens} / 出 ${item.completionTokens}）`
                                : ''}
                            </span>
                          )}
                          {item.model && <span className="fw-credits-model-tag">{item.model}</span>}
                        </div>
                      </div>
                      <div className="fw-credits-ledger-right">
                        <span className={`fw-credits-delta ${positive ? 'pos' : 'neg'}`}>
                          {formatSignedCreditUnits(item.deltaUnits)}
                        </span>
                        <span className="fw-credits-after">余额 {formatCreditUnits(item.balanceAfterUnits)}</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {activeTab === 'plans' && (
            <div className="fw-credits-plans">
              <form className="fw-credits-redeem" onSubmit={handleRedeem}>
                <div className="fw-credits-redeem-head">
                  <Ticket size={14} className="fw-credits-gold" />
                  <span>卡密 / 活动兑换码激活</span>
                </div>
                <div className="fw-credits-redeem-row">
                  <input
                    type="text"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="输入兑换码（如 XUANTU2026）"
                    maxLength={64}
                  />
                  <button type="submit" disabled={busy || !code.trim()}>
                    立即兑换
                  </button>
                </div>
              </form>

              <div className="fw-credits-section-label">永久加油包（永不过期 · ¥1 = 2,500 积分基准）</div>
              <div className="fw-credits-plan-grid">
                {packs.map((p) => (
                  <div key={p.id} className={`fw-credits-plan-card ${p.badge ? 'featured' : ''}`}>
                    {p.badge && <span className="fw-credits-plan-badge">{p.badge}</span>}
                    <div className="fw-credits-plan-name">{p.name}</div>
                    <div className="fw-credits-plan-credits">{p.credits.toLocaleString('zh-CN')} 积分</div>
                    <div className="fw-credits-plan-sub">{p.tagline}</div>
                    <div className="fw-credits-plan-foot">
                      <span className="fw-credits-plan-price">¥{p.priceYuan}</span>
                      <span className="fw-credits-plan-calls">约 {p.approxCalls} 次调用</span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="fw-credits-section-label">周期订阅（高频出行规划推荐）</div>
              <div className="fw-credits-plan-grid">
                {subs.map((p) => (
                  <div key={p.id} className="fw-credits-plan-card">
                    {p.badge && <span className="fw-credits-plan-badge">{p.badge}</span>}
                    <div className="fw-credits-plan-name">{p.name}</div>
                    <div className="fw-credits-plan-credits">{p.credits.toLocaleString('zh-CN')} 积分</div>
                    <div className="fw-credits-plan-sub">{p.tagline}</div>
                    <div className="fw-credits-plan-foot">
                      <span className="fw-credits-plan-price">
                        ¥{p.firstMonthYuan ?? p.priceYuan}
                        {p.firstMonthYuan ? <small> 首月</small> : ''}
                      </span>
                      <span className="fw-credits-plan-calls">{p.validity}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'rules' && (
            <div className="fw-credits-rules">
              <div className="fw-credits-rule-item">
                <Zap size={15} className="fw-credits-gold" />
                <div>
                  <strong>精确按 Token 计费：100 token = 1.00 积分</strong>
                  <p>1 token = 0.01 积分，底层以整数「厘」存储零浮点误差。标准 4,000 token 对话约消耗 40.00 积分。</p>
                </div>
              </div>
              <div className="fw-credits-rule-item">
                <Gift size={15} className="fw-credits-gold" />
                <div>
                  <strong>新用户注册礼：2,000.00 永久积分 + 每日签到 500.00 积分</strong>
                  <p>新账号自动到账 2,000.00 永久积分（对应 20 万 token）；每日签到可领 500.00 当日有效积分（北京时间次日 0 点清零）。</p>
                </div>
              </div>
              <div className="fw-credits-rule-item">
                <ShieldCheck size={15} className="fw-credits-gold" />
                <div>
                  <strong>预冻结 → 按实结算 → 失败全额必退</strong>
                  <p>AI 对话启动门槛 45.00 积分，AI 行程规划启动门槛 80.00 积分。请求结束后按模型返回真实 Token 多退少补；网络异常、超时或主动取消时原路全额退还。</p>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
