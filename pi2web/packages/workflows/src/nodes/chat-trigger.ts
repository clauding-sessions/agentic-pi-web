// Chat Trigger (`/chat/<id>`): the hosted chat page and its messages as items.
import type { NodeType } from "../node-types.ts";
import type { WebhookContext, WebhookOutcome, WebhookRequestData } from "../trigger-node-types.ts";
import { AUTH_PROPERTIES, BASIC_AUTH_CREDENTIAL, CHAT_ROUTE_PREFIX, checkHostedAuth } from "./hosted.ts";

async function handleChatRequest(ctx: WebhookContext, request: WebhookRequestData): Promise<WebhookOutcome> {
  const denied = await checkHostedAuth(ctx, request, "Chat");
  if (denied) return { reject: denied };
  // The page itself and the streaming are the route's (lib/workflows/hosted/routes.ts).
  if (request.method !== "POST") return { reject: { status: 405, body: { message: "POST a message" } } };
  let body: { sessionId?: unknown; chatInput?: unknown; action?: unknown };
  try {
    body = JSON.parse(request.rawBody.toString("utf8") || "{}");
  } catch {
    return { reject: { status: 400, body: { message: "The body must be JSON" } } };
  }
  const sessionId = typeof body.sessionId === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(body.sessionId) ? body.sessionId : undefined;
  const chatInput = typeof body.chatInput === "string" ? body.chatInput.trim() : "";
  if (!sessionId) return { reject: { status: 400, body: { message: "sessionId must be 8 to 80 letters, digits, _ or -" } } };
  if (!chatInput) return { reject: { status: 400, body: { message: "chatInput must not be empty" } } };
  if (chatInput.length > 32_000) return { reject: { status: 413, body: { message: "The message is too long" } } };
  return { items: [{ json: { sessionId, action: "sendMessage", chatInput } }] };
}

export const chatTrigger: NodeType = {
  apiVersion: 1,
  name: "chatTrigger",
  displayName: "Chat Trigger",
  description: "Starts the workflow for each message in a hosted chat",
  icon: "builtin:chat",
  group: ["trigger"],
  aliases: ["chat", "chatbot", "conversation", "message"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  properties: [
    {
      name: "mode",
      displayName: "Mode",
      type: "options",
      default: "hosted",
      noDataExpression: true,
      options: [
        { name: "Hosted chat page", value: "hosted", description: "A page at /chat/<id>" },
        { name: "Embedded", value: "embedded", description: "Only the message endpoint, for your own page (CORS)" },
      ],
    },
    { name: "title", displayName: "Title", type: "string", default: "Chat", noDataExpression: true, displayOptions: { show: { mode: ["hosted"] } } },
    { name: "initialMessage", displayName: "Greeting", type: "string", default: "Hi! How can I help?", noDataExpression: true, typeOptions: { rows: 2 }, displayOptions: { show: { mode: ["hosted"] } } },
    { name: "placeholder", displayName: "Input placeholder", type: "string", default: "Type a message…", noDataExpression: true, displayOptions: { show: { mode: ["hosted"] } } },
    {
      name: "memoryHint",
      displayName: "Give the agent Session mode \"persistent\" with the memory key {{ $json.sessionId }} so that it remembers the conversation.",
      type: "notice",
      default: "",
    },
    ...AUTH_PROPERTIES,
    {
      name: "options",
      displayName: "Options",
      type: "collection",
      default: {},
      options: [
        { name: "allowedOrigins", displayName: "Allowed origins (CORS)", type: "string", default: "", placeholder: "https://example.com" },
        { name: "rateLimitPerMinute", displayName: "Messages per minute", type: "number", default: 30, typeOptions: { minValue: 1 } },
        { name: "responseField", displayName: "Answer field of the last node", type: "string", default: "", placeholder: "text", hint: "Empty: text, output, answer or message" },
      ],
    },
  ],
  credentials: BASIC_AUTH_CREDENTIAL,
  trigger: {
    async manualTrigger() {
      return [{ json: { sessionId: "test-session", action: "sendMessage", chatInput: "Hello" } }];
    },
  },
  webhook: {
    methods: () => ["GET", "POST"],
    path: (node) => `${CHAT_ROUTE_PREFIX}${node.webhookId || node.id}`,
    responseMode: () => "lastNode",
    handle: handleChatRequest,
  },
};
