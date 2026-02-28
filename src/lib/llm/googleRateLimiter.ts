import type { LlmSettings } from "../../types";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1_000;

interface RateState {
  requestTimes: number[];
  tokenEvents: Array<{ time: number; tokens: number }>;
}

interface RateLimiterDeps {
  now: () => number;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  minuteMs: number;
  dayMs: number;
}

interface GoogleLimitValues {
  rpm: number;
  tpm: number;
  rpd: number;
}

function realSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Generation cancelled."));
      return;
    }
    const timeoutId = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timeoutId);
      reject(new Error("Generation cancelled."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function sanitizeLimit(value: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(1, Math.floor(value));
}

function normalizeGoogleLimits(settings: LlmSettings): GoogleLimitValues {
  return {
    rpm: sanitizeLimit(settings.googleRateLimits.rpm, 30),
    tpm: sanitizeLimit(settings.googleRateLimits.tpm, 15_000),
    rpd: sanitizeLimit(settings.googleRateLimits.rpd, 14_400),
  };
}

function estimatePromptTokens(prompt: string, tpmLimit: number): number {
  // Conservative approximation for quota scheduling.
  const estimated = Math.ceil(prompt.length / 4);
  return Math.max(1, Math.min(tpmLimit, estimated));
}

export function createGoogleRateLimiter(customDeps: Partial<RateLimiterDeps> = {}): {
  acquire: (settings: LlmSettings, prompt: string, signal?: AbortSignal) => Promise<void>;
} {
  const deps: RateLimiterDeps = {
    now: customDeps.now ?? (() => Date.now()),
    sleep: customDeps.sleep ?? realSleep,
    minuteMs: customDeps.minuteMs ?? MINUTE_MS,
    dayMs: customDeps.dayMs ?? DAY_MS,
  };

  const statesByKey = new Map<string, RateState>();
  const chainsByKey = new Map<string, Promise<void>>();

  function getState(key: string): RateState {
    const existing = statesByKey.get(key);
    if (existing) {
      return existing;
    }
    const created: RateState = {
      requestTimes: [],
      tokenEvents: [],
    };
    statesByKey.set(key, created);
    return created;
  }

  async function waitForQuota(
    key: string,
    limits: GoogleLimitValues,
    estimatedTokens: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const state = getState(key);

    while (true) {
      if (signal?.aborted) {
        throw new Error("Generation cancelled.");
      }
      const now = deps.now();
      const minuteCutoff = now - deps.minuteMs;
      const dayCutoff = now - deps.dayMs;

      state.requestTimes = state.requestTimes.filter((timestamp) => timestamp > dayCutoff);
      state.tokenEvents = state.tokenEvents.filter((entry) => entry.time > minuteCutoff);

      const requestsLastMinute = state.requestTimes.filter((timestamp) => timestamp > minuteCutoff);
      const requestsLastDay = state.requestTimes;
      const tokensLastMinute = state.tokenEvents.reduce((sum, entry) => sum + entry.tokens, 0);
      const waitCandidates: number[] = [];

      if (requestsLastMinute.length >= limits.rpm) {
        waitCandidates.push(requestsLastMinute[0] + deps.minuteMs - now);
      }

      if (requestsLastDay.length >= limits.rpd) {
        waitCandidates.push(requestsLastDay[0] + deps.dayMs - now);
      }

      if (tokensLastMinute + estimatedTokens > limits.tpm) {
        let rolling = tokensLastMinute;
        let tokenWaitMs = deps.minuteMs;
        for (const entry of state.tokenEvents) {
          rolling -= entry.tokens;
          tokenWaitMs = entry.time + deps.minuteMs - now;
          if (rolling + estimatedTokens <= limits.tpm) {
            break;
          }
        }
        waitCandidates.push(tokenWaitMs);
      }

      if (waitCandidates.length === 0) {
        state.requestTimes.push(now);
        state.tokenEvents.push({ time: now, tokens: estimatedTokens });
        return;
      }

      const waitMs = Math.max(1, Math.ceil(Math.max(...waitCandidates)));
      await deps.sleep(waitMs, signal);
    }
  }

  function withSerializedQuota(
    key: string,
    limits: GoogleLimitValues,
    estimatedTokens: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const previous = chainsByKey.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(() => waitForQuota(key, limits, estimatedTokens, signal));
    chainsByKey.set(key, next);
    return next.finally(() => {
      if (chainsByKey.get(key) === next) {
        chainsByKey.delete(key);
      }
    });
  }

  return {
    acquire: (settings: LlmSettings, prompt: string, signal?: AbortSignal) => {
      const limits = normalizeGoogleLimits(settings);
      const estimatedTokens = estimatePromptTokens(prompt, limits.tpm);
      const key = `google:${settings.googleApiKey.trim()}:${settings.googleModel.trim()}`;
      return withSerializedQuota(key, limits, estimatedTokens, signal);
    },
  };
}

const defaultGoogleRateLimiter = createGoogleRateLimiter();

export async function awaitGoogleQuota(settings: LlmSettings, prompt: string, signal?: AbortSignal): Promise<void> {
  await defaultGoogleRateLimiter.acquire(settings, prompt, signal);
}
