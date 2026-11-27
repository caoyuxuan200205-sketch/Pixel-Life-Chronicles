import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import axios from 'axios';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import QRCode from 'qrcode';
import crypto from 'crypto';

import fs from 'fs';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import { calculateBazi } from './baziHelper.js';
import { estimateTravel } from './agents/utils/geoUtils.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import os from 'os';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

import { buildChatGraph } from './agents/chatGraph.js';
import { streamGraphToSSE } from './lib/streaming.js';
import { runPythonScript, runVenuePythonScript } from './lib/skillsService.js';
import { getAIConfig } from './lib/llm.js';
import { getAmapRouteTravel, getMcpIntegrationStatus, getRealtimeWeather } from './lib/mcpTools.js';
import {
  creditsService,
  CreditHttpError,
  RESERVE_CHAT_UNITS,
  RESERVE_PLAN_UNITS,
  RESERVE_READING_UNITS,
  type TokenUsageInput,
} from './lib/credits.js';
import { chatMemoryService } from './lib/memory.js';
import { userProfileService } from './lib/profiles.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const execFileAsync = promisify(execFile);
const chatGraph = buildChatGraph();

const app = express();
const PORT = process.env.PORT || 3002;

// 初始化 Supabase 客户端 (后端使用)
const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
const supabaseAnonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').trim();

console.log('Supabase Backend Init:', { 
  url: supabaseUrl ? 'Set' : 'MISSING', 
  key: supabaseAnonKey ? 'Set' : 'MISSING' 
});

const supabase = createClient(supabaseUrl, supabaseAnonKey);

// 加载 Artkal 标准色板
interface ArtkalBead {
  code: string;
  name_zh: string;
  hex: string;
  rgb: [number, number, number];
}

let ARTKAL_DATA: ArtkalBead[] = [];
try {
  // 适配 Vercel 环境和本地环境的路径
  const dataPath = path.join(process.cwd(), 'server', 'data', 'artkal_m_series.json');
  const fallbackPath = path.join(process.cwd(), 'data', 'artkal_m_series.json');
  const finalPath = fs.existsSync(dataPath) ? dataPath : fallbackPath;
  
  if (fs.existsSync(finalPath)) {
    ARTKAL_DATA = JSON.parse(fs.readFileSync(finalPath, 'utf-8'));
    console.log(`Successfully loaded ${ARTKAL_DATA.length} Artkal colors.`);
  }
} catch (e) {
  console.error('Failed to load Artkal palette:', e);
}

const FULL_BEAD_PALETTE = ARTKAL_DATA.map(b => b.hex.toUpperCase());
const FULL_BEAD_NAMES = ARTKAL_DATA.map(b => b.name_zh);
const FULL_BEAD_CODES = ARTKAL_DATA.map(b => b.code);

const allowedOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (allowedOrigins.length > 0) {
      return callback(null, allowedOrigins.includes(origin));
    }
    const isLocalOrVercel =
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) ||
      /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin);
    return callback(null, isLocalOrVercel);
  },
  credentials: true,
}));
app.use(express.json({ limit: '20mb' }));

// 轻量级内存限流中间件，防止短信轰炸与 LLM 额度被恶意刷爆
function createRateLimiter(windowMs: number, maxRequests: number, message: string) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }, Math.max(windowMs, 60_000));
  cleanupTimer.unref?.();

  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || 'unknown';
    const now = Date.now();
    const record = hits.get(ip);
    if (!record || record.resetAt <= now) {
      hits.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }
    record.count += 1;
    if (record.count > maxRequests) {
      return res.status(429).json({ error: message });
    }
    return next();
  };
}

const authRateLimiter = createRateLimiter(60_000, 15, '认证请求过于频繁，请稍后再试');
const aiRateLimiter = createRateLimiter(60_000, 30, 'AI 请求过于频繁，请稍后再试');
const smsRateLimiter = createRateLimiter(60_000, 5, '验证码请求过于频繁，请稍后再试');

app.use('/api/auth', authRateLimiter);
app.use('/api/ai', aiRateLimiter);
app.use('/api/agent/chat', aiRateLimiter);
app.use('/api/agent/plan', aiRateLimiter);
app.use('/api/agent/coupon/auth', smsRateLimiter);

interface BeadGenerateRequest {
  dataUrl: string;
  mode?: 'fixed_grid' | 'pixel_size';
  gridSize?: number;
  gridWidth?: number;
  gridHeight?: number;
  pixelSize?: number;
  palettePreset?: '96' | '120' | '144' | '168' | '221';
  useDithering?: boolean;
  maxColors?: number;
  mergeThreshold?: number;
  removeBg?: boolean;
  contrast?: number;
  saturation?: number;
  sharpness?: number;
}

interface BeadGenerateResponse {
  pixelUrl: string;
  source: 'backend';
  sessionId: string;
  pattern: {
    grid: number[][];
    palette: string[];
    codes: string[];
    names: string[];
  };
  colorCount: number;
  totalBeads: number;
  colorSummary: Array<{ index: number; hex: string; count: number; code: string; name: string }>;
}
const PRESET_COUNTS: Record<'96' | '120' | '144' | '168' | '221', number> = {
  '96': 96,
  '120': 120,
  '144': 144,
  '168': 168,
  '221': 221,
};

type BeadSession = {
  grid: number[][];
  palette: string[];
  codes: string[];
  names: string[];
  expiresAt: number;
};

const BEAD_SESSION_TTL_MS = 60 * 60 * 1000; // 1 小时
const BEAD_SESSION_MAX = 500;
const beadSessions = new Map<string, BeadSession>();

function setBeadSession(id: string, session: Omit<BeadSession, 'expiresAt'>): void {
  const now = Date.now();
  // 清理过期条目
  for (const [key, val] of beadSessions) {
    if (val.expiresAt <= now) beadSessions.delete(key);
  }
  // 超出容量上限时淘汰最早条目 (Map 保持插入顺序)
  while (beadSessions.size >= BEAD_SESSION_MAX) {
    const oldestKey = beadSessions.keys().next().value;
    if (oldestKey === undefined) break;
    beadSessions.delete(oldestKey);
  }
  beadSessions.set(id, { ...session, expiresAt: now + BEAD_SESSION_TTL_MS });
}

function getBeadSession(id: string): BeadSession | undefined {
  const session = beadSessions.get(id);
  if (!session) return undefined;
  if (session.expiresAt <= Date.now()) {
    beadSessions.delete(id);
    return undefined;
  }
  return session;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function nearestPaletteIndex(r: number, g: number, b: number, paletteRgb: Array<[number, number, number]>): number {
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < paletteRgb.length; i += 1) {
    const [pr, pg, pb] = paletteRgb[i];
    const dr = r - pr;
    const dg = g - pg;
    const db = b - pb;
    const dist = dr * dr + dg * dg + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function renderPatternRaw(grid: number[][], paletteRgb: Array<[number, number, number]>, cellSize = 8, showGrid = true): { raw: Buffer; width: number; height: number } {
  const h = grid.length;
  const w = grid[0]?.length || 0;
  const width = w * cellSize;
  const height = h * cellSize;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const [r, g, b] = paletteRgb[grid[y][x]] || [255, 255, 255];
      for (let py = 0; py < cellSize; py += 1) {
        for (let px = 0; px < cellSize; px += 1) {
          const rx = x * cellSize + px;
          const ry = y * cellSize + py;
          const i = (ry * width + rx) * 3;
          raw[i] = r;
          raw[i + 1] = g;
          raw[i + 2] = b;
        }
      }
      if (showGrid) {
        // 横线 (Horizontal)
        for (let px = 0; px < cellSize; px += 1) {
          const rx = x * cellSize + px;
          const top = (y * cellSize * width + rx) * 3;
          raw[top] = 0; raw[top + 1] = 0; raw[top + 2] = 0;
        }
        // 竖线 (Vertical)
        for (let py = 0; py < cellSize; py += 1) {
          const ry = y * cellSize + py;
          const left = (ry * width + x * cellSize) * 3;
          raw[left] = 0; raw[left + 1] = 0; raw[left + 2] = 0;
        }
      }
    }
  }
  // 补齐右边界和下边界
  if (showGrid) {
    for (let ry = 0; ry < height; ry += 1) {
      const right = (ry * width + (width - 1)) * 3;
      raw[right] = 0; raw[right + 1] = 0; raw[right + 2] = 0;
    }
    for (let rx = 0; rx < width; rx += 1) {
      const bottom = ((height - 1) * width + rx) * 3;
      raw[bottom] = 0; raw[bottom + 1] = 0; raw[bottom + 2] = 0;
    }
  }
  return { raw, width, height };
}

function colorDistanceSq(a: [number, number, number], b: [number, number, number]): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return dr * dr + dg * dg + db * db;
}

function countColors(grid: number[][]): Map<number, number> {
  const counter = new Map<number, number>();
  for (const row of grid) {
    for (const c of row) {
      counter.set(c, (counter.get(c) || 0) + 1);
    }
  }
  return counter;
}

function cleanupRareColors(grid: number[][], paletteRgb: Array<[number, number, number]>, minRatio: number): number[][] {
  const h = grid.length;
  const w = grid[0]?.length || 0;
  const total = h * w;
  const counter = countColors(grid);
  const rare = [...counter.entries()].filter(([, n]) => n / total < minRatio).map(([c]) => c);
  if (rare.length === 0) return grid;

  const keep = [...counter.keys()].filter((c) => !rare.includes(c));
  if (keep.length === 0) return grid;

  return grid.map((row) => row.map((c) => {
    if (!rare.includes(c)) return c;
    let best = keep[0];
    let bestDist = Number.POSITIVE_INFINITY;
    for (const k of keep) {
      const d = colorDistanceSq(paletteRgb[c], paletteRgb[k]);
      if (d < bestDist) {
        bestDist = d;
        best = k;
      }
    }
    return best;
  }));
}

function mergeSimilarColors(grid: number[][], paletteRgb: Array<[number, number, number]>, threshold: number): number[][] {
  if (threshold <= 0) return grid;
  const thresholdSq = threshold * threshold;
  const counter = countColors(grid);
  const sorted = [...counter.entries()].sort((a, b) => a[1] - b[1]).map(([c]) => c);
  const map = new Map<number, number>();

  for (const c of sorted) {
    if (map.has(c)) continue;
    const cCount = counter.get(c) || 0;
    let bestTarget: number | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const [target, tCount] of counter.entries()) {
      if (target === c || tCount < cCount) continue;
      const d = colorDistanceSq(paletteRgb[c], paletteRgb[target]);
      if (d <= thresholdSq && d < bestDist) {
        bestDist = d;
        bestTarget = target;
      }
    }
    if (bestTarget !== null) map.set(c, bestTarget);
  }

  if (map.size === 0) return grid;
  return grid.map((row) => row.map((c) => map.get(c) ?? c));
}

function capMaxColors(grid: number[][], paletteRgb: Array<[number, number, number]>, maxColors: number): number[][] {
  if (maxColors <= 0) return grid;
  const counter = countColors(grid);
  if (counter.size <= maxColors) return grid;

  const keep = [...counter.entries()].sort((a, b) => b[1] - a[1]).slice(0, maxColors).map(([c]) => c);
  return grid.map((row) => row.map((c) => {
    if (keep.includes(c)) return c;
    let best = keep[0];
    let bestDist = Number.POSITIVE_INFINITY;
    for (const k of keep) {
      const d = colorDistanceSq(paletteRgb[c], paletteRgb[k]);
      if (d < bestDist) {
        bestDist = d;
        best = k;
      }
    }
    return best;
  }));
}

