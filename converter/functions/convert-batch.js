import { inngest } from "../client.js";
import { sessionChannel } from "../channels.js";
import { convertFile } from "./convert-file.js";

export const convertBatch = inngest.createFunction(
  {
    id: "convert-batch",
    timeouts: { start: "2m" },
    triggers: [{ event: "heic/batch.submitted" }],
  },
  async ({ event, step }) => {
    const { sessionId, batchId, files } = event.data;
    const channel = sessionChannel({ sessionId });

    const results = await Promise.all(
      files.map(({ index, fileName, inputDownloadUrl, outputUploadUrl, outputDownloadUrl }) =>
        step
          .invoke(`convert-file-${index}`, {
            function: convertFile,
            data: { batchId, index, fileName, inputDownloadUrl, outputUploadUrl },
          })
          .then(async ({ vmId, durationMs, isColdStart }) => {
            await step.realtime.publish(`publish-file-converted-${index}`, channel.fileConverted, {
              batchId,
              index,
              fileName,
              outputDownloadUrl,
              vmId,
              durationMs,
              isColdStart,
            });
            return { index, fileName, outputDownloadUrl };
          }, async (error) => {
            const errorMessage = error.message;
            await step.realtime.publish(`publish-file-failed-${index}`, channel.fileFailed, {
              batchId,
              index,
              fileName,
              errorMessage,
            });
            return { index, fileName, errorMessage };
          }),
      ),
    );

    await step.realtime.publish("publish-batch-finished", channel.batchFinished, { batchId, results });
    return results;
  },
);
