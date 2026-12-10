#!/usr/bin/env python3
"""
Build thodar-standalone.html: one file, everything inlined, opens on a
double-click.

The multi-file version is the one that gets deployed. This build exists so
there is never a second copy of the logic to keep in step - run it again
after editing app.js, features.js, app.css, index.html or config.json.

    python3 build-standalone.py
"""
import json, pathlib, re, sys

here = pathlib.Path(__file__).parent
read = lambda n: (here / n).read_text(encoding='utf-8')

html = read('index.html')
css  = read('app.css')
js   = read('app.js')
feat = read('features.js')
seed = json.loads(read('config.json'))

# A literal </script> anywhere in the inlined JS or in the seed JSON would end
# the script block early. Nothing uses one today; this guards against a future
# edit that does.
def safe(text):
    return text.replace('</script', '<\\/script')

for name, body in (('app.js', js), ('app.css', css)):
    if '</script' in body.lower() and name == 'app.js':
        print(f'note: escaped a literal </script> found in {name}')

# 1. the stylesheet
assert '<link rel="stylesheet" href="app.css">' in html, 'stylesheet link not found'
html = html.replace('<link rel="stylesheet" href="app.css">',
                    '<style>\n' + css.strip() + '\n</style>')

# 2. the Firebase placeholder, the seed, and the app - in that order, because
#    app.js reads both window.THODAR_FIREBASE and window.THODAR_SEED at boot
assert '<script src="firebase-config.js"></script>' in html, 'firebase script tag not found'
assert '<script src="app.js"></script>' in html, 'app script tag not found'

inline = (
    '<script>\n'
    '/* Firebase web config. Fill these in to sync across devices; leave them\n'
    '   as they are and the ledger stays in this browser. */\n'
    'window.THODAR_FIREBASE = {\n'
    '  apiKey: "REPLACE_ME", authDomain: "REPLACE_ME.firebaseapp.com",\n'
    '  projectId: "REPLACE_ME", storageBucket: "REPLACE_ME.appspot.com",\n'
    '  messagingSenderId: "REPLACE_ME", appId: "REPLACE_ME"\n'
    '};\n\n'
    '/* The seed, inlined because fetch() is blocked on file:// URLs. Read once,\n'
    '   on the very first load; after that your edits in the app take over. */\n'
    'window.THODAR_SEED = ' + safe(json.dumps(seed, indent=2, ensure_ascii=False)) + ';\n'
    '</script>\n\n'
    '<script>\n' + safe(js.strip()) + '\n</script>'
)
html = html.replace('<script src="firebase-config.js"></script>\n<script src="app.js"></script>', inline)
assert 'src="app.js"' not in html, 'app.js tag survived - check the tag order in index.html'

# 2b. money, health, goals, calculators and CSV import - after app.js, which it builds on
assert '<script src="features.js"></script>' in html, 'features script tag not found'
html = html.replace('<script src="features.js"></script>', '<script>\n' + safe(feat.strip()) + '\n</script>')

# 3. say in the title bar which build this is
html = html.replace('<title>Thodar', '<title>Thodar (single file)', 1)

out = here / 'thodar-standalone.html'
out.write_text(html, encoding='utf-8')
kb = out.stat().st_size / 1024
print(f'built {out.name}  -  {kb:.0f} KB, no external files')
