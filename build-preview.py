from pathlib import Path
import re,base64
root=Path(__file__).parent/'public'; out=Path(__file__).parent/'MedNova-Preview.html'
assets={f'assets/{p.name}':'data:image/webp;base64,'+base64.b64encode(p.read_bytes()).decode() for p in (root/'assets').glob('*.webp')}
import json
css=(root/'style.css').read_text()
for k,v in assets.items():css=css.replace("url('"+k+"')","url('"+v+"')")
core=(root/'core.mjs').read_text(); engine=(root/'engine.mjs').read_text(); app=(root/'app.mjs').read_text()
# Strip ESM imports/exports; all symbols run in one lexical scope.
strip=lambda s:re.sub(r'\bexport\s+','',re.sub(r'^import .*?;\s*\n','',s,flags=re.M))
# avoid collisions between imported module names and app functions
engine=strip(engine)
app=strip(app).replace('esc(b.image)}','esc(previewAsset(b.image))}')
# Keep image paths in data and substitute only in rendering.
js='window.MEDNOVA_STATIC_DEMO=true;\nconst previewAssets='+json.dumps(assets)+';\nconst previewAsset=s=>previewAssets[s]||s;\n'+strip(core)+'\n'+engine+'\n'+app
html=(root/'index.html').read_text().replace('<link rel="stylesheet" href="style.css">','<style>'+css+'</style>').replace('<script type="module" src="app.mjs"></script>','<script>'+js.replace('</script','<\\/script')+'</script>')
out.write_text(html)
