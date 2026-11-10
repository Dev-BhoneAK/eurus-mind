// An error from a provider's HTTP API. httpStatus is set when the provider answered with an error
// status, and undefined when it answered 200 with something unusable.
export class ProviderError extends Error {
  readonly httpStatus: number | undefined;
  constructor(message: string, httpStatus?: number) {
    super(message);
    this.name = "ProviderError";
    this.httpStatus = httpStatus;
  }
}

// Busy or briefly failing provider: worth another try. Anything else (bad request, bad key) is not.
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
// Two retries at most, so a bad minute at a provider can't run up time or cost.
export const RETRY_DELAYS_MS = [2_000, 5_000] as const;

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export async function withRetry<T>(
  attempt: () => Promise<T>,
  sleep: (ms: number) => Promise<void> = wait,
): Promise<{ value: T; attempts: number }> {
  for (let n = 1; ; n++) {
    try {
      return { value: await attempt(), attempts: n };
    } catch (error) {
      const retryable = error instanceof ProviderError && error.httpStatus !== undefined && RETRYABLE_STATUS.has(error.httpStatus);
      const delay = RETRY_DELAYS_MS[n - 1];
      if (!retryable || delay === undefined) {
        if (error instanceof ProviderError && n > 1) error.message = `${error.message} (after ${n} attempts)`;
        throw error;
      }
      await sleep(delay);
    }
  }
}
