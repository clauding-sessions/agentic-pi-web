// The Skills panel's shapes (the page's lib/api-types.ts names them the same).

export type SkillInstallScope = "global" | "project";

export interface SkillInstallInfo {
  package: string;
  scope: SkillInstallScope;
  source: string;
  sourceType?: string;
  skillsShUrl?: string;
  skillPath?: string;
  ref?: string;
  versionHash?: string;
  canCheckForUpdates: boolean;
}

export interface SkillUpdateResult {
  package: string;
  scope: SkillInstallScope;
  state: "up-to-date" | "update-available" | "unsupported" | "error";
  currentVersion?: string;
  latestVersion?: string;
  message?: string;
}

export interface SkillInfo {
  name: string;
  description: string;
  filePath: string;
  baseDir: string;
  disableModelInvocation: boolean;
  sourceInfo: { source?: string; scope?: string };
  install?: SkillInstallInfo;
}