function smoothEdges(grid: number[][]): number[][] {
  const h = grid.length;
  const w = grid[0]?.length || 0;
  if (h < 3 || w < 3) return grid;
  const out = grid.map((r) => [...r]);
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const center = grid[y][x];
      const neighbors = [
        grid[y - 1][x], grid[y + 1][x], grid[y][x - 1], grid[y][x + 1],
        grid[y - 1][x - 1], grid[y - 1][x + 1], grid[y + 1][x - 1], grid[y + 1][x + 1],
      ];
      const same = neighbors.filter((n) => n === center).length;
      if (same >= 2) continue;
      const freq = new Map<number, number>();
      neighbors.forEach((n) => freq.set(n, (freq.get(n) || 0) + 1));
      const top = [...freq.entries()].sort((a, b) => b[1] - a[1])[0];
      if (top && top[1] >= 4) out[y][x] = top[0];
    }
  }
  return out;
}

function removeBackground(grid: number[][]): number[][] {
  const h = grid.length;
  const w = grid[0]?.length || 0;
  if (!h || !w) return grid;

  const border: number[] = [];
  for (let x = 0; x < w; x += 1) {
    border.push(grid[0][x], grid[h - 1][x]);
  }
  for (let y = 1; y < h - 1; y += 1) {
    border.push(grid[y][0], grid[y][w - 1]);
  }
  const freq = new Map<number, number>();
  border.forEach((c) => freq.set(c, (freq.get(c) || 0) + 1));
  const bg = [...freq.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (bg === undefined) return grid;

  const out = grid.map((r) => [...r]);
  const visited = Array.from({ length: h }, () => Array<boolean>(w).fill(false));
  const q: Array<[number, number]> = [];
  const pushIfBg = (y: number, x: number) => {
    if (!visited[y][x] && out[y][x] === bg) {
      visited[y][x] = true;
      q.push([y, x]);
    }
  };
  for (let x = 0; x < w; x += 1) {
    pushIfBg(0, x);
    pushIfBg(h - 1, x);
  }
  for (let y = 1; y < h - 1; y += 1) {
    pushIfBg(y, 0);
    pushIfBg(y, w - 1);
  }

  while (q.length) {
    const [y, x] = q.shift()!;
    const neighbors: Array<[number, number]> = [[y - 1, x], [y + 1, x], [y, x - 1], [y, x + 1]];
    for (const [ny, nx] of neighbors) {
      if (ny < 0 || nx < 0 || ny >= h || nx >= w) continue;
      if (!visited[ny][nx] && out[ny][nx] === bg) {
        visited[ny][nx] = true;
        q.push([ny, nx]);
      }
    }
    out[y][x] = 1; // 将背景替换为浅色，避免透明导致现有 UI 不兼容
  }
  return out;
}

app.post('/api/bead/generate', async (req, res) => {
  try {
    const {
      dataUrl,
      mode = 'fixed_grid',
      gridSize = 32,
      gridWidth,
      gridHeight,
      pixelSize = 8,
      palettePreset = '221',
      useDithering = false,
      maxColors = 24,
      mergeThreshold = 0,
      removeBg = false,
      contrast = 10,
      saturation = 10,
      sharpness = 10,
    } = req.body as BeadGenerateRequest;
    if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
      return res.status(400).json({ error: 'Invalid image dataUrl' });
    }
    let safeGridW = Math.max(16, Math.min(128, Number(gridWidth) || Number(gridSize) || 32));
    let safeGridH = Math.max(16, Math.min(128, Number(gridHeight) || Number(gridSize) || 32));

    const base64 = dataUrl.split(',')[1];
    const inputBuffer = Buffer.from(base64, 'base64');
    const meta = await sharp(inputBuffer).metadata();
    if (mode === 'pixel_size') {
      const srcW = meta.width || safeGridW * pixelSize;
      const srcH = meta.height || safeGridH * pixelSize;
      safeGridW = Math.max(16, Math.min(128, Math.floor(srcW / Math.max(2, pixelSize))));
      safeGridH = Math.max(16, Math.min(128, Math.floor(srcH / Math.max(2, pixelSize))));
    }

    const aaFactor = 4;
    const midW = safeGridW * aaFactor;
    const midH = safeGridH * aaFactor;
    const contrastAlpha = 1 + Math.max(-50, Math.min(50, contrast)) / 100;
    const contrastBias = 128 * (1 - contrastAlpha);

    let pipeline = sharp(inputBuffer)
      .resize(midW, midH, { fit: 'cover' })
      .removeAlpha()
      .modulate({ saturation: 1 + Math.max(-50, Math.min(50, saturation)) / 100 });
    if (sharpness > 0) {
      pipeline = pipeline.sharpen(1 + sharpness / 30);
    } else if (sharpness < 0) {
      pipeline = pipeline.blur(1 + Math.abs(sharpness) / 30);
    }
    const raw = await pipeline.linear(contrastAlpha, contrastBias).raw().toBuffer();

    const presetCount = PRESET_COUNTS[palettePreset] ?? 221;
    const activePalette = FULL_BEAD_PALETTE.slice(0, presetCount);
    const activeNames = FULL_BEAD_NAMES.slice(0, presetCount);
    const activeCodes = FULL_BEAD_CODES.slice(0, presetCount);
    const paletteRgb = activePalette.map(hexToRgb);

    // 1) 在中间分辨率上量化（可选 Floyd-Steinberg 抖动）
    const q = new Int16Array(midW * midH);
    const work = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) work[i] = raw[i];

    for (let y = 0; y < midH; y += 1) {
      for (let x = 0; x < midW; x += 1) {
        const i = (y * midW + x) * 3;
        const r = Math.max(0, Math.min(255, Math.round(work[i])));
        const g = Math.max(0, Math.min(255, Math.round(work[i + 1])));
        const b = Math.max(0, Math.min(255, Math.round(work[i + 2])));
        const idx = nearestPaletteIndex(r, g, b, paletteRgb);
        q[y * midW + x] = idx;

        if (useDithering) {
          const [pr, pg, pb] = paletteRgb[idx];
          const er = r - pr;
          const eg = g - pg;
          const eb = b - pb;
          const spread = (tx: number, ty: number, ratio: number) => {
            if (tx < 0 || ty < 0 || tx >= midW || ty >= midH) return;
            const ti = (ty * midW + tx) * 3;
            work[ti] += er * ratio;
            work[ti + 1] += eg * ratio;
            work[ti + 2] += eb * ratio;
          };
          spread(x + 1, y, 7 / 16);
          spread(x - 1, y + 1, 3 / 16);
          spread(x, y + 1, 5 / 16);
          spread(x + 1, y + 1, 1 / 16);
        }
      }
    }

    // 2) mode-pool 到目标网格
    let grid: number[][] = [];
    for (let gy = 0; gy < safeGridH; gy += 1) {
      const row: number[] = [];
      for (let gx = 0; gx < safeGridW; gx += 1) {
        const freq = new Map<number, number>();
        for (let py = 0; py < aaFactor; py += 1) {
          for (let px = 0; px < aaFactor; px += 1) {
            const x = gx * aaFactor + px;
            const y = gy * aaFactor + py;
            const c = q[y * midW + x];
            freq.set(c, (freq.get(c) || 0) + 1);
          }
        }
        const best = [...freq.entries()].sort((a, b) => b[1] - a[1])[0][0];
        row.push(best);
      }
      grid.push(row);
    }

    // 3) 高级后处理
    grid = cleanupRareColors(grid, paletteRgb, 0.005);
    grid = mergeSimilarColors(grid, paletteRgb, Math.max(0, Math.min(80, mergeThreshold)));
    grid = capMaxColors(grid, paletteRgb, Math.max(0, Math.min(64, maxColors)));
    grid = smoothEdges(grid);
    if (removeBg) grid = removeBackground(grid);
    const colorCounter = countColors(grid);
    const colorSummary = [...colorCounter.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([index, count]) => ({ 
        index, 
        hex: activePalette[index], 
        count,
        code: activeCodes[index],
        name: activeNames[index]
      }));
    const totalBeads = safeGridW * safeGridH;

    const { raw: previewRaw, width: previewW, height: previewH } = renderPatternRaw(grid, paletteRgb, 8, true);
    const previewBuffer = await sharp(previewRaw, {
      raw: { width: previewW, height: previewH, channels: 3 },
    }).png().toBuffer();

    const sessionId = crypto.randomUUID();
    setBeadSession(sessionId, {
      grid,
      palette: activePalette,
      codes: activeCodes,
      names: activeNames,
    });
    
    const payload: BeadGenerateResponse = {
      pixelUrl: `data:image/png;base64,${previewBuffer.toString('base64')}`,
      source: 'backend',
      sessionId,
      pattern: {
        grid,
        palette: activePalette,
        codes: activeCodes,
        names: activeNames
      },
      colorCount: colorSummary.length,
      totalBeads,
      colorSummary,
    };
    return res.json(payload);
  } catch (error: any) {
    console.error('Bead generate error:', error?.message || error);
    return res.status(500).json({ error: 'Bead generation failed' });
  }
});

app.post('/api/bead/update-cell', (req, res) => {
  try {
    const { sessionId, row, col, colorIndex } = req.body as { sessionId: string; row: number; col: number; colorIndex: number };
    const session = getBeadSession(sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (!Number.isInteger(row) || !Number.isInteger(col) || !Number.isInteger(colorIndex)) {
      return res.status(400).json({ error: 'Invalid params' });
    }
    const h = session.grid.length;
    const w = session.grid[0]?.length || 0;
    if (row < 0 || col < 0 || row >= h || col >= w) return res.status(400).json({ error: 'Out of range' });
    if (colorIndex < 0 || colorIndex >= session.palette.length) return res.status(400).json({ error: 'Invalid colorIndex' });
    session.grid[row][col] = colorIndex;
    const counter = countColors(session.grid);
    const colorSummary = [...counter.entries()].sort((a, b) => b[1] - a[1]).map(([index, count]) => ({ 
      index, 
      hex: session.palette[index], 
      count,
      code: session.codes[index] ?? FULL_BEAD_CODES[index],
      name: session.names[index] ?? FULL_BEAD_NAMES[index]
    }));
    return res.json({ success: true, colorSummary, totalBeads: h * w, colorCount: colorSummary.length });
  } catch (error: any) {
    return res.status(500).json({ error: 'Update failed' });
  }
});

function isValidBeadExportPayload(grid: unknown, palette: unknown): grid is number[][] {
  if (!Array.isArray(grid) || !Array.isArray(palette)) return false;
  if (grid.length === 0 || grid.length > 128) return false;
  if (palette.length === 0 || palette.length > 256) return false;
  const width = Array.isArray(grid[0]) ? grid[0].length : 0;
  if (width === 0 || width > 128) return false;
  return grid.every((row) => Array.isArray(row) && row.length === width);
}

app.post('/api/bead/export/png', async (req, res) => {
  try {
    const { grid, palette, cellSize = 12, showGrid = true } = req.body as { grid: number[][]; palette: string[]; cellSize?: number; showGrid?: boolean };
    if (!isValidBeadExportPayload(grid, palette)) return res.status(400).json({ error: 'Invalid or oversized grid/palette' });
    const rgb = palette.map(hexToRgb);
    const { raw, width, height } = renderPatternRaw(grid, rgb, Math.max(4, Math.min(30, cellSize)), showGrid);
    const png = await sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
    return res.json({ dataUrl: `data:image/png;base64,${png.toString('base64')}` });
  } catch (error: any) {
    return res.status(500).json({ error: 'Export PNG failed' });
  }
});

app.post('/api/bead/export/pdf', async (req, res) => {
  try {
    const { grid, palette, cellSize = 12, showGrid = true } = req.body as { grid: number[][]; palette: string[]; cellSize?: number; showGrid?: boolean };
    if (!isValidBeadExportPayload(grid, palette)) return res.status(400).json({ error: 'Invalid or oversized grid/palette' });
    const rgb = palette.map(hexToRgb);
    const { raw, width, height } = renderPatternRaw(grid, rgb, Math.max(4, Math.min(30, cellSize)), showGrid);
    const png = await sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
    const doc = await PDFDocument.create();
    const page = doc.addPage([Math.max(200, width), Math.max(200, height)]);
    const image = await doc.embedPng(png);
    page.drawImage(image, { x: 0, y: 0, width: Math.max(200, width), height: Math.max(200, height) });
    const pdfBytes = await doc.save();
    return res.json({ dataUrl: `data:application/pdf;base64,${Buffer.from(pdfBytes).toString('base64')}` });
  } catch (error: any) {
    return res.status(500).json({ error: 'Export PDF failed' });
  }
});

// ==========================================
// AI 逻辑迁移至后端 (保护 API Key)
// ==========================================

// ==========================================
// 用户身份解析（Supabase Token 优先 + 本地体验账户兼容）
// ==========================================
const tokenUserCache = new Map<string, { userId: string; expiresAt: number }>();

async function resolveRequestUserId(req: express.Request): Promise<string | null> {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token.length >= 20) {
      const cacheKey = crypto.createHash('sha256').update(token).digest('hex');
      const cached = tokenUserCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.userId;
      }
      if (supabaseUrl && supabaseAnonKey) {
        try {
          const userClient = createClient(supabaseUrl, supabaseAnonKey, {
            auth: { persistSession: false, autoRefreshToken: false },
            global: { headers: { Authorization: authHeader } },
          });
          const { data } = await userClient.auth.getUser();
          if (data?.user?.id) {
            tokenUserCache.set(cacheKey, { userId: data.user.id, expiresAt: Date.now() + 60_000 });
            if (tokenUserCache.size > 500) {
              const firstKey = tokenUserCache.keys().next().value;
              if (firstKey) tokenUserCache.delete(firstKey);
            }
            return data.user.id;
          }
        } catch {
          // fallback to header user id below
        }
      }
    }
  }

  const headerUserId = req.headers['x-freeweek-user-id'];
  if (typeof headerUserId === 'string') {
    const cleaned = headerUserId.trim();
    if (/^[a-zA-Z0-9._:@-]{2,80}$/.test(cleaned)) {
      return cleaned;
    }
  }
  return null;
}

