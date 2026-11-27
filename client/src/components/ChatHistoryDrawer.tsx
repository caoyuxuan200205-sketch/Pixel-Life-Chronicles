import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Brain,
  Check,
  Coins,
  Compass,
  MessageCircle,
  MessageSquarePlus,
  Pencil,
  Pin,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { getCurrentUser, PRESET_AVATARS } from '../store';
import { getAuthHeaders, getBackendBaseUrl } from '../lib/authHeaders';
import { formatCreditUnits, useCredits } from './CreditsCenter';
import './chatDrawer.css';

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

export interface UserMemoryItem {
  id: string;
  category: string;
  content: string;
  createdAt: number;
  updatedAt: number;
}

interface ChatHistoryDrawerProps {
  open: boolean;
  activeSessionId: string;
  sessions: ChatSessionSummary[];
  onClose: () => void;
  onSelectSession: (sessionId: string) => void;
  onNewChat: () => void;
  onRefreshSessions: (query?: string) => Promise<void>;
}

function groupLabelForTime(ts: number): '今天' | '近 7 天' | '更早' {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ts >= startOfToday) return '今天';
  if (ts >= startOfToday - 7 * 86400_000) return '近 7 天';
  return '更早';
}

export function ChatHistoryDrawer({
  open,
  activeSessionId,
  sessions,
  onClose,
  onSelectSession,
  onNewChat,
  onRefreshSessions,
}: ChatHistoryDrawerProps) {
  const navigate = useNavigate();
  const user = getCurrentUser();
  const { wallet, openCenter } = useCredits();

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'history' | 'memory'>('history');
  const [memories, setMemories] = useState<UserMemoryItem[]>([]);
  const [newMemoryText, setNewMemoryText] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');

  const loadMemories = async () => {
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(`${getBackendBaseUrl()}/api/chat/memories`, { headers });
      if (res.ok) {
        const data = await res.json();
        setMemories(Array.isArray(data.memories) ? data.memories : []);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (open) {
      void onRefreshSessions(searchQuery);
      void loadMemories();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      void onRefreshSessions(searchQuery);
    }, 180);
    return () => window.clearTimeout(t);
  }, [searchQuery, open]);

  const groupedSessions = useMemo(() => {
    const pinned = sessions.filter((s) => s.pinned);
    const unpinned = sessions.filter((s) => !s.pinned);
    const groups: Array<{ label: string; items: ChatSessionSummary[] }> = [];
    if (pinned.length > 0) groups.push({ label: '已置顶', items: pinned });

    const buckets: Record<'今天' | '近 7 天' | '更早', ChatSessionSummary[]> = {
      '今天': [],
      '近 7 天': [],
      '更早': [],
    };
    for (const s of unpinned) {
      buckets[groupLabelForTime(s.updatedAt)].push(s);
    }
    (['今天', '近 7 天', '更早'] as const).forEach((k) => {
      if (buckets[k].length > 0) groups.push({ label: k, items: buckets[k] });
    });
    return groups;
  }, [sessions]);

  const handleTogglePin = async (s: ChatSessionSummary) => {
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      await fetch(`${getBackendBaseUrl()}/api/chat/sessions/${s.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ pinned: !s.pinned }),
      });
      await onRefreshSessions(searchQuery);
    } catch {
      // ignore
    }
  };

  const handleSaveRename = async (sessionId: string) => {
    const next = editingTitle.trim();
    setEditingId(null);
    if (!next) return;
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      await fetch(`${getBackendBaseUrl()}/api/chat/sessions/${sessionId}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ title: next }),
      });
      await onRefreshSessions(searchQuery);
    } catch {
      // ignore
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      const headers = await getAuthHeaders();
      await fetch(`${getBackendBaseUrl()}/api/chat/sessions/${sessionId}`, {
        method: 'DELETE',
        headers,
      });
      await onRefreshSessions(searchQuery);
      if (sessionId === activeSessionId) {
        onNewChat();
      }
    } catch {
      // ignore
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    const content = newMemoryText.trim();
    if (content.length < 4) return;
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(`${getBackendBaseUrl()}/api/chat/memories`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ content, category: 'preference' }),
      });
      if (res.ok) {
        setNewMemoryText('');
        await loadMemories();
      }
    } catch {
      // ignore
    }
  };

  const handleDeleteMemory = async (memoryId: string) => {
    try {
      const headers = await getAuthHeaders();
      await fetch(`${getBackendBaseUrl()}/api/chat/memories/${memoryId}`, {
        method: 'DELETE',
        headers,
      });
      setMemories((prev) => prev.filter((m) => m.id !== memoryId));
    } catch {
      // ignore
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fw-drawer-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={onClose}
        >
          <motion.aside
            className="fw-drawer-panel"
            initial={{ x: '-100%' }}
            animate={{ x: 0 }}
            exit={{ x: '-100%' }}
            transition={{ type: 'spring', stiffness: 360, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            aria-label="历史对话与长期记忆侧边栏"
          >
            {/* Top Brand + Search */}
            <div className="fw-drawer-top">
              <div className="fw-drawer-brand">
                <Sparkles size={16} className="fw-drawer-gold" />
                <span>玄途 Agent</span>
              </div>
              <div className="fw-drawer-top-actions">
                <button
                  type="button"
                  className="fw-drawer-icon-btn"
                  onClick={() => {
                    setSearchOpen((v) => !v);
                    setViewMode('history');
                  }}
                  title="搜索历史对话"
                >
                  <Search size={15} />
                </button>
                <button type="button" className="fw-drawer-icon-btn" onClick={onClose} title="收起侧边栏">
                  <X size={15} />
                </button>
              </div>
            </div>

            {searchOpen && (
              <div className="fw-drawer-search">
                <Search size={13} className="fw-drawer-muted" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索历史对话关键词…"
                  autoFocus
                />
                {searchQuery && (
                  <button type="button" onClick={() => setSearchQuery('')} aria-label="清空搜索">
                    <X size={12} />
                  </button>
                )}
              </div>
            )}

            {/* Quick Actions (Doubao-style) */}
            <div className="fw-drawer-shortcuts">
              <button
                type="button"
                className="fw-drawer-shortcut primary"
                onClick={() => {
                  onNewChat();
                  onClose();
                }}
              >
                <MessageSquarePlus size={16} />
                <span>新对话</span>
              </button>

              <button
                type="button"
                className={`fw-drawer-shortcut ${viewMode === 'memory' ? 'active' : ''}`}
                onClick={() => setViewMode((v) => (v === 'memory' ? 'history' : 'memory'))}
              >
                <Brain size={16} />
                <span>长期记忆</span>
                <span className="fw-drawer-count-badge">{memories.length}</span>
              </button>

              <button
                type="button"
                className="fw-drawer-shortcut"
                onClick={() => {
                  onClose();
                  navigate('/planner');
                }}
              >
                <Compass size={16} />
                <span>深度多信仰规划</span>
              </button>
            </div>

            {/* Main Scrollable Body */}
            <div className="fw-drawer-scroll">
              {viewMode === 'memory' ? (
                <div className="fw-drawer-memory-view">
                  <div className="fw-drawer-section-head">
                    <span>AI 已记住的长期偏好</span>
                    <button type="button" className="fw-drawer-back-link" onClick={() => setViewMode('history')}>
                      返回对话
                    </button>
                  </div>
                  <p className="fw-drawer-memory-hint">
                    玄途会在聊天中自动提炼你的常驻地、同行伙伴与饮食/节奏偏好，新开对话也会记住；你可以随时手动补充或删除。
                  </p>
                  <form className="fw-drawer-memory-form" onSubmit={handleAddMemory}>
                    <input
                      type="text"
                      value={newMemoryText}
                      onChange={(e) => setNewMemoryText(e.target.value)}
                      placeholder="例如：常驻南京，伴侣在深圳，不吃辣"
                      maxLength={100}
                    />
                    <button type="submit" disabled={newMemoryText.trim().length < 4} title="添加记忆">
                      <Plus size={14} />
                    </button>
                  </form>

                  {memories.length === 0 ? (
                    <div className="fw-drawer-empty">还没有记录到长期偏好，多和我聊两句就会自动记住啦。</div>
                  ) : (
                    <div className="fw-drawer-memory-list">
                      {memories.map((m) => (
                        <div key={m.id} className="fw-drawer-memory-item">
                          <span>{m.content}</span>
                          <button
                            type="button"
                            onClick={() => void handleDeleteMemory(m.id)}
                            title="遗忘这条记忆"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="fw-drawer-history-view">
                  {groupedSessions.length === 0 ? (
                    <div className="fw-drawer-empty">
                      {searchQuery ? '没有找到匹配的历史对话' : '暂无历史对话，发一条消息即自动保存'}
                    </div>
                  ) : (
                    groupedSessions.map((group) => (
                      <div key={group.label} className="fw-drawer-group">
                        <div className="fw-drawer-section-head">
                          <span>{group.label}</span>
                        </div>
                        <div className="fw-drawer-list">
                          {group.items.map((s) => {
                            const isActive = s.id === activeSessionId;
                            const isEditing = editingId === s.id;
                            return (
                              <div
                                key={s.id}
                                className={`fw-drawer-item ${isActive ? 'active' : ''}`}
                                onClick={() => {
                                  if (isEditing) return;
                                  onSelectSession(s.id);
                                  onClose();
                                }}
                              >
                                <span className="fw-drawer-item-icon">
                                  {s.pinned ? <Pin size={13} className="fw-drawer-gold" /> : <MessageCircle size={13} />}
                                </span>

                                {isEditing ? (
                                  <div className="fw-drawer-rename-box" onClick={(e) => e.stopPropagation()}>
                                    <input
                                      type="text"
                                      value={editingTitle}
                                      onChange={(e) => setEditingTitle(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') void handleSaveRename(s.id);
                                        if (e.key === 'Escape') setEditingId(null);
                                      }}
                                      autoFocus
                                    />
                                    <button type="button" onClick={() => void handleSaveRename(s.id)}>
                                      <Check size={13} />
                                    </button>
                                  </div>
                                ) : (
                                  <span className="fw-drawer-item-title" title={s.title}>
                                    {s.title}
                                  </span>
                                )}

                                {!isEditing && (
                                  <div className="fw-drawer-item-actions" onClick={(e) => e.stopPropagation()}>
                                    <button
                                      type="button"
                                      onClick={() => void handleTogglePin(s)}
                                      title={s.pinned ? '取消置顶' : '置顶'}
                                    >
                                      <Pin size={12} />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingId(s.id);
                                        setEditingTitle(s.title);
                                      }}
                                      title="重命名"
                                    >
                                      <Pencil size={12} />
                                    </button>
                                    <button
                                      type="button"
                                      className="danger"
                                      onClick={() => void handleDeleteSession(s.id)}
                                      title="删除对话"
                                    >
                                      <Trash2 size={12} />
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Bottom User Bar (Doubao-style) */}
            <div className="fw-drawer-footer">
              <button
                type="button"
                className="fw-drawer-user"
                onClick={() => {
                  onClose();
                  navigate('/profile');
                }}
              >
                <img
                  src={user?.avatar || PRESET_AVATARS[0].url}
                  alt={user?.username || '用户'}
                  className="fw-drawer-user-avatar"
                />
                <span className="fw-drawer-user-name">{user?.username || '星途体验官'}</span>
              </button>
              <button
                type="button"
                className="fw-drawer-credits-chip"
                onClick={() => {
                  onClose();
                  openCenter('ledger');
                }}
                title="查看积分余额"
              >
                <Coins size={12} />
                <span>{wallet ? formatCreditUnits(wallet.totalUnits) : '—'}</span>
              </button>
            </div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
