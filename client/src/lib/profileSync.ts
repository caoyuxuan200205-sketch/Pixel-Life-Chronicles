import { getCurrentUser, saveCurrentUser, type BeliefSystem, type User } from '../store';
import { getAuthHeaders, getBackendBaseUrl } from './authHeaders';

export interface LookedUpUser {
  userId: string;
  shortCode: string;
  username: string;
  maskedContact: string;
  avatar: string;
  beliefSystem: BeliefSystem;
  homeCity: string;
  baziInfo?: {
    birthDate: string;
    birthTime: string;
    birthPlace: string;
  };
  mbtiType?: string;
  rationalPriority?: 'rating' | 'value' | 'no_queue' | 'easy_walk';
}

/**
 * 将当前用户档案同步到后端目录，并返回包含专属星途 ID（XT-XXXXXX）的最新档案
 */
export async function syncUserProfileToServer(user?: User | null): Promise<{ shortCode?: string; discoverable?: boolean } | null> {
  const target = user || getCurrentUser();
  if (!target?.id) return null;
  try {
    const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
    const res = await fetch(`${getBackendBaseUrl()}/api/users/profile`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        username: target.username,
        email: target.email || '',
        phone: target.phone || '',
        avatar: target.avatar || '/assets/avatars/wizard.webp',
        beliefSystem: target.beliefSystem || target.divinationPreference || 'bazi',
        homeCity: target.homeCity || target.baziInfo?.birthPlace || '杭州',
        baziInfo: target.baziInfo || null,
        mbtiType: target.mbtiType || '',
        rationalPriority: target.rationalPriority || '',
        discoverable: target.discoverable !== false,
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.shortCode && target.shortCode !== data.shortCode) {
      saveCurrentUser({
        ...target,
        shortCode: data.shortCode,
        discoverable: data.discoverable !== false,
      });
    }
    return data;
  } catch {
    return null;
  }
}

export async function lookupExistingUser(query: string): Promise<LookedUpUser> {
  const headers = await getAuthHeaders();
  const res = await fetch(`${getBackendBaseUrl()}/api/users/lookup?q=${encodeURIComponent(query.trim())}`, {
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || '未找到匹配的用户');
  }
  return data.user as LookedUpUser;
}
