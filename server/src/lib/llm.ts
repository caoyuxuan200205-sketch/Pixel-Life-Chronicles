import { ChatOpenAI } from "@langchain/openai";
import type { Runnable } from "@langchain/core/runnables";

export interface AIConfig {
  provider: 'moyu' | 'qwen' | 'doubao' | 'none';
  apiKey: string;
  baseUrl: string;
  modelId: string;
  isQwen: boolean;
}

let cachedChatModel: Runnable | null = null;
let cachedRouterModel: Runnable | null = null;

function hasValidKey(key?: string): key is string {
  const trimmed = (key || '').trim();
  return Boolean(trimmed && !trimmed.startsWith('YOUR_'));
}

function getMoyuConfig(): AIConfig | null {
  if (!hasValidKey(process.env.MOYU_API_KEY)) return null;
  return {
    provider: 'moyu',
    apiKey: process.env.MOYU_API_KEY.trim(),
    baseUrl: (process.env.MOYU_BASE_URL || 'https://www.moyu.cn/v1').trim(),
    modelId: (process.env.MOYU_MODEL || 'DeepSeek-V4.1-flash').trim(),
    isQwen: false,
  };
}

function getQwenConfig(role: 'chat' | 'router' = 'chat'): AIConfig | null {
  if (!hasValidKey(process.env.QWEN_API_KEY)) return null;
  const modelId = role === 'router'
    ? (process.env.QWEN_ROUTER_MODEL || 'Qwen/Qwen3-8B').trim()
    : (process.env.QWEN_MODEL || 'Qwen/Qwen3.5-35B-A3B').trim();
  return {
    provider: 'qwen',
    apiKey: process.env.QWEN_API_KEY.trim(),
    baseUrl: (process.env.QWEN_BASE_URL || 'https://api-inference.modelscope.cn/v1').trim(),
    modelId,
    isQwen: true,
  };
}

function getDoubaoConfig(): AIConfig | null {
  if (!hasValidKey(process.env.DOUBAO_API_KEY) || !hasValidKey(process.env.DOUBAO_MODEL_ID)) return null;
  return {
    provider: 'doubao',
    apiKey: process.env.DOUBAO_API_KEY.trim(),
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    modelId: process.env.DOUBAO_MODEL_ID.trim(),
    isQwen: false,
  };
}

/**
 * 统一获取当前生效的 LLM 配置（供 SSE 代理与工具节点共用）
 * 优先级：魔芋 AI (MOYU_API_KEY) -> 魔搭 Qwen (QWEN_API_KEY) -> 豆包 (DOUBAO_API_KEY)
 */
export function getAIConfig(role: 'chat' | 'router' = 'chat'): AIConfig {
  return (
    getMoyuConfig() ||
    getQwenConfig(role) ||
    getDoubaoConfig() || {
      provider: 'none',
      apiKey: '',
      baseUrl: '',
      modelId: '',
      isQwen: false,
    }
  );
}

function buildOpenAIModel(cfg: AIConfig, temperature: number, timeout: number, jsonMode = false): ChatOpenAI {
  return new ChatOpenAI({
    apiKey: cfg.apiKey,
    configuration: {
      baseURL: cfg.baseUrl,
      timeout,
    },
    modelName: cfg.modelId,
    temperature,
    maxRetries: 1,
    streamUsage: true,
    ...(jsonMode ? { modelKwargs: { response_format: { type: 'json_object' } } } : {}),
  });
}

function buildModelChain(role: 'chat' | 'router', temperature: number, timeout: number, jsonMode = false): Runnable {
  const configs = [getMoyuConfig(), getQwenConfig(role), getDoubaoConfig()].filter(
    (c): c is AIConfig => c !== null
  );

  if (configs.length === 0) {
    throw new Error('未配置可用的大模型 API Key (MOYU_API_KEY / QWEN_API_KEY / DOUBAO_API_KEY)');
  }

  const [primary, ...fallbacks] = configs;
  console.log(
    `[llm:${role}] Primary: ${primary.provider} (${primary.modelId})` +
      (fallbacks.length > 0 ? `, Fallbacks: ${fallbacks.map((f) => `${f.provider}(${f.modelId})`).join(' -> ')}` : '')
  );

  const primaryModel = buildOpenAIModel(primary, temperature, timeout, jsonMode);
  if (fallbacks.length === 0) return primaryModel;

  const fallbackModels = fallbacks.map((cfg) => buildOpenAIModel(cfg, temperature, timeout, jsonMode));
  return primaryModel.withFallbacks(fallbackModels);
}

export function getChatModel(): Runnable {
  if (!cachedChatModel) {
    cachedChatModel = buildModelChain('chat', 0.7, 45000, false);
  }
  return cachedChatModel;
}

export type LLMType = Runnable;

export function getRouterModel(): Runnable {
  if (!cachedRouterModel) {
    cachedRouterModel = buildModelChain('router', 0.1, 10000, true);
  }
  return cachedRouterModel;
}
