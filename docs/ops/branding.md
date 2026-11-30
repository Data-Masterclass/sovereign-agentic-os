<!--
SPDX-License-Identifier: Apache-2.0
Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
-->
# Branding: your product name, logo and colours

An installation can carry its own name, logo, browser icon, sign-in text and colours. Everything is set
in the Helm values under `osUI.branding`. **With nothing set, the OS looks exactly as before**: nothing
extra renders and no pod restarts.

Design: `docs/superpowers/specs/2026-11-30-branding-design.md`.

## Values

```yaml
osUI:
  branding:
    productName: "Acme Data Cloud"       # ≤ 64 characters: tab title, sign-in, sidebar, mail, MCP title
    shortName: "Acme"                    # ≤ 32: the suggested MCP connector name (default: productName)
    tagline: "Data platform"             # ≤ 96: the line under the sidebar wordmark (default under a custom name: none)
    loginText: "Sign in with your Acme account."   # ≤ 280: replaces the sign-in sub line (shown as is, in every language)
    logo:
      svg: |                             # ≤ 64 KB, or:
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">…</svg>
      # configMapRef: { name: acme-brand, key: logo.svg }   # a key of a ConfigMap you manage
    favicon:
      svg: "<svg …>…</svg>"              # ≤ 64 KB; default: the logo
    colors:
      primary: { light: "#1d4ed8", dark: "#60a5fa" }   # buttons and highlights (the built-in gold)
      accent:  { light: "#7c3aed" }                    # secondary colour (the built-in teal); dark defaults to light
    locked: true                         # tenant admins may not change the name/accent in Tenant settings
```

A file is easier than `--set` for SVG: `helm upgrade … -f branding-values.yaml`, or
`--set-file osUI.branding.logo.svg=acme-logo.svg`.

`values.schema.json` refuses, at `helm template`/`install`/`upgrade`: a colour that is not `#rrggbb`, a
string over its limit, a logo over 64 KB, any key not listed above (there are no logo URLs), and `svg` and
`configMapRef` together.

## What happens

- The chart renders ConfigMap `os-ui-branding` (`branding.json`, `logo.svg`, `favicon.svg`) and mounts it
  read-only at `/etc/os-branding` on the os-ui container. The pod carries a `checksum/branding`
  annotation, so changing a value rolls it. With `logo.configMapRef` the key is projected as `logo.svg`;
  that ConfigMap's content is not in the checksum, so restart os-ui after you change it
  (`kubectl rollout restart deploy/os-ui`).
- os-ui reads the directory once at start. **A bad value never stops the OS**: invalid JSON, a bad colour
  or a refused logo is logged as `[branding] …` and the built-in value is used for that field.
- **Logo safety.** A logo may use only static SVG elements (shapes, groups, text, gradients, clip paths,
  masks, patterns, markers, filters, `<style>`), unprefixed or `svg:`-prefixed, and only the SVG and XLink
  namespaces. Anything else is refused as a whole: `<script>`, `<foreignObject>`, `<a>`, `<image>`,
  animation, any element under another prefix or namespace (XHTML, editor namespaces such as Inkscape's —
  export as plain SVG), an `on…=` attribute, a `javascript:` URL, a reference or `url()` to anything outside
  the file, `image-set()`/`@import`, a backslash escape, or a DOCTYPE/ENTITY.
  The logo is only served by `/brand/logo.svg` (`Content-Type: image/svg+xml`, a sandbox CSP,
  `nosniff`) and shown through `<img src>`, where a browser runs no script.
- **Colours.** From `primary` os-ui derives the lighter, deeper and translucent shades and the text shade.
  If brand text would fall below WCAG 4.5:1 on the page background, or button text below 3:1 on the
  primary, it logs a warning and uses a darker/lighter shade instead. Your colour is not rejected.
- **Tenant settings.** Platform → Tenant settings → Branding lets an admin change the display name and
  accent colour on top of the Helm values. With `locked: true` that card is read-only and a change is
  refused (HTTP 409).
  The override is read from the settings store before mail is sent, before `/api/branding` answers and
  before the MCP consent page renders, so it holds from the first request after an os-ui restart.

## Fixed on purpose

- About / Licenses and the NOTICE always show. Under a custom name or logo, a fixed line
  "Built on Sovereign Agentic OS" appears in the sidebar, on the sign-in pages and on About. It cannot be
  configured or hidden (TRADEMARKS.md: nominative use).
- A custom logo **replaces** the lotus. The lotus is never recoloured.
- Internal names do not change: MCP `serverInfo.name`, resource and tool names, chart and Kubernetes
  resource names, the `soa-theme` browser key, git identities, and the text of generated apps. MCP clients
  see the new name only in the server title and the orientation text.
- Not branded yet: PDF exports, the prompts sent to models, and the `whiteLabel` switch (stays inert).

## What it looks like

Sign-in and the sidebar with a custom name, logo and colours (light and dark):
`docs/specs/branding/signin-light.png`, `signin-dark.png`, `sidebar-light.png`, `sidebar-dark.png`.

## Check it

```sh
helm template charts/sovereign-agentic-os -f branding-values.yaml --show-only templates/base/os-ui/os-ui-branding.yaml
node scripts/check-branding-chart.mjs     # the chart test CI runs (needs the subcharts: bash scripts/lib/helm-deps.sh)
curl -sI https://<os-host>/brand/logo.svg  # 200, image/svg+xml, the sandbox CSP; 307 to /icon.svg when no logo is set
curl -s  https://<os-host>/api/branding    # the brand in force (name, flags, colours; never the SVG)
kubectl logs deploy/os-ui | grep '\[branding\]'   # anything that was refused, and why
```
