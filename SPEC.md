# HEIC converter: design

## Goal

Show what Inngest compute does well: running a native toolchain in a VM that Inngest manages, fanning work out across parallel VMs, and bringing the results back together.

A user drops in many HEIC files and gets JPGs back. Each file shows up as soon as it's converted.

- **Site** (Astro on Cloudflare Workers): serves the page, stores uploads in R2, sends one Inngest event per batch, and mints Realtime subscription tokens.
- **Converter app** (Inngest app on compute): `convert-batch` invokes `convert-file` once per file. Each conversion runs on its own VM in parallel (fan-out). The batch then collects every result (converge).
- **Realtime:** the converter app publishes each file's result as it finishes, and a final batch summary. The page subscribes to one channel per page load.

## Out of scope

- Abuse protection, rate limiting, upload size caps and cost controls.
- Zip downloads. The converge step returns a list of download URLs.
- Output formats other than JPG.
- Auth, accounts, and history across page loads.

## Glossary

Use exactly these terms in code, comments and the UI.

- **file:** one HEIC the user picked, followed through to its converted copy. Don't say image or photo.
- **batch:** all files from one Convert click. Don't say job.
- **session:** one page load. It only scopes the Realtime channel; it has nothing to do with login.
- **input / output:** the HEIC in R2 / the JPG in R2.
- **result:** the report for one file: either `outputDownloadUrl` (plus timing and VM facts) or `errorMessage`. A result is not the output file.
- **thumbnail:** a small PNG preview of the output, made on the VM and stored in R2.
- **startup:** time from the batch starting to a file's conversion starting: queue wait plus, on a cold start, VM boot.
- **warm window:** how long a VM stays up after its last conversion (`idle` in `inngest.toml`).
- **site:** the Astro app on Cloudflare. Never call it "worker".
- **converter app:** the Inngest app on compute.
- **VM:** the compute VM the converter app runs on.
- **run:** an Inngest function run, and nothing else.
- **cold start:** the first conversion a VM's process handles after it boots.

## Conventions

- **Events:** `heic/<noun>.<pastVerb>`.
- **Function IDs and step IDs:** kebab-case, verb first. A step created in a loop ends in `-${index}`. Never put `fileName` in a step ID.
- **Channels:** `<noun>:<id>`; the constant is `<noun>Channel`. **Topics:** camelCase `<noun><PastVerb>`.
- **Routes:** `/api/<kebab-case>`. Path params and query params use the JSON field names.
- **JSON fields and JS:** camelCase. IDs end in `Id`, URLs in `Url`, R2 keys in `Key`. Units are suffixes (`durationMs`); epoch-millisecond timestamps end in `AtMs`. Booleans start with `is` or `has`.
- **R2 keys:** lowercase, plural folders. **File names:** kebab-case, matching the function ID or route. **Env vars:** SCREAMING_SNAKE.
- **Comments:** minimal. Names should carry the meaning.

## Compute facts that shape the design

- Inngest calls the app at `127.0.0.1:8080/api/inngest` inside the VM. There's no public ingress, and outbound traffic is allowed.
- The VM stops when idle. Cold starts take about 3s; warm runs about 0.3s.
- **Free plan:** 1 vCPU / 1024 MiB. Setting `spec` above the plan's limit fails the deploy.
- **Env vars:** compute injects `INNGEST_SIGNING_KEY` and `INNGEST_ENV`. Don't set these yourself. The converter app needs no other secrets.
- **Disk:** `/tmp` disappears with the VM. Never pass `/tmp` paths between steps.

## Layout

```
converter/            Inngest app on compute (deploy from here)
  Dockerfile
  inngest.toml
  index.js            http server
  client.js           exports inngest
  channels.js         sessionChannel (keep identical to the site copy)
  functions/convert-batch.js
  functions/convert-file.js
site/                 Astro on Cloudflare Workers
  src/pages/index.astro
  src/pages/api/subscription-token.ts
  src/pages/api/input/[batchId]/[index].ts
  src/pages/api/output/[batchId]/[index].ts
  src/pages/api/thumbnail/[batchId]/[index].ts
  src/pages/api/convert.ts
  src/pages/api/batch-run.ts
  src/lib/channels.ts
  src/lib/inngest.ts  shared Inngest client
  src/lib/r2-keys.ts
```

