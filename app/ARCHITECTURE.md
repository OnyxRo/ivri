# How Ivri is put together

Ivri is one Electron app. The overlay (capsule, tabs, panels) is the shell. Every tool in it is a small app in `apps/<id>/` on top of a shared platform in `core/`. Ivri Home is `home/index.html`.

## An app

- `manifest.json`: `id` (matches the folder), `label`, `icon` (a Phosphor icon), `slot` (`tools`, `corner`, `bottom` or `hidden`), `order`, and `capabilities`, the parts of the platform its service may use: `notify`, `store`, `dialog`, `external`, `clipboard`, `keys`, `network`, `settings`, `servers`, `schedule`.
- `service.js` runs in the main process: `module.exports = (ctx) => ({ start() {}, stop() {}, methods: {} })`. Each method becomes the channel `app:<id>:<method>`.
- `panel.js` draws the panel: `IvriApps.define("<id>", { mount(body, ctx) {} })`. `ctx.call(method, ...args)` reaches the service and `ctx.on(event, fn)` hears it.

A manifest with a mistake is skipped and logged; the rest of Ivri still starts.

## The platform

- `core/platform.js` loads apps and builds each one's `ctx`.
- `core/settings-schema.js` lists every setting with its default. Secrets never reach the panels or the log.
- `core/store.js` keeps each app's data as JSON files.
- `core/scheduler.js` runs background jobs on time and catches up on missed ones.
- `core/servers.js` starts and stops the self-hosted apps Home opens (Actual, yarr, Stirling-PDF, Vaultwarden, Paperless-ngx).

## Tests

`npm test` runs the unit tests. `npm run check` checks every file's syntax. `IVRI_USER_DATA=<folder>` starts Ivri with separate data.
