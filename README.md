# HEIC converter

Converts HEIC files to JPG on Inngest compute.

## Compute

The converter app in [`converter/`](converter) runs on Inngest compute.

- [`Dockerfile`](converter/Dockerfile): Node 22 on Debian trixie, plus libheif's `heif-dec` from `apt`.
- [`inngest.toml`](converter/inngest.toml): `multiplex = 1` gives each conversion its own VM. VMs stop after 60s idle.
- [`convert-batch`](converter/functions/convert-batch.js): invokes `convert-file` once per file in parallel, publishes each result over Realtime, then publishes the full list.
- [`convert-file`](converter/functions/convert-file.js): downloads the HEIC, converts it with `heif-dec`, uploads the JPG, and returns a per-VM ID, the duration and whether it was a cold start.

Deploy it with:

```sh
cd converter
npx inngest-cli@latest deploy
```

## Site

[`site/`](site) is an Astro app on Cloudflare Workers. It stores files in R2, sends the `heic/batch.submitted` event and mints Realtime tokens. It does no conversion.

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
