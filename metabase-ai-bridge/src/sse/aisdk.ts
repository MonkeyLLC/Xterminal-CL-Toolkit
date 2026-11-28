import { randomUUID } from "node:crypto";
import type { Response } from "express";

export type SseWriter = {
  writeEvent: (payload: Record<string, unknown>) => void;
  done: () => void;
  startMessage: (opts?: {
    messageId?: string;
    userMessageId?: string;
  }) => string;
  text: (delta: string, id?: string) => void;
  endText: () => void;
  toolStart: (toolCallId: string, toolName: string) => void;
  toolInput: (
    toolCallId: string,
    toolName: string,
    input: unknown,
    title?: string,
  ) => void;
  toolOutput: (toolCallId: string, output: unknown) => void;
  toolError: (toolCallId: string, errorText: string) => void;
  data: (subtype: string, data: unknown) => void;
  error: (errorText: string) => void;
  finish: (finishReason?: string) => void;
};

export function createSseWriter(res: Response): SseWriter {
  let textId: string | null = null;
  let started = false;
  let finished = false;

  const writeEvent = (payload: Record<string, unknown>) => {
    if (finished || res.writableEnded) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  const ensureStarted = (messageId?: string, userMessageId?: string) => {
    if (started) return messageId ?? "";
    started = true;
    const id = messageId ?? randomUUID();
    writeEvent({
      type: "start",
      messageId: id,
      ...(userMessageId
        ? { messageMetadata: { userMessageId } }
        : {}),
    });
    writeEvent({ type: "start-step" });
    return id;
  };

  const endText = () => {
    if (!textId) return;
    writeEvent({ type: "text-end", id: textId });
    textId = null;
  };

  return {
    writeEvent,
    done: () => {
      if (finished || res.writableEnded) return;
      finished = true;
      res.write("data: [DONE]\n\n");
      res.end();
    },
    startMessage: (opts) => ensureStarted(opts?.messageId, opts?.userMessageId),
    text: (delta, id) => {
      ensureStarted();
      const nextId = id ?? textId ?? "t1";
      if (textId !== nextId) {
        endText();
        textId = nextId;
        writeEvent({ type: "text-start", id: nextId });
      }
      writeEvent({ type: "text-delta", id: nextId, delta });
    },
    endText,
    toolStart: (toolCallId, toolName) => {
      ensureStarted();
      endText();
      writeEvent({ type: "tool-input-start", toolCallId, toolName });
    },
    toolInput: (toolCallId, toolName, input, title) => {
      ensureStarted();
      endText();
      writeEvent({
        type: "tool-input-available",
        toolCallId,
        toolName,
        input,
        ...(title ? { title } : {}),
      });
    },
    toolOutput: (toolCallId, output) => {
      ensureStarted();
      endText();
      writeEvent({ type: "tool-output-available", toolCallId, output });
    },
    toolError: (toolCallId, errorText) => {
      ensureStarted();
      endText();
      writeEvent({ type: "tool-output-error", toolCallId, errorText });
    },
    data: (subtype, data) => {
      ensureStarted();
      endText();
      writeEvent({ type: `data-${subtype}`, data });
    },
    error: (errorText) => {
      ensureStarted();
      endText();
      writeEvent({ type: "error", errorText });
    },
    finish: (finishReason = "stop") => {
      ensureStarted();
      endText();
      writeEvent({ type: "finish-step" });
      writeEvent({ type: "finish", finishReason });
    },
  };
}
