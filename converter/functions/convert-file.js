import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { NonRetriableError, invoke, staticSchema } from "inngest";
import { inngest } from "../client.js";
import { sessionChannel } from "../channels.js";

const run = promisify(execFile);
const maxPixels = 100e6;
const thumbnailSize = 320;
const vmId = crypto.randomUUID();
const vmFacts = readVmFacts();
let isVmWarm = false;

export const convertFile = inngest.createFunction(
  {
    id: "convert-file",
    timeouts: { start: "15m" },
    triggers: [invoke(staticSchema())],
  },
  async ({ event, step }) => {
    const {
      sessionId, batchId, index, fileName, batchStartedAtMs,
      inputDownloadUrl, outputUploadUrl, outputDownloadUrl, thumbnailUploadUrl, thumbnailDownloadUrl,
    } = event.data;

    // One step, so /tmp files never cross a step boundary.
    return step.run("convert", async () => {
      const isColdStart = !isVmWarm;
      isVmWarm = true;
      const startedAtMs = Date.now();
      const startupMs = Math.max(0, startedAtMs - batchStartedAtMs);
      const dir = await mkdtemp(join(os.tmpdir(), "heic-"));
      try {
        const inputPath = join(dir, "in.heic");
        await writeFile(inputPath, await download(inputDownloadUrl));
        const { output, peakMemoryMb } = await convert(inputPath, dir);
        await upload(outputUploadUrl, output, "image/jpeg");
        const hasThumbnail = await createThumbnail(inputPath, dir, thumbnailUploadUrl);
        const result = {
          index,
          fileName,
          outputDownloadUrl,
          ...(hasThumbnail && { thumbnailDownloadUrl }),
          vmId,
          isColdStart,
          startedAtMs,
          startupMs,
          durationMs: Date.now() - startedAtMs,
          peakMemoryMb,
          ...vmFacts,
        };
        await publishFileConverted(sessionId, { batchId, batchStartedAtMs, ...result });
        return result;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  },
);

// Published from the VM the moment the file is done, instead of after the result travels back to convert-batch.
// Best effort: a failed publish must not redo the conversion; batchFinished and /api/batch-run carry the result too.
async function publishFileConverted(sessionId, data) {
  try {
    await inngest.realtime.publish(sessionChannel({ sessionId }).fileConverted, data);
  } catch (error) {
    console.error(error);
  }
}

function readVmFacts() {
  const readText = (path) => {
    try {
      return readFileSync(path, "utf8").trim();
    } catch {
      return undefined;
    }
  };
  const [cpuQuota, cpuPeriod] = readText("/sys/fs/cgroup/cpu.max")?.split(" ") ?? [];
  const memoryMax = readText("/sys/fs/cgroup/memory.max");
  let libheifVersion = "unknown";
  try {
    libheifVersion = execFileSync("heif-dec", ["--version"], { encoding: "utf8" }).split("\n")[0].trim();
  } catch {}
  return {
    vcpuCount: cpuQuota && cpuQuota !== "max" ? Math.ceil(cpuQuota / cpuPeriod) : os.cpus().length,
    memoryMib: Math.round((memoryMax && memoryMax !== "max" ? Number(memoryMax) : os.totalmem()) / 2 ** 20),
    kernel: os.release(),
    libheifVersion,
  };
}

async function download(url) {
  const res = await fetch(url);
  assertOk(res, "download input");
  return Buffer.from(await res.arrayBuffer());
}

async function upload(url, body, contentType) {
  const res = await fetch(url, { method: "PUT", body, headers: { "Content-Type": contentType } });
  assertOk(res, `upload ${contentType}`);
}

function assertOk(res, action) {
  if (res.status === 404) throw new NonRetriableError(`Failed to ${action}: not found (404)`);
  if (!res.ok) throw new Error(`Failed to ${action}: ${res.status}`);
}

async function convert(inputPath, dir) {
  const { stdout } = await decode(dir, "heif-info", [inputPath], 10);
  const images = [...stdout.matchAll(/^image: (\d+)x(\d+) \(id=\d+\)(, primary)?/gm)];
  const primaryIndex = images.findIndex((match) => match[3]);
  if (primaryIndex < 0) throw new NonRetriableError("File has no primary image");
  const [, width, height] = images[primaryIndex];
  if (width * height > maxPixels) throw new NonRetriableError("File is over 100 MP");

  const { peakMemoryMb } = await decode(
    dir,
    "heif-dec",
    ["--quiet", "-q", "90", "--transparency-composition-mode", "white", inputPath, join(dir, "out.jpg")],
    120,
  );
  const output = await readFile(join(dir, images.length > 1 ? `out-${primaryIndex + 1}.jpg` : "out.jpg"));
  return { output, peakMemoryMb };
}

async function createThumbnail(inputPath, dir, thumbnailUploadUrl) {
  try {
    const thumbnailPath = join(dir, "thumbnail.png");
    await decode(dir, "heif-thumbnailer", ["-s", String(thumbnailSize), inputPath, thumbnailPath], 60);
    await upload(thumbnailUploadUrl, await readFile(thumbnailPath), "image/png");
    return true;
  } catch (error) {
    console.error(error);
    return false;
  }
}

// `timeout` kills the decoder itself; `time` reports its peak memory (ru_maxrss, KB) on the last line.
async function decode(dir, command, args, timeoutSeconds) {
  const memoryLogPath = join(dir, `${command}.memory`);
  try {
    const { stdout } = await run("/usr/bin/time", [
      "-f", "%M", "-o", memoryLogPath,
      "timeout", "-s", "KILL", String(timeoutSeconds), command, ...args,
    ]);
    const peakKb = Number((await readFile(memoryLogPath, "utf8")).trim().split("\n").at(-1));
    return { stdout, peakMemoryMb: Math.round(peakKb / 1024) };
  } catch (error) {
    if (error.signal || error.code === 124 || error.code > 128) {
      throw new Error(`${command} was killed (${error.signal ?? `exit ${error.code}`})`);
    }
    throw new NonRetriableError(`${command} failed: ${error.stderr?.trim() || error.message}`);
  }
}
