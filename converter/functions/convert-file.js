import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { NonRetriableError, invoke, staticSchema } from "inngest";
import { inngest } from "../client.js";

const run = promisify(execFile);
const maxPixels = 100e6;
const vmId = crypto.randomUUID();
let isVmWarm = false;

export const convertFile = inngest.createFunction(
  {
    id: "convert-file",
    timeouts: { start: "15m" },
    triggers: [invoke(staticSchema())],
  },
  async ({ event, step }) => {
    const { inputDownloadUrl, outputUploadUrl } = event.data;

    return step.run("convert", async () => {
      const isColdStart = !isVmWarm;
      isVmWarm = true;
      const startMs = Date.now();
      const dir = await mkdtemp(join(tmpdir(), "heic-"));
      try {
        const inputPath = join(dir, "in.heic");
        await writeFile(inputPath, await download(inputDownloadUrl));
        const output = await convert(inputPath, dir);
        await upload(outputUploadUrl, output);
        return { vmId, durationMs: Date.now() - startMs, isColdStart };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  },
);

async function download(url) {
  const res = await fetch(url);
  assertOk(res, "download input");
  return Buffer.from(await res.arrayBuffer());
}

async function upload(url, body) {
  const res = await fetch(url, { method: "PUT", body, headers: { "Content-Type": "image/jpeg" } });
  assertOk(res, "upload output");
}

function assertOk(res, action) {
  if (res.status === 404) throw new NonRetriableError(`Failed to ${action}: not found (404)`);
  if (!res.ok) throw new Error(`Failed to ${action}: ${res.status}`);
}

async function convert(inputPath, dir) {
  const { stdout } = await decode("heif-info", [inputPath], 10_000);
  const images = [...stdout.matchAll(/^image: (\d+)x(\d+) \(id=\d+\)(, primary)?/gm)];
  const primaryIndex = images.findIndex((match) => match[3]);
  if (primaryIndex < 0) throw new NonRetriableError("No primary image");
  const [, width, height] = images[primaryIndex];
  if (width * height > maxPixels) throw new NonRetriableError("Image is over 100 MP");

  await decode(
    "heif-dec",
    ["--quiet", "-q", "90", "--transparency-composition-mode", "white", inputPath, join(dir, "out.jpg")],
    120_000,
  );
  return readFile(join(dir, images.length > 1 ? `out-${primaryIndex + 1}.jpg` : "out.jpg"));
}

async function decode(command, args, timeout) {
  try {
    return await run(command, args, { timeout });
  } catch (error) {
    if (error.killed || error.signal) throw new Error(`${command} was killed (${error.signal ?? "timeout"})`);
    throw new NonRetriableError(`${command} failed: ${error.stderr?.trim() || error.message}`);
  }
}
