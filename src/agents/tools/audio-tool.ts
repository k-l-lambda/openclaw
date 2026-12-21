import path from "node:path";
import { MAX_AUDIO_BYTES } from "@openclaw/media-core/constants";
import { Type } from "typebox";
import { resolveUserPath } from "../../utils.js";
import { loadAudioBlock } from "../embedded-agent-runner/run/audio-input.js";
import type { AnyAgentTool } from "./common.js";

const DEFAULT_MAX_FILES = 4;

type AudioContentBlock = { type: "audio"; data: string; mimeType: string };

function resolveAudioInputPath(raw: string, baseDir?: string): string {
  const expanded = raw.startsWith("~") ? resolveUserPath(raw) : raw;
  return path.isAbsolute(expanded) ? expanded : path.resolve(baseDir ?? process.cwd(), expanded);
}

/**
 * `listen_audio`: loads local audio files into private model context so the active
 * audio-capable model can hear them (mirrors view_image for images). The blocks ride
 * in the tool result and are projected to provider `input_audio` parts by the
 * chat-completions builder.
 */
export function createAudioTool(options?: {
  modelHasAudio?: boolean;
  workspaceDir?: string;
  cwd?: string;
}): AnyAgentTool | null {
  if (options?.modelHasAudio !== true) {
    return null;
  }
  const baseDir = options.cwd ?? options.workspaceDir;
  return {
    label: "Listen Audio",
    name: "listen_audio",
    description:
      "Load audio file(s) into private model context for listening: path accepts one local audio path; paths accepts up to maxFiles entries (4 by default). Does not display, attach, or send files to the user. Prompt audio is already audible.",
    parameters: Type.Object({
      path: Type.Optional(Type.String({ description: "One local audio path." })),
      paths: Type.Optional(
        Type.Array(Type.String(), {
          description: "Local audio paths; maxFiles default 4.",
        }),
      ),
      maxFiles: Type.Optional(
        Type.Integer({ description: "Maximum number of audio files to load.", minimum: 1 }),
      ),
    }),
    execute: async (_toolCallId, args) => {
      const record = (args ?? {}) as Record<string, unknown>;
      const inputs = [
        ...(typeof record.path === "string" && record.path.trim() ? [record.path.trim()] : []),
        ...(Array.isArray(record.paths)
          ? record.paths.filter(
              (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
            )
          : []),
      ].map((entry) => entry.trim());
      const maxFiles =
        typeof record.maxFiles === "number" &&
        Number.isFinite(record.maxFiles) &&
        record.maxFiles >= 1
          ? Math.floor(record.maxFiles)
          : DEFAULT_MAX_FILES;
      if (inputs.length === 0) {
        return {
          content: [{ type: "text", text: "listen_audio requires path or paths." }],
          details: { error: "no_path" },
        };
      }
      if (inputs.length > maxFiles) {
        return {
          content: [
            {
              type: "text",
              text: `Too many audio files: ${inputs.length} provided, maximum is ${maxFiles}.`,
            },
          ],
          details: { error: "too_many_files", count: inputs.length, max: maxFiles },
        };
      }
      const blocks: AudioContentBlock[] = [];
      const loadedPaths: string[] = [];
      const failed: string[] = [];
      for (const raw of inputs) {
        const resolved = resolveAudioInputPath(raw, baseDir);
        const block = await loadAudioBlock(resolved, { maxBytes: MAX_AUDIO_BYTES });
        if (block) {
          blocks.push(block);
          loadedPaths.push(resolved);
        } else {
          failed.push(raw);
        }
      }
      const summary =
        `Loaded ${blocks.length} audio file${blocks.length === 1 ? "" : "s"} into private model context for listening; not displayed, attached, or sent to the user.` +
        (failed.length > 0 ? ` Failed to load: ${failed.join(", ")}.` : "");
      return {
        content: [
          { type: "text", text: summary },
          ...(blocks as unknown as Array<{ type: "text"; text: string }>),
        ],
        details: {
          transport: "native",
          audio: loadedPaths,
          ...(failed.length > 0 ? { failed } : {}),
          media: { outbound: false },
        },
      };
    },
  };
}
