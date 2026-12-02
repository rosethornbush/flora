import { z } from "zod";

export const macChatSchema = z.object({
  id: z.number().int().positive().safe(),
  name: z.string(),
  identifier: z.string(),
  guid: z.string(),
  service: z.string(),
  last_message_at: z.string(),
  participants: z.array(z.string()),
});

export const macMessageSchema = z.object({
  id: z.number().int().nonnegative().safe(),
  chat_id: z.number().int().positive().safe(),
  guid: z.string(),
  sender: z.string(),
  sender_name: z.string().optional(),
  text: z.string().max(1_000_000),
  is_from_me: z.boolean(),
  created_at: z.iso.datetime({ offset: true }),
  edited_at: z.iso.datetime({ offset: true }).optional(),
  unsent_at: z.iso.datetime({ offset: true }).optional(),
  reply_to_guid: z.string().optional(),
  type: z.enum(["edited", "unsent"]).optional(),
});
export const macEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("baseline"),
    cursor: z.number().int().nonnegative().safe(),
    generation: z.string(),
    reset: z.boolean(),
  }),
  z.object({ type: z.literal("message"), message: macMessageSchema }),
  z.object({ type: z.literal("heartbeat") }),
  z.object({ type: z.literal("overflow"), cursor: z.number().int().nonnegative().safe() }),
  z.object({ type: z.literal("unavailable") }),
]);
