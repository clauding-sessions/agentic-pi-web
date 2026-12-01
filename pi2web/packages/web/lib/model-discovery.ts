// Types only. The server side of this file lives in the settings module (T6.1); the web app needs just these shapes.

const EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

type EffortLevel = typeof EFFORT_LEVELS[number];

export interface DiscoveredModel {
  id: string;
  name?: string;
  // Capabilities the upstream list publishes, as models.json fields (#856).
  reasoning?: true;
  thinkingLevelMap?: Partial<Record<EffortLevel, string | null>>;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
}
