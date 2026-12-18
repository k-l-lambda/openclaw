import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MAX_AUDIO_BYTES } from "@openclaw/media-core/constants";
import type { ProviderMessage } from "../../../../packages/ai/src/provider-types.js";
import { resolveUserPath } from "../../../utils.js";

/**
 * Minimal audio-input lane: finds audio file references in user text and attaches
 * them as `audio` content blocks on the provider-bound context. Canonical history
 * stays text-only, so the same path is re-detected on later turns while it remains
 * inside the recent-message window (mirrors how image references behave before
 * their prune window closes).
 */

const AUDIO_EXTENSIONS = "wav|mp3|m4a|flac|ogg|opus|aac|wma|aiff?";
const AUDIO_PATH_PATTERN = new RegExp(
  `(?:file://)?(?:~|/|\\./)[^\\s"'\`()\\[\\]<>]*?\\.(?:${AUDIO_EXTENSIONS})\\b`,
  "gi",
);
const DIRECT_FORMATS = new Map<string, string>([
  [".wav", "audio/wav"],
  [".mp3", "audio/mpeg"],
]);
const TRANSCODE_EXTENSIONS = new Set([
  ".m4a",
  ".flac",
  ".ogg",
  ".opus",
  ".aac",
  ".wma",
  ".aiff",
  ".aif",
]);

export type PromptAudioBlock = { type: "audio"; data: string; mimeType: string };

export type PromptAudioOptions = {
  workspaceDir?: string;
  agentWorkspaceDir?: string;
  workspaceOnly?: boolean;
  maxBytes?: number;
  /** How many of the most recent user messages may contribute audio. */
  maxMessages?: number;
  allow?: boolean;
};

/** Extracts audio file references from free text as raw (unresolved) paths. */
export function detectAudioReferences(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(AUDIO_PATH_PATTERN)) {
    const raw = match[0].replace(/^file:\/\//, "");
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

function resolveAudioPath(raw: string, workspaceDir?: string): string {
  const stripped = raw.startsWith("~") ? resolveUserPath(raw) : raw;
  return path.isAbsolute(stripped)
    ? stripped
    : path.resolve(workspaceDir ?? process.cwd(), stripped);
}

function isAllowedPath(resolved: string, roots: readonly string[]): boolean {
  if (roots.length === 0) return true;
  return roots.some((root) => {
    const rel = path.relative(root, resolved);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  });
}

async function transcodeToMp3(source: string): Promise<string | null> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "openclaw-audio-"));
  const target = path.join(dir, `${path.basename(source, path.extname(source))}.mp3`);
  const ok = await new Promise<boolean>((resolve) => {
    const child = spawn(
      "ffmpeg",
      ["-v", "error", "-y", "-i", source, "-codec:a", "libmp3lame", "-b:a", "128k", target],
      { stdio: "ignore" },
    );
    child.on("error", () => resolve(false));
    child.on("exit", (code) => resolve(code === 0));
  });
  if (!ok) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    return null;
  }
  return target;
}

/** Loads one referenced file into an audio block, or null when unusable. */
export async function loadAudioBlock(
  source: string,
  options: { maxBytes?: number } = {},
): Promise<PromptAudioBlock | null> {
  const maxBytes = options.maxBytes ?? MAX_AUDIO_BYTES;
  const ext = path.extname(source).toLowerCase();
  const directMime = DIRECT_FORMATS.get(ext);
  let filePath = source;
  let mimeType = directMime;
  let tempFile: string | null = null;
  if (!directMime) {
    if (!TRANSCODE_EXTENSIONS.has(ext)) return null;
    tempFile = await transcodeToMp3(source);
    if (!tempFile) return null;
    filePath = tempFile;
    mimeType = "audio/mpeg";
  }
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size === 0 || info.size > maxBytes) return null;
    const bytes = await readFile(filePath);
    return { type: "audio", data: bytes.toString("base64"), mimeType: mimeType ?? "audio/mpeg" };
  } catch {
    return null;
  } finally {
    if (tempFile) {
      await rm(tempFile, { force: true }).catch(() => {});
    }
  }
}

