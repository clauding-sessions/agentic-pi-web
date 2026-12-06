// Typed wrappers for the commands the server depends on. Everything else goes
// through RpcClient.request() and is validated at the route that sends it.
import { z } from "zod";
import type { RpcClient, RequestOptions } from "./client.ts";

export const StateSchema = z.looseObject({
  sessionId: z.string(),
  sessionFile: z.string().optional(),
  sessionName: z.string().optional(),
  isStreaming: z.boolean(),
  isCompacting: z.boolean(),
  messageCount: z.number(),
  pendingMessageCount: z.number(),
  thinkingLevel: z.string().optional(),
  model: z.looseObject({ id: z.string(), provider: z.string() }).optional(),
});
export type SessionState = z.infer<typeof StateSchema>;

export const CommandInfoSchema = z.looseObject({
  name: z.string(),
  description: z.string().optional(),
  source: z.string(),
});
export type CommandInfo = z.infer<typeof CommandInfoSchema>;

const CommandsSchema = z.looseObject({ commands: z.array(CommandInfoSchema) });

export const DispositionSchema = z.enum(["started", "queued", "handled"]);
export type Disposition = z.infer<typeof DispositionSchema>;
const DispositionResult = z.looseObject({ disposition: DispositionSchema });

export interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export interface PromptInput {
  message: string;
  images?: ImageContent[];
  /** Required while pi is streaming; pi rejects the prompt otherwise. */
  streamingBehavior?: "steer" | "followUp";
}

export async function getState(client: RpcClient, options?: RequestOptions): Promise<SessionState> {
  return StateSchema.parse(await client.request({ type: "get_state" }, options));
}

export async function getCommands(client: RpcClient, options?: RequestOptions): Promise<CommandInfo[]> {
  return CommandsSchema.parse(await client.request({ type: "get_commands" }, options)).commands;
}

export async function prompt(client: RpcClient, input: PromptInput, options?: RequestOptions): Promise<Disposition> {
  const data = await client.request({ type: "prompt", ...input }, options);
  return DispositionResult.parse(data).disposition;
}

/** Waits until pi is idle again, so it gets no deadline by default. */
export async function abort(client: RpcClient, options: RequestOptions = { timeoutMs: 0 }): Promise<void> {
  await client.request({ type: "abort" }, options);
}

/** Summarizes with the model, so it gets no deadline by default. */
export async function compact(
  client: RpcClient,
  customInstructions?: string,
  options: RequestOptions = { timeoutMs: 0 },
): Promise<unknown> {
  const command = customInstructions ? { type: "compact", customInstructions } : { type: "compact" };
  return client.request(command, options);
}

/** pi's model object (docs/rpc-commands.md, "Model object"); further fields pass through. */
export const ModelInfoSchema = z.looseObject({
  id: z.string(),
  provider: z.string(),
  name: z.string().optional(),
  reasoning: z.boolean().optional(),
  input: z.array(z.string()).optional(),
  contextWindow: z.number().optional(),
  /** US dollars per million tokens, as pi-ai prices them. */
  cost: z.looseObject({ input: z.number(), output: z.number() }).optional(),
  thinkingLevelMap: z.record(z.string(), z.string().nullable()).optional(),
});
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

/** The models pi can use now (providers with credentials); entries pi sends malformed are left out. */
export async function getAvailableModels(client: RpcClient, options?: RequestOptions): Promise<ModelInfo[]> {
  const data = z.looseObject({ models: z.array(z.unknown()) }).safeParse(await client.request({ type: "get_available_models" }, options));
  if (!data.success) return [];
  return data.data.models.flatMap((m) => {
    const parsed = ModelInfoSchema.safeParse(m);
    return parsed.success ? [parsed.data] : [];
  });
}