## Flow

1. **Page load:** the page creates `sessionId = crypto.randomUUID()`, fetches `GET /api/subscription-token?sessionId=` and subscribes to `session:<sessionId>`. It must subscribe **before** uploading, because Realtime doesn't replay messages sent earlier.
2. **Convert click:** the page creates a `batchId` (UUID) and sends each file with `PUT /api/input/:batchId/:index`. The site writes it to `batches/<batchId>/inputs/<index>.heic` using the `BUCKET` binding.
3. **Start:** the page calls `POST /api/convert` with `{ sessionId, batchId, files: [{ index, fileName }] }`. The site builds three URLs per file on its own origin. They're unsigned; the random `batchId` is the only protection.
   - `inputDownloadUrl`: `GET /api/input/:batchId/:index`, served as an attachment with `nosniff`.
   - `outputUploadUrl`: `PUT /api/output/:batchId/:index`
   - `outputDownloadUrl`: `GET /api/output/:batchId/:index?outputFileName=`, served as an attachment. `outputFileName` is `fileName` with `.heic` replaced case-insensitively by `.jpg`.
   - `thumbnailUploadUrl`: `PUT /api/thumbnail/:batchId/:index`
   - `thumbnailDownloadUrl`: `GET /api/thumbnail/:batchId/:index`, served inline as `image/png` with `nosniff`.

   It then sends the event `heic/batch.submitted` with `id: batchId`, so a resend is deduped, and returns `{ eventId }` (`ids[0]` from `inngest.send`). The run lookup needs this ID; `batchId` is only the event's idempotency key.
4. **`convert-batch`:**
   - Step `mark-batch-started` returns `batchStartedAtMs`, the zero point for timing.
   - Run `Promise.all` over the files: `step.invoke("convert-file-${index}", { function: convertFile, data })`.
   - If the invoke rejects, publish `fileFailed` and return the result with `errorMessage`, so one bad file doesn't fail the batch. A converted result comes back from the invoke as is.
   - Step `mark-batch-finished` returns `batchFinishedAtMs`.
   - Finally, publish `batchFinished` and return the same summary (without `batchId`).
   - Take timestamps only inside `step.run`. Anything computed in the function body or a `.then` changes on replay.
5. **`convert-file`** (triggered only by invoke):
   - Step `convert`: download the input to `/tmp`, convert it, upload the output with `Content-Type: image/jpeg`, make and upload the thumbnail with `Content-Type: image/png`, publish `fileConverted`, and return the converted result.
   - `startupMs` is `startedAtMs - batchStartedAtMs`, clamped at 0.
   - It publishes `fileConverted` from inside the step with `inngest.realtime.publish()` (not a step), so the page hears about the file as soon as the VM is done rather than after the result travels back to `convert-batch`. The publish is best effort: errors are logged, never thrown, so a failed publish never redoes the conversion. `batchFinished` and `/api/batch-run` carry the result too.
6. **Page:**
   - One Files table row per file. `fileConverted` fills in the thumbnail, download link, VM, startup, conversion time and peak memory; `fileFailed` shows the error.
   - The VM timeline (one row per VM, hatched startup and solid conversion bars) redraws on each `fileConverted`.
   - On `batchFinished` it redraws every row from `results`, shows the summary (files, VMs used, wall clock, conversion time, speedup = conversion time / wall clock, kernel and libheif version) and starts the warm-window countdown from `vmIdleMs`.
   - After every resubscribe and every 30s while a batch is open, it calls `GET /api/batch-run?eventId=`. `completed` is handled like `batchFinished`, using the run output. `failed` marks the remaining entries failed. `pending` more than 3 minutes after submit marks them failed (no run was created). A batch finishes only once.
   - A Realtime messages log shows every message received (capped at 200). A short "How it works" sits below.
   - It ignores messages whose `batchId` doesn't match the current batch.

## Payloads

