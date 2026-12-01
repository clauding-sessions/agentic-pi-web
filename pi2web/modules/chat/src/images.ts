// Images attached to a prompt, steer or follow-up: checked before they reach
// pi, as Pi Web did (lib/image-attachments.ts). The request body limit bounds
// the total; this bounds each image and says what is wrong in a short text.
export const MAX_ATTACHED_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHED_IMAGES = 10;

/** The decoded size of strict base64 (no line breaks), or null when it is not base64. */
export function base64DecodedLength(data: string): number | null {
  if (!data || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return null;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

/** An error for the user, or null when the images are fine (or absent). */
export function validateAgentImages(value: unknown): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value)) return "images must be an array";
  if (value.length > MAX_ATTACHED_IMAGES) return `A message can include at most ${MAX_ATTACHED_IMAGES} images`;
  for (const image of value as unknown[]) {
    const { type, data, mimeType } = (image ?? {}) as { type?: unknown; data?: unknown; mimeType?: unknown };
    if (type !== "image") return "Each attachment must be an image";
    const bytes = typeof data === "string" ? base64DecodedLength(data) : null;
    if (typeof mimeType !== "string" || !mimeType.startsWith("image/") || bytes === null || bytes > MAX_ATTACHED_IMAGE_BYTES) {
      return `Each image must be valid base64 image data of ${MAX_ATTACHED_IMAGE_BYTES / (1024 * 1024)}MB or smaller`;
    }
  }
  return null;
}