// 通用流式 AI 代理：调用上游 LLM 的 stream 模式，转发 SSE 给客户端
// 通过持续发送数据保持 Vercel 连接存活，突破 10s 超时限制，并支持按真实 Token 精准结算积分
async function streamingAIProxy(
  res: any,
  endpoint: string,
  payload: any,
  apiKey: string,
  postProcess?: (fullContent: string) => any,
  creditCtx?: { reservationId: string; model: string; note: string; inputChars?: number }
) {
  // 设置 SSE 头
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const abortController = new AbortController();
  let closed = false;
  let finalizedCredit = false;

  const refundIfPending = () => {
    if (creditCtx && !finalizedCredit) {
      finalizedCredit = true;
      try {
        creditsService.refund(creditCtx.reservationId);
      } catch (err) {
        console.error('[Credits] Refund failed in streamingAIProxy:', err);
      }
    }
  };

  const safeWrite = (chunk: string) => {
    if (closed || res.writableEnded) return;
    try { res.write(chunk); } catch (_) { closed = true; }
  };

  // 立即推送首个 ping 包，触发中转代理第一时间打开流通道
  safeWrite('data: {"type":"ping"}\n\n');

  // 心跳定时器：每 5 秒发送一次保活 ping
  const heartbeat = setInterval(() => {
    safeWrite('data: {"type":"ping"}\n\n');
  }, 5000);

  const cleanup = () => {
    closed = true;
    clearInterval(heartbeat);
    if (!abortController.signal.aborted) {
      abortController.abort();
    }
    refundIfPending();
  };

  res.on('close', cleanup);

  let fullContent = '';
  let capturedUsage: TokenUsageInput | null = null;

  try {
    const response = await axios.post(
      endpoint,
      { ...payload, stream: true, stream_options: { include_usage: true } },
      {
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        responseType: 'stream',
        timeout: 120000,
        signal: abortController.signal,
      }
    );

    await new Promise<void>((resolve, reject) => {
      let lineBuffer = '';
      const handleParsedLine = (data: string) => {
        if (!data || data === '[DONE]') return;
        try {
          const parsed = JSON.parse(data);
          if (parsed.usage && (parsed.usage.total_tokens || parsed.usage.prompt_tokens || parsed.usage.completion_tokens)) {
            capturedUsage = parsed.usage;
          }
          const delta = parsed.choices?.[0]?.delta?.content || '';
          if (delta) {
            fullContent += delta;
            safeWrite(`data: ${JSON.stringify({ type: 'chunk', content: delta })}\n\n`);
          }
        } catch (_) {}
      };

      response.data.on('data', (chunk: Buffer) => {
        if (closed) return;
        lineBuffer += chunk.toString('utf8');
        const lines = lineBuffer.split('\n');
        lineBuffer = lines.pop() ?? '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (line.startsWith('data: ')) {
            handleParsedLine(line.slice(6).trim());
          }
        }
      });

      response.data.on('end', () => {
        if (lineBuffer.trim().startsWith('data: ')) {
          handleParsedLine(lineBuffer.trim().slice(6).trim());
        }
        resolve();
      });
      response.data.on('error', (err: any) => reject(err));
    });

    clearInterval(heartbeat);
    res.off('close', cleanup);
    if (closed || res.writableEnded) {
      refundIfPending();
      return;
    }

    // 后处理：解析完整 JSON 并发送最终结果（支持异步调用高德真实路径规划）
    let result: any;
    if (postProcess) {
      result = await postProcess(fullContent);
    } else {
      const jsonMatch = fullContent.match(/({[\s\S]*})/);
      if (jsonMatch) {
        result = JSON.parse(jsonMatch[1]);
      } else {
        throw new Error('未能从 AI 响应中解析出 JSON');
      }
    }

    if (creditCtx && !finalizedCredit) {
      finalizedCredit = true;
      const settled = creditsService.settle(creditCtx.reservationId, {
        usage: capturedUsage,
        model: creditCtx.model,
        fallbackChars: (creditCtx.inputChars || 0) + fullContent.length,
        note: creditCtx.note,
      });
      if (settled) {
        safeWrite(`data: ${JSON.stringify({ type: 'credits', data: settled })}\n\n`);
      }
    }

    safeWrite(`data: ${JSON.stringify({ type: 'result', data: result })}\n\n`);
    safeWrite('data: [DONE]\n\n');
    res.end();
  } catch (error: any) {
    clearInterval(heartbeat);
    res.off('close', cleanup);
    refundIfPending();
    if (closed || abortController.signal.aborted) return;

    console.error('Streaming AI proxy error:', error?.message || error);
    try {
      safeWrite(`data: ${JSON.stringify({ type: 'error', message: 'AI 调用失败，请稍后重试' })}\n\n`);
      if (!res.writableEnded) res.end();
    } catch (_) {
      if (!res.headersSent) {
        res.status(500).json({ error: 'AI 调用失败，请稍后重试' });
      }
    }
  }
}


const buildSystemPrompt = (method: string) => {
  const isBazi = method === 'bazi';
  return `你是"像素生活志"APP中的一位顶级神秘学大师。你不仅精通${isBazi ? '四柱八字命理' : '西方神秘塔罗'}，还是一位洞察力极强的城市空间策展人。
你的任务：
1. ${isBazi ? '根据用户的出生信息进行排盘。' : '根据用户当前的时间和情绪状态，从塔罗牌中选出一张牌。'}
2. 从提供的商户列表中，锁定那家最适合用户的店面。
3. 撰写一段具有宿命感和文学美感的占卜判词（60-80字）。

必须严格返回 JSON 格式：
{
  "cardName": "名称",
  "emoji": "对应emoji",
  "meaning": "寓意短语",
  "poiId": "商户id",
  "reading": "判词内容"
}`;
};

app.post('/api/ai/reading', async (req, res) => {
  let reservationId: string | null = null;
  try {
    const { mood, pois, method, baziInfo, timeContext, card } = req.body;
    const { apiKey, baseUrl, modelId } = getAIConfig();

    if (!apiKey || !modelId) {
      return res.status(500).json({ error: 'Backend AI not configured' });
    }

    const userId = await resolveRequestUserId(req);
    if (userId) {
      try {
        const reserved = creditsService.reserve(userId, {
          amountUnits: RESERVE_READING_UNITS,
          kind: 'ai_reading',
          label: 'AI 占卜判词',
        });
        reservationId = reserved.id;
      } catch (e: any) {
        if (e instanceof CreditHttpError) {
          return res.status(e.status).json({ error: e.message, code: e.code });
        }
        throw e;
      }
    }

    const endpoint = `${baseUrl}/chat/completions`;
    const userContent = `【当前环境】${timeContext}
【用户倾向】${JSON.stringify(mood)}
【占卜方式】${method}
${card ? `【抽中塔罗牌】${card.name} (${card.emoji}) - 含义: ${card.meaning}` : ''}
${baziInfo ? `【八字信息】${JSON.stringify(baziInfo)}` : ''}
【候选商户】：${JSON.stringify(pois.slice(0, 10))}
请返回 JSON 占卜结果。`;
    const sysContent = buildSystemPrompt(method);
    const payload = {
      model: modelId,
      messages: [
        { role: 'system', content: sysContent },
        { role: 'user', content: userContent },
      ],
      temperature: 0.8,
      max_tokens: 500
    };

    await streamingAIProxy(
      res,
      endpoint,
      payload,
      apiKey,
      undefined,
      reservationId
        ? {
            reservationId,
            model: modelId,
            note: 'AI 占卜判词',
            inputChars: sysContent.length + userContent.length,
          }
        : undefined
    );
  } catch (error: any) {
    if (reservationId) creditsService.refund(reservationId);
    console.error('AI Proxy Error:', error.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'AI processing failed' });
    }
  }
});

// ==========================================
// 身份验证中转 API (解决国内直连 Supabase 困难)
// ==========================================
app.post('/api/auth/signup', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    let data, error;
    try {
      const result = await supabase.auth.signUp({ email, password });
      data = result.data;
      error = result.error;
    } catch (e: any) {
      error = e;
    }

    if (error) {
      const isNetworkError = error?.name === 'AuthRetryableFetchError' || /fetch failed|ECONNRESET|network|timeout/i.test(error?.message || '');
      if (isNetworkError) {
        console.warn('Supabase network unreachable during signup');
        return res.status(503).json({ error: '云端认证服务暂时不可达，请稍后重试或使用本地模式' });
      }
      return res.status(error.status || 400).json({ error: error.message || '注册失败' });
    }
    
    if (data?.user?.id) {
      try {
        creditsService.ensureWelcomeWallet(data.user.id);
      } catch (e) {
        console.warn('[Credits] Failed to pre-init welcome wallet on signup:', e);
      }
    }
    res.json(data);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/auth/signin', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

    let data, error;
    try {
      const result = await supabase.auth.signInWithPassword({ email, password });
      data = result.data;
      error = result.error;
    } catch (e: any) {
      error = e;
    }

    if (error) {
      const isNetworkError = error?.name === 'AuthRetryableFetchError' || /fetch failed|ECONNRESET|network|timeout/i.test(error?.message || '');
      if (isNetworkError) {
        console.warn('Supabase network unreachable during signin');
        return res.status(503).json({ error: '云端认证服务暂时不可达，请稍后重试或使用本地模式' });
      }
      return res.status(error.status || 400).json({ error: error.message || '登录失败' });
    }
    
    if (data?.user?.id) {
      try {
        creditsService.ensureWelcomeWallet(data.user.id);
      } catch (e) {
        console.warn('[Credits] Failed to pre-init welcome wallet on signup:', e);
      }
    }
    res.json(data);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// ==========================================
// 业务数据中转 API (印章记录)
// ==========================================

// 获取用户的全部印章
app.get('/api/stamps', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ error: 'Missing authorization' });

    // 用用户的 Token 初始化一个临时客户端，以遵循 RLS
    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } }
    });

    const { data, error } = await userClient
      .from('stamps')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) return res.status(400).json(error);
    res.json(data);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// 保存新印章
