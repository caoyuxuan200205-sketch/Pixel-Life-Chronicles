import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (path: string) => {
    exec: (sql: string) => void;
    prepare: (sql: string) => {
      get: (...params: any[]) => any;
      all: (...params: any[]) => any[];
      run: (...params: any[]) => any;
    };
  };
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// =====================================================================
// 核心计费常量（完全对齐《面试鱼塘》积分比例与额度）
// =====================================================================
export const UNITS_PER_CREDIT = 100; // 1 积分 = 100 厘 = 100 基础 token（1 token = 0.01 积分）
export const WELCOME_UNITS = 200_000; // 新用户注册礼：2,000.00 积分（永久有效）
export const DAILY_CHECKIN_UNITS = 50_000; // 每日签到：500.00 积分（当日有效，北京时间次日 0 点清零）

export const RESERVE_PLAN_UNITS = 8_000; // AI 行程规划预冻结门槛：80.00 积分
export const RESERVE_CHAT_UNITS = 4_500; // AI 对话预冻结门槛：45.00 积分
export const RESERVE_READING_UNITS = 3_000; // AI 占卜判词预冻结门槛：30.00 积分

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

export const CREDIT_PLANS: CreditPlan[] = [
  {
    id: 'pack_starter',
    category: 'pack',
    name: '尝鲜小包',
    priceYuan: 6,
    credits: 15000,
    bonusCredits: 0,
    validity: '永久有效',
    approxCalls: 375,
    tagline: '低门槛破冰，随时补充',
    badge: '',
  },
  {
    id: 'pack_standard',
    category: 'pack',
    name: '主推标准包',
    priceYuan: 18,
    credits: 50000,
    bonusCredits: 5000,
    validity: '永久有效',
    approxCalls: 1250,
    tagline: '含 45,000 + 额外加赠 5,000 积分',
    badge: '主推',
  },
  {
    id: 'pack_whale',
    category: 'pack',
    name: '星途狂欢包',
    priceYuan: 48,
    credits: 150000,
    bonusCredits: 30000,
    validity: '永久有效',
    approxCalls: 3750,
    tagline: '含 120,000 + 额外加赠 30,000 积分',
    badge: '超值',
  },
  {
    id: 'sub_pro_month',
    category: 'subscription',
    name: 'Pro 畅游月卡',
    priceYuan: 9.9,
    firstMonthYuan: 6.9,
    credits: 40000,
    bonusCredits: 0,
    validity: '当月有效',
    approxCalls: 1000,
    tagline: '每月发放 40,000 积分 · 首月特惠 ¥6.9',
    badge: '高频推荐',
  },
  {
    id: 'sub_pro_quarter',
    category: 'subscription',
    name: '漫游季卡（90 天）',
    priceYuan: 25,
    credits: 120000,
    bonusCredits: 0,
    validity: '按月发放 40,000',
    approxCalls: 3000,
    tagline: '覆盖完整出行季，折合 ¥8.3/月',
    badge: '季卡省 16%',
  },
];

export const CREDIT_RULES = {
  tokensPerCredit: 100,
  welcomeCredits: WELCOME_UNITS / UNITS_PER_CREDIT,
  dailyCheckinCredits: DAILY_CHECKIN_UNITS / UNITS_PER_CREDIT,
  reservePlanCredits: RESERVE_PLAN_UNITS / UNITS_PER_CREDIT,
  reserveChatCredits: RESERVE_CHAT_UNITS / UNITS_PER_CREDIT,
  reserveReadingCredits: RESERVE_READING_UNITS / UNITS_PER_CREDIT,
  standardCallTokens: 4000,
  standardCallCredits: 40,
};

export class CreditHttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, message: string, code = 'CREDIT_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function beijingDay(now = Date.now()): string {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
}

export function formatCredits(units: number): string {
  return (Math.max(0, Number(units) || 0) / UNITS_PER_CREDIT).toFixed(2);
}

