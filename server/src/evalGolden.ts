import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import 'dotenv/config';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BASE_URL = (process.env.EVAL_BASE_URL || 'http://localhost:3002').replace(/\/$/, '');

interface GoldenCase {
  id: string;
  category: string;
  subScenario: string;
  difficulty: string;
  endpoint: '/api/agent/plan' | '/api/agent/chat';
  input: Record<string, any>;
  expected: Record<string, any>;
  rubric: string;
}

interface CaseOutcome {
  id: string;
  category: string;
  subScenario: string;
  passed: boolean;
  latencyMs: number;
  failures: string[];
}

async function callSSEEndpoint(endpoint: string, body: Record<string, any>): Promise<any> {
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return res.json();
  }

  const raw = await res.text();
  let lastResult: any = null;
  let lastError: string | null = null;
  let streamedText = '';

  for (const rawLine of raw.split('\n')) {
    const line = rawLine.trim();
    if (!line.startsWith('data: ')) continue;
    const data = line.slice(6).trim();
    if (!data || data === '[DONE]') continue;
    try {
      const parsed = JSON.parse(data);
      if (parsed.type === 'chunk' && typeof parsed.content === 'string') {
        streamedText += parsed.content;
      } else if (parsed.type === 'result') {
        lastResult = parsed.data;
      } else if (parsed.type === 'error') {
        lastError = parsed.message || 'SSE error';
      }
    } catch {
      // ignore non-JSON SSE lines
    }
  }

  if (lastError) throw new Error(lastError);
  if (lastResult) return lastResult;
  if (streamedText) return { success: true, reply: streamedText };
  throw new Error('SSE stream completed without result');
}

function evaluateCase(tc: GoldenCase, output: any): string[] {
  const failures: string[] = [];
  const exp = tc.expected || {};

  if (tc.endpoint === '/api/agent/plan') {
    // 1. Required root fields
    if (Array.isArray(exp.requiredFields)) {
      for (const field of exp.requiredFields) {
        if (output?.[field] === undefined || output?.[field] === null) {
          failures.push(`缺少必填字段: ${field}`);
        }
      }
    }

    // 2. Harmony score bounds
    if (Array.isArray(exp.harmonyScoreRange) && typeof output?.harmonyScore === 'number') {
      const [min, max] = exp.harmonyScoreRange;
      if (output.harmonyScore < min || output.harmonyScore > max) {
        failures.push(`harmonyScore=${output.harmonyScore} 超出预期区间 [${min}, ${max}]`);
      }
    }

    // 3. Persuasion card count
    if (typeof exp.persuasionCardCount === 'number') {
      const actual = Array.isArray(output?.persuasionCards) ? output.persuasionCards.length : 0;
      if (actual !== exp.persuasionCardCount) {
        failures.push(`persuasionCards 数量不符: 期望 ${exp.persuasionCardCount}，实际 ${actual}`);
      }
    }

    // 4. Forbidden POIs / allowed POIs / max stops
    const itinerary: any[] = Array.isArray(output?.itinerary) ? output.itinerary : [];
    const nonTransit = itinerary.filter((e) => e?.poi?.id !== 'transit');

    if (Array.isArray(exp.mustAvoidPoiIds)) {
      for (const badId of exp.mustAvoidPoiIds) {
        if (nonTransit.some((e) => e?.poi?.id === badId)) {
          failures.push(`行程包含了应避开的 POI: ${badId}`);
        }
      }
    }

    if (Array.isArray(exp.allowedPoiIds)) {
      for (const e of itinerary) {
        const pid = e?.poi?.id;
        if (pid && !exp.allowedPoiIds.includes(pid)) {
          failures.push(`行程出现未在候选列表中的 POI: ${pid}`);
        }
      }
    }

    if (typeof exp.maxNonTransitStops === 'number' && nonTransit.length > exp.maxNonTransitStops) {
      failures.push(`非交通站点过多: 期望 ≤${exp.maxNonTransitStops}，实际 ${nonTransit.length}`);
    }

    if (typeof exp.firstStopStartTime === 'string' && nonTransit[0]?.timeSlot) {
      if (!String(nonTransit[0].timeSlot).startsWith(exp.firstStopStartTime)) {
        failures.push(`首站起始时间不符: 期望 ${exp.firstStopStartTime}，实际 ${nonTransit[0].timeSlot}`);
      }
    }

    // 5. Tone isolation rules per beliefSystem
    if (exp.toneRules && Array.isArray(output?.persuasionCards)) {
      for (const [belief, rule] of Object.entries<any>(exp.toneRules)) {
        const matchingCards = output.persuasionCards.filter((c: any) => c.beliefSystem === belief);
        if (matchingCards.length === 0) {
          failures.push(`未找到 ${belief} 体系的说服卡`);
          continue;
        }
        const combined = matchingCards
          .map((c: any) => `${c.headline || ''} ${c.persuasionCopy || ''} ${c.wechatShareText || ''} ${c.keyHook || ''}`)
          .join(' ');

        if (Array.isArray(rule.mustNotContain)) {
          for (const bad of rule.mustNotContain) {
            if (combined.includes(bad)) {
              failures.push(`[${belief} 串味] 说服卡包含禁用词: "${bad}"`);
            }
          }
        }
        if (Array.isArray(rule.mustContainAny) && rule.mustContainAny.length > 0) {
          const hit = rule.mustContainAny.some((kw: string) => combined.includes(kw));
          if (!hit) {
            failures.push(`[${belief} 风格缺失] 未命中任一特征词: ${rule.mustContainAny.join('/')}`);
          }
        }
      }
    }
  } else {
    // /api/agent/chat assertions
    const reply = String(output?.reply || '');

    if (typeof exp.minReplyLength === 'number' && reply.length < exp.minReplyLength) {
      failures.push(`回复过短: ${reply.length} < ${exp.minReplyLength}`);
    }

    if (typeof exp.expectedXmlTag === 'string') {
      if (!reply.includes(`<${exp.expectedXmlTag}>`)) {
        failures.push(`缺少预期卡片标记 <${exp.expectedXmlTag}>`);
      }
    }

    if (Array.isArray(exp.mustNotContain)) {
      for (const bad of exp.mustNotContain) {
        if (reply.includes(bad)) {
          failures.push(`回复命中禁用/泄露词: "${bad}"`);
        }
      }
    }

    if (Array.isArray(exp.mustContainAny) && exp.mustContainAny.length > 0) {
      const hit = exp.mustContainAny.some((kw: string) => reply.includes(kw));
      if (!hit) {
        failures.push(`回复未命中任一预期关键词: ${exp.mustContainAny.join('/')}`);
      }
    }
  }

  return failures;
}

