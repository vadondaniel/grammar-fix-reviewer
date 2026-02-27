import { createSessionFromTexts } from "../lib/diffEngine";
import { rebuildSessionWithCurrentEngine } from "../lib/sessionRebuild";
import type { ReviewSession } from "../types";

type SessionWorkerRequest =
  | {
      id: number;
      type: "create";
      sourceText: string;
      fixedText: string;
    }
  | {
      id: number;
      type: "rebuild";
      session: ReviewSession;
    };

type SessionWorkerResponse =
  | {
      id: number;
      ok: true;
      session: ReviewSession;
    }
  | {
      id: number;
      ok: false;
      error: string;
    };

self.onmessage = (event: MessageEvent<SessionWorkerRequest>) => {
  const request = event.data;
  try {
    const session =
      request.type === "create"
        ? createSessionFromTexts(request.sourceText, request.fixedText)
        : rebuildSessionWithCurrentEngine(request.session);

    const response: SessionWorkerResponse = {
      id: request.id,
      ok: true,
      session,
    };
    self.postMessage(response);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown worker error";
    const response: SessionWorkerResponse = {
      id: request.id,
      ok: false,
      error: message,
    };
    self.postMessage(response);
  }
};

export {};
