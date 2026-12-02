import { container } from "@sapphire/framework";

import { processCommunications } from "./communications";
import { reconcileGmail } from "./gmail-monitor";

export function startMonitoring() {
  const controller = new AbortController();
  let lastReconciled = 0;
  let syncing: Promise<void> | undefined;
  const tick = () => {
    if (controller.signal.aborted) return;
    if (!syncing && Date.now() - lastReconciled >= 5 * 60_000) {
      lastReconciled = Date.now();
      syncing = reconcileGmail()
        .catch(() =>
          container.logger.error(
            "Gmail monitoring unavailable; check Google connection and push configuration.",
          ),
        )
        .finally(() => {
          syncing = undefined;
        });
    }
    void processCommunications(controller.signal).catch(() =>
      container.logger.error("Communication processing failed; inspect read_notifications."),
    );
  };
  tick();
  const timer = setInterval(tick, 5000);
  return async () => {
    controller.abort();
    clearInterval(timer);
    await Promise.allSettled([syncing, processCommunications(controller.signal)]);
  };
}
