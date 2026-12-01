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
- **result:** the report for one file: either `outputDownloadUrl` or `errorMessage`. A result is not the output file.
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
- **JSON fields and JS:** camelCase. IDs end in `Id`, URLs in `Url`, R2 keys in `Key`. Units are suffixes (`durationMs`). Booleans start with `is` or `has`.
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
  src/pages/api/convert.ts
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

   It then sends the event `heic/batch.submitted` with `id: batchId`, so a resend is deduped.
4. **`convert-batch`:**
   - Run `Promise.all` over the files: `step.invoke("convert-file-${index}", { function: convertFile, data })`.
   - If the invoke rejects (the second handler to `.then`, so a failed `fileConverted` publish isn't reported as a failed file), publish `fileFailed` and return the result with `errorMessage`, so one bad file doesn't fail the batch.
   - Finally, publish `batchFinished` with all results and return them.
5. **`convert-file`** (triggered only by invoke):
   - Step `convert`: download the input to `/tmp`, convert it, upload the output with `Content-Type: image/jpeg`, and return `{ vmId, durationMs, isColdStart }`.
   - It doesn't publish. `convert-batch` publishes `fileConverted` when each invoke resolves.
6. **Page:** shows one entry per file, each updated by `fileConverted` or `fileFailed`. On `batchFinished` it shows the list of download links. It ignores messages whose `batchId` doesn't match the current batch.

## Payloads

- **Event `heic/batch.submitted`:** `{ sessionId, batchId, files: [{ index, fileName, inputDownloadUrl, outputUploadUrl, outputDownloadUrl }] }`
- **`convert-file` data:** `{ batchId, index, fileName, inputDownloadUrl, outputUploadUrl }`. `convert-batch` takes `outputDownloadUrl` from the event.
- **`fileConverted`:** `{ batchId, index, fileName, outputDownloadUrl, vmId, durationMs, isColdStart }`
- **`fileFailed`:** `{ batchId, index, fileName, errorMessage }`
- **`batchFinished`:** `{ batchId, results: [{ index, fileName, outputDownloadUrl } | { index, fileName, errorMessage }] }`

`index` is 0-based; the UI shows `index + 1`.

## Converter app

**Image:** `node:22-trixie-slim` with `libheif-examples` and `libheif-plugin-libde265`, installed with pnpm. Use trixie, not bookworm: bookworm's libheif is too old (see Research).

**`inngest.toml`:** `multiplex = 1` gives each conversion its own VM, which is what makes the fan-out visible. Keep `idle` between 1s and 15m.

**Conversion:** `heif-dec` only, no sharp.
1. Run `heif-info <input>` and find the line `image: WxH (id=N), primary`. Throw `NonRetriableError` if it's missing or the image is over 100 MP.
2. Run `heif-dec --quiet -q 90 --transparency-composition-mode white <input> <dir>/out.jpg`.
3. If the file contains several images, `heif-dec` writes `out-1.jpg` … `out-N.jpg` in `heif-info` order. Upload the primary one.

libheif applies rotation, resets EXIF Orientation to 1 and keeps ICC profiles.

**Errors:**
- A 404 from the site (a missing input) or a decoder that exits non-zero: throw `NonRetriableError`.
- Anything else, including a decoder killed by timeout or signal (for example out of memory): let it retry.

**Function config:**
- `convert-batch`: `timeouts: { start: "2m" }`, so a run fails visibly instead of waiting forever when compute has no capacity.
- `convert-file`: `timeouts: { start: "15m" }`, so files queued behind `compute_concurrency` in a large batch don't fail.
- **`vmId`:** `crypto.randomUUID()`, created once at module load.
- **`isColdStart`:** keep `let isVmWarm = false` at module level. Set `isColdStart = !isVmWarm`, then `isVmWarm = true`.

**Realtime:** only `convert-batch` publishes, with steps `publish-file-converted-${index}`, `publish-file-failed-${index}` and `publish-batch-finished`. Publishing uses the injected `INNGEST_SIGNING_KEY`.

## Site

- **Env:** `BUCKET` (R2 binding), `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` (to mint subscription tokens). Every R2 access goes through the binding, so there are no R2 credentials, presigned URLs or CORS rules.
- **Wrangler config:** `nodejs_compat`. Read env with `import { env } from "cloudflare:workers"`; Astro adapter v13+ dropped `Astro.locals.runtime`.
- **Lifecycle rule:** delete `batches/` objects after 1 day.
- **Subscription tokens** last about 1 minute. The page fetches a new one whenever it resubscribes.
- **UI:** plain semantic HTML, no styling framework.

## Known issues

- While the page resubscribes (about 1s), Realtime messages are lost. Download links from `batchFinished` still work.

## Testing

- **One file:** the entry turns green, and the JPG opens with correct rotation and colour. Use an iPhone 12 MP photo and a 48 MP 10-bit HDR photo.
- **Ten files:** several different `vmId`s appear, the first file on each VM shows `isColdStart`, and `batchFinished` lists all ten.
- **Mixed batch** (a corrupt `.heic` plus valid files): the corrupt file gets `fileFailed` without retries, the rest convert, and `batchFinished` includes both.
- **Multi-image HEIC** (a burst or an edited photo): only the primary image is returned.

## Research

- **HEIC decoding** (tested in Docker):
  - Prebuilt sharp 0.35 has no HEVC decoder. `metadata()` succeeds, then decoding fails.
  - Bookworm's libvips (8.14) is too old to build sharp 0.35 against.
  - Bookworm's `heif-convert` (1.15) rotates images twice and drops transparency to black.
  - Trixie's `heif-dec` (1.23.6) handles all of these. A 48 MP 10-bit image peaks at 369 MB of memory.
  - Under emulation, 12 MP converts in about 0.6s and 48 MP in about 10s.
- **JPG over PNG:** a 12 MP photo is about 3 MB as a JPG and 15–25 MB as a PNG.
- **Status updates:** R2 polling and the REST run-status API were both considered. Realtime is simpler and shows each file as it lands.

## References

- `npx inngest-cli@latest deploy example-config`: every `inngest.toml` setting
- [inngest-js Realtime examples](https://github.com/inngest/inngest-js/tree/main/examples/realtime): channel, topic and publish patterns
