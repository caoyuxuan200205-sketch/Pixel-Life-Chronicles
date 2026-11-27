import axios from 'axios';
import { createRequire } from 'module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { estimateTravel, getHaversineDistance } from '../agents/utils/geoUtils.js';

const require = createRequire(import.meta.url);

export interface WeatherContext {
  source: 'amap-mcp' | 'open-meteo';
  city: string;
  targetDate?: string;
  summary: string;
  isRainy: boolean;
  advice: string;
  rawText: string;
}

export interface Rail12306Result {
  fromCity: string;
  toCity: string;
  date: string;
  content: string;
  source: '12306-mcp';
}

// =====================================================================
// 1. 高德官方 MCP 2.0 客户端 (SSE: https://mcp.amap.com/sse?key=...)
// =====================================================================
let amapClient: Client | null = null;
let amapConnecting: Promise<Client | null> | null = null;

function getAmapWebKey(): string {
  return (process.env.AMAP_WEB_KEY || '').trim();
}

export function isAmapMcpConfigured(): boolean {
  const key = getAmapWebKey();
  return Boolean(key && !key.startsWith('your_'));
}

async function getAmapClient(): Promise<Client | null> {
  if (!isAmapMcpConfigured()) return null;
  if (amapClient) return amapClient;
  if (amapConnecting) return amapConnecting;

  amapConnecting = (async () => {
    try {
      const key = getAmapWebKey();
      const baseUrl = (process.env.AMAP_MCP_URL || 'https://mcp.amap.com/sse').trim();
      const sseUrl = new URL(baseUrl);
      if (!sseUrl.searchParams.has('key')) {
        sseUrl.searchParams.set('key', key);
      }

      const client = new Client(
        { name: 'xuantu-amap-client', version: '1.0.0' },
        { capabilities: {} }
      );
      const transport = new SSEClientTransport(sseUrl);

      await Promise.race([
        client.connect(transport),
        new Promise((_, reject) => setTimeout(() => reject(new Error('AMap MCP connect timeout')), 8000)),
      ]);

      amapClient = client;
      console.log('[MCP:AMap] Connected to AMap Official MCP 2.0 (SSE)');
      return client;
    } catch (err: any) {
      console.warn('[MCP:AMap] Connection failed (will fallback):', err?.message || err);
      amapClient = null;
      return null;
    } finally {
      amapConnecting = null;
    }
  })();

  return amapConnecting;
}

function extractMcpText(result: any): string {
  if (!result) return '';
  if (Array.isArray(result.content)) {
    return result.content
      .map((item: any) => (typeof item?.text === 'string' ? item.text : JSON.stringify(item)))
      .join('\n')
      .trim();
  }
  return typeof result === 'string' ? result : JSON.stringify(result);
}

export async function callAmapTool(
  toolName: string,
  args: Record<string, unknown>,
  timeoutMs = 8000
): Promise<string | null> {
  const client = await getAmapClient();
  if (!client) return null;
  try {
    const res = await Promise.race([
      client.callTool({ name: toolName, arguments: args }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`AMap tool ${toolName} timeout`)), timeoutMs)),
    ]);
    return extractMcpText(res);
  } catch (err: any) {
    console.warn(`[MCP:AMap] Tool "${toolName}" failed:`, err?.message || err);
    // Reset client on transport error so next call can reconnect
    amapClient = null;
    return null;
  }
}

export async function searchAmapPoisViaMcp(keywords: string, city: string): Promise<string | null> {
  if (!keywords.trim()) return null;
  return callAmapTool('maps_text_search', { keywords: keywords.trim(), city: city.trim() });
}

// =====================================================================
// 2. 实时天气服务（高德 MCP 2.0 优先，自动降级 Open-Meteo 免费实时天气）
// =====================================================================
const weatherCache = new Map<string, { data: WeatherContext; expiresAt: number }>();
const WEATHER_CACHE_TTL_MS = 20 * 60 * 1000;

const WMO_WEATHER_ZH: Record<number, string> = {
  0: '晴',
  1: '大部晴朗',
  2: '局部多云',
  3: '阴',
  45: '有雾',
  48: '雾凇',
  51: '小毛毛雨',
  53: '毛毛雨',
  55: '大毛毛雨',
  61: '小雨',
  63: '中雨',
  65: '大雨',
  71: '小雪',
  73: '中雪',
  75: '大雪',
  80: '阵雨',
  81: '中阵雨',
  82: '强阵雨',
  95: '雷阵雨',
};

