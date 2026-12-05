import { z } from "zod";

export const SubscribeBody = z.object({
  subscription: z.object({
    endpoint: z.string().max(2048),
    keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
  }),
  locale: z.string().max(20).optional(),
});
