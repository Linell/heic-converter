import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { inngest } from "../../lib/inngest";

type InngestRun = { status: string; output?: unknown };

export const GET: APIRoute = async ({ url }) => {
  const eventId = url.searchParams.get("eventId");
  if (!eventId) return new Response("eventId is required", { status: 400 });

  const runsUrl = new URL(`v1/events/${encodeURIComponent(eventId)}/runs`, inngest.apiBaseUrl);
  const response = await fetch(runsUrl, { headers: { Authorization: `Bearer ${env.INNGEST_SIGNING_KEY}` } });
  if (!response.ok) return new Response("run lookup failed", { status: 502 });

  const { data: runs } = (await response.json()) as { data: InngestRun[] };
  const run = runs[0];
  if (!run) return Response.json({ status: "pending" });
  if (run.status === "Completed") return Response.json({ status: "completed", summary: run.output });
  if (run.status === "Failed" || run.status === "Cancelled") return Response.json({ status: "failed" });
  return Response.json({ status: "running" });
};
