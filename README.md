# HEIC converter

Converts HEIC photos to JPG. The conversion runs on [Inngest compute](https://www.inngest.com): the [`converter/`](converter) app runs libheif in a Docker image on VMs that Inngest manages, and the [`site/`](site) on Cloudflare only stores files and shows results.

Source: [Tangled](https://tangled.org/linell.tngl.sh/heic-converter) · [GitHub](https://github.com/Linell/heic-converter)

## Deploy

```sh
cd converter && npx inngest-cli@latest deploy
```

Create an R2 bucket named `heic-converter`, then:

```sh
cd site
pnpm install
pnpm wrangler secret put INNGEST_EVENT_KEY
pnpm wrangler secret put INNGEST_SIGNING_KEY
pnpm run deploy
```

## License

[MIT](LICENSE)
