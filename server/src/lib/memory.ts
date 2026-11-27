import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { getRouterModel } from './llm.js';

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

export interface StoredChatMessage {
  role: 'user' | 'assistant';
  content: string;
  imageDataUrl?: string;
  timestamp?: string;
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  city: string;
  preview: string;
  pinned: boolean;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ChatSessionDetail extends ChatSessionSummary {
  messages: StoredChatMessage[];
}

export interface UserMemoryItem {
  id: string;
  category: string;
  content: string;
  createdAt: number;
  updatedAt: number;
}

function generateSessionTitle(messages: StoredChatMessage[]): string {
  const firstUser = messages.find((m) => m.role === 'user' && m.content?.trim());
  if (!firstUser) return '新对话';
  const cleaned = firstUser.content
    .replace(/\s+/g, ' ')
    .replace(/^(请帮我|帮我|请问|我想|想要|麻烦你?)/, '')
    .trim();
  if (!cleaned) return '图片探索对话';
  return cleaned.length > 22 ? `${cleaned.slice(0, 22)}…` : cleaned;
}

function extractPreview(messages: StoredChatMessage[]): string {
  const last = [...messages].reverse().find((m) => m.content?.trim());
  if (!last) return '';
  const cleaned = last.content
    .replace(/<[a-z_]+>[\s\S]*?<\/[a-z_]+>/gi, '')
    .replace(/[#*`>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 60);
}

class ChatMemoryService {
  private db: InstanceType<typeof DatabaseSync>;

  constructor() {
    const dataDir = path.resolve(__dirname, '..', '..', 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const dbPath = process.env.MEMORY_DB_PATH || path.join(dataDir, 'memory.sqlite');
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS chat_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        city TEXT NOT NULL DEFAULT '杭州',
        preview TEXT NOT NULL DEFAULT '',
        pinned INTEGER NOT NULL DEFAULT 0,
        message_count INTEGER NOT NULL DEFAULT 0,
        messages_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS chat_sessions_user_recent
        ON chat_sessions(user_id, pinned DESC, updated_at DESC);

      CREATE TABLE IF NOT EXISTS user_memories (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'preference',
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS user_memories_user
        ON user_memories(user_id, updated_at DESC);
    `);

    console.log(`[Memory] SQLite sessions & long-term memory ready at ${dbPath}`);
  }

  listSessions(userId: string, query = ''): ChatSessionSummary[] {
    const q = query.trim();
    const rows = q
      ? (this.db
          .prepare(
            `SELECT id, title, city, preview, pinned, message_count, created_at, updated_at
             FROM chat_sessions
             WHERE user_id=? AND (title LIKE ? OR preview LIKE ?)
             ORDER BY pinned DESC, updated_at DESC LIMIT 60`
          )
          .all(userId, `%${q}%`, `%${q}%`) as any[])
      : (this.db
          .prepare(
            `SELECT id, title, city, preview, pinned, message_count, created_at, updated_at
             FROM chat_sessions
             WHERE user_id=?
             ORDER BY pinned DESC, updated_at DESC LIMIT 60`
          )
          .all(userId) as any[]);

    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      city: r.city,
      preview: r.preview,
      pinned: Boolean(r.pinned),
      messageCount: Number(r.message_count || 0),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }));
  }

  getSession(userId: string, sessionId: string): ChatSessionDetail | null {
    const r = this.db
      .prepare('SELECT * FROM chat_sessions WHERE id=? AND user_id=?')
      .get(sessionId, userId) as any;
    if (!r) return null;
    let messages: StoredChatMessage[] = [];
    try {
      const parsed = JSON.parse(r.messages_json || '[]');
      if (Array.isArray(parsed)) messages = parsed;
    } catch {
      messages = [];
    }
    return {
      id: r.id,
      title: r.title,
      city: r.city,
      preview: r.preview,
      pinned: Boolean(r.pinned),
      messageCount: Number(r.message_count || messages.length),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
      messages,
    };
  }

  upsertSession(
    userId: string,
    payload: {
      id?: string;
      title?: string;
      city?: string;
      messages: StoredChatMessage[];
    }
  ): ChatSessionSummary {
    const now = Date.now();
    // 持久化时不保存超大 base64 图片本体（避免 SQLite 膨胀），仅保留文本内容与时间戳
    const sanitizedMessages: StoredChatMessage[] = (Array.isArray(payload.messages) ? payload.messages : [])
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
      .slice(-60)
      .map((m) => ({
        role: m.role,
        content: typeof m.content === 'string' ? m.content.slice(0, 8000) : '',
        ...(m.timestamp ? { timestamp: m.timestamp } : {}),
      }));

    const id = (payload.id && /^[a-zA-Z0-9_-]{4,80}$/.test(payload.id)) ? payload.id : `sess_${randomUUID()}`;
    const existing = this.db
      .prepare('SELECT id, title, pinned, created_at FROM chat_sessions WHERE id=? AND user_id=?')
      .get(id, userId) as any;

    const city = (payload.city || '杭州').slice(0, 30);
    const preview = extractPreview(sanitizedMessages);
    const title =
      (payload.title && payload.title.trim().slice(0, 60)) ||
      (existing?.title && existing.title !== '新对话' ? existing.title : generateSessionTitle(sanitizedMessages));

    if (existing) {
      this.db
        .prepare(
          `UPDATE chat_sessions
           SET title=?, city=?, preview=?, message_count=?, messages_json=?, updated_at=?
           WHERE id=? AND user_id=?`
        )
        .run(title, city, preview, sanitizedMessages.length, JSON.stringify(sanitizedMessages), now, id, userId);
      return {
        id,
        title,
        city,
        preview,
        pinned: Boolean(existing.pinned),
        messageCount: sanitizedMessages.length,
        createdAt: Number(existing.created_at),
        updatedAt: now,
      };
    }

    this.db
      .prepare(
        `INSERT INTO chat_sessions(id, user_id, title, city, preview, pinned, message_count, messages_json, created_at, updated_at)
         VALUES(?,?,?,?,?,0,?,?,?,?)`
      )
      .run(id, userId, title, city, preview, sanitizedMessages.length, JSON.stringify(sanitizedMessages), now, now);

    return {
      id,
      title,
      city,
      preview,
      pinned: false,
      messageCount: sanitizedMessages.length,
      createdAt: now,
      updatedAt: now,
    };
  }

  updateSessionMeta(
    userId: string,
    sessionId: string,
    updates: { title?: string; pinned?: boolean }
  ): ChatSessionSummary | null {
    const existing = this.db
      .prepare('SELECT * FROM chat_sessions WHERE id=? AND user_id=?')
      .get(sessionId, userId) as any;
    if (!existing) return null;

    const nextTitle =
      typeof updates.title === 'string' && updates.title.trim()
        ? updates.title.trim().slice(0, 60)
        : existing.title;
    const nextPinned = typeof updates.pinned === 'boolean' ? (updates.pinned ? 1 : 0) : existing.pinned;
    const now = Date.now();

    this.db
      .prepare('UPDATE chat_sessions SET title=?, pinned=?, updated_at=? WHERE id=? AND user_id=?')
      .run(nextTitle, nextPinned, now, sessionId, userId);

    return {
      id: existing.id,
      title: nextTitle,
      city: existing.city,
      preview: existing.preview,
      pinned: Boolean(nextPinned),
      messageCount: Number(existing.message_count || 0),
      createdAt: Number(existing.created_at),
      updatedAt: now,
    };
  }

  deleteSession(userId: string, sessionId: string): boolean {
    const res = this.db.prepare('DELETE FROM chat_sessions WHERE id=? AND user_id=?').run(sessionId, userId);
    return Number(res?.changes || 0) > 0;
  }

  // =====================================================================
  // 跨会话长期记忆（对标 ChatGPT Memory / 豆包长期记忆）
  // =====================================================================
  listMemories(userId: string): UserMemoryItem[] {
    const rows = this.db
      .prepare('SELECT id, category, content, created_at, updated_at FROM user_memories WHERE user_id=? ORDER BY updated_at DESC LIMIT 30')
      .all(userId) as any[];
    return rows.map((r) => ({
      id: r.id,
      category: r.category,
      content: r.content,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }));
  }

  addMemory(userId: string, content: string, category = 'preference'): UserMemoryItem | null {
    const cleaned = content.trim().slice(0, 120);
    if (cleaned.length < 4) return null;

    const existing = this.listMemories(userId);
    // 简单去重：若已有高度重复记忆则更新时间即可
    const dup = existing.find((m) => m.content === cleaned || m.content.includes(cleaned) || cleaned.includes(m.content));
    const now = Date.now();
    if (dup) {
      this.db.prepare('UPDATE user_memories SET content=?, updated_at=? WHERE id=?').run(cleaned.length >= dup.content.length ? cleaned : dup.content, now, dup.id);
      return { ...dup, content: cleaned.length >= dup.content.length ? cleaned : dup.content, updatedAt: now };
    }

    const id = `mem_${randomUUID()}`;
    this.db
      .prepare('INSERT INTO user_memories(id, user_id, category, content, created_at, updated_at) VALUES(?,?,?,?,?,?)')
      .run(id, userId, category.slice(0, 24), cleaned, now, now);

    // 每位用户最多保留 25 条精选长期记忆，超限时淘汰最旧的一条
    if (existing.length >= 25) {
      const oldest = existing[existing.length - 1];
      if (oldest) {
        this.db.prepare('DELETE FROM user_memories WHERE id=?').run(oldest.id);
      }
    }
    return { id, category, content: cleaned, createdAt: now, updatedAt: now };
  }

  deleteMemory(userId: string, memoryId: string): boolean {
    const res = this.db.prepare('DELETE FROM user_memories WHERE id=? AND user_id=?').run(memoryId, userId);
    return Number(res?.changes || 0) > 0;
  }

  /**
   * 异步后台提炼用户的长期偏好/事实（不阻塞当前对话返回）
   */
  async extractAndSaveMemoriesAsync(userId: string, userMessage: string): Promise<void> {
    const text = (userMessage || '').trim();
    if (text.length < 6) return;
    // 仅当包含典型个人长期信息线索时才调用轻量模型提炼，省 Token 且精准
    const hasPersonalCue =
      /我(在|住|从|喜欢|不喜欢|不吃|忌口|偏好|习惯|对象|伴侣|男朋友|女朋友|老公|老婆|爸爸|妈妈|父母|家里|预算|平时|一般|属于|是)|MBTI|INFP|INTJ|ENFP|ENTP|ISFJ|ISTJ|素食|不吃辣|怕冷|怕热/i.test(
        text
      );
    if (!hasPersonalCue) return;

    try {
      const existing = this.listMemories(userId);
      const existingSummary = existing.map((m) => `- ${m.content}`).join('\n') || '（暂无）';
      const llm = getRouterModel();
      const res = await llm.invoke([
        {
          role: 'system',
          content: `你是用户长期记忆提炼器。请从用户的这句话中，提取**值得跨会话长期记住的稳定个人事实或偏好**（例如：常驻城市、伴侣/家人所在城市、饮食忌口、出行节奏偏好、预算习惯、性格/信仰偏好）。
不要记录一次性临时指令（如“帮我查明天车票”）。若没有值得长期记住的新事实，返回空数组 []。

已有记忆（勿重复提取）：
${existingSummary}

只返回严格 JSON：{"memories":[{"category":"city|companion|diet|style|belief","content":"简短中文事实（15字以内）"}]}`,
        },
        { role: 'user', content: text.slice(0, 600) },
      ]);
      const raw = typeof res.content === 'string' ? res.content : '';
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (!jsonMatch) return;
      const parsed = JSON.parse(jsonMatch[0]);
      if (Array.isArray(parsed?.memories)) {
        for (const item of parsed.memories.slice(0, 3)) {
          if (item && typeof item.content === 'string') {
            this.addMemory(userId, item.content, typeof item.category === 'string' ? item.category : 'preference');
          }
        }
      }
    } catch (err: any) {
      console.warn('[Memory] Background extraction skipped:', err?.message || err);
    }
  }
}

export const chatMemoryService = new ChatMemoryService();