- **`POST /api/convert` response:** `{ eventId }`
- **Event `heic/batch.submitted`:** `{ sessionId, batchId, files: [{ index, fileName, inputDownloadUrl, outputUploadUrl, outputDownloadUrl, thumbnailUploadUrl, thumbnailDownloadUrl }] }`
- **`convert-file` data:** `{ sessionId, batchId, index, fileName, batchStartedAtMs, inputDownloadUrl, outputUploadUrl, outputDownloadUrl, thumbnailUploadUrl, thumbnailDownloadUrl }`.
- **Converted result:** `{ index, fileName, outputDownloadUrl, thumbnailDownloadUrl?, vmId, isColdStart, startedAtMs, startupMs, durationMs, peakMemoryMb, vcpuCount, memoryMib, kernel, libheifVersion }`. `thumbnailDownloadUrl` is present only if the thumbnail was made.
- **`fileConverted`:** `{ batchId, batchStartedAtMs, ...converted result }`
- **`fileFailed`:** `{ batchId, index, fileName, errorMessage }`
- **`batchFinished`:** `{ batchId, batchStartedAtMs, batchFinishedAtMs, vmIdleMs, results: [converted result | { index, fileName, errorMessage }] }`. `convert-batch` returns the same object without `batchId`.
- **`GET /api/batch-run` response:** `{ status: "pending" | "running" | "failed" }` or `{ status: "completed", summary }`, where `summary` is `convert-batch`'s return value.

`index` is 0-based; the UI shows `index + 1`.

## Converter app

**Image:** `node:22-trixie-slim` with `libheif-examples`, `libheif-plugin-libde265`, `heif-thumbnailer` and `time`, installed with pnpm. Use trixie, not bookworm: bookworm's libheif is too old (see Research).

**`inngest.toml`:** `multiplex = 1` gives each conversion its own VM, which is what makes the fan-out visible. Keep `idle` between 1s and 15m.

**Conversion:** `heif-dec` only, no sharp.
1. Run `heif-info <input>` and find the line `image: WxH (id=N), primary`. Throw `NonRetriableError` if it's missing or the image is over 100 MP.
2. Run `heif-dec --quiet -q 90 --transparency-composition-mode white <input> <dir>/out.jpg`.
3. If the file contains several images, `heif-dec` writes `out-1.jpg` … `out-N.jpg` in `heif-info` order. Upload the primary one.
4. Run `heif-thumbnailer -s 320 <input> <dir>/thumbnail.png` after `heif-dec`, never in parallel. It uses the embedded thumbnail when there is one and always writes PNG. A thumbnail failure is logged and returns `hasThumbnail: false`; it never fails the file.

Every decoder runs as `/usr/bin/time -f %M -o <file> timeout -s KILL <seconds> <command> …`. `time` writes the peak memory (KB) on the last line of `<file>`; `timeout` kills the decoder itself, not just a wrapper.

**VM facts** (read once at module load): `vcpuCount` and `memoryMib` from `/sys/fs/cgroup/cpu.max` and `memory.max`, falling back to `os`; `kernel` from `os.release()`; `libheifVersion` from the first line of `heif-dec --version`.

libheif applies rotation, resets EXIF Orientation to 1 and keeps ICC profiles.

**Errors:**
- A 404 from the site (a missing input) or a decoder that exits non-zero: throw `NonRetriableError`.
- Anything else, including a decoder killed by timeout or signal (for example out of memory): let it retry. Through `time` and `timeout`, a kill shows up as exit 124 or above 128, not as a signal.

**Function config:**
- `convert-batch`: `timeouts: { start: "2m" }`, so a run fails visibly instead of waiting forever when compute has no capacity.
- `convert-file`: `timeouts: { start: "15m" }`, so files queued behind `compute_concurrency` in a large batch don't fail.
- **`vmId`:** `crypto.randomUUID()`, created once at module load.
- **`isColdStart`:** keep `let isVmWarm = false` at module level. Set `isColdStart = !isVmWarm`, then `isVmWarm = true`.
- **`vmIdleMs`:** a constant (60 000) in `convert-batch.js`. It must match `idle` in `inngest.toml`, which isn't in the image.

**Realtime:** `convert-file` publishes `fileConverted` (not durable, see Flow 5). `convert-batch` publishes `fileFailed` and `batchFinished` with steps `publish-file-failed-${index}` and `publish-batch-finished`. Its other steps are `mark-batch-started` and `mark-batch-finished`. Publishing uses the injected `INNGEST_SIGNING_KEY`.

## Site

