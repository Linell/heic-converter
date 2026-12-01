import { createServer } from "inngest/node";
import { inngest } from "./client.js";
import { convertBatch } from "./functions/convert-batch.js";
import { convertFile } from "./functions/convert-file.js";

createServer({ client: inngest, functions: [convertBatch, convertFile] }).listen(8080, () =>
  console.log("heic-converter listening on :8080"),
);