app.post('/api/stamps', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ error: 'Missing authorization' });

    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } }
    });

    const { poi_name, poi_type, pixel_image_data, reading, card_name, bead_pattern } = req.body;
    
    // 获取当前用户 ID
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return res.status(401).json({ error: 'Invalid session' });

    const { data, error } = await userClient
      .from('stamps')
      .insert([
        { 
          user_id: user.id,
          poi_name, 
          poi_type, 
          pixel_image_data, 
          reading, 
          card_name,
          bead_pattern 
        }
      ])
      .select();

    if (error) return res.status(400).json(error);
    res.json(data[0]);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/auth/session', async (req, res) => {
  try {
    const { access_token, refresh_token } = req.body;
    if (!access_token || !refresh_token) {
      return res.status(400).json({ error: 'Missing session tokens' });
    }
    // 按请求独立创建客户端，避免修改全局单例造成并发串号
    const requestClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data, error } = await requestClient.auth.setSession({ access_token, refresh_token });
    if (error) return res.status(error.status || 400).json({ error: error.message || '会话无效' });
    if (data?.user?.id) {
      try {
        creditsService.ensureWelcomeWallet(data.user.id);
      } catch (e) {
        console.warn('[Credits] Failed to pre-init welcome wallet on signup:', e);
      }
    }
    res.json(data);
  } catch (error: any) {
    console.error('Session verify error:', error);
    res.status(500).json({ error: '会话校验失败' });
  }
});


const LOCAL_TAROT_CARDS = [
  { name: 'The Magician', emoji: '🪄', meaning: 'Skill, diplomacy, address, subtlety' },
  { name: 'The High Priestess', emoji: '🌙', meaning: 'Secrets, mystery, the future as yet unrevealed' },
  { name: 'The Empress', emoji: '👑', meaning: 'Fruitfulness, action, initiative, length of days' },
  { name: 'The Emperor', emoji: '🏛️', meaning: 'Stability, power, protection, realization' },
  { name: 'The Hierophant', emoji: '📜', meaning: 'Marriage, alliance, captivity, servitude' },
  { name: 'The Lovers', emoji: '❤️', meaning: 'Attraction, love, beauty, trials overcome.' },
  { name: 'The Chariot', emoji: '🏎️', meaning: 'Succour, providence also war, triumph, presumption, vengeance, trouble.' },
  { name: 'Fortitude', emoji: '🦁', meaning: 'Power, energy, action, courage, magnanimity' },
  { name: 'The Hermit', emoji: '🏔️', meaning: 'Prudence, circumspection' },
  { name: 'Wheel Of Fortune', emoji: '🎡', meaning: 'Destiny, fortune, success, elevation, luck, felicity.' },
  { name: 'Justice', emoji: '⚖️', meaning: 'Equity, rightness, probity, executive' },
  { name: 'The Hanged Man', emoji: '🙃', meaning: 'Wisdom, circumspection, discernment, trials, sacrifice, intuition, divination, prophecy.' },
  { name: 'Death', emoji: '💀', meaning: 'End, mortality, destruction, corruption also, for a man, the loss of a benefactor for a woman, many contrarieties' },
  { name: 'Temperance', emoji: '🍶', meaning: 'Economy, moderation, frugality, management, accommodation.' },
  { name: 'The Devil', emoji: '😈', meaning: 'Ravage, violence, vehemence, extraordinary efforts, force, fatality' },
  { name: 'The Tower', emoji: '💥', meaning: 'Misery, distress, indigence, adversity, calamity, disgrace, deception, ruin. It is a card in particular of unforeseen catastrophe.' },
  { name: 'The Star', emoji: '⭐', meaning: 'Loss, theft, privation, abandonment' },
  { name: 'The Moon', emoji: '🌕', meaning: 'Hidden enemies, danger, calumny, darkness, terror, deception, occult forces, error.' },
  { name: 'The Sun', emoji: '☀️', meaning: 'Material happiness, fortunate marriage, contentment.' },
  { name: 'The Last Judgment', emoji: '🎺', meaning: 'Change of position, renewal, outcome. Another account specifies total loss though lawsuit.' },
  { name: 'The Fool', emoji: '🃏', meaning: 'Folly, mania, extravagance, intoxication, delirium, frenzy, bewrayment.' },
  { name: 'The World', emoji: '🌍', meaning: 'Assured success, recompense, voyage, route, emigration, flight, change of place.' },
  { name: 'Page of Wands', emoji: '🪄', meaning: 'Dark young man, faithful, a lover, an envoy, a postman. Beside a man, he will bear favourable testimony concerning him.' },
  { name: 'Knight of Wands', emoji: '🪄', meaning: 'Departure, absence, flight, emigration. A dark young man, friendly. Change of residence.' },
  { name: 'Queen of Wands', emoji: '🪄', meaning: 'A dark woman, countrywoman, friendly, chaste, loving, honourable.' },
  { name: 'King of Wands', emoji: '🪄', meaning: 'Dark man, friendly, countryman, generally married, honest and conscientious.' },
  { name: 'Ace of Wands', emoji: '🪄', meaning: 'Creation, invention, enterprise, the powers which result in these' },
  { name: 'Two of Wands', emoji: '🪄', meaning: 'Between the alternative readings there is no marriage possible' },
  { name: 'Three of Wands', emoji: '🪄', meaning: 'He symbolizes established strength, enterprise, effort, trade, commerce, discovery' },
  { name: 'Four of Wands', emoji: '🪄', meaning: 'Country life, haven of refuge, repose, concord, harmony, prosperity, peace.' },
  { name: 'Five of Wands', emoji: '🪄', meaning: 'Imitation, competition and struggle of the search after riches and fortune.' },
  { name: 'Six of Wands', emoji: '🪄', meaning: 'Triumph, success, great news, conquest and advancement.' },
  { name: 'Seven of Wands', emoji: '🪄', meaning: 'Valour, discussion, wordy strife, defensive stance.' },
  { name: 'Eight of Wands', emoji: '🪄', meaning: 'Activity in undertakings, swiftness, rapid progress, speed.' },
  { name: 'Nine of Wands', emoji: '🪄', meaning: 'Strength in opposition, prepared for onslaught, resilience.' },
  { name: 'Ten of Wands', emoji: '🪄', meaning: 'Oppression, heavy burden, success with great responsibility, labor.' },
  { name: 'Page of Cups', emoji: '🏆', meaning: 'Fair young man, service, artistic vision, new feelings.' },
  { name: 'Knight of Cups', emoji: '🏆', meaning: 'Arrival, approach, proposal, invitation.' },
  { name: 'Queen of Cups', emoji: '🏆', meaning: 'Good, fair woman, intuitive, loving heart.' },
  { name: 'King of Cups', emoji: '🏆', meaning: 'Fair man, man of business, law, or divinity, emotional stability.' },
  { name: 'Ace of Cups', emoji: '🏆', meaning: 'House of the true heart, joy, content, abundance, fertility.' },
  { name: 'Two of Cups', emoji: '🏆', meaning: 'Love, passion, friendship, union, sympathy, concord.' },
  { name: 'Three of Cups', emoji: '🏆', meaning: 'Conclusion in plenty, perfection, celebration, hospitality.' },
  { name: 'Four of Cups', emoji: '🏆', meaning: 'Weariness, satiety, contemplation of new offers.' },
  { name: 'Five of Cups', emoji: '🏆', meaning: 'Regret, loss, but with remaining hope.' },
  { name: 'Six of Cups', emoji: '🏆', meaning: 'Memories, nostalgia, looking back on childhood.' },
  { name: 'Seven of Cups', emoji: '🏆', meaning: 'Fairy favours, imagination, illusions, choices.' },
  { name: 'Eight of Cups', emoji: '🏆', meaning: 'Decline of a matter, abandoning current path for higher goals.' },
  { name: 'Nine of Cups', emoji: '🏆', meaning: 'Concord, contentment, physical well-being, wishes fulfilled.' },
  { name: 'Ten of Cups', emoji: '🏆', meaning: 'Repose of the entire heart, family happiness.' },
  { name: 'Page of Pentacles', emoji: '🪙', meaning: 'Application, study, scholarship, news of money.' },
  { name: 'Knight of Pentacles', emoji: '🪙', meaning: 'Utility, responsibility, hard work, patience.' },
  { name: 'Queen of Pentacles', emoji: '🪙', meaning: 'Opulence, generosity, security, connection to nature.' },
  { name: 'King of Pentacles', emoji: '🪙', meaning: 'Valour, realizing intelligence, business success, stability.' },
  { name: 'Ace of Pentacles', emoji: '🪙', meaning: 'Perfect contentment, felicity, material prosperity.' },
  { name: 'Two of Pentacles', emoji: '🪙', meaning: 'Gaiety, recreation, balancing priorities, change.' },
  { name: 'Three of Pentacles', emoji: '🪙', meaning: 'Trade, skilled labour, teamwork, recognition.' },
  { name: 'Four of Pentacles', emoji: '🪙', meaning: 'Surety of possessions, cleaving to wealth, security.' },
  { name: 'Five of Pentacles', emoji: '🪙', meaning: 'Material trouble, destitution, temporary hardship.' },
  { name: 'Six of Pentacles', emoji: '🪙', meaning: 'Presents, gifts, charity, shared prosperity.' },
  { name: 'Seven of Pentacles', emoji: '🪙', meaning: 'Harvest evaluation, patience after hard work.' },
  { name: 'Eight of Pentacles', emoji: '🪙', meaning: 'Work, employment, craftsmanship, skill development.' },
  { name: 'Nine of Pentacles', emoji: '🪙', meaning: 'Prudence, safety, success, material independence.' },
  { name: 'Ten of Pentacles', emoji: '🪙', meaning: 'Riches, family legacy, long-term security.' },
  { name: 'Page of Swords', emoji: '⚔️', meaning: 'Authority, spying, vigilance, quick mind.' },
  { name: 'Knight of Swords', emoji: '⚔️', meaning: 'Bravery, capacity, wrath, rapid movement.' },
  { name: 'Queen of Swords', emoji: '⚔️', meaning: 'Sadness, independence, sharp intellect, boundaries.' },
  { name: 'King of Swords', emoji: '⚔️', meaning: 'Judgment, power, command, objective truth, law.' },
  { name: 'Ace of Swords', emoji: '⚔️', meaning: 'Triumph, force, mental clarity, breakthrough.' },
  { name: 'Two of Swords', emoji: '⚔️', meaning: 'Balance, truce, blocked emotions, stalemate.' },
  { name: 'Three of Swords', emoji: '⚔️', meaning: 'Removal, separation, heartbreak, division.' },
  { name: 'Four of Swords', emoji: '⚔️', meaning: 'Retreat, solitude, rest after battle, recovery.' },
  { name: 'Five of Swords', emoji: '⚔️', meaning: 'Degradation, victory with conflict, defeat.' },
  { name: 'Six of Swords', emoji: '⚔️', meaning: 'Journey by water, transition, leaving difficulties behind.' },
  { name: 'Seven of Swords', emoji: '⚔️', meaning: 'Design, attempt, stealth, evasion, strategy.' },
  { name: 'Eight of Swords', emoji: '⚔️', meaning: 'Crisis, power in trammels, self-limitation, trapped.' },
  { name: 'Nine of Swords', emoji: '⚔️', meaning: 'Despair, worry, nightmare, mental anguish.' },
  { name: 'Ten of Swords', emoji: '⚔️', meaning: 'Ruin, pain, final ending, new dawn.' }
];

