import type { APIRoute } from "astro";
import { inngest } from "../../lib/inngest";
import { outputFileName } from "../../lib/r2-keys";

type ConvertRequest = {
  sessionId: string;
  batchId: string;
  files: { index: number; fileName: string }[];
};

export const POST: APIRoute = async ({ request, url }) => {
  const { sessionId, batchId, files } = (await request.json()) as ConvertRequest;

  const filesWithUrls = files.map(({ index, fileName }) => ({
    index,
    fileName,
    inputDownloadUrl: `${url.origin}/api/input/${batchId}/${index}`,
    outputUploadUrl: `${url.origin}/api/output/${batchId}/${index}`,
    outputDownloadUrl: `${url.origin}/api/output/${batchId}/${index}?outputFileName=${encodeURIComponent(outputFileName(fileName))}`,
    thumbnailUploadUrl: `${url.origin}/api/thumbnail/${batchId}/${index}`,
    thumbnailDownloadUrl: `${url.origin}/api/thumbnail/${batchId}/${index}`,
  }));

  const { ids } = await inngest.send({
    id: batchId,
    name: "heic/batch.submitted",
    data: { sessionId, batchId, files: filesWithUrls },
  });
  return Response.json({ eventId: ids[0] }, { status: 202 });
};
