import { ChatGraphState } from "../state.js";
import { queryMeituanTravelCLI, TicketToolError } from "../tools/ticketTools.js";
import { extractRailLegsFromConversation, query12306TicketsViaMcp } from "../../lib/mcpTools.js";
import { getChatModel } from "../../lib/llm.js";
import { TICKET_SYSTEM_PROMPT } from "../prompts/systemPrompts.js";
import { emitTrace } from "../trace.js";

export async function ticketNode(state: typeof ChatGraphState.State) {
  const allMessages = state.messages || [];
  const latestUserText = allMessages[allMessages.length - 1]?.content || state.ticketParams.query;
  const effectiveQuery =
    state.ticketParams.query && state.ticketParams.query.includes('目的地')
      ? state.ticketParams.query
      : latestUserText;
  // 仅当用户原话明确只查机票/航班时才跳过 12306 MCP（避免 LLM 改写追加“或机票”误跳过铁路查询）
  const isFlightOnly = /航班|飞机|机票|机场|航线/.test(latestUserText) && !/高铁|动车|火车/.test(latestUserText);
  const label = isFlightOnly ? "机票" : "火车票";

  // 1. 火车/高铁查询优先走 12306 MCP（支持多轮上下文补全目的地 + 双出发地并发查询 + 15天预售期参考时刻）
  if (!isFlightOnly) {
    const { legs, missingDestination } = extractRailLegsFromConversation(
      allMessages,
      effectiveQuery,
      state.ticketParams.city || state.city
    );

    if (missingDestination) {
      emitTrace(state, {
        id: "rail-12306-mcp",
        title: "核对票务起终点",
        detail: `已识别出发地：${missingDestination.origins.join('、')}，还需确认目的地城市`,
        status: "warning"
      });
      return {
        reply: `已收到你们的出发信息（**${missingDestination.origins.join('** 与 **')}** 出发，目标日期 **${missingDestination.requestedDate}**），请告诉我你们打算去哪座**目的地城市**（例如厦门、长沙、武汉或杭州）？告诉我后我立刻通过 12306 同时查两地出发的车次，帮你们挑落地时间最默契的班次！`,
        ticketData: ""
      };
    }

    if (legs.length > 0) {
      const routeDesc = legs.map((l) => `${l.fromCity}→${l.toCity}`).join(' & ');
      emitTrace(state, {
        id: "rail-12306-mcp",
        title: "调用 12306 MCP 查询实时车次",
        detail: `正在查询 ${routeDesc}（${legs[0].isPresaleReference ? `目标日 ${legs[0].requestedDate} 超15天预售，调取 ${legs[0].queryDate} 同线参考时刻` : legs[0].queryDate}）`,
        status: "running"
      });

      // 逐段串行查询 12306 MCP（避免单 Stdio 进程并发请求相互阻塞）
      const results: Array<{ leg: (typeof legs)[number]; res: Awaited<ReturnType<typeof query12306TicketsViaMcp>> }> = [];
      for (const leg of legs) {
        const res = await query12306TicketsViaMcp(leg.fromCity, leg.toCity, leg.queryDate);
        results.push({ leg, res });
      }
      const validResults = results.filter((item) => item.res && item.res.content);

      if (validResults.length > 0) {
        emitTrace(state, {
          id: "rail-12306-mcp",
          title: "调用 12306 MCP 查询实时车次",
          detail: `已通过 12306 MCP 取得 ${validResults.map((v) => `${v.leg.fromCity}→${v.leg.toCity}`).join('、')} 真实车次数据`,
          status: "success"
        });
        emitTrace(state, {
          id: "ticket-compose",
          title: "整理 12306 实时高铁方案",
          detail: validResults.length > 1 ? "正在比对两地出发车次并生成列车契约卡片" : "正在整理真实车次并生成列车契约卡片",
          status: "running"
        });

        const combinedData = validResults
          .map(({ leg, res }) => {
            const presaleNote = leg.isPresaleReference
              ? `（注：铁路 12306 仅提前 15 天售票，${leg.requestedDate} 尚未开售，以下为 ${leg.queryDate} 同星期真实开行车次、历时与参考票价）`
              : `（${leg.queryDate} 实时车次与余票）`;
            return `### 线路：${leg.fromCity} → ${leg.toCity} ${presaleNote}\n${res!.content}`;
          })
          .join('\n\n');

        const llm = getChatModel();
        const responseStream = await llm.stream([
          {
            role: "system",
            content: `你是「玄途 Agent」的实时票务顾问。以下是刚刚通过 **12306 MCP** 查询到的真实铁路车次数据：

${combinedData}

请严格基于上述 12306 真实数据为用户整理推荐方案，并遵守以下输出格式：
1. 先用简洁、有温度的自然语言（2–4 句话，**不要画 Markdown 表格**）给出核心建议：
   - 若包含两条出发线路（如深圳→杭州 与 南京→杭州），重点给出**到达时间最接近的会合车次组合**；
   - 若标注了“超过 15 天预售期”，明确提醒 12306 提前 15 天开售、下方卡片为同线同星期真实参考时刻与票价，并告知大致开抢日期；
2. 紧接着在回复末尾，为**每一条成功查到车次的线路**各输出一个严格的 \`<ticket_deal>\` XML 标签包裹的纯 JSON（禁止使用 \`\`\`json 代码块包裹），前端会将其渲染为精美的车票卡片：

<ticket_deal>
{
  "type": "train",
  "source": "12306",
  "from": "出发城市或主站，例如 南京南",
  "to": "到达城市或主站，例如 杭州东",
  "date": "显示日期，例如 12月27日（参考时刻）或 12月5日",
  "note": "可选短提示，例如 12306 提前15天开售，以上为同线参考时刻与票价",
  "options": [
    {
      "number": "真实车次号，如 D3239",
      "fromStation": "具体出发站，如 南京南",
      "toStation": "具体到达站，如 杭州东",
      "fromTime": "06:04",
      "toTime": "07:22",
      "duration": "1小时18分",
      "seatType": "二等座",
      "seatStatus": "有票 或 余16张",
      "price": "¥97",
      "link": "https://kyfw.12306.cn/otn/leftTicket/init",
      "desc": "一句话亮点，如：当日最快直达，性价比最高"
    }
  ]
}
</ticket_deal>

硬性要求：
- 每条线路的 \`options\` 精选 **2–3 趟**最具代表性的真实车次（全部字段必须严格来自上方 12306 数据，严禁编造任何车次、时间、票价或 dpurl.cn 链接）；
- JSON 必须是严格合法的 JSON（无注释、无尾逗号、无 markdown 代码围栏）。`
          },
          ...allMessages.map(m => ({ role: m.role as any, content: m.content }))
        ], { tags: ["generation"] });

        let reply = "";
        for await (const chunk of responseStream) {
          reply += chunk.content;
        }
        emitTrace(state, {
          id: "ticket-compose",
          title: "整理 12306 实时高铁方案",
          detail: "已基于 12306 真实车次完成推荐",
          status: "success"
        });

        return {
          reply,
          ticketData: combinedData
        };
      }

      emitTrace(state, {
        id: "rail-12306-mcp",
        title: "调用 12306 MCP 查询实时车次",
        detail: "12306 MCP 未返回结果，自动切换美团酒旅实时供给",
        status: "warning"
      });
    }
  }

  emitTrace(state, { id: "ticket-supply", title: `查询${label}实时供给`, detail: `正在向美团旅行查询：${state.ticketParams.query}`, status: "running" });
  console.log(`[Ticket Node] Invoking ticket tools with params:`, state.ticketParams);
  let cliResultText = "";
  try {
    const supply = await queryMeituanTravelCLI(
      state.ticketParams.city,
      state.ticketParams.query
    );
    cliResultText = supply.content;
    console.log(`[Ticket Node] Meituan CLI success. status=${supply.status}, traceId=${supply.traceId || 'n/a'}, resultLength=${cliResultText.length}`);

    if (supply.status === 'sold_out') {
      emitTrace(state, { id: "ticket-supply", title: `查询${label}实时供给`, detail: "上游明确返回当前条件无票", status: "warning" });
      return {
        reply: `当前票务数据明确显示暂无可售${label}。为了避免误导，我不会生成虚假的班次或购买链接。你可以调整日期、出发地或时间范围后让我重新查询。`,
        ticketData: cliResultText
      };
    }

    if (supply.status === 'summary_only') {
      emitTrace(state, { id: "ticket-supply", title: `查询${label}实时供给`, detail: "上游只返回路线概览，缺少可核验班次、价格或购买链接", status: "warning" });
      return {
        reply: `美团票务服务目前只返回了路线类型概览，未提供可核验的具体车次、实时余票、价格和购买链接。为了避免误导，我暂不生成预订卡。你可以稍后重试，或先到铁路 12306 / 航司官方渠道查询实时票务。`,
        ticketData: cliResultText
      };
    }
  } catch (error: any) {
    const errorCode = error instanceof TicketToolError ? error.code : 'UPSTREAM_ERROR';
    console.error(`[Ticket Node] CLI execution failed. code=${errorCode}:`, error.message);
    const userMessage = errorCode === 'NOT_CONFIGURED'
      ? '票务查询服务尚未配置完成，请联系管理员补充服务端凭证。'
      : errorCode === 'AUTH_FAILED'
        ? '票务查询授权已失效，请联系管理员更新凭证。'
        : errorCode === 'TIMEOUT'
          ? '实时票务服务响应超时，请稍后重试。'
          : '实时票务服务暂时不可用，请稍后重试。';
    emitTrace(state, { id: "ticket-supply", title: `查询${label}实时供给`, detail: userMessage, status: "error" });
    return {
      reply: `${userMessage} 本次没有取得可核验的车次与余票，因此不会生成预订方案。`,
      ticketData: ''
    };
  }

  const links = cliResultText.match(/https?:\/\/dpurl\.cn\/[\w-]+/gi) || [];
  emitTrace(state, { id: "ticket-supply", title: `查询${label}实时供给`, detail: `已取得具体班次及 ${new Set(links).size} 个可核验购买入口`, status: "success" });
  emitTrace(state, { id: "ticket-compose", title: "整理真实票务方案", detail: "仅从接口结果提取班次、价格与原始链接", status: "running" });

  // Build message list for LangChain
  const messages = [...(state.messages || [])];
  
  // Inject CLI result as system context
  messages.push({
    role: "system",
    content: `【时空天命枢纽真实车票/机票供给数据】：
${cliResultText}

请你根据此真实供给数据，为探险者卜算并生成 <ticket_deal> 标记包裹的车票方案 JSON 数据！注意 options 里的链接必须是数据中对应的真实 dpurl.cn 链接，不得做任何修改！`
  });

  const llm = getChatModel();
  
  // Call llm.stream to enable streaming event capturing by streamEvents
  const responseStream = await llm.stream([
    { role: "system", content: TICKET_SYSTEM_PROMPT },
    ...messages.map(m => ({ role: m.role as any, content: m.content }))
  ], { tags: ["generation"] });

  let reply = "";
  for await (const chunk of responseStream) {
    reply += chunk.content;
  }
  emitTrace(state, { id: "ticket-compose", title: "整理真实票务方案", detail: "票务卡片已生成，未补造接口之外的数据", status: "success" });

  return {
    reply,
    ticketData: cliResultText
  };
}
