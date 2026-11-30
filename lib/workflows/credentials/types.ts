// [agentic-fork] Credential types (08-api.md §5, 07-triggers.md §4). Client-safe: the forms in
// the UI are generated from these properties like node parameters.

import type { NodeProperty } from "../node-types";

export interface CredentialTypeDescription {
  name: string;
  displayName: string;
  description: string;
  properties: NodeProperty[];
  /** Fields that hold secrets: never returned by the API (`"__secret__"`), masked in run data. */
  secretFields: string[];
}

export const SECRET_PLACEHOLDER = "__secret__";

export const CREDENTIAL_TYPES: readonly CredentialTypeDescription[] = [
  {
    name: "httpHeaderAuth",
    displayName: "Header Auth",
    description: "A header name and value, compared in constant time",
    secretFields: ["value"],
    properties: [
      { name: "name", displayName: "Header name", type: "string", default: "X-Api-Key", required: true },
      { name: "value", displayName: "Value", type: "string", default: "", required: true, typeOptions: { password: true } },
    ],
  },
  {
    name: "httpBasicAuth",
    displayName: "Basic Auth",
    description: "User and password",
    secretFields: ["password"],
    properties: [
      { name: "user", displayName: "User", type: "string", default: "", required: true },
      { name: "password", displayName: "Password", type: "string", default: "", required: true, typeOptions: { password: true } },
    ],
  },
  {
    name: "hmacAuth",
    displayName: "HMAC Signature",
    description: "A signature over the raw request body",
    secretFields: ["secret"],
    properties: [
      {
        name: "preset",
        displayName: "Preset",
        type: "options",
        default: "custom",
        options: [
          { name: "Custom", value: "custom" },
          { name: "GitHub (X-Hub-Signature-256)", value: "github" },
          { name: "Stripe (Stripe-Signature)", value: "stripe" },
        ],
      },
      { name: "secret", displayName: "Secret", type: "string", default: "", required: true, typeOptions: { password: true } },
      {
        name: "header",
        displayName: "Signature header",
        type: "string",
        default: "X-Signature",
        displayOptions: { show: { preset: ["custom"] } },
      },
      {
        name: "algorithm",
        displayName: "Algorithm",
        type: "options",
        default: "sha256",
        options: [
          { name: "SHA-1", value: "sha1" },
          { name: "SHA-256", value: "sha256" },
          { name: "SHA-512", value: "sha512" },
        ],
        displayOptions: { show: { preset: ["custom"] } },
      },
      {
        name: "encoding",
        displayName: "Encoding",
        type: "options",
        default: "hex",
        options: [
          { name: "Hex", value: "hex" },
          { name: "Base64", value: "base64" },
        ],
        displayOptions: { show: { preset: ["custom"] } },
      },
      {
        name: "prefix",
        displayName: "Prefix",
        type: "string",
        default: "",
        placeholder: "sha256=",
        displayOptions: { show: { preset: ["custom"] } },
      },
    ],
  },
  {
    name: "gitToken",
    displayName: "Git (HTTPS token)",
    description: "A user name and access token for pushing to and pulling from HTTPS remotes",
    properties: [
      { name: "user", displayName: "User", type: "string", default: "x-access-token", required: true },
      { name: "token", displayName: "Token", type: "string", default: "", required: true, typeOptions: { password: true } },
    ],
    secretFields: ["token"],
  },
];

export function credentialType(name: string): CredentialTypeDescription | undefined {
  return CREDENTIAL_TYPES.find((type) => type.name === name);
}

/** The effective HMAC settings of an `hmacAuth` credential, presets resolved. */
export function hmacSettings(data: Record<string, unknown>): {
  secret: string;
  header: string;
  algorithm: "sha1" | "sha256" | "sha512";
  encoding: "hex" | "base64";
  prefix: string;
  stripe: boolean;
} {
  const secret = typeof data.secret === "string" ? data.secret : "";
  if (data.preset === "github") return { secret, header: "x-hub-signature-256", algorithm: "sha256", encoding: "hex", prefix: "sha256=", stripe: false };
  if (data.preset === "stripe") return { secret, header: "stripe-signature", algorithm: "sha256", encoding: "hex", prefix: "", stripe: true };
  const algorithm = data.algorithm === "sha1" || data.algorithm === "sha512" ? data.algorithm : "sha256";
  return {
    secret,
    header: (typeof data.header === "string" && data.header.trim() ? data.header.trim() : "x-signature").toLowerCase(),
    algorithm,
    encoding: data.encoding === "base64" ? "base64" : "hex",
    prefix: typeof data.prefix === "string" ? data.prefix : "",
    stripe: false,
  };
}
