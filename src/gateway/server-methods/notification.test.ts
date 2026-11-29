import { afterEach, describe, expect, it, vi } from "vitest";
import { notificationHandlers } from "./notification.js";
import type { GatewayRequestHandlerOptions } from "./types.js";

async function send(params: Record<string, unknown>) {
  const respond = vi.fn();
  const broadcast = vi.fn();
  const handler = notificationHandlers["notification.push"]!;
  await handler({
    params,
    respond,
    context: { broadcast },
  } as unknown as GatewayRequestHandlerOptions);
  return { respond, broadcast };
}

afterEach(() => vi.restoreAllMocks());

describe("notification metadata", () => {
  it("automatically stamps send time and ignores forged caller time", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1795755000000);
    const { respond, broadcast } = await send({
      title: "Hello",
      body: "body",
      sender: "agent",
      sentAtMs: 1,
    });
    const payload = { title: "Hello", body: "body", sender: "agent", sentAtMs: 1795755000000 };
    expect(broadcast).toHaveBeenCalledWith("notification.push", payload);
    expect(respond).toHaveBeenCalledWith(true, { ok: true, ...payload });
  });

  it("supports old signed-title MCP sessions without an anonymous identity", async () => {
    const { broadcast } = await send({ title: "[camelot] Job completed", body: "done" });
    expect(broadcast).toHaveBeenCalledWith(
      "notification.push",
      expect.objectContaining({ sender: "camelot", title: "[camelot] Job completed" }),
    );
  });

  it.each([undefined, "", "   ", 9, "a\nb", "x".repeat(81)])(
    "rejects missing/invalid sender %j",
    async (sender) => {
      const { respond, broadcast } = await send({
        title: "unsigned",
        body: "body",
        ...(sender === undefined ? {} : { sender }),
      });
      expect(broadcast).not.toHaveBeenCalled();
      expect(respond).toHaveBeenCalledWith(
        false,
        undefined,
        expect.objectContaining({ message: expect.stringContaining("sender is required") }),
      );
    },
  );

  it("does not use title fallback to bypass an explicitly empty sender", async () => {
    const { broadcast } = await send({ title: "[legacy] Title", body: "body", sender: "" });
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("preserves existing caps and defaults while trimming metadata", async () => {
    const { broadcast } = await send({ body: "x".repeat(4001), sender: " agent " });
    expect(broadcast).toHaveBeenCalledWith(
      "notification.push",
      expect.objectContaining({ title: "OpenClaw", body: "x".repeat(4000), sender: "agent" }),
    );
  });

  it("still rejects an empty body", async () => {
    const { respond, broadcast } = await send({ body: " ", sender: "agent" });
    expect(broadcast).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledWith(
      false,
      undefined,
      expect.objectContaining({ message: "body is required" }),
    );
  });
});