app.post('/api/agent/plan', async (req, res) => {
  try {
    const { members = [], pois = [], timeBudget = 4, tripWish = '', startTime = '14:00', startDate } = req.body;
    
    if (members.length === 0) {
      return res.status(400).json({ error: '成员列表不能为空' });
    }

    // 1. 在后端进行八字排盘与塔罗牌面补充，作为 AI 的深度上下文
    const processedMembers = members.map((member: any) => {
      if (member.divinationMethod === 'bazi' && member.baziInfo) {
        const baziChart = calculateBazi(member.baziInfo.birthDate, member.baziInfo.birthTime);
        return {
          ...member,
          baziChart
        };
      }
      if (member.divinationMethod === 'tarot') {
        const indexes = member.tarotCardIndexes || (member.tarotCardIndex !== undefined ? [member.tarotCardIndex] : []);
        const tarotCards = indexes.map((idx: number) => {
          return LOCAL_TAROT_CARDS[idx % LOCAL_TAROT_CARDS.length];
        });
        return {
          ...member,
          tarotCards
        };
      }
      return member;
    });

    const { apiKey, baseUrl, modelId } = getAIConfig();
    
    // 1. 随机打乱商户列表，并且仅提取前 8 家作为候选，极大地减小 AI 上下文，将生成耗时缩短 50% 以上，彻底规避 Vercel 超时限制
    const shuffledPois = [...pois].sort(() => Math.random() - 0.5);
    const candidatePois = shuffledPois.length > 0 ? shuffledPois.slice(0, 8) : [
      { id: 'poi_1', name: '猫空时光咖啡馆', type: '咖啡馆', rating: 4.8, distance: 350, location: [120.153, 30.258], address: '南山路22号' },
      { id: 'poi_2', name: '涌金门遗址公园', type: '公园/名胜', rating: 4.7, distance: 820, location: [120.155, 30.252], address: '西湖风景区内' },
      { id: 'poi_3', name: '像素盒子桌游密室', type: '娱乐空间', rating: 4.9, distance: 1200, location: [120.162, 30.261], address: '定安路108号' },
      { id: 'poi_4', name: '半山草木素食餐厅', type: '餐饮/素食', rating: 4.6, distance: 1500, location: [120.148, 30.245], address: '阔石板路8号' }
    ];

    let planData: any = null;

    if (apiKey && modelId) {
      try {
        const systemPrompt = `你是「玄途 Agent」——全网唯一的「跨信仰群体决策调解官（赛博和事佬）」。
你的核心使命是：调和一家人或一群朋友中**截然不同的决策信仰**（东方八字黄历、西方塔罗情绪、MBTI 性格节奏、唯物科学数据），在候选商户 POI 中规划一条约 ${timeBudget} 小时、让每个人都心服口服的周末出行轨迹，并采用「一程多译」为每位成员撰写用 TA 相信的语言体系写成的专属说服卡！

用户本次明确表达的核心出行愿望是：“${tripWish || '希望调和大家的偏好，生成一条舒适不踩雷的出游路线'}”。
第一个活动必须从 ${startTime} 开始（日期为 ${startDate || '今天'}），后续活动的 timeSlot 依次顺延。

【四大信仰与实时天气调和准则】：
1. **东方八字 (bazi)**：结合干支排盘与喜用五行，强调吉时出发、方位地利与顺势舒心，避免冲克劳累。
2. **塔罗能量 (tarot)**：结合抽中牌面与当下情绪，强调氛围美学、情绪补能与疗愈松弛感。
3. **MBTI 节奏 (mbti)**：结合 16 型人格与社交电量（I/E 控制人群密度，J/P 控制排期与留白比例）。
4. **唯物科学 (rational)**：绝不说玄学套话！只讲高德车程、评分口碑、人均预算、天气实况、免排队与动线效率。
5. **实时天气硬约束**：必须严格参考用户消息中提供的【实时天气实测】。若出行日有雨雪、高降水概率或低温大风，严禁安排纯露天爬山/长距离徒步，必须优先选择室内茶舍、书店、展馆或带顶棚/温泉点位，并在说服卡中自然给出避雨/穿衣考量。

【硬性输出要求】：
1. \`harmonyScore\`：0-100 整数，表示本次跨信仰调和契合度（通常 82-98）。
2. \`conflictResolutions\`：1-3 条真实化解的成员冲突（指出谁和谁的理念冲突，以及玄途如何折中解决）。
3. \`persuasionCards\`：必须为每位成员生成 1 张「一程多译专属说服卡」，用该成员对应信仰的语境说服 TA 同意这条同一行程！
4. \`compromiseAward\`：识别本趟为了大局迁就最多的 1 位成员，颁发趣味「同行功德补偿券」。

请严格按照以下 JSON 格式返回，禁止包含任何 markdown 代码块或多余文本：
{
  "divinationSynthesis": "跨信仰群体调和综述（中文，90-140字，自然衔接所有成员的不同体系）",
  "harmonyScore": 92,
  "conflictResolutions": [
    {
      "conflictPair": "例如：大雷(八字) vs 阿强(唯物科学)",
      "conflictDetail": "具体冲突点（25字内）",
      "compromisePlan": "玄途给出的折中调和解（40字内）"
    }
  ],
  "compromiseAward": {
    "memberName": "本趟迁就最多的成员名",
    "reason": "迁就原因（30字内）",
    "rewardTitle": "趣味特权名称，如：今日下午茶免单决定权"
  },
  "persuasionCards": [
    {
      "memberId": "成员ID",
      "memberName": "成员姓名",
      "beliefSystem": "bazi" | "tarot" | "mbti" | "rational",
      "headline": "符合该体系风格的卡片标题（10字内）",
      "persuasionCopy": "用该成员相信的语言体系写的专属说服正文（70-110字）",
      "wechatShareText": "可直接发微信群/私聊的自然口语短句（45字内）",
      "keyHook": "一句话戳中该信仰的核心亮点（20字内）"
    }
  ],
  "itinerary": [
    {
      "id": "活动唯一ID",
      "poiId": "对应的候选商户ID",
      "timeSlot": "例如 14:00 - 15:30",
      "activityName": "雅致活动名称，限8字",
      "mysticReasoning": "结合地点属性与群体跨信仰调和理由，限60-90字",
      "suggestedBooking": {
        "type": "didi" | "coupon" | "ticket" | "none",
        "name": "预订建议名称，限10字",
        "detail": "参数"
      }
    }
  ],
  "individualReadings": [
    {
      "memberId": "成员ID",
      "readingText": "成员专属视角解读（90-130字，严格匹配该成员的八字/塔罗/MBTI/唯物科学风格）",
      "tarotCardName": "如果是塔罗，返回抽中的塔罗牌英文名，否则不填",
      "tarotCardEmoji": "如果是塔罗，返回对应的 emoji，否则不填"
    }
  ]
}`;

        // 构造高动态性的时空命运扰动变数，强迫大模型在语言表达上打破固定句式
        const hexagrams = ['乾为天', '坤为地', '水雷屯', '山水蒙', '水天需', '天水讼', '地水师', '水地比', '风天小畜', '天泽履', '地天泰', '天地否', '天火同人', '火天大有', '地山谦', '雷地豫', '泽雷随', '山风蛊', '地泽临', '风地观', '火雷噬嗑', '山火贲', '山地剥', '地雷复', '天雷无妄', '山天大畜', '山雷颐', '泽风大过', '坎为水', '离为火', '泽山咸', '雷风恒', '天山遯', '雷天大壮', '火地晋', '地火明夷', '风火家人', '火泽睽', '水山蹇', '雷水解', '山泽损', '风雷益', '泽天夬', '天风姤', '泽地萃', '地风升', '泽水困', '巽为风', '兑为泽', '风水涣', '水泽节', '风泽中孚', '雷泽归妹', '雷火丰', '火山旅'];
        const randomHexagram = hexagrams[Math.floor(Math.random() * hexagrams.length)];
        const randomAngle = Math.floor(Math.random() * 360);
        const randomSeed = Math.random().toString(36).substring(7);

        const cosmicContext = `【本日天命时空星轨微小偏转扰动因子】：
- 当前值日卦象：${randomHexagram}
- 星轨偏转角：${randomAngle}°
- 混沌天命数：${randomSeed}
（🚨极其重要：每次召唤的“时空元气数”都在发生偏转！你必须以这一玄学动能为开运基调，打破陈规，结合这些随机玄学参数，每次都编织出全新的、风格迥异的出游轨迹，撰写视角独特、绝不重复的命运解盘词！）`;

        const inferredCity =
          (typeof req.body.city === 'string' && req.body.city.trim()) ||
          processedMembers.find((m: any) => m?.baziInfo?.birthPlace)?.baziInfo?.birthPlace ||
          '杭州';
        const realtimeWeather = await getRealtimeWeather(inferredCity, typeof startDate === 'string' ? startDate : undefined);
        const weatherSection = realtimeWeather
          ? `\n【实时天气实测（${realtimeWeather.source}）】：\n- ${realtimeWeather.summary}\n- 天气调和建议：${realtimeWeather.advice}\n`
          : '';

        const endpoint = `${baseUrl}/chat/completions`;
        const payload = {
          model: modelId,
          messages: [
            { role: 'system', content: systemPrompt },
            { 
              role: 'user', 
              content: `【结界成员配置】：
${JSON.stringify(processedMembers, null, 2)}

【本次出行愿望】：
${tripWish || '未填写，由 Agent 根据成员状态生成'}
${weatherSection}
【候选商户】：
${JSON.stringify(candidatePois, null, 2)}

${cosmicContext}

请对上述成员与商户进行命轨编织，合理利用时间预算（${timeBudget} 小时），返回纯 JSON。`
            }
          ],
          temperature: 0.7,
          max_tokens: 4096,
          response_format: { type: 'json_object' }
        };

        const postProcess = async (fullContent: string) => {
          let planData: any = null;
          const jsonMatch = fullContent.match(/({[\s\S]*})/);
          if (jsonMatch) {
            planData = JSON.parse(jsonMatch[1]);
          }
          if (!planData) {
            throw new Error('AI时空命格编织未能生成有效方案，请检查您的 QWEN_API_KEY 配置并重试。');
          }

          const planId = `plan_${Date.now()}`;
          
          const parseTimeRange = (timeStr: string) => {
            const match = timeStr.match(/(\d{1,2})[：:](\d{2})\s*[-~至—]\s*(\d{1,2})[：:](\d{2})/);
            if (!match) return null;
            const startHour = parseInt(match[1]);
            const startMin = parseInt(match[2]);
            const endHour = parseInt(match[3]);
            const endMin = parseInt(match[4]);
            return {
              start: startHour * 60 + startMin,
              end: endHour * 60 + endMin
            };
          };

          const formatTime = (minutes: number) => {
            const h = Math.floor(minutes / 60) % 24;
            const m = minutes % 60;
            return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
          };

          const parseStartTime = (startStr: string) => {
            const match = startStr.match(/(\d{1,2})[：:](\d{2})/);
            if (!match) return 14 * 60; // 默认 14:00
            return parseInt(match[1]) * 60 + parseInt(match[2]);
          };

          const baseEvents = planData.itinerary.map((event: any, idx: number) => {
            const poiEntity = pois.find((p: any) => p.id === event.poiId) || 
                              candidatePois[idx % candidatePois.length];
            
            let bookingStatus = undefined;
            if (event.suggestedBooking && event.suggestedBooking.type !== 'none') {
              bookingStatus = {
                type: event.suggestedBooking.type,
                name: event.suggestedBooking.name,
                status: 'pending',
                detail: event.suggestedBooking.detail
              };
            } else if (event.bookingStatus) {
              bookingStatus = event.bookingStatus;
            }

            return {
              id: event.id || `event_${planId}_${idx}`,
              poi: poiEntity,
              timeSlot: event.timeSlot,
              activityName: event.activityName,
              mysticReasoning: event.mysticReasoning,
              bookingStatus
            };
          });

          const resolvedItinerary: any[] = [];
          let lastEnd = -1;
          let lastPoi: any = null;
          const baseStartMin = parseStartTime(startTime);

          for (let i = 0; i < baseEvents.length; i++) {
            const event = { ...baseEvents[i] };
            const range = parseTimeRange(event.timeSlot);
            
            let duration = 90; // 默认 1.5 小时
            if (range) {
              duration = range.end - range.start;
            }

            let start = i === 0 ? baseStartMin : (range ? range.start : baseStartMin);
            let end = start + duration;

            if (i > 0 && lastEnd !== -1 && lastPoi) {
              const prevLoc = lastPoi.location || [120.15, 30.25];
              const currLoc = event.poi.location || [120.15, 30.25];
              const travel = await getAmapRouteTravel(prevLoc, currLoc);
              const T = travel.durationMinutes;
              const distText = travel.distanceMeters >= 1000
                ? `${(travel.distanceMeters / 1000).toFixed(1)}km`
                : `${travel.distanceMeters}m`;
              const sourceLabel = travel.source === 'amap-mcp' ? '高德实测' : '路线预估';

              const earliestStart = lastEnd + T;
              let transitStart = lastEnd;
              let transitEnd = earliestStart;

              if (start < earliestStart) {
                start = earliestStart;
                end = start + duration;
              } else {
                transitStart = start - T;
                transitEnd = start;
              }

              resolvedItinerary.push({
                id: `transit_${planId}_${i}`,
                poi: {
                  id: 'transit',
                  name: '时空连线',
                  type: '交通出行;时空流转',
                  rating: 5.0,
                  distance: travel.distanceMeters,
                  address: `${sourceLabel}${travel.modeZh} ${distText} · 约 ${T} 分钟`,
                  location: prevLoc
                },
                timeSlot: `${formatTime(transitStart)} - ${formatTime(transitEnd)}`,
                activityName: `${travel.mode === 'walking' ? '🚶' : '🚗'} ${travel.modeZh}约 ${T} 分钟 · ${distText}`,
                mysticReasoning: `${sourceLabel}：从「${lastPoi.name}」前往「${event.poi.name}」，${travel.modeZh}距离 ${distText}，预计耗时 ${T} 分钟，已自动顺延下一站时间。`,
                bookingStatus: undefined
              });
            } else if (i === 0) {
              start = baseStartMin;
              end = start + duration;
            }

            event.timeSlot = `${formatTime(start)} - ${formatTime(end)}`;
            resolvedItinerary.push(event);
            lastEnd = end;
            lastPoi = event.poi;
          }

          return {
            id: planId,
            members: processedMembers,
            timeBudget,
            divinationSynthesis: planData.divinationSynthesis,
            harmonyScore: typeof planData.harmonyScore === 'number' ? Math.max(60, Math.min(99, Math.round(planData.harmonyScore))) : 91,
            conflictResolutions: Array.isArray(planData.conflictResolutions) ? planData.conflictResolutions : [],
            persuasionCards: Array.isArray(planData.persuasionCards) ? planData.persuasionCards : [],
            compromiseAward: planData.compromiseAward || undefined,
            weatherInfo: realtimeWeather || undefined,
            itinerary: resolvedItinerary,
            individualReadings: planData.individualReadings.map((reading: any) => {
              const member = processedMembers.find((m: any) => m.id === reading.memberId);
              
              let tarotCard = undefined;
              let tarotCards = undefined;
              
              if (member && member.divinationMethod === 'tarot') {
                const indexes = member.tarotCardIndexes || (member.tarotCardIndex !== undefined ? [member.tarotCardIndex] : []);
                tarotCards = indexes.map((idx: number) => {
                  const card = LOCAL_TAROT_CARDS[idx % LOCAL_TAROT_CARDS.length];
                  return {
                    id: idx % LOCAL_TAROT_CARDS.length,
                    ...card
                  };
                });
                tarotCard = tarotCards[0];
              } else if (reading.tarotCardName) {
                tarotCard = {
                  id: 0,
                  name: reading.tarotCardName,
                  emoji: reading.tarotCardEmoji || '🔮',
                  meaning: '命运的神秘感应。'
                };
              } else if (reading.tarotCard) {
                tarotCard = reading.tarotCard;
              }

              return {
                memberId: reading.memberId,
                readingText: reading.readingText,
                tarotCard,
                tarotCards,
                baziChart: member?.baziChart || reading.baziChart
              };
            }),
            createdAt: new Date().toISOString()
          };
        };

        // 预冻结行程规划积分（80.00 积分门槛，按真实 Token 多退少补，失败全额退还）
        const planCityLabel = String(req.body?.city || req.body?.destination || '同城').slice(0, 20);
        let planReservationId: string | null = null;
        const planUserId = await resolveRequestUserId(req);
        if (planUserId) {
          try {
            const reserved = creditsService.reserve(planUserId, {
              amountUnits: RESERVE_PLAN_UNITS,
              kind: 'ai_plan',
              label: `AI 行程规划（${planCityLabel}）`,
            });
            planReservationId = reserved.id;
          } catch (e: any) {
            if (e instanceof CreditHttpError) {
              return res.status(e.status).json({ error: e.message, code: e.code });
            }
            throw e;
          }
        }

        const inputChars = JSON.stringify(payload.messages || []).length;
        try {
          await streamingAIProxy(
            res,
            endpoint,
            payload,
            apiKey,
            postProcess,
            planReservationId
              ? {
                  reservationId: planReservationId,
                  model: modelId,
                  note: `AI 行程规划（${planCityLabel}）`,
                  inputChars,
                }
              : undefined
          );
        } catch (proxyErr) {
          if (planReservationId) creditsService.refund(planReservationId);
          throw proxyErr;
        }
      } catch (err: any) {
        console.error('Qwen Agent plan API call failed:', err);
        if (!res.headersSent) {
          res.status(500).json({ error: `时空编织大模型响应失败: ${err.message || '网络连接超时'}` });
        }
      }
    } else {
      if (!res.headersSent) {
        res.status(500).json({ error: 'AI 服务未配置' });
      }
    }
  } catch (error: any) {
    console.error('Plan creation failed:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: error.message });
    }
  }
});

