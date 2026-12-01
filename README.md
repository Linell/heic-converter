# HEIC converter

Converts HEIC files to JPG on Inngest compute.

Source: [Tangled](https://tangled.org/linell.tngl.sh/heic-converter) · [GitHub](https://github.com/Linell/heic-converter)

## Compute

The converter app in [`converter/`](converter) runs on Inngest compute.

- [`Dockerfile`](converter/Dockerfile): Node 22 on Debian trixie, plus libheif's `heif-dec` and `heif-thumbnailer`, and GNU `time`, from `apt`.
- [`inngest.toml`](converter/inngest.toml): `multiplex = 1` makes each VM convert one file at a time, so a batch spreads across VMs. VMs stop after 60s idle.
- [`convert-batch`](converter/functions/convert-batch.js): invokes `convert-file` once per file in parallel, publishes each failure over Realtime, then publishes the batch summary.
- [`convert-file`](converter/functions/convert-file.js): downloads the HEIC, converts it with `heif-dec`, uploads the JPG and a PNG thumbnail, publishes the result over Realtime straight from the VM, and returns how long the file took on the VM, the decoder's peak memory and facts about its VM.

Deploy it with:

```sh
cd converter
npx inngest-cli@latest deploy
```

## Site

[`site/`](site) is an Astro app on Cloudflare Workers. It stores files in R2, sends the `heic/batch.submitted` event, mints Realtime tokens and reads the batch run's status as a backstop for lost Realtime messages. It does no conversion. The page shows a per-file table, a batch summary and the raw Realtime messages.

To deploy it, create an R2 bucket named `heic-converter`, then run:

```sh
cd site
pnpm install
pnpm wrangler secret put INNGEST_EVENT_KEY
pnpm wrangler secret put INNGEST_SIGNING_KEY
pnpm run deploy
```

## License

[MIT](LICENSE)