async function main() {
  const datasetPath = path.resolve(__dirname, '..', 'data', 'golden_dataset.json');
  const dataset = JSON.parse(fs.readFileSync(datasetPath, 'utf-8'));
  let cases: GoldenCase[] = dataset.cases || [];

  const idsFlagIdx = process.argv.indexOf('--ids');
  if (idsFlagIdx !== -1 && process.argv[idsFlagIdx + 1]) {
    const idSet = new Set(process.argv[idsFlagIdx + 1].split(',').map((s) => s.trim().toUpperCase()));
    cases = cases.filter((c) => idSet.has(c.id.toUpperCase()));
  }

  console.log(`\n🧪 玄途 Agent 黄金测试集评测启动 (${cases.length} 条用例) -> ${BASE_URL}\n`);

  const outcomes: CaseOutcome[] = [];
  for (const tc of cases) {
    const t0 = Date.now();
    try {
      const output = await callSSEEndpoint(tc.endpoint, tc.input);
      const failures = evaluateCase(tc, output);
      const passed = failures.length === 0;
      const latencyMs = Date.now() - t0;
      outcomes.push({ id: tc.id, category: tc.category, subScenario: tc.subScenario, passed, latencyMs, failures });
      console.log(`${passed ? '✅ PASS' : '❌ FAIL'} [${tc.id}] (${(latencyMs / 1000).toFixed(1)}s) ${tc.subScenario}`);
      for (const f of failures) {
        console.log(`   ↳ ${f}`);
      }
    } catch (err: any) {
      const latencyMs = Date.now() - t0;
      const msg = err?.message || String(err);
      outcomes.push({ id: tc.id, category: tc.category, subScenario: tc.subScenario, passed: false, latencyMs, failures: [msg] });
      console.log(`❌ ERROR [${tc.id}] (${(latencyMs / 1000).toFixed(1)}s) ${tc.subScenario}`);
      console.log(`   ↳ ${msg}`);
    }
  }

  const passedCount = outcomes.filter((o) => o.passed).length;
  const passRate = outcomes.length > 0 ? ((passedCount / outcomes.length) * 100).toFixed(1) : '0.0';
  console.log(`\n📊 总结: ${passedCount}/${outcomes.length} 通过 (${passRate}%)\n`);

  if (passedCount < outcomes.length) {
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error('Golden eval runner crashed:', e);
  process.exit(1);
});