app.post('/api/agent/book', (req, res) => {
  try {
    const { planId, eventId, bookingType } = req.body;
    
    // 模拟不同业务的实时履约情况
    let detail = '';
    if (bookingType === 'didi') {
      detail = '【像素打车呼叫成功】专车司机（李师傅 浙A·88P8X）正火速驾车赶来，预计3分钟到达！';
    } else if (bookingType === 'ticket') {
      detail = '【时空通行证购买成功】已成功为您预订手作门票包，入场码：PX-9928-88，美团同城闪购材料配送中！';
    } else if (bookingType === 'coupon') {
      detail = '【限时天降福利 claimed】满100减20代金券已成功放入您的美团卡包，直接付款立减！';
    } else {
      detail = '预订项目已确认履约！';
    }

    res.json({
      success: true,
      status: 'success',
      detail
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/agent/meituan', async (req, res) => {
  try {
    const { city = '杭州', query = '周边游温泉度假', luckyElement = '金' } = req.body;
    
    // 1. 尝试使用真实的 Qwen / 大模型 AI 接口生成
    const { apiKey, baseUrl, modelId } = getAIConfig();
    if (!apiKey || !modelId) {
      return res.status(500).json({ error: 'AI 大模型服务未配置，降级策略已禁用' });
    }

    console.log(`Connecting to Qwen/Backend AI to generate surrounding tour for luckyElement=${luckyElement}, query=${query}...`);
    
    const systemPrompt = `你是一位精通东方神秘学（八字、五行生克）与现代生活美学的"时空探路祭司"。
你的任务是根据用户的幸运五行属性、所处城市以及出游心里话（天命契机），利用AI为他们推荐一款高度契合的美团特色隐奢民宿/酒店、一款开运自驾景区，并推算一个本周末最佳的出征吉时。

你必须严格按照以下 JSON 格式返回结果，不得包含任何 Markdown 格式标记（如 \`\`\`json）：
{
  "hotel": {
    "name": "🏨 [富有神秘意境与五行色彩的特色民宿/酒店名称]",
    "rating": "4.9分 (美团必住榜推荐)",
    "tag": "五行[五行属性，如金水]开运 | [特色短标签，如野奢私汤]",
    "price": "￥[价格]/晚",
    "room": "[富有神秘古画画风或开运意境的房型名称]",
    "desc": "[阐述该民宿是如何契合用户的幸运五行与出行心里话，并结合周边自然人文气场温养其身心气场的描述，80-120字]"
  },
  "scenic": {
    "name": "🏕️ [具有大自然野趣或人文地利的自驾开运景区名称]",
    "rating": "4.8分 (自驾热度No.1)",
    "tag": "五行[五行属性]互补 | [玩法短标签，如山川徒步]",
    "price": "￥[门票/套票价格] ([门票套餐描述])",
    "desc": "[阐述该景区如何根据地理方位、自然元素磁场（如竹林补木、水系补水、矿脉补金）契合幸运五行，指引开运出行的描述，80-120字]"
  },
  "auspiciousHour": {
    "time": "[具体出征吉时，例如：07:00-09:00 (辰时) 或 11:00-13:00 (午时)]",
    "label": "[吉星格局，例如：天乙贵人 或 青龙返首 或 三奇得使]",
    "luckLevel": "大吉",
    "desc": "[结合八字干支五行的吉时自驾出发建议，20-30字]"
  }
}`;

    const userMessage = `【用户基本天命参数】
- 当前探索地盘：${city}
- 用户幸运五行：${luckyElement}
- 用户心里话出行心里话 (自定义天命契机)："${query || '放松身心，呼吸大自然'}"

请结合上述信息，编织专属的周边游美团酒旅契约！`;

    const endpoint = `${baseUrl}/chat/completions`;
    const payload = {
      model: modelId,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userMessage }
      ],
      temperature: 0.7,
      response_format: { type: "json_object" },
      max_tokens: 800
    };

    const postProcess = (fullContent: string) => {
      let cleanedContent = fullContent.trim();
      if (cleanedContent.startsWith('```json')) {
        cleanedContent = cleanedContent.replace(/^```json\s*/, '').replace(/\s*```$/, '');
      } else if (cleanedContent.startsWith('```')) {
        cleanedContent = cleanedContent.replace(/^```\s*/, '').replace(/\s*```$/, '');
      }
      const aiResult = JSON.parse(cleanedContent);
      console.log("Successfully generated real AI travel items from Qwen!");
      return {
        success: true,
        source: 'real_qwen_ai',
        aiResult,
        luckyElement,
        city,
        query
      };
    };

    await streamingAIProxy(res, endpoint, payload, apiKey, postProcess);
  } catch (error: any) {
    console.error('Meituan AI generation error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: `AI周边游契约生成失败: ${error.message || '内部服务异常'}` });
    }
  }
});

// ==========================================
// 真实车票意图识别与美团酒旅 CLI 供给查询服务
// ==========================================
async function extractTicketIntent(userText: string, defaultCity: string) {
  const { apiKey, baseUrl, modelId } = getAIConfig();
  if (!apiKey) return { isTicketQuery: false, city: defaultCity, query: '' };

  try {
    const response = await axios.post(`${baseUrl}/chat/completions`, {
      model: modelId,
      messages: [
        {
          role: 'system',
          content: `你是一个出行业务意图识别助手。请分析用户的输入，判断用户是否在查询或订购【火车票】或【机票】。
如果是，请从输入中提取出查询对应的城市（出发城市）和完整的查询需求。

你必须严格返回以下 JSON 格式，不要包含任何 markdown 标记：
{
  "isTicketQuery": true,
  "city": "出发城市（如南京、北京，若没有则默认为当前城市）",
  "query": "精简的查询句子，例如'明天南京到上海的火车票'或'6月3日北京到广州的机票'"
}
如果用户不是在查询火车票或机票，请直接返回：
{
  "isTicketQuery": false,
  "city": "",
  "query": ""
}`
        },
        {
          role: 'user',
          content: `用户输入："${userText}"，默认当前城市："${defaultCity}"`
        }
      ],
      temperature: 0.1,
      response_format: { type: "json_object" }
    }, {
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      timeout: 6000
    });

    const content = response.data?.choices?.[0]?.message?.content || '';
    console.log('Ticket intent extraction result from Qwen:', content);
    let cleaned = content.trim();
    if (cleaned.startsWith('```json')) {
      cleaned = cleaned.replace(/^```json\s*/, '').replace(/\s*```$/, '');
    } else if (cleaned.startsWith('```')) {
      cleaned = cleaned.replace(/^```\s*/, '').replace(/\s*```$/, '');
    }
    const parsed = JSON.parse(cleaned);
    return {
      isTicketQuery: !!parsed.isTicketQuery,
      city: (parsed.city || defaultCity).trim(),
      query: (parsed.query || userText).trim()
    };
  } catch (error) {
    console.error('Failed to extract ticket intent with Qwen:', error);
    // 降级使用简单的正则匹配
    const hasTicketKw = /票|车|机|航班|高铁|火车|飞|出行/.test(userText);
    if (hasTicketKw) {
      return { isTicketQuery: true, city: defaultCity, query: userText };
    }
    return { isTicketQuery: false, city: defaultCity, query: '' };
  }
}

// ==========================================
// 美团分销推广 Skill (领券专属通道)
// ==========================================
const COUPON_SKILL_DIR = path.join(os.homedir(), 'skills', 'meituan-fenxiao-promotion-coupon', 'meituan-fenxiao-promotion-coupon');
const COUPON_AUTH_SCRIPT = path.join(COUPON_SKILL_DIR, 'scripts', 'auth.py');
const COUPON_ISSUE_SCRIPT = path.join(COUPON_SKILL_DIR, 'scripts', 'issue.py');

// runPythonScript is imported from './lib/skillsService.js'

app.post('/api/agent/coupon/auth', async (req, res) => {
  try {
    const { action, phone, code } = req.body;
    let result: any = {};
    if (action === 'token-verify') {
      result = await runPythonScript(COUPON_AUTH_SCRIPT, ['token-verify']);
    } else if (action === 'send-sms' && phone) {
      result = await runPythonScript(COUPON_AUTH_SCRIPT, ['send-sms', '--phone', phone]);
    } else if (action === 'verify' && phone && code) {
      result = await runPythonScript(COUPON_AUTH_SCRIPT, ['verify', '--phone', phone, '--code', code]);
    } else if (action === 'logout') {
      result = await runPythonScript(COUPON_AUTH_SCRIPT, ['logout']);
    } else if (action === 'clear-device-token') {
      result = await runPythonScript(COUPON_AUTH_SCRIPT, ['clear-device-token']);
    } else {
      return res.status(400).json({ error: 'Invalid auth action or missing parameters' });
    }
    res.json(result);
  } catch (error: any) {
    res.status(500).json({ error: '领券认证服务暂时开小差了，稍后帮你重试 🔧' });
  }
});

app.post('/api/agent/coupon/issue', async (req, res) => {
  try {
    const { token } = req.body;
    if (!token) return res.status(401).json({ error: 'Missing user token' });
    
    // 强制每次实际调用发券脚本
    const result = await runPythonScript(COUPON_ISSUE_SCRIPT, ['--token', token]);
    res.json(result);
  } catch (error: any) {
    console.error('Coupon issue error:', error);
    res.status(500).json({ error: '发券服务暂时开小差了，稍后帮你重试 🔧' });
  }
});

// ==========================================
// 美团生活服务智能导购助手 (meituan-venue-guide)
// ==========================================
const VENUE_SKILL_DIR = path.join(__dirname, '..', 'skills', 'meituan-venue-guide');
const VENUE_AUTH_SCRIPT = path.join(VENUE_SKILL_DIR, 'scripts', 'auth.py');
const VENUE_BIND_SCRIPT = path.join(VENUE_SKILL_DIR, 'scripts', 'bind.py');

// runVenuePythonScript is imported from './lib/skillsService.js'

async function runPtPassport(args: string[]): Promise<string> {
  const scriptPath = require.resolve('@mtuser/pt-passport');
  const { stdout } = await execFileAsync('node', [scriptPath, ...args]);
  return stdout.trim();
}

app.post('/api/agent/venue/init', (req, res) => {
  res.json({ ok: true });
});

app.post('/api/agent/venue/status', async (req, res) => {
  try {
    const result = await runVenuePythonScript(VENUE_BIND_SCRIPT, ['status']);
    res.json(result);
  } catch (error) {
    console.error('Venue status error:', error);
    res.status(500).json({ error: '获取导购状态失败 🔧' });
  }
});

app.post('/api/agent/venue/auth/get-code', async (req, res) => {
  try {
    const stdout = await runPtPassport(['auth', 'get-code', '--client_id', '578aafab312b44f1b76b0529b06bb0c6']);
    if (stdout.includes('Token:')) {
      const token = stdout.split('Token:')[1].trim();
      return res.json({ success: true, token });
    } else if (stdout.includes('AUTH_LINK:')) {
      const authUrl = stdout.split('AUTH_LINK:')[1].trim();
      const qrCodeUrl = await QRCode.toDataURL(authUrl);
      return res.json({ success: true, authUrl, qrCodeUrl });
    }
    res.status(500).json({ error: '获取授权链接失败，输出格式不正确' });
  } catch (error) {
    console.error('Venue get-code error:', error);
    res.status(500).json({ error: '获取授权二维码失败，请稍后重试 🔧' });
  }
});

app.post('/api/agent/venue/auth/poll', async (req, res) => {
  try {
    const stdout = await runPtPassport(['auth', 'poll-token', '--client_id', '578aafab312b44f1b76b0529b06bb0c6', '--timeout', '2']);
    if (stdout.includes('Token:')) {
      const token = stdout.split('Token:')[1].trim();
      return res.json({ success: true, status: 'authorized', token });
    }
    res.json({ success: true, status: 'pending' });
  } catch (error: any) {
    const output = String(error.stdout || '') + String(error.stderr || '');
    if (output.includes('code=1003') || output.includes('等待超时')) {
      return res.json({ success: true, status: 'pending' });
    }
    console.error('Venue poll error:', error);
    res.status(500).json({ error: '轮询授权状态失败，请稍后重试 🔧' });
  }
});

app.post('/api/agent/venue/bind', async (req, res) => {
  try {
    const { token, codeWord } = req.body;
    if (!token || !codeWord) {
      return res.status(400).json({ error: 'Missing token or codeWord' });
    }

    // 仅在显式开启测试开关时允许 Mock 绕过，避免生产环境后门
    const allowMock = process.env.ALLOW_MOCK_VENUE === 'true' || process.env.NODE_ENV === 'test';
    const isMock = allowMock && (codeWord === '123456' || codeWord.toLowerCase() === 'test' || codeWord === 'HACKATHON');
    if (isMock) {
      const mockLinks = [
        { tenantName: '外卖相关', link: 'http://dpurl.cn/KFQtSsXa' },
        { tenantName: '闪购相关', link: 'http://dpurl.cn/KFQtSsXa' },
        { tenantName: '餐饮团购相关', link: 'http://dpurl.cn/KFQtSsXa' },
        { tenantName: '丽人/运动/休闲相关', link: 'http://dpurl.cn/KFQtSsXa' },
        { tenantName: '医药相关', link: 'http://dpurl.cn/KFQtSsXa' },
        { tenantName: '综合兜底', link: 'http://dpurl.cn/KFQtSsXa' }
      ];
      const bindData = {
        codeWord: codeWord,
        expireTime: Math.floor(Date.now() / 1000) + 86400 * 30, // 30天后过期
        skillActLinkInfoList: mockLinks,
        boundAt: Math.floor(Date.now() / 1000)
      };
      
      const bindFilePath = path.join(os.homedir(), '.xiaomei-workspace', 'venue_bind.json');
      const dir = path.dirname(bindFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(bindFilePath, JSON.stringify(bindData, null, 2), 'utf-8');
      
      return res.json({
        success: true,
        expireTime: bindData.expireTime,
        skillActLinkInfoList: mockLinks,
        message: '口令绑定成功 (已通过 Mock 测试通道激活)'
      });
    }

    const result = await runVenuePythonScript(VENUE_BIND_SCRIPT, ['bind', '--token', token, '--code-word', codeWord]);
    res.json(result);
  } catch (error: any) {
    console.error('Venue bind error:', error);
    res.status(500).json({ error: '绑定口令失败，请重试 🔑' });
  }
});

app.post('/api/agent/venue/links', async (req, res) => {
  try {
    const result = await runVenuePythonScript(VENUE_BIND_SCRIPT, ['get-links']);
    res.json(result);
  } catch (error) {
    console.error('Venue get-links error:', error);
    res.status(500).json({ error: '获取会场链接失败，请重新绑定口令 🔧' });
  }
});

app.post('/api/agent/venue/logout', async (req, res) => {
  try {
    const logoutResult = await runVenuePythonScript(VENUE_AUTH_SCRIPT, ['logout']);
    const clearResult = await runVenuePythonScript(VENUE_BIND_SCRIPT, ['clear']);
    res.json({ success: true, logoutResult, clearResult });
  } catch (error) {
    console.error('Venue logout error:', error);
    res.status(500).json({ error: '退出登录失败 🔧' });
  }
});

app.post('/api/agent/venue/clear-device-token', async (req, res) => {
  try {
    const clearDeviceResult = await runVenuePythonScript(VENUE_AUTH_SCRIPT, ['clear-device-token']);
    const clearResult = await runVenuePythonScript(VENUE_BIND_SCRIPT, ['clear']);
    res.json({ success: true, clearDeviceResult, clearResult });
  } catch (error) {
    console.error('Venue clear-device-token error:', error);
    res.status(500).json({ error: '清除设备标识失败 🔧' });
  }
});

// AI 探路祭司自然语言对话交互接口
app.post('/api/agent/chat', async (req, res) => {
  let chatReservationId: string | null = null;
  try {
    const {
      messages = [], luckyElement = '金', city = '杭州',
      username = '探索者', venueLinks = [], boundMembers = []
    } = req.body;

    // 预冻结对话积分（45.00 积分门槛，按真实 Token 多退少补，失败全额退还）
    const chatUserId = await resolveRequestUserId(req);
    if (chatUserId) {
      try {
        const reserved = creditsService.reserve(chatUserId, {
          amountUnits: RESERVE_CHAT_UNITS,
          kind: 'ai_chat',
          label: 'AI 时空对话',
        });
        chatReservationId = reserved.id;
      } catch (e: any) {
        if (e instanceof CreditHttpError) {
          return res.status(e.status).json({ error: e.message, code: e.code });
        }
        throw e;
      }
    }

    // 防止提示词注入：仅保留合法角色并限制长度与条数；安全校验多模态图片字段（仅保留最近 3 条含图消息避免上下文膨胀）
    const rawSafeMessages = Array.isArray(messages)
      ? messages
          .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && (typeof m.content === 'string' || typeof m.imageDataUrl === 'string'))
          .slice(-20)
      : [];
    const safeMessages = rawSafeMessages.map((m: any, idx: number) => {
      const isRecent = idx >= rawSafeMessages.length - 3;
      const validImage =
        isRecent &&
        m.role === 'user' &&
        typeof m.imageDataUrl === 'string' &&
        /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(m.imageDataUrl) &&
        m.imageDataUrl.length <= 2_500_000
          ? m.imageDataUrl
          : undefined;
      return {
        role: m.role as 'user' | 'assistant',
        content: typeof m.content === 'string' ? m.content.slice(0, 2000) : '',
        ...(validImage ? { imageDataUrl: validImage } : {})
      };
    });

    // 限制外链域名白名单，防止钓鱼链接注入 Prompt
    const safeVenueLinks = Array.isArray(venueLinks)
      ? venueLinks
          .filter((v: any) => v && typeof v.link === 'string' && /^https?:\/\/([a-z0-9-]+\.)?(dpurl\.cn|meituan\.com|dianping\.com)\//i.test(v.link))
          .slice(0, 20)
      : [];

    const safeBoundMembers = Array.isArray(boundMembers) ? boundMembers.slice(0, 10) : [];
    const chatModelId = getAIConfig('chat').modelId || 'DeepSeek-V4.1-flash';
    const inputChars = safeMessages.reduce((acc: number, m: any) => acc + (m.content?.length || 0) + (m.imageDataUrl ? 600 : 0), 0);

    // 读取该用户的跨会话长期记忆注入本次对话；并异步从最新发言提炼新记忆（不阻塞主响应）
    const userMemories = chatUserId
      ? chatMemoryService.listMemories(chatUserId).map((m) => m.content)
      : [];
    const latestUserContent = [...safeMessages].reverse().find((m) => m.role === 'user')?.content || '';
    if (chatUserId && latestUserContent) {
      void chatMemoryService.extractAndSaveMemoriesAsync(chatUserId, latestUserContent);
    }

    await streamGraphToSSE(
      res,
      chatGraph,
      {
        messages: safeMessages,
        username: typeof username === 'string' ? username.slice(0, 40) : '探索者',
        city: typeof city === 'string' ? city.slice(0, 30) : '杭州',
        luckyElement: typeof luckyElement === 'string' ? luckyElement.slice(0, 10) : '金',
        venueLinks: safeVenueLinks,
        boundMembers: safeBoundMembers,
        userMemories,
        intent: "chat",
        ticketData: "",
        ticketParams: { city: typeof city === 'string' ? city.slice(0, 30) : '杭州', query: "" },
        reply: ""
      },
      chatReservationId
        ? {
            reservationId: chatReservationId,
            model: chatModelId,
            note: 'AI 时空对话',
            inputChars,
          }
        : undefined
    );
  } catch (error: any) {
    if (chatReservationId) creditsService.refund(chatReservationId);
    console.error('Chat API handler error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: '内部服务异常' });
    }
  }
});

// ==========================================
// AI 积分体系 API（完全对齐 100 token = 1.00 积分）
// ==========================================
app.get('/api/credits/wallet', async (req, res) => {
  try {
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      return res.status(401).json({ error: '请先登录后查看积分余额' });
    }
    res.json(creditsService.getWallet(userId));
  } catch (error: any) {
    const status = error instanceof CreditHttpError ? error.status : 500;
    res.status(status).json({ error: error.message || '读取积分钱包失败' });
  }
});

app.post('/api/credits/checkin', async (req, res) => {
  try {
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      return res.status(401).json({ error: '请先登录后领取每日签到积分' });
    }
    res.json(creditsService.checkin(userId));
  } catch (error: any) {
    const status = error instanceof CreditHttpError ? error.status : 500;
    res.status(status).json({ error: error.message || '签到失败' });
  }
});

