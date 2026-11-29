import { ErrorCodes, errorShape } from "../../../packages/gateway-protocol/src/index.js";
import type { GatewayRequestHandlers } from "./types.js";

const TITLE_MAX_LEN = 200;
const BODY_MAX_LEN = 4000;
const SENDER_MAX_LEN = 80;

export const notificationHandlers: GatewayRequestHandlers = {
  "notification.push": async ({ params, respond, context }) => {
    const p = (params && typeof params === "object" ? params : {}) as {
      title?: unknown;
      body?: unknown;
      sender?: unknown;
    };
    const title =
      typeof p.title === "string" && p.title.trim()
        ? p.title.trim().slice(0, TITLE_MAX_LEN)
        : "OpenClaw";
    const bodyRaw = typeof p.body === "string" ? p.body.trim() : "";
    if (!bodyRaw) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "body is required"));
      return;
    }
    // New senders supply a required label. Existing MCP sessions used [sender]
    // title prefixes; accept that explicit legacy signature during their upgrade.
    // This label is declared attribution, NOT a verified/cryptographic identity.
    const sender =
      typeof p.sender === "string"
        ? p.sender.trim()
        : p.sender === undefined
          ? (/^\[([^\]\r\n]+)\]/u.exec(title)?.[1]?.trim() ?? "")
          : "";
    if (!sender || sender.length > SENDER_MAX_LEN || /[\u0000-\u001f\u007f]/u.test(sender)) {
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, "sender is required (1–80 characters, single line)"),
      );
      return;
    }
    const body = bodyRaw.slice(0, BODY_MAX_LEN);
    // Stamp at Gateway acceptance. Never trust caller-supplied time metadata.
    const sentAtMs = Date.now();
    const notification = { title, body, sender, sentAtMs };
    context.broadcast("notification.push", notification);
    respond(true, { ok: true, ...notification });
  },
};
