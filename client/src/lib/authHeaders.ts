import { supabase } from './supabase';
import { getCurrentUser } from '../store';

/**
 * 统一构造请求身份头：
 * - 若有 Supabase 会话，携带 Authorization: Bearer <access_token>
 * - 同时携带 X-FreeWeek-User-Id 以兼容本地体验模式账户
 */
export async function getAuthHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...extra };
  const user = getCurrentUser();
  if (user?.id) {
    headers['X-FreeWeek-User-Id'] = user.id;
  }
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  } catch {
    // 本地模式或无云端会话时忽略
  }
  return headers;
}

export function getBackendBaseUrl(): string {
  return (import.meta.env.VITE_BACKEND_URL || window.location.origin).replace(/\/$/, '');
}