const CITY_COORDS_FALLBACK: Record<string, [number, number]> = {
  杭州: [30.2741, 120.1551],
  南京: [32.0603, 118.7969],
  上海: [31.2304, 121.4737],
  北京: [39.9042, 116.4074],
  深圳: [22.5431, 114.0579],
  广州: [23.1291, 113.2644],
  苏州: [31.2989, 120.5853],
  成都: [30.5728, 104.0668],
  重庆: [29.563, 106.5516],
  武汉: [30.5928, 114.3055],
  长沙: [28.2282, 112.9388],
  厦门: [24.4798, 118.0894],
  西安: [34.3416, 108.9398],
};

async function fetchOpenMeteoWeather(city: string, targetDate?: string): Promise<WeatherContext | null> {
  const cleanCity = city.replace(/市$/, '').trim() || '杭州';
  let lat: number | null = null;
  let lon: number | null = null;

  if (CITY_COORDS_FALLBACK[cleanCity]) {
    [lat, lon] = CITY_COORDS_FALLBACK[cleanCity];
  } else {
    try {
      const geoRes = await axios.get('https://geocoding-api.open-meteo.com/v1/search', {
        params: { name: cleanCity, count: 1, language: 'zh', format: 'json' },
        timeout: 5000,
      });
      const first = geoRes.data?.results?.[0];
      if (first) {
        lat = first.latitude;
        lon = first.longitude;
      }
    } catch {
      return null;
    }
  }

  if (lat === null || lon === null) return null;

  try {
    const res = await axios.get('https://api.open-meteo.com/v1/forecast', {
      params: {
        latitude: lat,
        longitude: lon,
        current: 'temperature_2m,weather_code,wind_speed_10m',
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
        timezone: 'Asia/Shanghai',
        forecast_days: 7,
      },
      timeout: 6000,
    });

    const cur = res.data?.current;
    const daily = res.data?.daily;
    if (!cur || !daily) return null;

    const dates: string[] = Array.isArray(daily.time) ? daily.time : [];
    const matchedIdx = targetDate ? dates.indexOf(targetDate) : -1;
    const idx = matchedIdx >= 0 ? matchedIdx : 0;
    const effectiveDate = dates[idx] || targetDate;

    const dayDesc = WMO_WEATHER_ZH[daily.weather_code?.[idx]] || WMO_WEATHER_ZH[cur.weather_code] || '多云';
    const maxT = Math.round(daily.temperature_2m_max?.[idx] ?? cur.temperature_2m);
    const minT = Math.round(daily.temperature_2m_min?.[idx] ?? cur.temperature_2m);
    const rainProb = daily.precipitation_probability_max?.[idx] ?? 0;
    const isRainy = rainProb >= 45 || /雨|雪|雷/.test(dayDesc);

    const advice = isRainy
      ? '出行日有降水概率，已优先安排室内茶舍、美术馆或带顶棚/温泉点位，避免户外淋雨与爬山。'
      : '出行日天气舒适，可自然衔接户外慢步、临水景观与室内休闲点位。';

    const dateLabel = matchedIdx > 0 ? `${effectiveDate} 预报` : '今日实况';
    const summary =
      matchedIdx > 0
        ? `${cleanCity} ${dateLabel}${dayDesc} ${minT}~${maxT}°C，降水概率 ${rainProb}%`
        : `${cleanCity}当前${WMO_WEATHER_ZH[cur.weather_code] || dayDesc} ${Math.round(cur.temperature_2m)}°C（今日 ${minT}~${maxT}°C，降水概率 ${rainProb}%）`;

    return {
      source: 'open-meteo',
      city: cleanCity,
      targetDate: effectiveDate,
      summary,
      isRainy,
      advice,
      rawText: summary,
    };
  } catch (err: any) {
    console.warn('[Weather:OpenMeteo] Fetch failed:', err?.message || err);
    return null;
  }
}

export interface RealTravelResult {
  distanceMeters: number;
  durationMinutes: number;
  mode: 'walking' | 'driving';
  modeZh: string;
  source: 'amap-mcp' | 'estimate';
}

