import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { outputKey } from "../../../../lib/r2-keys";

export const PUT: APIRoute = async ({ params, request }) => {
  await env.BUCKET.put(outputKey(params.batchId!, params.index!), request.body, {
    httpMetadata: { contentType: "image/jpeg" },
  });
  return new Response(null, { status: 204 });
};

export const GET: APIRoute = async ({ params, url }) => {
  const output = await env.BUCKET.get(outputKey(params.batchId!, params.index!));
  if (!output) return new Response(null, { status: 404 });
  const outputFileName = url.searchParams.get("outputFileName") ?? `${params.index}.jpg`;
  return new Response(output.body, {
    headers: {
      "Content-Type": "image/jpeg",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(outputFileName)}`,
    },
  });
};
