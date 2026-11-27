import { Annotation } from "@langchain/langgraph";
import type { TraceSink } from "./trace.js";

export interface Message {
  role: string;
  content: string;
  imageDataUrl?: string;
}

export function toModelMessage(m: Message): any {
  if (m.role === "user" && m.imageDataUrl) {
    return {
      role: "user",
      content: [
        { type: "text", text: m.content || "请结合图片内容为我分析并给出出行建议" },
        { type: "image_url", image_url: { url: m.imageDataUrl } }
      ]
    };
  }
  return { role: m.role as any, content: m.content };
}

export interface VenueLink {
  tenantName: string;
  link: string;
}

export interface TicketParams {
  city: string;
  query: string;
}

export const ChatGraphState = Annotation.Root({
  // Inputs from client request
  messages: Annotation<Message[]>({
    reducer: (x, y) => y ?? x,
    default: () => [],
  }),
  username: Annotation<string>({
    reducer: (x, y) => y ?? x,
    default: () => "探索者",
  }),
  city: Annotation<string>({
    reducer: (x, y) => y ?? x,
    default: () => "杭州",
  }),
  luckyElement: Annotation<string>({
    reducer: (x, y) => y ?? x,
    default: () => "金",
  }),
  venueLinks: Annotation<VenueLink[]>({
    reducer: (x, y) => y ?? x,
    default: () => [],
  }),
  boundMembers: Annotation<any[]>({
    reducer: (x, y) => y ?? x,
    default: () => [],
  }),
  userMemories: Annotation<string[]>({
    reducer: (x, y) => y ?? x,
    default: () => [],
  }),
  traceSink: Annotation<TraceSink | undefined>({
    reducer: (x, y) => y ?? x,
    default: () => undefined,
  }),

  // Middle/Transitional States
  intent: Annotation<"coupon" | "ticket" | "hotel" | "weekend" | "venue" | "chat">({
    reducer: (x, y) => y ?? x,
    default: () => "chat",
  }),
  ticketData: Annotation<string>({
    reducer: (x, y) => y ?? x,
    default: () => "",
  }),
  ticketParams: Annotation<TicketParams>({
    reducer: (x, y) => y ?? x,
    default: () => ({ city: "杭州", query: "" }),
  }),
  hotelParams: Annotation<TicketParams>({
    reducer: (x, y) => y ?? x,
    default: () => ({ city: "杭州", query: "" }),
  }),

  // Outputs
  reply: Annotation<string>({
    reducer: (x, y) => y ?? x,
    default: () => "",
  }),
});
