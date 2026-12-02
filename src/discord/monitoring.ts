import { container } from "@sapphire/framework";

import { save } from "../state";
import { processCommunications } from "./communications";
import { startFindMy } from "./findmy";
import { reconcileGmail } from "./gmail-monitor";
import { watchMac } from "./mac-client";

export function startMonitoring() {
  const controller = new AbortController();
  const mac = watchMac(controller.signal).catch(() =>
    container.logger.error("Mac Messages monitoring unavailable."),
  );
  let stopFindMy: ReturnType<typeof startFindMy>;
  try {
    stopFindMy = startFindMy();
  } catch {
    save({ kind: "cursor", id: "health:findmy", value: "unavailable", updatedAt: Date.now() });
    container.logger.error("Find My monitoring unavailable; check MQTT configuration.");
  }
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
    await Promise.allSettled([
      syncing,
      processCommunications(controller.signal),
      mac,
      stopFindMy?.(),
    ]);
  };
}
