"use client";

// [agentic-fork] The credential types (built-in and plugins', P7) for labels; one request per page load.

import { useEffect, useState } from "react";
import { workflowApi } from "@/lib/workflows/client/api";
import { CREDENTIAL_TYPES, type CredentialTypeDescription } from "@/lib/workflows/credentials/types";

let cached: Promise<CredentialTypeDescription[]> | undefined;

export function loadCredentialTypes(refresh = false): Promise<CredentialTypeDescription[]> {
  if (!cached || refresh) cached = workflowApi.credentialTypes().then((body) => body.types).catch(() => [...CREDENTIAL_TYPES]);
  return cached;
}

export function useCredentialTypes(): CredentialTypeDescription[] {
  const [types, setTypes] = useState<CredentialTypeDescription[]>([...CREDENTIAL_TYPES]);
  useEffect(() => {
    let live = true;
    void loadCredentialTypes().then((next) => live && setTypes(next));
    return () => {
      live = false;
    };
  }, []);
  return types;
}
