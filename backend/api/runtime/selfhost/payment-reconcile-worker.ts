import { reconcileExpiredCheckouts } from "@backend/services/stripe-order-payment";

const intervalMs = 120_000;

export function startPaymentReconcileWorker(ownerId: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void> | undefined;
  let stopped = false;

  async function sweep() {
    try {
      const result = await reconcileExpiredCheckouts(ownerId, 5);
      if (result.paid || result.expired) {
        console.info(`[payments] Reconciled expired checkouts: paid=${result.paid} expired=${result.expired}`);
      } else if (result.failed) {
        console.warn(`[payments] Expired checkout reconciliation deferred: failed=${result.failed}`);
      }
    } catch {
      console.error("[payments] Expired checkout reconciliation cycle failed.");
    }
  }

  function schedule() {
    active = sweep().finally(() => {
      if (!stopped) timer = setTimeout(schedule, intervalMs).unref();
    });
  }

  schedule();

  return async () => {
    stopped = true;
    clearTimeout(timer);
    await active;
  };
}
