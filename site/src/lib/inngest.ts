import { env } from "cloudflare:workers";
import { Inngest } from "inngest";

export const inngest = new Inngest({
  id: "heic-converter-site",
  eventKey: env.INNGEST_EVENT_KEY,
  signingKey: env.INNGEST_SIGNING_KEY,
});