- **Env:** `BUCKET` (R2 binding), `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` (to mint subscription tokens and read run status). Every R2 access goes through the binding, so there are no R2 credentials, presigned URLs or CORS rules.
- **Wrangler config:** `nodejs_compat`. Read env with `import { env } from "cloudflare:workers"`; Astro adapter v13+ dropped `Astro.locals.runtime`.
- **Lifecycle rule:** delete `batches/` objects after 1 day.
- **Subscription tokens** last about 1 minute. The page fetches a new one whenever it resubscribes.
- **`/api/batch-run`** reads `GET {apiBaseUrl}v1/events/{eventId}/runs` with `Authorization: Bearer <INNGEST_SIGNING_KEY>`. It maps `Completed` to `completed`, `Failed`/`Cancelled` to `failed`, no run to `pending` and anything else to `running`.
- **UI:** plain semantic HTML and a few dozen lines of global CSS, no styling framework or chart library. The timeline is a `<table>` with bars positioned by CSS custom properties.

## Known issues

- Realtime messages sent while the page resubscribes (about 1s) are lost. `batchFinished` and `/api/batch-run` both carry full results, so the page recovers within 30s or right after the resubscribe.
- `startupMs` crosses clocks (the batch VM's minus the file VM's) and is clamped at 0. Timeline bars inherit any skew.
- A warm file's `startupMs` includes waiting for its VM's previous file, so the timeline draws startup only for cold starts.
- On a retry of the `convert` step on the same VM, `isColdStart` reads warm.
- If the `convert` step's result fails to save after `fileConverted` was published, the retry converts and publishes again. The page applies the same row twice, which is harmless.
- The warm-window countdown is approximate: it starts when the page receives `batchFinished`, but each VM's window starts at its own last conversion.
- `vcpuCount` and `memoryMib` are untested on compute VMs (in Docker, `os` reports the host; the cgroup files report the limit).
- `/api/batch-run` is untested against the dev server; its v1 path may differ there.
- Anyone who knows an `eventId` can read that batch's results from `/api/batch-run` (abuse protection is out of scope).

## Testing

- **One file:** the entry turns green, and the JPG opens with correct rotation and colour. Use an iPhone 12 MP photo and a 48 MP 10-bit HDR photo.
- **Ten files:** several different `vmId`s appear, the first file on each VM shows `isColdStart`, and `batchFinished` lists all ten. The timeline has one row per VM, cold bars have a hatched startup segment, and the summary matches the table.
- **Warm window:** convert again within 60s: files show warm with short startup. After the countdown ends, they cold-start again.
- **Run backstop:** stop the converter app and convert: after about 2 minutes every entry shows failed and Convert is enabled again.
- **Mixed batch** (a corrupt `.heic` plus valid files): the corrupt file gets `fileFailed` without retries, the rest convert, and `batchFinished` includes both.
- **Multi-image HEIC** (a burst or an edited photo): only the primary image is returned.

## Research

- **HEIC decoding** (tested in Docker):
  - Prebuilt sharp 0.35 has no HEVC decoder. `metadata()` succeeds, then decoding fails.
  - Bookworm's libvips (8.14) is too old to build sharp 0.35 against.
  - Bookworm's `heif-convert` (1.15) rotates images twice and drops transparency to black.
  - Trixie's `heif-dec` (1.23.6) handles all of these. A 48 MP 10-bit image peaks at 369 MB of memory.
  - Under emulation, 12 MP converts in about 0.6s and 48 MP in about 10s.
  - `heif-thumbnailer` is its own package, not part of `libheif-examples`. With an embedded thumbnail (iPhone HEICs have one) it takes about 0.05s and 8 MB; without one it decodes the primary image.
  - Peak memory: Node can't report a child's rusage, `/proc` polling races short-lived children, and cgroup `memory.peak` includes Node. `/usr/bin/time -f %M` is exact.
- **JPG over PNG:** a 12 MP photo is about 3 MB as a JPG and 15–25 MB as a PNG.
- **Status updates:** R2 polling and the REST run-status API were both considered. Realtime is simpler and shows each file as it lands. The run-status API is used only as a backstop for lost messages and failed runs. Realtime `subscribe()` has no replay option, so the gap can't be closed on the subscription side.

## References

- `npx inngest-cli@latest deploy example-config`: every `inngest.toml` setting
- [inngest-js Realtime examples](https://github.com/inngest/inngest-js/tree/main/examples/realtime): channel, topic and publish patterns
