// [agentic-fork] Credential types (08-api.md §5, 07-triggers.md §4). Client-safe: the forms in
// the UI are generated from these properties like node parameters.

import type { NodeProperty } from "../node-types";

export interface OAuth2Settings {
  authUrl: string;
  accessTokenUrl: string;
  scope: string;
  authQueryParameters?: string;
  grantType: "authorizationCode" | "clientCredentials" | "pkce";
}

export interface CredentialTypeDescription {
  name: string;
  displayName: string;
  description: string;
  properties: NodeProperty[];
  /** Fields that hold secrets: never returned by the API (`"__secret__"`), masked in run data. */
  secretFields: string[];
  /** Fields Pi Web writes itself (OAuth2 tokens): kept, never shown in the form, always secret. */
  internalFields?: string[];
  documentationUrl?: string;
  icon?: string;
  /** Generic bases (11 §3): "oauth2" gets the Connect button and token refresh. */
  extends?: ("oauth2" | "headerAuth" | "basicAuth")[];
  /** Fixed OAuth2 endpoints of a plugin's type; the generic oAuth2Api reads them from its fields. */
  oauth2?: OAuth2Settings;
  /** Whether a test asks the remote end (a plugin's `test`) rather than only checking the fields. */
  remoteTest?: boolean;
  source?: "builtin" | "plugin";
  /** The plugin package that registered it. */
  owner?: string;
}

/** Whether the type authenticates through OAuth2 (the generic type or a plugin's). */
export function isOAuth2Type(type: CredentialTypeDescription | undefined): boolean {
  return Boolean(type && (type.name === "oAuth2Api" || type.oauth2 || type.extends?.includes("oauth2")));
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
    name: "httpBearerAuth",
    displayName: "Bearer Token",
    description: "Sent as Authorization: Bearer <token>",
    secretFields: ["token"],
    properties: [
      { name: "token", displayName: "Token", type: "string", default: "", required: true, typeOptions: { password: true } },
    ],
  },
  {
    name: "httpQueryAuth",
    displayName: "Query Auth",
    description: "A query parameter with a key, e.g. ?api_key=…",
    secretFields: ["value"],
    properties: [
      { name: "name", displayName: "Parameter name", type: "string", default: "api_key", required: true },
      { name: "value", displayName: "Value", type: "string", default: "", required: true, typeOptions: { password: true } },
    ],
  },
  {
    name: "oAuth2Api",
    displayName: "OAuth2",
    description: "Any OAuth2 service: authorization code (with PKCE) or client credentials",
    secretFields: ["clientSecret"],
    internalFields: ["oauthTokenData"],
    extends: ["oauth2"],
    properties: [
      { name: "grantType", displayName: "Grant type", type: "options", default: "authorizationCode", options: [
        { name: "Authorization code", value: "authorizationCode" },
        { name: "Authorization code with PKCE", value: "pkce" },
        { name: "Client credentials", value: "clientCredentials" },
      ] },
      { name: "authUrl", displayName: "Authorization URL", type: "string", default: "", displayOptions: { hide: { grantType: ["clientCredentials"] } } },
      { name: "accessTokenUrl", displayName: "Access token URL", type: "string", default: "", required: true },
      { name: "clientId", displayName: "Client ID", type: "string", default: "", required: true },
      { name: "clientSecret", displayName: "Client secret", type: "string", default: "", typeOptions: { password: true } },
      { name: "scope", displayName: "Scope", type: "string", default: "" },
      { name: "authQueryParameters", displayName: "Extra authorization parameters", type: "string", default: "", placeholder: "access_type=offline&prompt=consent", displayOptions: { hide: { grantType: ["clientCredentials"] } } },
      { name: "authentication", displayName: "Send client credentials", type: "options", default: "header", options: [
        { name: "As Basic Auth header", value: "header" },
        { name: "In the body", value: "body" },
      ] },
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

/** A built-in type; plugin types come from the service's registry (`registry.credentialType`). */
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
