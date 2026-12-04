// HTTP Request (P7, D11 first connector): any REST API, with the credential types Pi Web knows
// (header, basic, bearer, query, OAuth2). The credential is applied by Pi Web; this node never
// reads its values.

const AUTH_TYPES = ["httpHeaderAuth", "httpBasicAuth", "httpBearerAuth", "httpQueryAuth", "oAuth2Api"];

const nameValue = (name, displayName) => ({
  name,
  displayName,
  type: "fixedCollection",
  typeOptions: { multipleValues: true },
  default: { parameter: [] },
  options: [{ name: "parameter", displayName: "Parameter", type: "collection", default: {}, options: [
    { name: "name", displayName: "Name", type: "string", default: "" },
    { name: "value", displayName: "Value", type: "string", default: "" },
  ] }],
});

function pairs(collection) {
  const out = {};
  for (const entry of collection?.parameter ?? []) if (entry?.name) out[entry.name] = entry.value === undefined || entry.value === null ? "" : String(entry.value);
  return out;
}

function parseJson(value, label) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    const error = new Error(`${label} is not valid JSON`);
    error.code = "invalid_parameter";
    throw error;
  }
}

/** @type {import("../../../packages/workflow-sdk/src/types").NodeType} */
const request = {
  apiVersion: 1,
  name: "request",
  displayName: "HTTP Request",
  description: "Calls any HTTP API: method, query, headers, JSON, form or file bodies, credentials",
  icon: "builtin:link",
  group: ["action"],
  aliases: ["http", "rest", "api", "curl", "fetch", "request", "webhook call"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  sideEffects: true,
  properties: [
    { name: "method", displayName: "Method", type: "options", default: "GET", options: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].map((value) => ({ name: value, value })) },
    { name: "url", displayName: "URL", type: "string", default: "", required: true, placeholder: "https://api.example.com/items" },
    { name: "authentication", displayName: "Authentication", type: "options", default: "none", noDataExpression: true, options: [
      { name: "None", value: "none" },
      { name: "Header Auth", value: "httpHeaderAuth" },
      { name: "Basic Auth", value: "httpBasicAuth" },
      { name: "Bearer Token", value: "httpBearerAuth" },
      { name: "Query Auth", value: "httpQueryAuth" },
      { name: "OAuth2", value: "oAuth2Api" },
    ] },
    { name: "sendQuery", displayName: "Send query parameters", type: "boolean", default: false },
    { ...nameValue("queryParameters", "Query parameters"), displayOptions: { show: { sendQuery: [true] } } },
    { name: "sendHeaders", displayName: "Send headers", type: "boolean", default: false },
    { ...nameValue("headerParameters", "Headers"), displayOptions: { show: { sendHeaders: [true] } } },
    { name: "sendBody", displayName: "Send body", type: "boolean", default: false, displayOptions: { hide: { method: ["GET", "HEAD"] } } },
    { name: "contentType", displayName: "Body content type", type: "options", default: "json", displayOptions: { show: { sendBody: [true] }, hide: { method: ["GET", "HEAD"] } }, options: [
      { name: "JSON", value: "json" },
      { name: "Form (urlencoded)", value: "form" },
      { name: "Form data (multipart)", value: "multipart" },
      { name: "Raw", value: "raw" },
      { name: "File (binary)", value: "binary" },
    ] },
    { name: "specifyBody", displayName: "Body", type: "options", default: "fields", displayOptions: { show: { sendBody: [true], contentType: ["json"] }, hide: { method: ["GET", "HEAD"] } }, options: [
      { name: "From fields", value: "fields" },
      { name: "JSON", value: "json" },
    ] },
    { name: "jsonBody", displayName: "JSON", type: "json", default: "{}", displayOptions: { show: { sendBody: [true], contentType: ["json"], specifyBody: ["json"] }, hide: { method: ["GET", "HEAD"] } } },
    { ...nameValue("bodyParameters", "Body fields"), displayOptions: { show: { sendBody: [true], contentType: ["json", "form", "multipart"] }, hide: { method: ["GET", "HEAD"], specifyBody: ["json"] } } },
    { name: "multipartFiles", displayName: "Files (binary fields)", type: "string", default: "", placeholder: "data, photo", displayOptions: { show: { sendBody: [true], contentType: ["multipart"] }, hide: { method: ["GET", "HEAD"] } } },
    { name: "rawBody", displayName: "Body", type: "string", default: "", typeOptions: { rows: 6 }, displayOptions: { show: { sendBody: [true], contentType: ["raw"] }, hide: { method: ["GET", "HEAD"] } } },
    { name: "rawContentType", displayName: "Content type", type: "string", default: "text/plain", displayOptions: { show: { sendBody: [true], contentType: ["raw"] }, hide: { method: ["GET", "HEAD"] } } },
    { name: "binaryProperty", displayName: "Binary field", type: "string", default: "data", displayOptions: { show: { sendBody: [true], contentType: ["binary"] }, hide: { method: ["GET", "HEAD"] } } },
    { name: "options", displayName: "Options", type: "collection", default: {}, options: [
      { name: "responseFormat", displayName: "Response format", type: "options", default: "auto", options: [
        { name: "Autodetect", value: "auto" },
        { name: "JSON", value: "json" },
        { name: "Text", value: "text" },
        { name: "File", value: "file" },
      ] },
      { name: "outputField", displayName: "Field for text or file", type: "string", default: "data" },
      { name: "fullResponse", displayName: "Include status and headers", type: "boolean", default: false },
      { name: "neverError", displayName: "Never fail on an error status", type: "boolean", default: false },
      { name: "timeoutMs", displayName: "Timeout (ms)", type: "number", default: 300000, typeOptions: { minValue: 100 } },
      { name: "followRedirects", displayName: "Follow redirects", type: "boolean", default: true },
      { name: "splitArray", displayName: "One item per array element", type: "boolean", default: true },
    ] },
  ],
  credentials: AUTH_TYPES.map((name) => ({ name, required: true, displayOptions: { show: { authentication: [name] } } })),
  async dryRun(ctx) {
    return [ctx.getInputData().map((item, itemIndex) => ({
      json: { ...item.json, dryRun: true, request: { method: ctx.getNodeParameter("method", itemIndex, "GET"), url: ctx.getNodeParameter("url", itemIndex, "") } },
      pairedItem: { item: itemIndex },
    }))];
  },
  async execute(ctx) {
    const input = ctx.getInputData();
    const items = input.length ? input : [{ json: {} }];
    const output = [];
    for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
      const param = (name, fallback) => ctx.getNodeParameter(name, itemIndex, fallback);
      const method = param("method", "GET");
      const authentication = param("authentication", "none");
      const options = param("options", {}) ?? {};
      const format = options.responseFormat ?? "auto";
      /** @type {import("../../../packages/workflow-sdk/src/types").HttpRequestOptions} */
      const request = {
        method,
        url: String(param("url", "") ?? "").trim(),
        ...(param("sendQuery", false) ? { qs: pairs(param("queryParameters", {})) } : {}),
        ...(param("sendHeaders", false) ? { headers: pairs(param("headerParameters", {})) } : {}),
        responseType: format === "file" ? "buffer" : format,
        returnFullResponse: true,
        ignoreHttpStatusErrors: options.neverError === true,
        ...(options.timeoutMs ? { timeoutMs: Number(options.timeoutMs) } : {}),
        ...(options.followRedirects === false ? { followRedirects: false } : {}),
        ...(authentication !== "none" ? { credential: authentication } : {}),
      };
      if (!request.url) throw Object.assign(new Error("The URL is required"), { code: "invalid_parameter", itemIndex });
      if (param("sendBody", false) && method !== "GET" && method !== "HEAD") {
        const contentType = param("contentType", "json");
        if (contentType === "json") {
          request.body = param("specifyBody", "fields") === "json" ? parseJson(param("jsonBody", "{}"), "The JSON body") : pairs(param("bodyParameters", {}));
        } else if (contentType === "form") {
          request.form = pairs(param("bodyParameters", {}));
        } else if (contentType === "multipart") {
          const formData = { ...pairs(param("bodyParameters", {})) };
          for (const field of String(param("multipartFiles", "") ?? "").split(",").map((entry) => entry.trim()).filter(Boolean)) {
            const ref = items[itemIndex].binary?.[field];
            formData[field] = { data: await ctx.helpers.getBinaryDataBuffer(itemIndex, field), ...(ref?.fileName ? { fileName: ref.fileName } : {}), ...(ref?.mimeType ? { mimeType: ref.mimeType } : {}) };
          }
          request.formData = formData;
        } else if (contentType === "raw") {
          request.body = String(param("rawBody", "") ?? "");
          request.headers = { "Content-Type": String(param("rawContentType", "text/plain")), ...(request.headers ?? {}) };
        } else {
          const field = String(param("binaryProperty", "data") || "data");
          const ref = items[itemIndex].binary?.[field];
          request.body = await ctx.helpers.getBinaryDataBuffer(itemIndex, field);
          request.headers = { "Content-Type": ref?.mimeType ?? "application/octet-stream", ...(request.headers ?? {}) };
        }
      }
      let response;
      try {
        response = await ctx.helpers.httpRequest(request);
      } catch (error) {
        if (error && typeof error === "object") error.itemIndex ??= itemIndex;
        throw error;
      }
      const field = options.outputField || "data";
      const meta = options.fullResponse ? { statusCode: response.statusCode, statusMessage: response.statusMessage, headers: response.headers } : {};
      if (format === "file" || Buffer.isBuffer(response.body)) {
        const fileName = /filename="?([^";]+)"?/i.exec(response.headers["content-disposition"] ?? "")?.[1] ?? new URL(request.url).pathname.split("/").pop() ?? "file";
        const binary = await ctx.helpers.prepareBinaryData(Buffer.isBuffer(response.body) ? response.body : Buffer.from(String(response.body ?? "")), fileName || "file", response.headers["content-type"]);
        output.push({ json: { ...meta }, binary: { [field]: binary }, pairedItem: { item: itemIndex } });
      } else if (Array.isArray(response.body) && options.splitArray !== false && !options.fullResponse) {
        for (const entry of response.body) output.push({ json: entry && typeof entry === "object" && !Array.isArray(entry) ? entry : { [field]: entry }, pairedItem: { item: itemIndex } });
      } else if (response.body && typeof response.body === "object") {
        output.push({ json: options.fullResponse ? { ...meta, body: response.body } : response.body, pairedItem: { item: itemIndex } });
      } else {
        output.push({ json: { ...meta, [options.fullResponse ? "body" : field]: response.body ?? "" }, pairedItem: { item: itemIndex } });
      }
    }
    return [output];
  },
};

export default request;
