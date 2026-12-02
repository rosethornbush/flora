import { container } from "@sapphire/framework";
import { connect } from "mqtt";
import { z } from "zod";

import { locations, save } from "../state";

const position = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  gps_accuracy: z.number().nonnegative().optional(),
  location_timestamp: z.iso.datetime({ offset: true }).optional(),
  is_old: z.boolean().optional(),
});

export function startFindMy() {
  if (!process.env.FLORA_MQTT_URL) {
    save({ kind: "cursor", id: "health:findmy", value: "not-configured", updatedAt: Date.now() });
    return;
  }
  const url = new URL(process.env.FLORA_MQTT_URL);
  if (!["mqtt:", "mqtts:"].includes(url.protocol) || url.username || url.password)
    throw new Error("Use MQTT URL without embedded credentials.");
  const username = z.string().min(1).parse(process.env.FLORA_MQTT_USERNAME);
  const password = z.string().min(1).parse(process.env.FLORA_MQTT_PASSWORD);
  const prefix = z
    .string()
    .regex(/^(?:[\w-]+\/)+$/)
    .parse(process.env.FLORA_FINDMY_PREFIX || "findmysyncplus/");
  const names = new Map<string, string>();
  const client = connect(url.toString(), {
    username,
    password,
    reconnectPeriod: 15000,
    connectTimeout: 15000,
    clean: true,
    rejectUnauthorized: true,
  });
  client.on("connect", () => {
    save({
      kind: "cursor",
      id: "health:findmy",
      value: "broker-connected; awaiting source",
      updatedAt: Date.now(),
    });
    client.subscribe(
      [`${prefix}+/attributes`, `${prefix}availability`, "homeassistant/device_tracker/+/config"],
      { qos: 1 },
      (error) => {
        if (error) {
          save({
            kind: "cursor",
            id: "health:findmy",
            value: "subscription-unavailable",
            updatedAt: Date.now(),
          });
          container.logger.error("Find My MQTT subscription unavailable.");
        }
      },
    );
  });
  client.on("error", () => {
    save({ kind: "cursor", id: "health:findmy", value: "unavailable", updatedAt: Date.now() });
    container.logger.warn("Find My MQTT unavailable.");
  });
  client.on("offline", () =>
    save({ kind: "cursor", id: "health:findmy", value: "unavailable", updatedAt: Date.now() }),
  );
  client.on("message", (topic, payload) => {
    try {
      if (payload.length > 256000) throw new Error("Find My payload too large.");
      if (topic === `${prefix}availability`) {
        const status = z.enum(["online", "offline"]).parse(payload.toString());
        save({
          kind: "cursor",
          id: "health:findmy",
          value: status === "online" ? "source-reports-online" : "source-offline",
          updatedAt: Date.now(),
        });
        return;
      }
      if (topic.startsWith("homeassistant/device_tracker/")) {
        if (!payload.length) return;
        const info = z
          .object({ name: z.string(), json_attributes_topic: z.string() })
          .parse(JSON.parse(payload.toString()));
        if (
          !info.json_attributes_topic.startsWith(prefix) ||
          !info.json_attributes_topic.endsWith("/attributes")
        )
          return;
        const id = info.json_attributes_topic.slice(prefix.length, -"/attributes".length);
        names.set(id, info.name);
        const prior = locations().find((location) => location.id === id);
        if (prior) save({ ...prior, name: info.name });
        return;
      }
      if (!topic.startsWith(prefix) || !topic.endsWith("/attributes")) return;
      const id = topic.slice(prefix.length, -"/attributes".length);
      if (!id.startsWith("findmy_")) return;
      if (!payload.length) {
        const prior = locations().find((location) => location.id === id);
        if (prior) save({ ...prior, isOld: true });
        return;
      }
      const data = position.parse(JSON.parse(payload.toString()));
      save({
        kind: "location",
        id,
        name: names.get(id) || id,
        latitude: data.latitude,
        longitude: data.longitude,
        accuracy: data.gps_accuracy,
        locatedAt: data.location_timestamp,
        receivedAt: new Date().toISOString(),
        isOld: data.is_old,
      });
    } catch {
      container.logger.warn("Rejected invalid Find My MQTT update.");
    }
  });
  return () => client.endAsync();
}
