import { ChatGraphState, toModelMessage } from "../state.js";
import { getChatModel } from "../../lib/llm.js";
import { getWeekendSystemPrompt, getVenuePrompt } from "../prompts/systemPrompts.js";
import { emitTrace } from "../trace.js";
import { getRealtimeWeather, searchAmapPoisViaMcp } from "../../lib/mcpTools.js";

export async function weekendNode(state: typeof ChatGraphState.State) {
  console.log(`[Weekend Node] Synthesizing 4-6 hour trip timeline for user: ${state.username} with ${state.boundMembers?.length || 0} members`);

  const targetCity = state.city || "杭州";
  emitTrace(state, { id: "weekend-weather", title: "获取实时天气与高德地理信息", detail: `正在查询 ${targetCity} 实时天气与周边点位`, status: "running" });

  const messages = state.messages || [];
  const latestUserMsg = messages[messages.length - 1]?.content || "";
  const [weather, amapPois] = await Promise.all([
    getRealtimeWeather(targetCity),
    searchAmapPoisViaMcp(latestUserMsg.slice(0, 24) || "公园 茶馆 美食", targetCity),
  ]);

  if (weather) {
    emitTrace(state, {
      id: "weekend-weather",
      title: "获取实时天气与高德地理信息",
      detail: `${weather.summary}（数据源：${weather.source === 'amap-mcp' ? '高德 MCP 2.0' : 'Open-Meteo'}${amapPois ? ' + 高德 POI' : ''}）`,
      status: "success"
    });
  } else {
    emitTrace(state, { id: "weekend-weather", title: "获取实时天气与高德地理信息", detail: "实时天气暂不可用，继续基于本地知识编排", status: "warning" });
  }

  emitTrace(state, { id: "weekend-plan", title: "生成连续行程草案", detail: "正在结合同行人、天气与偏好编排行程", status: "running" });

  let systemPrompt = getWeekendSystemPrompt(
    state.username,
    state.luckyElement,
    targetCity,
    state.boundMembers || []
  );

  if (weather) {
    systemPrompt += `\n\n【实时天气实测（${weather.source}）】：${weather.summary}\n天气出行建议：${weather.advice}`;
  }
  if (amapPois) {
    systemPrompt += `\n\n【高德地图 MCP 2.0 真实 POI 参考】：\n${amapPois.slice(0, 1200)}`;
  }

  // Also enable Meituan service link guides if activated
  if (state.venueLinks && state.venueLinks.length > 0) {
    systemPrompt += getVenuePrompt(state.venueLinks);
  }

  const llm = getChatModel();
  const responseStream = await llm.stream([
    { role: "system", content: systemPrompt },
    ...messages.map(toModelMessage)
  ], { tags: ["generation"] });

  let reply = "";
  for await (const chunk of responseStream) {
    reply += chunk.content;
  }
  emitTrace(state, { id: "weekend-plan", title: "生成连续行程草案", detail: "行程草案已完成", status: "success" });
  emitTrace(state, { id: "weekend-realtime", title: "核验商户实时状态", detail: "当前没有排队、余票和优惠实时数据源，已停用原模拟数据，不展示伪造状态", status: "warning" });

  return { reply };
}
export type WeekendNodeType = typeof weekendNode;