/**
 * Appends audio blocks to the most recent `maxMessages` user messages that
 * reference audio files. Returns the original array when nothing is attached.
 */
export async function attachPromptAudioBlocks(
  messages: ProviderMessage[],
  options: PromptAudioOptions = {},
): Promise<ProviderMessage[]> {
  if (options.allow === false) return messages;
  const maxMessages = options.maxMessages ?? 3;
  const roots = options.workspaceOnly
    ? [options.workspaceDir, options.agentWorkspaceDir].filter((root): root is string =>
        Boolean(root),
      )
    : [];
  const cache = new Map<string, PromptAudioBlock | null>();
  let out: ProviderMessage[] | null = null;
  let attachedMessages = 0;
  for (let index = messages.length - 1; index >= 0 && attachedMessages < maxMessages; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== "user") continue;
    const parts =
      typeof message.content === "string"
        ? [{ type: "text" as const, text: message.content }]
        : message.content;
    const text = parts
      .filter((part): part is { type: "text"; text: string } => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    const refs = detectAudioReferences(text).filter((raw) => {
      const resolved = resolveAudioPath(raw, options.workspaceDir);
      return isAllowedPath(resolved, roots);
    });
    if (refs.length === 0) continue;
    // Never double-attach when an upstream stage already produced audio parts.
    if (parts.some((part) => (part as { type: string }).type === "audio")) continue;
    const blocks: PromptAudioBlock[] = [];
    for (const raw of refs) {
      let block = cache.get(raw);
      if (block === undefined) {
        block = await loadAudioBlock(resolveAudioPath(raw, options.workspaceDir), {
          maxBytes: options.maxBytes,
        });
        cache.set(raw, block);
      }
      if (block) blocks.push(block);
    }
    if (blocks.length === 0) continue;
    out ??= messages.slice();
    out[index] = {
      ...message,
      content: [...parts, ...blocks],
    } as ProviderMessage;
    attachedMessages += 1;
  }
  return out ?? messages;
}

/**
 * Synchronous variant used by the chat-completions message builder, which has no
 * async seam. Only runs when the resolved model advertises audio input and the
 * text actually references an audio file.
 */
export function loadAudioBlockSync(
  source: string,
  options: { maxBytes?: number } = {},
): PromptAudioBlock | null {
  const maxBytes = options.maxBytes ?? MAX_AUDIO_BYTES;
  const ext = path.extname(source).toLowerCase();
  const directMime = DIRECT_FORMATS.get(ext);
  let filePath = source;
  let mimeType = directMime;
  let tempDir: string | null = null;
  if (!directMime) {
    if (!TRANSCODE_EXTENSIONS.has(ext)) return null;
    tempDir = mkdtempSync(path.join(os.tmpdir(), "openclaw-audio-"));
    filePath = path.join(tempDir, `${path.basename(source, ext)}.mp3`);
    try {
      execFileSync(
        "ffmpeg",
        ["-v", "error", "-y", "-i", source, "-codec:a", "libmp3lame", "-b:a", "128k", filePath],
        { stdio: "ignore", timeout: 60_000 },
      );
    } catch {
      return null;
    }
    mimeType = "audio/mpeg";
  }
  try {
    const info = statSync(filePath);
    if (!info.isFile() || info.size === 0 || info.size > maxBytes) return null;
    return {
      type: "audio",
      data: readFileSync(filePath).toString("base64"),
      mimeType: mimeType ?? "audio/mpeg",
    };
  } catch {
    return null;
  }
}

/** Synchronously loads every audio reference in a text block, de-duplicated. */
export function collectAudioBlocksSync(text: string, workspaceDir?: string): PromptAudioBlock[] {
  const blocks: PromptAudioBlock[] = [];
  const seen = new Set<string>();
  for (const raw of detectAudioReferences(text)) {
    const resolved = resolveAudioPath(raw, workspaceDir);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    const block = loadAudioBlockSync(resolved);
    if (block) blocks.push(block);
  }
  return blocks;
}
