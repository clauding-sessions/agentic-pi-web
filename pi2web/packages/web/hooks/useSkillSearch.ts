// Settings › Skills' add pane: searching skills.sh and installing a result
// into the user's or the project's skills.
import { useCallback, useState } from "react";
import type { SkillInstallScope, SkillSearchResult } from "@/lib/api-types";
import { installSkill, searchSkills } from "@/lib/api/skills";
import { useI18n } from "./useI18n";

export function useSkillSearch({ cwd, installedPackages, onInstalled }: {
  cwd: string;
  /** The packages each scope's skills came from, which show as installed. */
  installedPackages: Record<SkillInstallScope, ReadonlySet<string>>;
  onInstalled: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SkillSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  // `<scope>:<package>` installed here, before the list has loaded them again.
  const [justInstalled, setJustInstalled] = useState<Set<string>>(new Set());
  const [scope, setScope] = useState<"global" | "project">("global");

  const search = useCallback(async () => {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setSearchError(null);
    setResults([]);
    try {
      const data = await searchSkills(q);
      if (data.error) {
        setSearchError(data.error);
        return;
      }
      setResults(data.results ?? []);
      if ((data.results ?? []).length === 0) setSearchError(t("i18n.noSkills"));
    } catch (cause) {
      setSearchError(String(cause));
    } finally {
      setSearching(false);
    }
  }, [query, t]);

  const install = useCallback(async (pkg: string) => {
    setInstalling(pkg);
    setInstallError(null);
    try {
      const { ok, status, data } = await installSkill(pkg, scope, cwd);
      if (!ok || data.error) {
        setInstallError(data.error ?? `HTTP ${status}`);
        return;
      }
      setJustInstalled((current) => new Set(current).add(`${scope}:${pkg}`));
      onInstalled();
    } catch (cause) {
      setInstallError(String(cause));
    } finally {
      setInstalling(null);
    }
  }, [cwd, onInstalled, scope]);

  const isInstalled = (pkg: string) => installedPackages[scope].has(pkg) || justInstalled.has(`${scope}:${pkg}`);

  return { query, setQuery, results, searching, searchError, installing, installError, scope, setScope, search, install, isInstalled };
}
