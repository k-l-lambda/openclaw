import type {
  Api,
  AssistantMessage,
  ModelInputContent,
  ProviderMessage,
  ProviderModel,
} from "./provider-types.js";
import { transformMessages } from "./transcript-transform.js";
import type { Message, Model as CanonicalModel } from "./types.js";

const IMAGE_OMISSION = "(image omitted: model does not support images)";
const VIDEO_OMISSION = "(video omitted: provider does not support video input)";
const AUDIO_OMISSION = "(audio omitted: provider does not support audio input)";

function projectUserMediaForTransport(
  content: ModelInputContent[],
  supportsImages: boolean,
  supportsVideo: boolean,
  supportsAudio = false,
): ModelInputContent[] {
  const result: ModelInputContent[] = [];
  for (const block of content) {
    const supported =
      block.type === "text" ||
      (block.type === "image" && supportsImages) ||
      (block.type === "video" && supportsVideo) ||
      (block.type === "audio" && supportsAudio);
    if (supported) {
      result.push(block);
      continue;
    }
    const text =
      block.type === "video"
        ? VIDEO_OMISSION
        : block.type === "audio"
          ? AUDIO_OMISSION
          : IMAGE_OMISSION;
    const previous = result.at(-1);
    if (block.data.trim() && !(previous?.type === "text" && previous.text === text)) {
      result.push({ type: "text", text });
    }
  }
  return result;
}

export function transformProviderMessages<TApi extends Api>(
  messages: ProviderMessage[],
  model: ProviderModel<TApi>,
  normalizeToolCallId?: (
    id: string,
    model: CanonicalModel<TApi>,
    source: AssistantMessage,
  ) => string,
): Message[] {
  const target: CanonicalModel<TApi> = {
    ...model,
    // Audio survives the canonical narrowing; only video is provider-boundary-only here.
    input: model.input.filter((type) => type !== "video") as ("text" | "image")[],
  };
  return transformMessages(
    messages.map((message): Message => {
      if (message.role !== "user" || !Array.isArray(message.content)) {
        return message as Message;
      }
      return Object.assign({}, message, {
        content: projectUserMediaForTransport(
          message.content,
          model.input.includes("image"),
          model.api === "openai-completions" && model.input.includes("video"),
          model.api === "openai-completions" && model.input.includes("audio"),
        ),
      }) as Extract<Message, { role: "user" }>;
    }),
    target,
    normalizeToolCallId,
  );
}
