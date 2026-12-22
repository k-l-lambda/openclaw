import { canonicalizeBase64 } from "@openclaw/media-core/base64";

const isAudioMimeType = (value: unknown): value is string =>
  typeof value === "string" && /^audio\//iu.test(value.trim());

export function sanitizeTranscriptAudioRecord(
  source: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (source.type !== "audio" || typeof source.data !== "string") {
    return undefined;
  }
  const mimeTypeFields = ["mimeType", "mediaType", "media_type"].filter((key) =>
    isAudioMimeType(source[key]),
  );
  const mimeType = mimeTypeFields.map((key) => source[key]).find(isAudioMimeType);
  if (!mimeType) {
    return undefined;
  }
  const canonicalBase64 = canonicalizeBase64(source.data);
  if (!canonicalBase64) {
    return undefined;
  }
  const canonicalMimeType = mimeType.trim().toLowerCase();
  const hasCanonicalMimeTypes = mimeTypeFields.every((key) => source[key] === canonicalMimeType);
  if (source.data === canonicalBase64 && hasCanonicalMimeTypes) {
    return source;
  }
  const next: Record<string, unknown> = { ...source, data: canonicalBase64 };
  for (const field of mimeTypeFields) {
    next[field] = canonicalMimeType;
  }
  return next;
}
