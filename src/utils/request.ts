import { setTimeout as sleep } from "node:timers/promises";

const MAX_RUNNING = 4;
const MAX_RETRIES = 3;
const FIRST_WAIT_MS = 1_000;
const MAX_WAIT_MS = 10_000;

let running = 0;
const waiting: (() => void)[] = [];

/** Runs a task once fewer than `MAX_RUNNING` others run. The limit covers the whole run. */
const limit = async <T>(task: () => Promise<T>): Promise<T> => {
  // A finished task hands its place to the next one in line, so `running` stays the same.
  if (running >= MAX_RUNNING) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;

  try {
    return await task();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
};

/** The wait a `Retry-After` header asks for, in seconds or as an HTTP date. */
const retryAfterMs = (header: string | null) => {
  if (!header) return null;
  if (/^\d+$/.test(header)) return Number(header) * 1_000;
  const date = header.endsWith("GMT") ? Date.parse(header) : NaN;
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
};

/**
 * Sends a request and reads its body. Every Storyblok request goes through here: at most 4 run
 * at once, and HTTP 429 is retried up to 3 times. A request keeps its place while it waits to
 * retry, so a rate-limited run slows down. Network errors are thrown as they are.
 */
export const request = (url: string) =>
  limit(async () => {
    for (let retries = 0; ; retries++) {
      const response = await fetch(url);
      // Reading the body can fail too, such as a connection that drops after the headers.
      if (response.ok) return { response, text: await response.text(), retries };
      // The body of an error is not used. Dropping it frees the connection.
      await response.body?.cancel().catch(() => {});
      if (response.status !== 429 || retries === MAX_RETRIES) return { response, text: "", retries };

      const wait = retryAfterMs(response.headers.get("retry-after")) ?? FIRST_WAIT_MS * 2 ** retries;
      await sleep(Math.min(wait, MAX_WAIT_MS));
    }
  });