export async function getAmapRouteTravel(
  origin: [number, number],
  destination: [number, number]
): Promise<RealTravelResult> {
  const straightDist = getHaversineDistance(origin, destination);
  const useWalk = straightDist <= 1500;
  const toolName = useWalk ? 'maps_direction_walking' : 'maps_direction_driving';
  const originStr = `${origin[0].toFixed(6)},${origin[1].toFixed(6)}`;
  const destStr = `${destination[0].toFixed(6)},${destination[1].toFixed(6)}`;

  const raw = await callAmapTool(toolName, { origin: originStr, destination: destStr }, 6000);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      const path0 = parsed?.paths?.[0] || parsed?.route?.paths?.[0];
      const distMeters = Number(path0?.distance);
      const durSeconds = Number(path0?.duration);
      if (Number.isFinite(distMeters) && Number.isFinite(durSeconds) && durSeconds > 0) {
        return {
          distanceMeters: Math.round(distMeters),
          durationMinutes: Math.max(2, Math.ceil(durSeconds / 60)),
          mode: useWalk ? 'walking' : 'driving',
          modeZh: useWalk ? '步行' : '驾车/打车',
          source: 'amap-mcp',
        };
      }
    } catch {
      // fallback below
    }
  }

  const est = estimateTravel(origin, destination);
  return { ...est, source: 'estimate' };
}

function formatAmapWeatherSummary(amapRaw: string, cleanCity: string, targetDate?: string): {
  summary: string;
  isRainy: boolean;
  matchedDate?: string;
  exactDateMatched: boolean;
} {
  try {
    const parsed = JSON.parse(amapRaw);
    const cityLabel = parsed?.city || cleanCity;
    const forecasts: any[] = Array.isArray(parsed?.forecasts) ? parsed.forecasts : [];
    const exact = targetDate ? forecasts.find((f) => f?.date === targetDate) : forecasts[0];
    const chosen = exact || forecasts[0];
    if (chosen) {
      const dayW = chosen.dayweather || '晴';
      const nightW = chosen.nightweather || dayW;
      const wDesc = dayW === nightW ? dayW : `${dayW}转${nightW}`;
      const minT = chosen.nighttemp ?? '';
      const maxT = chosen.daytemp ?? '';
      const wind = chosen.daywind ? `，${chosen.daywind}风 ${chosen.daypower || ''}级` : '';
      const summary = `${cityLabel} ${chosen.date || ''} ${wDesc} ${minT}~${maxT}°C${wind}`.replace(/\s+/g, ' ').trim();
      const isRainy = /雨|雪|雷/.test(wDesc);
      return {
        summary,
        isRainy,
        matchedDate: chosen.date,
        exactDateMatched: Boolean(!targetDate || exact),
      };
    }
  } catch {
    // non-JSON fallback
  }
  return {
    summary: amapRaw.slice(0, 180),
    isRainy: /雨|雪|雷/.test(amapRaw),
    exactDateMatched: !targetDate,
  };
}

export async function getRealtimeWeather(city: string, targetDate?: string): Promise<WeatherContext | null> {
  const cleanCity = (city || '').replace(/市$/, '').trim();
  if (!cleanCity) return null;

  const cacheKey = `${cleanCity}:${targetDate || 'today'}`;
  const cached = weatherCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  // 1. 优先尝试高德官方 MCP 2.0 maps_weather（4天精准预报）
  const amapRaw = await callAmapTool('maps_weather', { city: cleanCity });
  if (amapRaw && !/INVALID_USER_KEY|error/i.test(amapRaw)) {
    const formatted = formatAmapWeatherSummary(amapRaw, cleanCity, targetDate);
    if (formatted.exactDateMatched) {
      const ctx: WeatherContext = {
        source: 'amap-mcp',
        city: cleanCity,
        targetDate: formatted.matchedDate || targetDate,
        summary: formatted.summary,
        isRainy: formatted.isRainy,
        advice: formatted.isRainy
          ? '高德实时天气提示有降水，已优先安排室内或半室内舒适点位，照顾长辈与同行体验。'
          : '高德实时天气适宜外出，可灵活安排户外散步与室内聚餐。',
        rawText: amapRaw,
      };
      weatherCache.set(cacheKey, { data: ctx, expiresAt: Date.now() + WEATHER_CACHE_TTL_MS });
      return ctx;
    }
  }

  // 2. 若目标日期超出高德4天范围或高德不可用，自动切换 Open-Meteo 7天预报精准匹配日期
  const fallback = await fetchOpenMeteoWeather(cleanCity, targetDate);
  if (fallback) {
    if (targetDate && fallback.targetDate && fallback.targetDate !== targetDate) {
      fallback.summary = `${fallback.summary}（目标日 ${targetDate} 超出7天预报窗口，暂参考近期实况）`;
    }
    weatherCache.set(cacheKey, { data: fallback, expiresAt: Date.now() + WEATHER_CACHE_TTL_MS });
  }
  return fallback;
}

