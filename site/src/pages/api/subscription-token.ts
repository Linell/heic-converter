import type { APIRoute } from "astro";
import { sessionChannel } from "../../lib/channels";
import { inngest } from "../../lib/inngest";

export const GET: APIRoute = async ({ url }) => {
  const sessionId = url.searchParams.get("sessionId");
  if (!sessionId) return new Response("sessionId is required", { status: 400 });

  const { key } = await inngest.realtime.token({
    channel: sessionChannel({ sessionId }),
    topics: ["fileConverted", "fileFailed", "batchFinished"],
  });
  return Response.json({ key });
};
