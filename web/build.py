# Bygger en fristående HTML-fil: python3 web/build.py
import pathlib
d = pathlib.Path(__file__).resolve().parent
h = (d / 'template.html').read_text()
h = h.replace('/*CSS*/', (d.parent / 'public' / 'style.css').read_text())
h = h.replace('/*BACKEND*/', (d / 'backend.js').read_text())
h = h.replace('/*WEB*/', (d / 'webcheck.js').read_text())
h = h.replace('/*JOBS*/', (d / 'jobs.js').read_text())
h = h.replace('/*FIN*/', (d / 'finance.js').read_text())
h = h.replace('/*APP*/', (d / 'app.js').read_text())
out = d.parent / 'j2-leadsfinder.html'
out.write_text(h)
print(out, len(h))