// =====================================================================
// 3. 12306 MCP 客户端 (Stdio: 12306-mcp)
// =====================================================================
let railClient: Client | null = null;
let railConnecting: Promise<Client | null> | null = null;

export function is12306McpEnabled(): boolean {
  return process.env.ENABLE_12306_MCP !== 'false';
}

function resolve12306Entry(): { command: string; args: string[] } {
  try {
    const pkgPath = require.resolve('12306-mcp/package.json');
    const pkg = require(pkgPath);
    const binRel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.['12306-mcp'] || Object.values(pkg.bin || {})[0];
    if (binRel) {
      const entry = require.resolve(`12306-mcp/${String(binRel).replace(/^\.\//, '')}`);
      return { command: process.execPath, args: [entry] };
    }
  } catch {
    // fallback to npx if not resolved locally
  }
  return { command: process.platform === 'win32' ? 'npx.cmd' : 'npx', args: ['-y', '12306-mcp'] };
}

async function get12306Client(): Promise<Client | null> {
  if (!is12306McpEnabled()) return null;
  if (railClient) return railClient;
  if (railConnecting) return railConnecting;

  railConnecting = (async () => {
    try {
      const { command, args } = resolve12306Entry();
      const client = new Client(
        { name: 'xuantu-12306-client', version: '1.0.0' },
        { capabilities: {} }
      );
      const transport = new StdioClientTransport({
        command,
        args,
        stderr: 'pipe',
      });

      await Promise.race([
        client.connect(transport),
        new Promise((_, reject) => setTimeout(() => reject(new Error('12306 MCP connect timeout')), 12000)),
      ]);

      railClient = client;
      console.log('[MCP:12306] Connected to 12306-mcp (Stdio)');
      return client;
    } catch (err: any) {
      console.warn('[MCP:12306] Connection failed:', err?.message || err);
      railClient = null;
      return null;
    } finally {
      railConnecting = null;
    }
  })();

  return railConnecting;
}

function parseStationCode(raw: string, city: string): string | null {
  try {
    const parsed = JSON.parse(raw);
    const entry = parsed?.[city] || Object.values(parsed || {})[0];
    if (typeof entry === 'string') return entry;
    if (entry && typeof (entry as any).station_code === 'string') return (entry as any).station_code;
  } catch {
    // fallback regex for 3-letter uppercase station code like HZH / SHH / NJH
    const m = raw.match(/\b([A-Z]{3})\b/);
    if (m) return m[1];
  }
  return null;
}

export interface RailLeg {
  fromCity: string;
  toCity: string;
  requestedDate: string;
  queryDate: string;
  isPresaleReference: boolean;
}

function formatIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseChineseOrIsoDate(text: string): Date {
  const now = new Date();
  const isoMatch = text.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (isoMatch) {
    return new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
  }
  const mdMatch = text.match(/(\d{1,2})月(\d{1,2})[日号]?/);
  if (mdMatch) {
    const m = Number(mdMatch[1]);
    const d = Number(mdMatch[2]);
    let y = now.getFullYear();
    const candidate = new Date(y, m - 1, d);
    if (candidate.getTime() < now.getTime() - 2 * 86400000) {
      y += 1;
    }
    return new Date(y, m - 1, d);
  }
  if (text.includes('今天') || text.includes('今日')) return now;
  if (text.includes('后天')) return new Date(now.getTime() + 2 * 86400000);
  return new Date(now.getTime() + 86400000);
}

/**
 * 将目标日期映射到 12306 的 15 天预售窗口内：若超期则自动取 7 天内同星期参考日
 */
