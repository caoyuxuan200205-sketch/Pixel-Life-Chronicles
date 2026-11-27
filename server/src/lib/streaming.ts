import { CompiledGraph } from "@langchain/langgraph";
import express from "express";
import type { ExecutionTraceEvent } from "../agents/trace.js";
import { creditsService, type TokenUsageInput } from "./credits.js";

export interface StreamCreditContext {
  reservationId: string;
  model: string;
  note: string;
  inputChars?: number;
}

export async function streamGraphToSSE(
  res: express.Response,
  graph: CompiledGraph<any, any, any, any, any, any>,
  input: any,
  creditCtx?: StreamCreditContext
) {
  // 1. Set SSE Headers
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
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
        console.error("[Credits] Refund failed in streamGraphToSSE:", err);
      }
    }
  };

  const safeWrite = (payload: string) => {
    if (closed || res.writableEnded) return;
    try {
      res.write(payload);
    } catch (_) {
      closed = true;
    }
  };

  // 2. Immediately send initial ping to notify reverse proxy (e.g. Vercel Edge) to open stream
  safeWrite('data: {"type":"ping"}\n\n');

  // 3. Heartbeat Keepalive (Every 5 seconds to keep proxy alive without flooding)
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

  res.on("close", cleanup);

  try {
    const traceSink = (event: ExecutionTraceEvent) => {
      safeWrite(`data: ${JSON.stringify({ type: "trace", event })}\n\n`);
    };
    const stream = graph.streamEvents(
      { ...input, traceSink },
      { version: "v2", signal: abortController.signal }
    );
    let finalState: any = null;
    let chunkSentCount = 0;
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalFallbackTokens = 0;

    for await (const event of stream) {
      if (closed) break;

      if (event.event === "on_chat_model_stream") {
        const tags = event.tags || [];
        if (tags.includes("generation")) {
          const delta = event.data?.chunk?.content || "";
          if (delta) {
            safeWrite(`data: ${JSON.stringify({ type: "chunk", content: delta })}\n\n`);
            chunkSentCount++;
          }
        }
      } else if (event.event === "on_chat_model_end") {
        const output = event.data?.output;
        const usageMeta = output?.usage_metadata;
        const tokenUsage = output?.response_metadata?.tokenUsage || output?.llmOutput?.tokenUsage;
        if (usageMeta && (Number(usageMeta.input_tokens) > 0 || Number(usageMeta.output_tokens) > 0)) {
          totalPromptTokens += Number(usageMeta.input_tokens) || 0;
          totalCompletionTokens += Number(usageMeta.output_tokens) || 0;
        } else if (tokenUsage) {
          const p = Number(tokenUsage.promptTokens ?? tokenUsage.prompt_tokens) || 0;
          const c = Number(tokenUsage.completionTokens ?? tokenUsage.completion_tokens) || 0;
          const t = Number(tokenUsage.totalTokens ?? tokenUsage.total_tokens) || 0;
          if (p > 0 || c > 0) {
            totalPromptTokens += p;
            totalCompletionTokens += c;
          } else if (t > 0) {
            totalFallbackTokens += t;
          }
        }
      } else if (event.event === "on_chain_end" && event.name === "LangGraph") {
        finalState = event.data?.output;
      }
    }

    clearInterval(heartbeat);
    res.off("close", cleanup);

    if (closed || res.writableEnded) {
      refundIfPending();
      return;
    }

    const reply = finalState?.reply || "";

    if (chunkSentCount === 0 && reply) {
      safeWrite(`data: ${JSON.stringify({ type: "chunk", content: reply })}\n\n`);
    }

    if (creditCtx && !finalizedCredit) {
      finalizedCredit = true;
      const usage: TokenUsageInput | null =
        totalPromptTokens + totalCompletionTokens > 0
          ? { prompt_tokens: totalPromptTokens, completion_tokens: totalCompletionTokens, total_tokens: totalPromptTokens + totalCompletionTokens }
          : totalFallbackTokens > 0
            ? { total_tokens: totalFallbackTokens }
            : null;
      const settled = creditsService.settle(creditCtx.reservationId, {
        usage,
        model: creditCtx.model,
        fallbackChars: (creditCtx.inputChars || 0) + reply.length,
        note: creditCtx.note,
      });
      if (settled) {
        safeWrite(`data: ${JSON.stringify({ type: "credits", data: settled })}\n\n`);
      }
    }

    safeWrite(`data: ${JSON.stringify({
      type: "result",
      data: { success: true, reply }
    })}\n\n`);
    safeWrite("data: [DONE]\n\n");
    res.end();
  } catch (error: any) {
    clearInterval(heartbeat);
    res.off("close", cleanup);
    refundIfPending();
    if (closed || abortController.signal.aborted) return;

    console.error("[streamGraphToSSE] Error during LangGraph run:", error?.message || error);
    try {
      safeWrite(`data: ${JSON.stringify({
        type: "error",
        message: "AI 服务暂时繁忙，请稍后重试"
      })}\n\n`);
      if (!res.writableEnded) res.end();
    } catch (_) {
      if (!res.headersSent) {
        res.status(500).json({ error: "内部服务异常" });
      }
    }
  }
}
