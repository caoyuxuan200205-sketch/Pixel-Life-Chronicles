import { getAuthHeaders } from './authHeaders';

/**
 * 通用 SSE JSON 读取器
 * 从 SSE 流中读取数据，忽略 ping 心跳，提取最终 JSON 结果
 * 用于解决 Vercel 10s Serverless 超时问题
 */
export type ExecutionTraceStatus = 'running' | 'success' | 'warning' | 'error' | 'info';

export interface ExecutionTraceEvent {
  id: string;
  title: string;
  detail: string;
  status: ExecutionTraceStatus;
  timestamp: number;
}

export async function fetchSSEJSON<T = any>(
  url: string,
  options: RequestInit,
  onChunk?: (text: string) => void,
  onStatus?: (step: number) => void,
  onTrace?: (event: ExecutionTraceEvent) => void
): Promise<T> {
  const existingHeaders: Record<string, string> = {};
  if (options.headers instanceof Headers) {
    options.headers.forEach((v, k) => { existingHeaders[k] = v; });
  } else if (Array.isArray(options.headers)) {
    for (const [k, v] of options.headers) existingHeaders[k] = v;
  } else if (options.headers) {
    Object.assign(existingHeaders, options.headers);
  }

  const mergedHeaders = await getAuthHeaders(existingHeaders);
  const response = await fetch(url, { ...options, headers: mergedHeaders });

  if (!response.ok) {
    // 如果不是 SSE 流（比如直接返回了 JSON 错误），尝试解析 JSON
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const errData = await response.json();
      if (response.status === 402 && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('freeweek:open-credits', { detail: { tab: 'plans' } }));
      }
      throw new Error(errData.error || errData.message || `服务器返回错误: ${response.status}`);
    }
    throw new Error(`服务器返回错误: ${response.status}`);
  }

  const contentType = response.headers.get('content-type') || '';

  // 如果后端返回的是普通 JSON（本地开发或非流式降级），直接解析
  if (contentType.includes('application/json')) {
    return response.json();
  }

  // SSE 流式解析
  if (!response.body) {
    throw new Error('响应体为空');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || ''; // 保留不完整的最后一行

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6).trim();
        if (!data || data === '[DONE]') continue;

        let parsed: any;
        try {
          parsed = JSON.parse(data);
        } catch {
          // 忽略非 JSON 或不完整的数据行
          continue;
        }

        if (parsed.type === 'ping') continue; // 心跳，忽略

        if (parsed.type === 'status' && onStatus) {
          onStatus(parsed.step);
          continue;
        }

        if (parsed.type === 'trace' && parsed.event && onTrace) {
          onTrace(parsed.event as ExecutionTraceEvent);
          continue;
        }

        if (parsed.type === 'chunk' && onChunk) {
          onChunk(parsed.content);
          continue;
        }

        if (parsed.type === 'credits') {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('freeweek:credits-updated', { detail: parsed.data }));
          }
          continue;
        }

        if (parsed.type === 'error') {
          throw new Error(parsed.message || 'AI 调用失败');
        }

        if (parsed.type === 'result') {
          return parsed.data as T;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  throw new Error('SSE 流结束但未收到最终结果');
}