export function modelMultiplier(model = ''): { input: number; output: number } {
  const normalized = String(model || '').toLowerCase();
  if (normalized.includes('gpt-4o') && !normalized.includes('mini')) return { input: 3, output: 3 };
  return { input: 1, output: 1 };
}

export interface TokenUsageInput {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
}

export function calculateUsageUnits(
  usage?: TokenUsageInput | null,
  model = '',
  fallbackChars = 0
): {
  units: number;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number;
  estimated: boolean;
} {
  const mult = modelMultiplier(model);
  const prompt = Number(usage?.prompt_tokens ?? usage?.input_tokens);
  const completion = Number(usage?.completion_tokens ?? usage?.output_tokens);
  const total = Number(usage?.total_tokens);

  if (Number.isFinite(prompt) && prompt >= 0 && Number.isFinite(completion) && completion >= 0 && prompt + completion > 0) {
    return {
      units: Math.max(1, Math.round(prompt * mult.input + completion * mult.output)),
      promptTokens: Math.round(prompt),
      completionTokens: Math.round(completion),
      totalTokens: Math.round(prompt + completion),
      estimated: false,
    };
  }
  if (Number.isFinite(total) && total > 0) {
    return {
      units: Math.max(1, Math.round(total * mult.input)),
      promptTokens: null,
      completionTokens: null,
      totalTokens: Math.round(total),
      estimated: false,
    };
  }
  const estimatedTokens = Math.max(100, Math.round((Number(fallbackChars) || 0) * 1.2));
  return {
    units: Math.max(1, Math.round(estimatedTokens * mult.input)),
    promptTokens: null,
    completionTokens: null,
    totalTokens: estimatedTokens,
    estimated: true,
  };
}

function parseRedeemCodes(raw = process.env.FREEWEEK_REDEEM_CODES || ''): Map<string, number> {
  const map = new Map<string, number>();
  // 默认内置一个测试/欢迎兑换码，方便快速演示（若 env 覆盖则一并加载）
  map.set('XUANTU2026', Math.round(1000 * UNITS_PER_CREDIT));

  if (!raw || typeof raw !== 'string') return map;
  const trimmed = raw.trim();
  if (!trimmed) return map;
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed);
      for (const [k, v] of Object.entries(obj)) {
        const credits = Number(v);
        if (k.trim() && Number.isFinite(credits) && credits > 0) {
          map.set(k.trim().toUpperCase(), Math.round(credits * UNITS_PER_CREDIT));
        }
      }
      return map;
    } catch {
      return map;
    }
  }
  for (const part of trimmed.split(',')) {
    const [code, val] = part.split(':').map((s) => s?.trim());
    const credits = Number(val);
    if (code && Number.isFinite(credits) && credits > 0) {
      map.set(code.toUpperCase(), Math.round(credits * UNITS_PER_CREDIT));
    }
  }
  return map;
}

interface WalletRow {
  user_id: string;
  permanent_units: number;
  monthly_units: number;
  monthly_expires_at: number | null;
  daily_units: number;
  daily_day: string | null;
  plan_tier: string;
  welcome_granted_at: number | null;
  updated_at: number;
}

interface ReservationRow {
  id: string;
  user_id: string;
  kind: string;
  label: string;
  reserved_units: number;
  from_daily: number;
  from_monthly: number;
  from_permanent: number;
  daily_day: string | null;
  status: string;
  created_at: number;
  settled_at: number | null;
}

export interface SettledCreditResult {
  chargedUnits: number;
  balanceAfterUnits: number;
  totalTokens: number;
  promptTokens: number | null;
  completionTokens: number | null;
  estimated: boolean;
}

class CreditsService {
  private db: InstanceType<typeof DatabaseSync>;
  private codeMap: Map<string, number>;

