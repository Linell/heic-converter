import { inngest } from "../client.js";
import { sessionChannel } from "../channels.js";
import { convertFile } from "./convert-file.js";

const vmIdleMs = 60_000; // matches `idle` in inngest.toml

export const convertBatch = inngest.createFunction(
  {
    id: "convert-batch",
    timeouts: { start: "2m" },
    triggers: [{ event: "heic/batch.submitted" }],
  },
  async ({ event, step }) => {
    const { sessionId, batchId, files } = event.data;
    const channel = sessionChannel({ sessionId });
    const batchStartedAtMs = await step.run("mark-batch-started", () => Date.now());

    const results = await Promise.all(
      files.map(({ index, fileName, ...urls }) =>
        step
          .invoke(`convert-file-${index}`, {
            function: convertFile,
            data: { sessionId, batchId, index, fileName, batchStartedAtMs, ...urls },
          })
          .catch(async (error) => {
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

    const batchFinishedAtMs = await step.run("mark-batch-finished", () => Date.now());
    const summary = { batchStartedAtMs, batchFinishedAtMs, vmIdleMs, results };
    await step.realtime.publish("publish-batch-finished", channel.batchFinished, { batchId, ...summary });
    return summary;
  },
);
