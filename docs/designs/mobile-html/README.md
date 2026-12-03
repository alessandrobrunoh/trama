# Trama mobile design reference

Open [index.html](./index.html) to browse all 42 numbered mobile screens in
`Trama.pen` (01–42). Each page is standalone HTML with Tailwind utilities and
embedded Lucide SVGs. `preview.css` is compiled locally; the preview needs no
CDN or app server. Keep the export in this directory so the shared fonts under
`public/fonts` resolve.

These are static, dark/amber references at the 390 × 844 design size, not
production templates. Use their markup and layout as a starting point for the
Angular refactor. Replace sample data, device chrome, and simulated controls
with real app components and interactions. In particular, wire sheets to the
app's dialog and focus management rather than copying the preview overlays
as-is.

## Regenerate from the design

From the repository root, with Python 3 and Node.js installed:

```sh
tools="$(mktemp -d)"
npm install --prefix "$tools" --no-save lucide-static@0.577.0 \
  @tailwindcss/cli@4.3.3 tailwindcss@4.3.3
modules="$tools/node_modules"
python3 docs/designs/export-mobile.py "$modules/lucide-static"
NODE_PATH="$modules" "$modules/.bin/tailwindcss" \
  -i docs/designs/mobile-html/tailwind.css \
  -o docs/designs/mobile-html/preview.css --minify
```

The exporter expands Pencil component instances and their overrides. It
rewrites the HTML and `tokens.css`; make lasting design edits in `Trama.pen`
or make production changes in the Angular app instead.
