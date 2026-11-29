// [agentic-fork] GET credential types with their form properties (08-api.md §5).
import { NextResponse } from "next/server";
import { NO_STORE } from "@/lib/workflows/api";
import { CREDENTIAL_TYPES } from "@/lib/workflows/credentials/types";

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({ types: CREDENTIAL_TYPES }, { headers: NO_STORE });
}
