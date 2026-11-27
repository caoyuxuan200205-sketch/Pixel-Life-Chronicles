import { ChatGraphState, toModelMessage } from "../state.js";
import { getChatModel } from "../../lib/llm.js";
import { getGeneralSystemPrompt, VENUE_UNACTIVATED_PROMPT } from "../prompts/systemPrompts.js";
import { emitTrace } from "../trace.js";
import { getRealtimeWeather } from "../../lib/mcpTools.js";

export async function chatNode(state: typeof ChatGraphState.State) {
  console.log(`[Chat Node] Handling chat interaction for user: ${state.username}`);

  let systemPrompt = getGeneralSystemPrompt(
    state.username,
    state.luckyElement,
    state.city
  );

  // 注入跨会话长期记忆（让 AI 越聊越懂用户的常驻地、同行伙伴与偏好）
  if (Array.isArray(state.userMemories) && state.userMemories.length > 0) {
    systemPrompt += `\n\n【玄途长期记忆 · 已记住的用户偏好（自然融入回答，不必生硬复述）】：\n${state.userMemories
      .slice(0, 15)
      .map((m) => `- ${m}`)
      .join('\n')}`;
  }

  // If Meituan guide is not activated, but user mentions venue terms, guide them to activate.
  const messages = state.messages || [];
  const latestUserMsg = messages[messages.length - 1]?.content || "";
  const needsWeather = /天气|下雨|气温|冷不冷|热不热|旅游|出去玩|去哪玩|周末|出行|攻略/.test(latestUserMsg);
  if (needsWeather && state.city) {
    emitTrace(state, { id: "chat-weather", title: "查询实时天气", detail: `正在获取 ${state.city} 实时天气信息`, status: "running" });
    const weather = await getRealtimeWeather(state.city);
    if (weather) {
      systemPrompt += `\n\n【实时天气参考（${weather.source}）】：${weather.summary}。${weather.advice}`;
      emitTrace(state, { id: "chat-weather", title: "查询实时天气", detail: weather.summary, status: "success" });
    } else {
      emitTrace(state, { id: "chat-weather", title: "查询实时天气", detail: "暂未获取到天气数据", status: "warning" });
    }
  }

  const hasImage = messages.some((m) => Boolean(m.imageDataUrl));
  emitTrace(state, {
    id: "chat-generate",
    title: hasImage ? "视觉多模态解析与答复" : "生成自然语言答复",
    detail: hasImage
      ? "正在识图理解上传的图片，并结合同行人信仰与天气生成建议"
      : "正在结合对话上下文、天气与命理信息回答",
    status: "running"
  });
  const isVenueIntent = /外卖|送餐|配送|叫餐|奶茶|咖啡|下午茶|宵夜|早餐|午餐|晚餐|超市|便利店|鲜花|买花|水果|食材|零食|买酒|啤酒|饮料|美妆|日用品|数码|母婴|宠物|即时配送|堂食|团购|代金券|火锅|烧烤|餐厅|聚餐|约饭|餐饮团购|KTV|K歌|唱歌|电影|健身|洗浴|按摩|足疗|美甲|美睫|美发|剪头发|洗车|保养|摄影|亲子|游乐园|剧本杀|买药|送药|药店|药品|处方药|感冒药|退烧药|退热/.test(latestUserMsg);

  if (isVenueIntent && (!state.venueLinks || state.venueLinks.length === 0)) {
    console.log(`[Chat Node] Guide unactivated Meituan guide.`);
    systemPrompt += VENUE_UNACTIVATED_PROMPT;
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
  emitTrace(state, { id: "chat-generate", title: "生成自然语言答复", detail: "答复已生成；未调用票务、酒店或本地生活实时接口", status: "success" });

  return { reply };
}
export type ChatNodeType = typeof chatNode;
