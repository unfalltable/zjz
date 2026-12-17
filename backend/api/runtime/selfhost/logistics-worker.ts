import { env } from "cloudflare:workers";
import { pollLogistics } from "@backend/db/logistics";
import { getLogisticsConfiguration, LogisticsProviderError } from "@backend/logistics/shippo";

const intervalMs = 60_000;

export function startLogisticsWorker(ownerId: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void> | undefined;
  let stopped = false;

  async function poll() {
    try {
      if ((env as unknown as Record<string, string | undefined>).MIOVA_MAINTENANCE === "true") return;
      const result = await pollLogistics(ownerId, { limit: 3, trackingOnly: true });
      if (!result.ok) console.warn("[logistics] Tracking paused:", result.code);
      else if (result.failed) console.warn("[logistics] Tracking lookups scheduled for retry:", result.failed);
    } catch (error) {
      console.error("[logistics] Tracking cycle failed:", error instanceof LogisticsProviderError ? error.code : "logistics_unavailable");
    }
  }

  function schedule() {
    active = poll().finally(() => {
      if (!stopped) timer = setTimeout(schedule, intervalMs).unref();
    });
  }

  try {
    if (getLogisticsConfiguration().pollingEnabled) schedule();
    else console.warn("[logistics] Tracking disabled: configuration_missing");
  } catch (error) {
    console.error("[logistics] Tracking disabled:", error instanceof LogisticsProviderError ? error.code : "logistics_unavailable");
  }

  return async () => {
    stopped = true;
    clearTimeout(timer);
    await active;
  };
}