export function resolve12306Date(requested: Date): {
  requestedDate: string;
  queryDate: string;
  isPresaleReference: boolean;
} {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const reqDay = new Date(requested.getFullYear(), requested.getMonth(), requested.getDate());
  const diffDays = Math.round((reqDay.getTime() - today.getTime()) / 86400000);

  if (diffDays >= 0 && diffDays <= 14) {
    const iso = formatIsoDate(reqDay);
    return { requestedDate: iso, queryDate: iso, isPresaleReference: false };
  }

  // 超过 15 天预售期：取未来 3~9 天内的同一星期几作为真实车次时刻参考
  const targetDow = reqDay.getDay();
  let offset = (targetDow - today.getDay() + 7) % 7;
  if (offset < 2) offset += 7;
  const refDay = new Date(today.getTime() + offset * 86400000);
  return {
    requestedDate: formatIsoDate(reqDay),
    queryDate: formatIsoDate(refDay),
    isPresaleReference: true,
  };
}

const MAJOR_CN_CITIES = [
  '北京', '上海', '广州', '深圳', '杭州', '南京', '苏州', '成都', '重庆', '武汉',
  '长沙', '厦门', '西安', '青岛', '福州', '南昌', '桂林', '昆明', '大理', '丽江',
  '三亚', '海口', '郑州', '合肥', '济南', '天津', '沈阳', '大连', '哈尔滨', '宁波',
  '无锡', '常州', '扬州', '黄山', '珠海', '佛山', '东莞', '泉州', '漳州', '景德镇',
  '婺源', '嘉兴', '湖州', '绍兴', '温州', '贵阳', '南宁', '太原', '石家庄', '拉萨',
];

/**
 * 支持单出发地与多出发地（如“我对象从深圳出发，我从南京出发”）+ 多轮上下文自动补全目的地
 */
export function extractRailLegsFromConversation(
  messages: Array<{ role: string; content: string }>,
  latestQuery: string,
  defaultFromCity: string
): { legs: RailLeg[]; missingDestination?: { origins: string[]; requestedDate: string } } {
  const dateInfo = resolve12306Date(parseChineseOrIsoDate(latestQuery));

  // 1. 优先提取显式多出发地："从深圳出发"、"从南京出发"（避免被单段 "去杭州" 提前截断）
  const origins: string[] = [];
  const fromMatches = latestQuery.matchAll(/从([\u4e00-\u9fa5]{2,4}?)(?:站|市)?出发/g);
  for (const m of fromMatches) {
    const c = m[1].replace(/[东西南北]$/, '');
    if (c && !origins.includes(c)) origins.push(c);
  }

  // 2. 若没有多出发地模式，先尝试直接匹配单段 "A到B"
  if (origins.length <= 1) {
    const single = extractRailRouteFromQuery(latestQuery, origins[0] || defaultFromCity);
    if (single) {
      return {
        legs: [{
          fromCity: single.fromCity,
          toCity: single.toCity,
          requestedDate: dateInfo.requestedDate,
          queryDate: dateInfo.queryDate,
          isPresaleReference: dateInfo.isPresaleReference,
        }]
      };
    }
  }

  // 3. 在最新消息和最近 4 条历史消息中寻找目的地城市（排除出发地）
  let destination = '';
  const toMatch = latestQuery.match(/(?:去|到|前往|飞往|目的地[是为]?)([\u4e00-\u9fa5]{2,4}?)(?:市|站|玩|旅游|的|高铁|车票|\s|$)/);
  if (toMatch) {
    const cand = toMatch[1].replace(/[东西南北]$/, '');
    if (MAJOR_CN_CITIES.includes(cand) && !origins.includes(cand)) {
      destination = cand;
    }
  }

  if (!destination && messages.length > 1) {
    const historyText = messages
      .slice(-5, -1)
      .reverse()
      .map((m) => m.content)
      .join('\n');
    for (const city of MAJOR_CN_CITIES) {
      if (!origins.includes(city) && historyText.includes(city)) {
        destination = city;
        break;
      }
    }
  }

  if (origins.length > 0 && destination) {
    return {
      legs: origins.slice(0, 2).map((fromCity) => ({
        fromCity,
        toCity: destination,
        requestedDate: dateInfo.requestedDate,
        queryDate: dateInfo.queryDate,
        isPresaleReference: dateInfo.isPresaleReference,
      }))
    };
  }

  if (origins.length > 0 && !destination) {
    return {
      legs: [],
      missingDestination: { origins, requestedDate: dateInfo.requestedDate },
    };
  }

  return { legs: [] };
}

