import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { thumbnailKey } from "../../../../lib/r2-keys";

export const PUT: APIRoute = async ({ params, request }) => {
  await env.BUCKET.put(thumbnailKey(params.batchId!, params.index!), request.body, {
    httpMetadata: { contentType: "image/png" },
  });
  return new Response(null, { status: 204 });
};

export const GET: APIRoute = async ({ params }) => {
  const thumbnail = await env.BUCKET.get(thumbnailKey(params.batchId!, params.index!));
  if (!thumbnail) return new Response(null, { status: 404 });
  return new Response(thumbnail.body, {
    headers: { "Content-Type": "image/png", "X-Content-Type-Options": "nosniff" },
  });
};