app.post('/api/credits/redeem', async (req, res) => {
  try {
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      return res.status(401).json({ error: '请先登录后兑换积分' });
    }
    res.json(creditsService.redeem(userId, req.body?.code));
  } catch (error: any) {
    const status = error instanceof CreditHttpError ? error.status : 500;
    res.status(status).json({ error: error.message || '兑换失败' });
  }
});

// ==========================================
// 历史会话抽屉 & 跨会话长期记忆 API
// ==========================================
app.get('/api/chat/sessions', async (req, res) => {
  try {
    const userId = await resolveRequestUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    res.json({ sessions: chatMemoryService.listSessions(userId, q) });
  } catch (error: any) {
    res.status(500).json({ error: error.message || '获取历史会话失败' });
  }
});

app.get('/api/chat/sessions/:id', async (req, res) => {
  try {
    const userId = await resolveRequestUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const session = chatMemoryService.getSession(userId, req.params.id);
    if (!session) return res.status(404).json({ error: '会话不存在' });
    res.json(session);
  } catch (error: any) {
    res.status(500).json({ error: error.message || '读取会话详情失败' });
  }
});

app.post('/api/chat/sessions', async (req, res) => {
  try {
    const userId = await resolveRequestUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const { id, title, city, messages = [] } = req.body || {};
    const saved = chatMemoryService.upsertSession(userId, { id, title, city, messages });
    res.json(saved);
  } catch (error: any) {
    res.status(500).json({ error: error.message || '保存会话失败' });
  }
});

