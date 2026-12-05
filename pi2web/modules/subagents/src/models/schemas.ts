import { z } from "zod";
import { THINKING_LEVELS } from "@pi2web/pi-config";

export const Cwd = z.string().min(1).max(4096);
export const Name = z.string().trim().min(1).max(128);
export const Writable = z.enum(["global", "project"]);
const Text = (max: number) => z.string().max(max);
export const Names = z.array(z.string().max(200)).max(64);

export const ProfileBody = z.object({
  name: Name,
  displayName: Text(200),
  description: Text(2_000),
  systemPrompt: Text(60_000),
  tools: Names,
  extensionTools: Names.optional(),
  disallowedExtensionTools: Names.optional(),
  skills: Names.optional(),
  extensions: Names.optional(),
  loadSkills: z.boolean(),
  loadExtensions: z.boolean(),
  codemode: z.enum(["inherit", "on", "off"]).optional(),
  mcp: z.enum(["on", "off"]).optional(),
  model: Text(300).optional(),
  thinking: z.enum(THINKING_LEVELS).optional(),
  maxTurns: z.number().int().min(0).max(10_000).optional(),
  inheritContext: z.boolean(),
  runInBackground: z.boolean(),
  promptMode: z.enum(["replace", "append"]),
  color: Text(40).optional(),
  isolation: z.enum(["worktree", "off"]).optional(),
  persistSession: z.boolean().optional(),
  enabled: z.boolean(),
});
