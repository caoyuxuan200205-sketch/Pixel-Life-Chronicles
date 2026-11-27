import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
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

export interface BaziProfileInfo {
  birthDate: string;
  birthTime: string;
  birthPlace: string;
}

export interface UpsertProfileInput {
  username?: string;
  email?: string;
  phone?: string;
  avatar?: string;
  beliefSystem?: 'bazi' | 'tarot' | 'mbti' | 'rational';
  homeCity?: string;
  baziInfo?: BaziProfileInfo | null;
  mbtiType?: string;
  rationalPriority?: 'rating' | 'value' | 'no_queue' | 'easy_walk';
  discoverable?: boolean;
}

export interface PublicLookupProfile {
  userId: string;
  shortCode: string;
  username: string;
  maskedContact: string;
  avatar: string;
  beliefSystem: 'bazi' | 'tarot' | 'mbti' | 'rational';
  homeCity: string;
  baziInfo?: BaziProfileInfo;
  mbtiType?: string;
  rationalPriority?: 'rating' | 'value' | 'no_queue' | 'easy_walk';
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '';
  const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return '';
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
}

function generateShortCode(userId: string, salt = 0): string {
  const hash = crypto.createHash('sha256').update(`${userId}:${salt}`).digest('hex');
  const num = (parseInt(hash.slice(0, 8), 16) % 900000) + 100000; // 6 digits: 100000-999999
  return `XT-${num}`;
}

class UserProfileService {
  private db: InstanceType<typeof DatabaseSync>;