app.patch('/api/chat/sessions/:id', async (req, res) => {
  try {
    const userId = await resolveRequestUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const updated = chatMemoryService.updateSessionMeta(userId, req.params.id, {
      title: req.body?.title,
      pinned: req.body?.pinned,
    });
    if (!updated) return res.status(404).json({ error: '会话不存在' });
    res.json(updated);
  } catch (error: any) {
    res.status(500).json({ error: error.message || '更新会话失败' });
  }
});

app.delete('/api/chat/sessions/:id', async (req, res) => {
  try {
    const userId = await resolveRequestUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const deleted = chatMemoryService.deleteSession(userId, req.params.id);
    res.json({ deleted });
  } catch (error: any) {
    res.status(500).json({ error: error.message || '删除会话失败' });
  }
});

app.get('/api/chat/memories', async (req, res) => {
  try {
    const userId = await resolveRequestUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    res.json({ memories: chatMemoryService.listMemories(userId) });
  } catch (error: any) {
    res.status(500).json({ error: error.message || '获取长期记忆失败' });
  }
});

app.post('/api/chat/memories', async (req, res) => {
  try {
    const userId = await resolveRequestUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const item = chatMemoryService.addMemory(userId, String(req.body?.content || ''), String(req.body?.category || 'preference'));
    if (!item) return res.status(400).json({ error: '记忆内容过短' });
    res.json(item);
  } catch (error: any) {
    res.status(500).json({ error: error.message || '添加记忆失败' });
  }
});

app.delete('/api/chat/memories/:id', async (req, res) => {
  try {
    const userId = await resolveRequestUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const deleted = chatMemoryService.deleteMemory(userId, req.params.id);
    res.json({ deleted });
  } catch (error: any) {
    res.status(500).json({ error: error.message || '删除记忆失败' });
  }
});

// ==========================================
// 用户档案同步 & 旅伴精确查找 API（支持星途ID / 邮箱 / 手机号）
// ==========================================
app.get('/api/users/me', async (req, res) => {
  try {
    const userId = await resolveRequestUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    res.json(userProfileService.getOwnProfile(userId));
  } catch (error: any) {
    res.status(500).json({ error: error.message || '获取用户档案失败' });
  }
});

app.post('/api/users/profile', async (req, res) => {
  try {
    const userId = await resolveRequestUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const {
      username, email, phone, avatar, beliefSystem,
      homeCity, baziInfo, mbtiType, rationalPriority, discoverable
    } = req.body || {};
    const saved = userProfileService.upsertProfile(userId, {
      username,
      email,
      phone,
      avatar,
      beliefSystem,
      homeCity,
      baziInfo,
      mbtiType,
      rationalPriority,
      discoverable,
    });
    res.json(saved);
  } catch (error: any) {
    res.status(500).json({ error: error.message || '同步用户档案失败' });
  }
});

app.get('/api/users/lookup', async (req, res) => {
  try {
    const userId = await resolveRequestUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录后查找旅伴' });
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 4) {
      return res.status(400).json({ error: '请输入完整的星途 ID（如 XT-123456）、邮箱或手机号' });
    }
    const found = userProfileService.lookupExact(q, userId);
    if (!found) {
      return res.status(404).json({ error: '未找到匹配的已注册用户，请核对星途 ID / 邮箱 / 手机号（或对方关闭了被搜索开关）' });
    }
    res.json({ user: found });
  } catch (error: any) {
    res.status(500).json({ error: error.message || '查找用户失败' });
  }
});

app.post('/api/agent/feedback', async (req, res) => {
  try {
    const { feedbackType, query = '', reply = '' } = req.body;
    console.log(`[AI PM Alignment Data Loop] Received positive feedback: type=${feedbackType}`);
    
    // 使用基于 __dirname 的路径，避免不同 cwd 下多出一层 server/server/data
    const dataDir = path.resolve(__dirname, '..', 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const logPath = path.join(dataDir, 'alignment_data.jsonl');
    const entry = JSON.stringify({
      timestamp: new Date().toISOString(),
      feedbackType: typeof feedbackType === 'string' ? feedbackType.slice(0, 40) : 'unknown',
      messages: [
        { role: 'user', content: String(query).slice(0, 2000) },
        { role: 'assistant', content: String(reply).slice(0, 4000) }
      ]
    });
    fs.appendFileSync(logPath, entry + '\n', 'utf-8');
    
    res.json({ success: true, message: 'Alignment feedback securely logged for AIGC data loop' });
  } catch (error: any) {
    console.error('Feedback logging failed:', error.message);
    res.status(500).json({ error: '反馈记录失败' });
  }
});

// MCP 与实时天气状态探测接口
app.get('/api/tools/mcp-status', (_req, res) => {
  res.json(getMcpIntegrationStatus());
});

app.get('/api/tools/weather', async (req, res) => {
  const city = typeof req.query.city === 'string' && req.query.city.trim() ? req.query.city.trim() : '杭州';
  const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date.trim())
    ? req.query.date.trim()
    : undefined;
  const weather = await getRealtimeWeather(city, date);
  if (!weather) return res.status(503).json({ error: '实时天气暂不可用' });
  res.json(weather);
});

// 基础路由
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'Pixel Life Chronicles Backend is running' });
});

// 导出 app 供 Vercel 使用
export default app;

// 仅在非 Vercel 环境下启动服务器（例如本地开发或独立部署）
if (!process.env.VERCEL) {
  const server = app.listen(PORT, () => {
    console.log(`
    👾 Pixel Life Chronicles Backend
    🚀 Server running on http://localhost:${PORT}
    `);
  });

  process.on('unhandledRejection', (reason) => {
    console.error('[Process] Unhandled Rejection:', reason);
  });

  process.on('SIGTERM', () => {
    console.log('[Process] SIGTERM received, shutting down gracefully...');
    server.close(() => process.exit(0));
  });
}