  constructor() {
    const dataDir = path.resolve(__dirname, '..', '..', 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const dbPath = process.env.CREDITS_DB_PATH || path.join(dataDir, 'credits.sqlite');
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.codeMap = parseRedeemCodes();

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS credit_wallets (
        user_id TEXT PRIMARY KEY,
        permanent_units INTEGER NOT NULL DEFAULT 0,
        monthly_units INTEGER NOT NULL DEFAULT 0,
        monthly_expires_at INTEGER,
        daily_units INTEGER NOT NULL DEFAULT 0,
        daily_day TEXT,
        plan_tier TEXT NOT NULL DEFAULT 'free',
        welcome_granted_at INTEGER,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS credit_reservations (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        reserved_units INTEGER NOT NULL,
        from_daily INTEGER NOT NULL DEFAULT 0,
        from_monthly INTEGER NOT NULL DEFAULT 0,
        from_permanent INTEGER NOT NULL DEFAULT 0,
        daily_day TEXT,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        settled_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS credit_reservations_user ON credit_reservations(user_id, status);
      CREATE TABLE IF NOT EXISTS credit_ledger (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        delta_units INTEGER NOT NULL,
        balance_after_units INTEGER NOT NULL,
        prompt_tokens INTEGER,
        completion_tokens INTEGER,
        total_tokens INTEGER,
        model TEXT,
        note TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS credit_ledger_recent ON credit_ledger(user_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS credit_redemptions (
        user_id TEXT NOT NULL,
        code TEXT NOT NULL,
        units INTEGER NOT NULL,
        redeemed_at INTEGER NOT NULL,
        PRIMARY KEY(user_id, code)
      );
    `);

    this.recoverPending();
    console.log(`[Credits] SQLite ledger ready at ${dbPath}`);
  }

  private totalOf(w: WalletRow): number {
    return (w.daily_units || 0) + (w.monthly_units || 0) + (w.permanent_units || 0);
  }

  private ensureAndNormalizeInTx(userId: string, now: number): { wallet: WalletRow; today: string } {
    const today = beijingDay(now);
    let w = this.db.prepare('SELECT * FROM credit_wallets WHERE user_id=?').get(userId) as unknown as WalletRow | undefined;
    if (!w) {
      this.db
        .prepare(
          `INSERT INTO credit_wallets(user_id,permanent_units,monthly_units,monthly_expires_at,daily_units,daily_day,plan_tier,welcome_granted_at,updated_at)
           VALUES(?,?,0,NULL,0,NULL,'free',?,?)`
        )
        .run(userId, WELCOME_UNITS, now, now);
      this.db
        .prepare(
          `INSERT INTO credit_ledger(id,user_id,kind,delta_units,balance_after_units,prompt_tokens,completion_tokens,total_tokens,model,note,created_at)
           VALUES(?,?,?,?,?,NULL,NULL,NULL,NULL,?,?)`
        )
        .run(randomUUID(), userId, 'welcome', WELCOME_UNITS, WELCOME_UNITS, '新用户注册见面礼（永久有效）', now);
      w = this.db.prepare('SELECT * FROM credit_wallets WHERE user_id=?').get(userId) as unknown as WalletRow;
    }

    let changed = false;
    if (w.daily_units > 0 && w.daily_day !== today) {
      w.daily_units = 0;
      changed = true;
    }
    if (w.monthly_units > 0 && w.monthly_expires_at && w.monthly_expires_at <= now) {
      w.monthly_units = 0;
      w.plan_tier = 'free';
      changed = true;
    }
    if (changed) {
      this.db
        .prepare('UPDATE credit_wallets SET daily_units=?, monthly_units=?, plan_tier=?, updated_at=? WHERE user_id=?')
        .run(w.daily_units, w.monthly_units, w.plan_tier, now, userId);
    }
    return { wallet: w, today };
  }

  private recoverPending(): void {
    const pending = this.db
      .prepare("SELECT * FROM credit_reservations WHERE status='pending'")
      .all() as unknown as ReservationRow[];
    if (!pending.length) return;
    const now = Date.now();
    const today = beijingDay(now);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of pending) {
        const w = this.db.prepare('SELECT * FROM credit_wallets WHERE user_id=?').get(r.user_id) as unknown as WalletRow | undefined;
        if (w) {
          const addDaily = r.daily_day === today && w.daily_day === today ? r.from_daily : 0;
          const addMonthly = !w.monthly_expires_at || w.monthly_expires_at > now ? r.from_monthly : 0;
          this.db
            .prepare(
              'UPDATE credit_wallets SET daily_units=daily_units+?, monthly_units=monthly_units+?, permanent_units=permanent_units+?, updated_at=? WHERE user_id=?'
            )
            .run(addDaily, addMonthly, r.from_permanent, now, r.user_id);
        }
        this.db.prepare("UPDATE credit_reservations SET status='refunded', settled_at=? WHERE id=?").run(now, r.id);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  ensureWelcomeWallet(userId: string): void {
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.ensureAndNormalizeInTx(userId, now);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  getWallet(userId: string) {
    const now = Date.now();
    let wallet: WalletRow;
    let today: string;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      ({ wallet, today } = this.ensureAndNormalizeInTx(userId, now));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    const ledgerRows = this.db
      .prepare(
        `SELECT id, kind, delta_units, balance_after_units, prompt_tokens, completion_tokens, total_tokens, model, note, created_at
         FROM credit_ledger WHERE user_id=? ORDER BY created_at DESC, rowid DESC LIMIT 50`
      )
      .all(userId) as any[];

    const ledger = ledgerRows.map((row) => ({
      id: row.id,
      kind: row.kind,
      deltaUnits: Number(row.delta_units),
      balanceAfterUnits: Number(row.balance_after_units),
      promptTokens: row.prompt_tokens === null ? null : Number(row.prompt_tokens),
      completionTokens: row.completion_tokens === null ? null : Number(row.completion_tokens),
      totalTokens: row.total_tokens === null ? null : Number(row.total_tokens),
      model: row.model || null,
      note: row.note,
      createdAt: Number(row.created_at),
    }));

    return {
      totalUnits: this.totalOf(wallet),
      dailyUnits: wallet.daily_units,
      monthlyUnits: wallet.monthly_units,
      permanentUnits: wallet.permanent_units,
      dailyDay: wallet.daily_day,
      today,
      checkedInToday: wallet.daily_day === today,
      planTier: wallet.plan_tier,
      monthlyExpiresAt: wallet.monthly_expires_at,
      ledger,
      plans: CREDIT_PLANS,
      rules: CREDIT_RULES,
    };
  }

  checkin(userId: string) {
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const { wallet, today } = this.ensureAndNormalizeInTx(userId, now);
      if (wallet.daily_day === today) {
        this.db.exec('ROLLBACK');
        throw new CreditHttpError(409, '今天已经领取过 500.00 签到积分了，明天再来吧。', 'ALREADY_CHECKED_IN');
      }
      const nextDaily = DAILY_CHECKIN_UNITS;
      const nextTotal = nextDaily + wallet.monthly_units + wallet.permanent_units;
      this.db
        .prepare('UPDATE credit_wallets SET daily_units=?, daily_day=?, updated_at=? WHERE user_id=?')
        .run(nextDaily, today, now, userId);
      this.db
        .prepare(
          `INSERT INTO credit_ledger(id,user_id,kind,delta_units,balance_after_units,prompt_tokens,completion_tokens,total_tokens,model,note,created_at)
           VALUES(?,?,?,?,?,NULL,NULL,NULL,NULL,?,?)`
        )
        .run(randomUUID(), userId, 'checkin', DAILY_CHECKIN_UNITS, nextTotal, `每日签到奖励（${today} 当日有效）`, now);
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
    return { grantedUnits: DAILY_CHECKIN_UNITS, wallet: this.getWallet(userId) };
  }

  reserve(userId: string, { amountUnits, kind, label = 'AI 调用' }: { amountUnits: number; kind: string; label?: string }) {
    const units = Math.max(1, Math.round(Number(amountUnits) || 0));
    const now = Date.now();
    const id = randomUUID();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const { wallet, today } = this.ensureAndNormalizeInTx(userId, now);
      const available = this.totalOf(wallet);
      if (available < units) {
        this.db.exec('ROLLBACK');
        throw new CreditHttpError(
          402,
          `AI 积分不足（当前余额 ${formatCredits(available)}，至少需要 ${formatCredits(units)} 积分）。可前往积分中心领取每日签到或补充积分。`,
          'INSUFFICIENT_CREDITS'
        );
      }
      let remaining = units;
      const fromDaily = Math.min(wallet.daily_units, remaining);
      remaining -= fromDaily;
      const fromMonthly = Math.min(wallet.monthly_units, remaining);
      remaining -= fromMonthly;
      const fromPermanent = Math.min(wallet.permanent_units, remaining);

      this.db
        .prepare(
          'UPDATE credit_wallets SET daily_units=daily_units-?, monthly_units=monthly_units-?, permanent_units=permanent_units-?, updated_at=? WHERE user_id=?'
        )
        .run(fromDaily, fromMonthly, fromPermanent, now, userId);
      this.db
        .prepare(
          `INSERT INTO credit_reservations(id,user_id,kind,label,reserved_units,from_daily,from_monthly,from_permanent,daily_day,status,created_at,settled_at)
           VALUES(?,?,?,?,?,?,?,?,?,'pending',?,NULL)`
        )
        .run(id, userId, kind, label, units, fromDaily, fromMonthly, fromPermanent, today, now);
      this.db.exec('COMMIT');
      return {
        id,
        reservedUnits: units,
        balanceAfterReserveUnits: available - units,
      };
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
  }

  settle(
    reservationId: string,
    { usage, model = '', fallbackChars = 0, note = '' }: { usage?: TokenUsageInput | null; model?: string; fallbackChars?: number; note?: string } = {}
  ): SettledCreditResult | null {
    const now = Date.now();
    const calc = calculateUsageUnits(usage, model, fallbackChars);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = this.db.prepare('SELECT * FROM credit_reservations WHERE id=?').get(reservationId) as unknown as ReservationRow | undefined;
      if (!r || r.status !== 'pending') {
        this.db.exec('COMMIT');
        return null;
      }
      const { wallet, today } = this.ensureAndNormalizeInTx(r.user_id, now);
      let chargedUnits = calc.units;

      if (chargedUnits <= r.reserved_units) {
        // 多退：按逆优先级退回 永久 → 月度 → 今日签到
        let toReturn = r.reserved_units - chargedUnits;
        const retPermanent = Math.min(r.from_permanent, toReturn);
        toReturn -= retPermanent;
        const retMonthly = Math.min(r.from_monthly, toReturn);
        toReturn -= retMonthly;
        const retDaily = r.daily_day === today && wallet.daily_day === today ? Math.min(r.from_daily, toReturn) : 0;
        const addMonthly = !wallet.monthly_expires_at || wallet.monthly_expires_at > now ? retMonthly : 0;
        wallet.permanent_units += retPermanent;
        wallet.monthly_units += addMonthly;
        wallet.daily_units += retDaily;
      } else {
        // 少补：按正优先级补扣 今日签到 → 月度 → 永久（以剩余余额为上限）
        let extra = chargedUnits - r.reserved_units;
        const exDaily = Math.min(wallet.daily_units, extra);
        extra -= exDaily;
        const exMonthly = Math.min(wallet.monthly_units, extra);
        extra -= exMonthly;
        const exPermanent = Math.min(wallet.permanent_units, extra);
        extra -= exPermanent;
        wallet.daily_units -= exDaily;
        wallet.monthly_units -= exMonthly;
        wallet.permanent_units -= exPermanent;
        chargedUnits = r.reserved_units + exDaily + exMonthly + exPermanent;
      }

      const balanceAfter = this.totalOf(wallet);
      this.db
        .prepare('UPDATE credit_wallets SET daily_units=?, monthly_units=?, permanent_units=?, updated_at=? WHERE user_id=?')
        .run(wallet.daily_units, wallet.monthly_units, wallet.permanent_units, now, r.user_id);
      this.db.prepare("UPDATE credit_reservations SET status='settled', settled_at=? WHERE id=?").run(now, reservationId);
      this.db
        .prepare(
          `INSERT INTO credit_ledger(id,user_id,kind,delta_units,balance_after_units,prompt_tokens,completion_tokens,total_tokens,model,note,created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          randomUUID(),
          r.user_id,
          r.kind,
          -chargedUnits,
          balanceAfter,
          calc.promptTokens,
          calc.completionTokens,
          calc.totalTokens,
          model || null,
          note || r.label,
          now
        );
      this.db.exec('COMMIT');
      return {
        chargedUnits,
        balanceAfterUnits: balanceAfter,
        totalTokens: calc.totalTokens,
        promptTokens: calc.promptTokens,
        completionTokens: calc.completionTokens,
        estimated: calc.estimated,
      };
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
  }

  refund(reservationId?: string | null): boolean {
    if (!reservationId) return false;
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = this.db.prepare('SELECT * FROM credit_reservations WHERE id=?').get(reservationId) as unknown as ReservationRow | undefined;
      if (!r || r.status !== 'pending') {
        this.db.exec('COMMIT');
        return false;
      }
      const { wallet, today } = this.ensureAndNormalizeInTx(r.user_id, now);
      const addDaily = r.daily_day === today && wallet.daily_day === today ? r.from_daily : 0;
      const addMonthly = !wallet.monthly_expires_at || wallet.monthly_expires_at > now ? r.from_monthly : 0;
      this.db
        .prepare(
          'UPDATE credit_wallets SET daily_units=daily_units+?, monthly_units=monthly_units+?, permanent_units=permanent_units+?, updated_at=? WHERE user_id=?'
        )
        .run(addDaily, addMonthly, r.from_permanent, now, r.user_id);
      this.db.prepare("UPDATE credit_reservations SET status='refunded', settled_at=? WHERE id=?").run(now, reservationId);
      this.db.exec('COMMIT');
      return true;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
  }

  redeem(userId: string, rawCode: string) {
    const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    if (!code || code.length > 64) {
      throw new CreditHttpError(422, '请输入有效的兑换码。', 'INVALID_CODE');
    }
    const units = this.codeMap.get(code);
    if (!units) {
      throw new CreditHttpError(404, '兑换码无效或已过期，请核对后重试。', 'CODE_NOT_FOUND');
    }
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const already = this.db.prepare('SELECT 1 FROM credit_redemptions WHERE user_id=? AND code=?').get(userId, code);
      if (already) {
        this.db.exec('ROLLBACK');
        throw new CreditHttpError(409, '该兑换码你已经使用过了。', 'CODE_ALREADY_USED');
      }
      const { wallet } = this.ensureAndNormalizeInTx(userId, now);
      const nextPermanent = wallet.permanent_units + units;
      const nextTotal = wallet.daily_units + wallet.monthly_units + nextPermanent;
      this.db.prepare('INSERT INTO credit_redemptions VALUES(?,?,?,?)').run(userId, code, units, now);
      this.db.prepare('UPDATE credit_wallets SET permanent_units=?, updated_at=? WHERE user_id=?').run(nextPermanent, now, userId);
      this.db
        .prepare(
          `INSERT INTO credit_ledger(id,user_id,kind,delta_units,balance_after_units,prompt_tokens,completion_tokens,total_tokens,model,note,created_at)
           VALUES(?,?,?,?,?,NULL,NULL,NULL,NULL,?,?)`
        )
        .run(randomUUID(), userId, 'redeem', units, nextTotal, `兑换码激活（${code}）`, now);
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
    return { grantedUnits: units, wallet: this.getWallet(userId) };
  }
}

export const creditsService = new CreditsService();
