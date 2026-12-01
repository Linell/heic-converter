import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { inputKey } from "../../../../lib/r2-keys";

export const PUT: APIRoute = async ({ params, request }) => {
  await env.BUCKET.put(inputKey(params.batchId!, params.index!), request.body);
  return new Response(null, { status: 204 });
};

export const GET: APIRoute = async ({ params }) => {
  const input = await env.BUCKET.get(inputKey(params.batchId!, params.index!));
  if (!input) return new Response(null, { status: 404 });
  return new Response(input.body, {
    headers: {
      "Content-Type": "image/heic",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "attachment",
    },
  });
};
