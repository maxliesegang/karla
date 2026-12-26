# KARLA

**Karlsruher Abfahrten & Linien**: live departures, lines and vehicles of Karlsruhe's public
transport, in the browser.

[Open the app](https://maxliesegang.github.io/karla/) (German)

- Departure boards for every operator at a stop, with search and nearby stops
- Line diagrams and a city-centre map with the vehicles on their way
- A ride view that follows one journey to the rider's stop
- A [station board](docs/station-board.md) for unattended screens
- Installable as a PWA

KARLA does not plan journeys or sell tickets, and it is not an official KVV service.

## Development

Requires Node 26. The tests also need PHP 8.3+ with cURL.

```bash
npm install
npm run dev     # uses the deployed proxy; no key needed
npm test
npm run build   # type-checks, then writes dist/
```

The site is static React and TypeScript, built with Vite. It reads KVV's TRIAS interface through a
small PHP proxy that holds the access key. To run that proxy locally, see
[proxy/README.md](proxy/README.md#local).

`npm run refresh:stops` and the `probe:*` scripts that read TRIAS directly need
`TRIAS_REQUESTOR_REF` in `.env.local`.

## Documentation

| Document | Contents |
| --- | --- |
| [Architecture](docs/architecture.md) | data flow, polling, vehicle marks, maps, offline |
| [Addresses](docs/addresses.md) | every URL the app understands |
| [Station board](docs/station-board.md) | setting up an unattended display |
| [Glossary](CONTEXT.md) | the domain terms used in the code |
| [TRIAS API](docs/trias-api.md) | measured behaviour of the feed |
| [KVV](docs/networks/kvv.md) | network facts, data sources and licences |
| [Proxy](proxy/README.md) | endpoints, server setup, usage counts |
| [AGENTS.md](AGENTS.md) | rules for changing the code |

## Deployment

A push to `main` runs [deploy.yml](.github/workflows/deploy.yml): test, build, then publish to
GitHub Pages and, with the proxy, to `karla.app.liesegang.info`. A fork needs:

- **Settings → Pages → Source** set to **GitHub Actions**
- the secrets `FTP_SERVER`, `FTP_USERNAME` and `FTP_PASSWORD`
- its own [proxy](proxy/README.md#server-setup), with its address in `src/data/trias-proxy.ts` and
  in the workflow's checks

## License

[MIT](LICENSE) © Maximilian Liesegang