export function extractRailRouteFromQuery(query: string, defaultFromCity: string): {
  fromCity: string;
  toCity: string;
  date: string;
} | null {
  // 先清除日期/时段/动词前缀，避免 "明天上午南京到上海" 误捕获 "天上午南京"
  const cleaned = query
    .replace(/20\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}日?/g, ' ')
    .replace(/\d{1,2}月\d{1,2}[日号]?/g, ' ')
    .replace(/(今天|今日|明天|明日|后天|大后天|下周[一二三四五六日天]?|本周[一二三四五六日天]?|周[一二三四五六日天]|星期[一二三四五六日天]|上午|下午|晚上|早上|清晨|中午|傍晚|凌晨)/g, ' ')
    .replace(/(帮我|请|麻烦|我想|想要|查一下|查询|查|订一张|买一张|买|订|看看|搜索)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // 匹配 "南京到上海" / "杭州东至上海虹桥" / "从深圳去厦门"
  const routeMatch = cleaned.match(/(?:从)?([\u4e00-\u9fa5]{2,4}?)(?:站|市)?(?:到|至|去|前往|->|→)([\u4e00-\u9fa5]{2,4}?)(?:站|市)?(?:的|高铁|动车|火车|车票|票|\s|$)/);
  let fromCity = '';
  let toCity = '';
  if (routeMatch) {
    fromCity = routeMatch[1].replace(/[东西南北]$/, '');
    toCity = routeMatch[2].replace(/[东西南北]$/, '');
  } else {
    const toOnly = cleaned.match(/(?:去|到|前往)([\u4e00-\u9fa5]{2,4})/);
    if (toOnly && defaultFromCity) {
      fromCity = defaultFromCity.replace(/市$/, '');
      toCity = toOnly[1].replace(/[东西南北]$/, '');
    }
  }

  if (!fromCity || !toCity || fromCity === toCity) return null;

  const dateInfo = resolve12306Date(parseChineseOrIsoDate(query));
  return { fromCity, toCity, date: dateInfo.queryDate };
}

export async function query12306TicketsViaMcp(
  fromCity: string,
  toCity: string,
  date: string
): Promise<Rail12306Result | null> {
  const client = await get12306Client();
  if (!client) return null;

  try {
    const codeRes = await Promise.race([
      client.callTool({
        name: 'get-station-code-of-citys',
        arguments: { citys: `${fromCity}|${toCity}` },
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('12306 station lookup timeout')), 8000)),
    ]);

    const codeText = extractMcpText(codeRes);
    const fromCode = parseStationCode(codeText, fromCity);
    const toCode = parseStationCode(codeText, toCity);
    if (!fromCode || !toCode) {
      console.warn('[MCP:12306] Could not parse station codes:', codeText.slice(0, 200));
      return null;
    }

    const ticketsRes = await Promise.race([
      client.callTool({
        name: 'get-tickets',
        arguments: {
          date,
          fromStation: fromCode,
          toStation: toCode,
          trainFilterFlags: 'GD', // 优先高铁/动车
          limitedNum: 8,
        },
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('12306 get-tickets timeout')), 15000)),
    ]);

    const content = extractMcpText(ticketsRes);
    if (!content || content.length < 15) return null;

    return {
      fromCity,
      toCity,
      date,
      content: content.slice(0, 3500),
      source: '12306-mcp',
    };
  } catch (err: any) {
    console.warn('[MCP:12306] Query failed:', err?.message || err);
    railClient = null;
    return null;
  }
}

export function getMcpIntegrationStatus() {
  return {
    amapMcp2: {
      configured: isAmapMcpConfigured(),
      connected: Boolean(amapClient),
      endpoint: process.env.AMAP_MCP_URL || 'https://mcp.amap.com/sse',
      note: isAmapMcpConfigured() ? '已启用高德官方 MCP 2.0' : '未配置 AMAP_WEB_KEY（高德 Web 服务 Key），天气已自动降级 Open-Meteo',
    },
    realtimeWeather: {
      enabled: true,
      primary: isAmapMcpConfigured() ? 'amap-mcp' : 'open-meteo',
      fallback: 'open-meteo',
    },
    rail12306Mcp: {
      enabled: is12306McpEnabled(),
      connected: Boolean(railClient),
      package: '12306-mcp',
    },
  };
}