  constructor() {
    const dataDir = path.resolve(__dirname, '..', '..', 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const dbPath = process.env.PROFILES_DB_PATH || path.join(dataDir, 'profiles.sqlite');
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_profiles (
        user_id TEXT PRIMARY KEY,
        short_code TEXT UNIQUE NOT NULL,
        username TEXT NOT NULL DEFAULT '星途旅人',
        email_lower TEXT,
        phone TEXT,
        avatar TEXT NOT NULL DEFAULT '/assets/avatars/wizard.webp',
        belief_system TEXT NOT NULL DEFAULT 'bazi',
        home_city TEXT NOT NULL DEFAULT '杭州',
        bazi_json TEXT,
        mbti_type TEXT,
        rational_priority TEXT,
        discoverable INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_user_profiles_email ON user_profiles(email_lower);
      CREATE INDEX IF NOT EXISTS idx_user_profiles_phone ON user_profiles(phone);
      CREATE INDEX IF NOT EXISTS idx_user_profiles_code ON user_profiles(short_code);
    `);
    console.log(`[Profiles] SQLite user directory ready at ${dbPath}`);
  }

  private allocateShortCode(userId: string): string {
    for (let salt = 0; salt < 10; salt++) {
      const code = generateShortCode(userId, salt);
      const exists = this.db.prepare('SELECT user_id FROM user_profiles WHERE short_code=?').get(code) as any;
      if (!exists || exists.user_id === userId) return code;
    }
    return `XT-${Math.floor(100000 + Math.random() * 900000)}`;
  }

  private rowToPublic(row: any): PublicLookupProfile {
    let baziInfo: BaziProfileInfo | undefined;
    if (row.bazi_json) {
      try {
        const parsed = JSON.parse(row.bazi_json);
        if (parsed && parsed.birthDate) baziInfo = parsed;
      } catch {
        baziInfo = undefined;
      }
    }
    const contactParts: string[] = [];
    if (row.email_lower) contactParts.push(maskEmail(row.email_lower));
    if (row.phone) contactParts.push(maskPhone(row.phone));

    return {
      userId: row.user_id,
      shortCode: row.short_code,
      username: row.username || '星途旅人',
      maskedContact: contactParts.filter(Boolean).join(' · '),
      avatar: row.avatar || '/assets/avatars/wizard.webp',
      beliefSystem: (['bazi', 'tarot', 'mbti', 'rational'].includes(row.belief_system) ? row.belief_system : 'bazi') as any,
      homeCity: row.home_city || '杭州',
      ...(baziInfo ? { baziInfo } : {}),
      ...(row.mbti_type ? { mbtiType: row.mbti_type } : {}),
      ...(row.rational_priority ? { rationalPriority: row.rational_priority } : {}),
    };
  }

  upsertProfile(userId: string, input: UpsertProfileInput) {
    const now = Date.now();
    const existing = this.db.prepare('SELECT * FROM user_profiles WHERE user_id=?').get(userId) as any;
    const shortCode = existing?.short_code || this.allocateShortCode(userId);

    const username = (input.username?.trim() || existing?.username || '星途旅人').slice(0, 40);
    const emailLower =
      input.email !== undefined
        ? (input.email.trim().toLowerCase().slice(0, 120) || null)
        : (existing?.email_lower || null);
    const phone =
      input.phone !== undefined
        ? (input.phone.replace(/\s+/g, '').slice(0, 24) || null)
        : (existing?.phone || null);

    // 限制头像长度避免写入超大字符串（支持预设路径或压缩后的 256×256 DataURL）
    const rawAvatar = input.avatar !== undefined ? input.avatar : existing?.avatar;
    const avatar =
      typeof rawAvatar === 'string' && rawAvatar.length > 0 && rawAvatar.length <= 120_000
        ? rawAvatar
        : '/assets/avatars/wizard.webp';

    const beliefSystem =
      input.beliefSystem && ['bazi', 'tarot', 'mbti', 'rational'].includes(input.beliefSystem)
        ? input.beliefSystem
        : (existing?.belief_system || 'bazi');
    const homeCity = (input.homeCity?.trim() || existing?.home_city || '杭州').slice(0, 30);
    const baziJson =
      input.baziInfo !== undefined
        ? (input.baziInfo ? JSON.stringify(input.baziInfo) : null)
        : (existing?.bazi_json || null);
    const mbtiType =
      input.mbtiType !== undefined
        ? (input.mbtiType?.trim().toUpperCase().slice(0, 8) || null)
        : (existing?.mbti_type || null);
    const rationalPriority =
      input.rationalPriority !== undefined
        ? (input.rationalPriority || null)
        : (existing?.rational_priority || null);
    const discoverable =
      input.discoverable !== undefined
        ? (input.discoverable ? 1 : 0)
        : (existing ? Number(existing.discoverable) : 1);

    if (existing) {
      this.db
        .prepare(
          `UPDATE user_profiles
           SET username=?, email_lower=?, phone=?, avatar=?, belief_system=?, home_city=?,
               bazi_json=?, mbti_type=?, rational_priority=?, discoverable=?, updated_at=?
           WHERE user_id=?`
        )
        .run(
          username,
          emailLower,
          phone,
          avatar,
          beliefSystem,
          homeCity,
          baziJson,
          mbtiType,
          rationalPriority,
          discoverable,
          now,
          userId
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO user_profiles(
             user_id, short_code, username, email_lower, phone, avatar, belief_system,
             home_city, bazi_json, mbti_type, rational_priority, discoverable, updated_at
           ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          userId,
          shortCode,
          username,
          emailLower,
          phone,
          avatar,
          beliefSystem,
          homeCity,
          baziJson,
          mbtiType,
          rationalPriority,
          discoverable,
          now
        );
    }

    const saved = this.db.prepare('SELECT * FROM user_profiles WHERE user_id=?').get(userId) as any;
    return {
      ...this.rowToPublic(saved),
      discoverable: Boolean(saved.discoverable),
      phone: saved.phone || '',
    };
  }

  getOwnProfile(userId: string) {
    const existing = this.db.prepare('SELECT * FROM user_profiles WHERE user_id=?').get(userId) as any;
    if (!existing) {
      return this.upsertProfile(userId, {});
    }
    return {
      ...this.rowToPublic(existing),
      discoverable: Boolean(existing.discoverable),
      phone: existing.phone || '',
    };
  }

  /**
   * 精确匹配查找已有用户（支持 星途ID XT-123456 / 6位数字 / user_id / 完整邮箱 / 完整手机号）
   * 不做模糊枚举，防止扫库
   */
  lookupExact(rawQuery: string, requesterUserId?: string | null): PublicLookupProfile | null {
    const q = (rawQuery || '').trim();
    if (q.length < 4 || q.length > 120) return null;

    const upper = q.toUpperCase();
    const normalizedCode = /^\d{6}$/.test(upper) ? `XT-${upper}` : upper;
    const lowerEmail = q.toLowerCase();
    const cleanPhone = q.replace(/[\s-]/g, '');

    const row = this.db
      .prepare(
        `SELECT * FROM user_profiles
         WHERE discoverable = 1
           AND (
             short_code = ?
             OR user_id = ?
             OR email_lower = ?
             OR phone = ?
           )
         LIMIT 1`
      )
      .get(normalizedCode, q, lowerEmail, cleanPhone) as any;

    if (!row) return null;
    if (requesterUserId && row.user_id === requesterUserId) {
      return this.rowToPublic(row);
    }
    return this.rowToPublic(row);
  }
}

export const userProfileService = new UserProfileService();
