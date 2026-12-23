import { RESTController } from "../rest/RESTController.js";

/** One message of an agent session's history. */
export interface ZenithAgentMessage {
  role: string;
  content: string;
  timestamp?: string;
}

/** The answer of an agent to one message. */
export interface ZenithAgentReply {
  agentId: string;
  sessionId: string;
  finalAnswer: string;
  iterations: { thought: string; action?: { tool: string; input: unknown }; observation?: unknown }[];
  durationMs: number;
  turn?: number;
  backend?: "cells";
}

const enc = encodeURIComponent;

/**
 * Talks to the server's ADK agents (`/zen/agents`), with the user's session. Only agents registered with
 * `userAccess: true` answer a user (otherwise code 119); none of the built-in ones are.
 */
export class ZenithAgents {
  /** Opens a session with `agentId`; returns its id. An unknown agent is code 101. */
  public static async startSession(agentId: string): Promise<{ objectId: string; agentId: string }> {
    return await RESTController.request("POST", `/zen/agents/${enc(agentId)}/sessions`, {});
  }

  /** Sends `input` and waits for the answer (one message at a time per session). */
  public static async send(agentId: string, sessionId: string, input: string): Promise<ZenithAgentReply> {
    return await RESTController.request("POST", `/zen/agents/${enc(agentId)}/sessions/${enc(sessionId)}/messages`, { input });
  }

  /** The session's history. */
  public static async history(agentId: string, sessionId: string): Promise<ZenithAgentMessage[]> {
    const res = await RESTController.request("GET", `/zen/agents/${enc(agentId)}/sessions/${enc(sessionId)}/messages`);
    return Array.isArray(res?.history) ? res.history : [];
  }
}
