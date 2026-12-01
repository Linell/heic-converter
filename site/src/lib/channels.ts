import { realtime, staticSchema } from "inngest";

export const sessionChannel = realtime.channel({
  name: ({ sessionId }: { sessionId: string }) => `session:${sessionId}`,
  topics: {
    fileConverted: { schema: staticSchema() },
    fileFailed: { schema: staticSchema() },
    batchFinished: { schema: staticSchema() },
  },
});
