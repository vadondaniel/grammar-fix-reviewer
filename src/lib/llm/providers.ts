import type { LlmSettings } from "../../types";
import { awaitGoogleQuota } from "./googleRateLimiter";

export const GOOGLE_DEFAULT_MODEL = "gemma-3-27b-it";
export const OLLAMA_MODELS = [
  "gemma3",
  "deepseek-v3.1:671b-cloud",
  "gpt-oss:120b-cloud",
  "gpt-oss:20b-cloud",
  "qwen3-vl:235b-cloud",
  "llama3.2",
  "llama2-uncensored",
  "deepseek-llm",
  "mistral",
] as const;

export interface OllamaProbeResult {
  ok: boolean;
  message: string;
  models: string[];
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

async function runGooglePrompt(settings: LlmSettings, prompt: string, signal?: AbortSignal): Promise<string> {
  const apiKey = settings.googleApiKey.trim();
  if (!apiKey) {
    throw new Error("Google API key is required.");
  }
  await awaitGoogleQuota(settings, prompt, signal);

  const model = settings.googleModel.trim() || GOOGLE_DEFAULT_MODEL;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
      },
    }),
    signal,
  });

  if (!response.ok) {
    const bodyText = await response.text();
    throw new Error(`Google request failed (${response.status}): ${bodyText || response.statusText}`);
  }

  const payload = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text =
    payload.candidates?.[0]?.content?.parts
      ?.map((part) => part.text ?? "")
      .join("")
      .trim() ?? "";
  if (!text) {
    throw new Error("Google response did not include generated text.");
  }
  return text;
}

async function runOllamaPrompt(settings: LlmSettings, prompt: string, signal?: AbortSignal): Promise<string> {
  const baseUrl = normalizeBaseUrl(settings.ollamaBaseUrl || "http://localhost:11434");
  const model = settings.ollamaModel.trim();
  if (!model) {
    throw new Error("Ollama model is required.");
  }

  const requestGenerate = async (disableThinking: boolean): Promise<Response> =>
    fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        prompt,
        stream: false,
        ...(disableThinking ? { think: false } : {}),
      }),
      signal,
    });

  let response = await requestGenerate(settings.ollamaDisableThinking);
  if (!response.ok && settings.ollamaDisableThinking) {
    const firstBodyText = await response.text();
    const shouldRetryWithoutThink = response.status === 400 && /think/i.test(firstBodyText);
    if (shouldRetryWithoutThink) {
      response = await requestGenerate(false);
    } else {
      throw new Error(`Ollama request failed (${response.status}): ${firstBodyText || response.statusText}`);
    }
  }

  if (!response.ok) {
    const bodyText = await response.text();
    throw new Error(`Ollama request failed (${response.status}): ${bodyText || response.statusText}`);
  }

  const payload = (await response.json()) as { response?: string };
  const text = payload.response?.trim() ?? "";
  if (!text) {
    throw new Error("Ollama response did not include generated text.");
  }
  return text;
}

export async function runProviderPrompt(
  settings: LlmSettings,
  prompt: string,
  signal?: AbortSignal,
): Promise<string> {
  if (settings.provider === "google") {
    return runGooglePrompt(settings, prompt, signal);
  }
  return runOllamaPrompt(settings, prompt, signal);
}

export async function probeOllamaConnection(baseUrl: string, signal?: AbortSignal): Promise<OllamaProbeResult> {
  const normalized = normalizeBaseUrl(baseUrl || "http://localhost:11434");
  try {
    const response = await fetch(`${normalized}/api/tags`, { signal });
    if (!response.ok) {
      return {
        ok: false,
        message: `Probe failed (${response.status})`,
        models: [],
      };
    }
    const payload = (await response.json()) as { models?: Array<{ name?: string }> };
    const models = (payload.models ?? []).map((entry) => entry.name ?? "").filter(Boolean);
    return {
      ok: true,
      message: models.length > 0 ? `Connected. ${models.length} model(s) found.` : "Connected. No models listed.",
      models,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown probe error";
    return {
      ok: false,
      message: `Probe failed: ${message}`,
      models: [],
    };
  }
}
