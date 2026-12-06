// Chat only (T7.4/5, Pi Web #804): pi runs such a session without extensions,
// so a model an extension provides is unknown there. The server says so when
// pi refuses to switch to it, the bridge when a session starts without it.

/** Why `model` ("provider/id") cannot answer in Chat only; `instead`: the model pi took in its place. */
export function chatOnlyModelMessage(model: string, instead?: string): string {
  const fallback = instead ? ` This chat uses ${instead} instead.` : "";
  return `${model} is provided by an extension, and Chat only loads no extensions.${fallback} Choose another model or tool preset.`;
}
