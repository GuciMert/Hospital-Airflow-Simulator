#!/usr/bin/env python3
"""Assemble the single-file page from src/ and model.js: index.html beside this script, dist/preview.html for the tests."""
import pathlib
root = pathlib.Path(__file__).parent
css = (root / 'src/styles.css').read_text(encoding='utf-8')
body = (root / 'src/body.html').read_text(encoding='utf-8')
model = (root / 'model.js').read_text(encoding='utf-8')
ui = (root / 'src/ui.js').read_text(encoding='utf-8')
for name, js in (('model.js', model), ('ui.js', ui)):
    assert '</script' not in js.lower(), name + ' contains a closing script tag'
html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="only light">
<title>Hospital Airflow Simulator</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Barlow:wght@400;500;600&family=Barlow+Semi+Condensed:wght@600&display=swap" rel="stylesheet">
<style>
{css}</style>
</head>
<body>
{body}
<script>
{model}</script>
<script>
{ui}</script>
</body>
</html>
"""
# The built page lives at the root and is committed: GitHub Pages serves it from there without a build step.
(root / 'index.html').write_text(html, encoding='utf-8')
print('wrote', root / 'index.html', len(html.encode('utf-8')), 'bytes')
out = root / 'dist'
out.mkdir(exist_ok=True)
# Local preview with the web fonts read from disk, for machines that cannot reach Google Fonts:
# npm install @fontsource/barlow @fontsource/barlow-semi-condensed in ../fonts
fdir = root.parent / 'fonts/node_modules/@fontsource'
faces = []
for fam, pkg, weights in (('Barlow', 'barlow', (400, 500, 600)), ('Barlow Semi Condensed', 'barlow-semi-condensed', (600,))):
    for w in weights:
        for sub, rng in (('latin-ext', 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF'),
                         ('latin', 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD')):
            f = fdir / pkg / 'files' / f'{pkg}-{sub}-{w}-normal.woff2'
            if f.exists():
                faces.append(f"@font-face{{font-family:'{fam}';font-style:normal;font-weight:{w};src:url('file://{f}') format('woff2');unicode-range:{rng}}}")
# the tests open preview.html; without the local font files it is the page itself
prev = html.replace('<style>', '<style>' + '\n'.join(faces) + '</style>\n<style>', 1) if faces else html
(out / 'preview.html').write_text(prev, encoding='utf-8')
print('wrote preview with', len(faces), 'local font faces')
