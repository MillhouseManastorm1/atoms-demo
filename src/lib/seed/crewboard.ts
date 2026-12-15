import type { SeedMessage, SeedProject, SeedVersion } from './types';

/**
 * The M4 showcase seed — CREWBOARD.
 *
 * GENERATED FILE: do not hand-edit. Re-run `node scripts/m4-bake-seed.mjs` with a
 * fresh snapshot instead. Every string below came out of the real pipeline; the
 * provenance is:
 *
 *   deployment      http://119.28.7.15
 *   runtime         direct (OpenAI-compatible channel, model selected by the host .env)
 *   build run       2abffd4b-090b-44d4-bfa2-b0ad2ac42a6d
 *   polish run      c3971481-9800-4c34-9455-17770f0adfeb
 *   generated at    2026-12-15T20:51:03.495Z
 *   evidence        docs/evidence/m4-seed.log (+ .ndjson, + .snapshot.json)
 *
 * Version chain (append-only, exactly as the server stored it):
 *   1  seed  Initial scaffold            — the empty project every workspace starts from
 *   2  ai    AI · Build "Crewboard", a single-page conference talk
 *   3  ai    AI · Add a search box directly above the talk grid th
 *
 * 1098 `file.delta` / `heartbeat` events were dropped while baking: they are
 * stream internals, they never render in the Activity Card, and they would add
 * ~70 KB to the bundle. Everything the UI shows is unchanged.
 */
const versions: SeedVersion[] = [
  {
    "number": 1,
    "source": "seed",
    "label": "Initial scaffold",
    "prompt": "",
    "files": {
      "index.html": "<!doctype html>\n<html lang=\"en\">\n  <head>\n    <meta charset=\"utf-8\" />\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />\n    <title>New project</title>\n  </head>\n  <body>\n    <main style=\"font-family: ui-sans-serif, system-ui; padding: 48px; color: #1f2421\">\n      <h1 style=\"font-family: Georgia, serif; letter-spacing: -0.02em\">Start here.</h1>\n      <p style=\"color: #6b7280\">\n        This is an empty project scaffold. Ask the team for a change, or edit\n        <code>index.html</code> in the Code panel and press Save.\n      </p>\n    </main>\n  </body>\n</html>\n"
    },
    "summary": {
      "added": [
        "index.html"
      ],
      "removed": [],
      "modified": []
    }
  },
  {
    "number": 2,
    "source": "ai",
    "label": "AI · Build \"Crewboard\", a single-page conference talk",
    "prompt": "Build \"Crewboard\", a single-page conference talk tracker for a small internal tech conference. Use exactly three files: index.html, styles.css, app.js. Structure: a top bar with the event name \"Crewboard 2026\", the date and a small \"Internal\" badge; a stat strip with three cards (Talks, Confirmed, Minutes); a filter row (All / Idea / Drafted / Rehearsed); a responsive grid of talk cards; an \"Add a talk\" form below the grid. Each talk card shows a track label, the title in a serif face, a one-line speaker name, a duration and a status pill. Clicking a card cycles its status: Idea -> Drafted -> Rehearsed -> Idea. The add-talk form takes a title, a speaker and a duration, appends a card and recalculates the stat strip. Persist the talks in localStorage so a reload keeps them. Style: warm paper background (#F7F7F5), one accent colour #4F6BFF, generous spacing, 1px #E5E7EB borders, system fonts only, no external assets, no CDN. Keep all three files together under 9,000 characters.",
    "files": {
      "app.js": "/* Crewboard — one state array, one render */\nconst KEY='crewboard.talks.v1';\nconst SEED=[\n{id:1,track:'Platform',title:'Zero-downtime schema migrations',speaker:'Priya Raman',minutes:25,status:'Rehearsed'},\n{id:2,track:'Design',title:'Designing calm interfaces',speaker:'Ola Berg',minutes:20,status:'Drafted'},\n{id:3,track:'Data',title:'Streaming quality signals',speaker:'Dan Whitfield',minutes:30,status:'Idea'},\n{id:4,track:'People',title:'Mentoring without meetings',speaker:'Ines Marchetti',minutes:15,status:'Idea'},\n{id:5,track:'Platform',title:'Feature flags that age well',speaker:'Sam Okoro',minutes:25,status:'Drafted'}];\nconst NEXT={Idea:'Drafted',Drafted:'Rehearsed',Rehearsed:'Idea'};\nconst grid=document.getElementById('grid'),filters=document.getElementById('filters'),form=document.getElementById('form'),err=document.getElementById('err');\nconst sT=document.getElementById('sTalks'),sC=document.getElementById('sConf'),sM=document.getElementById('sMin');\nlet talks=load(),filter='All';\n\nfunction load(){try{const r=JSON.parse(localStorage.getItem(KEY));return Array.isArray(r)&&r.length?r:SEED.slice()}catch(e){return SEED.slice()}}\nfunction save(){try{localStorage.setItem(KEY,JSON.stringify(talks))}catch(e){}}\nconst esc=s=>String(s).replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c]));\nconst card=t=>`<article class=\"card\" tabindex=\"0\" role=\"button\" data-id=\"${t.id}\" title=\"Click or press Enter/Space to cycle status\" aria-label=\"${esc(t.title)} by ${esc(t.speaker)}, ${t.minutes} minutes, status ${t.status}\"><span class=\"track\">${esc(t.track)}</span><h3>${esc(t.title)}</h3><p class=\"sp\">${esc(t.speaker)}</p><div class=\"row\"><span class=\"dur\">${t.minutes} min</span><span class=\"st ${t.status.toLowerCase()}\">${t.status}</span></div></article>`;\n\nfunction render(){\n  const list=filter==='All'?talks:talks.filter(t=>t.status===filter);\n  grid.innerHTML=list.length?list.map(card).join(''):`<p class=\"empty\">No ${filter==='All'?'':esc(filter)+' '}talks to show.</p>`;\n  filters.querySelectorAll('.pill').forEach(b=>{const on=b.dataset.f===filter;b.classList.toggle('on',on);b.setAttribute('aria-pressed',on)});\n  sT.textContent=talks.length;\n  sC.textContent=talks.filter(t=>t.status==='Rehearsed').length;\n  sM.textContent=talks.reduce((n,t)=>n+(Number(t.minutes)||0),0);\n}\n\nfunction cycle(id){\n  const t=talks.find(x=>x.id===id);\n  if(!t)return;\n  t.status=NEXT[t.status]||'Idea';\n  save();render();\n  const el=grid.querySelector('.card[data-id=\"'+id+'\"]');\n  if(el)el.focus();\n}\n\nfilters.addEventListener('click',e=>{const b=e.target.closest('button[data-f]');if(!b)return;filter=b.dataset.f;render()});\ngrid.addEventListener('click',e=>{const c=e.target.closest('.card');if(c)cycle(Number(c.dataset.id))});\ngrid.addEventListener('keydown',e=>{\n  if(e.key!=='Enter'&&e.key!==' ')return;\n  const c=e.target.closest('.card');\n  if(c){e.preventDefault();cycle(Number(c.dataset.id))}\n});\n\nform.addEventListener('submit',e=>{\n  e.preventDefault();\n  const title=form.elements.title.value.trim(),speaker=form.elements.speaker.value.trim(),min=parseInt(form.elements.minutes.value,10);\n  if(!title||!speaker){err.textContent='Add both a title and a speaker.';return}\n  if(!(min>0)){err.textContent='Duration must be a positive number of minutes.';return}\n  err.textContent='';\n  talks.push({id:talks.reduce((m,t)=>Math.max(m,t.id),0)+1,track:'General',title,speaker,minutes:min,status:'Idea'});\n  form.reset();save();render();\n});\n\nrender();\n",
      "index.html": "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<title>Crewboard 2026</title>\n<link rel=\"stylesheet\" href=\"styles.css\">\n</head>\n<body>\n<main class=\"wrap\">\n<header class=\"top\">\n<h1>Crewboard 2026</h1>\n<div class=\"meta\"><span>14 May 2026</span><span class=\"badge\">Internal</span></div>\n</header>\n<section class=\"stats\" aria-label=\"Summary\">\n<div class=\"stat\"><span class=\"lbl\">Talks</span><b id=\"sTalks\">0</b></div>\n<div class=\"stat\"><span class=\"lbl\">Confirmed</span><b id=\"sConf\">0</b></div>\n<div class=\"stat\"><span class=\"lbl\">Minutes</span><b id=\"sMin\">0</b></div>\n</section>\n<nav class=\"filters\" id=\"filters\" aria-label=\"Filter talks by status\">\n<button type=\"button\" class=\"pill on\" data-f=\"All\" aria-pressed=\"true\">All</button>\n<button type=\"button\" class=\"pill\" data-f=\"Idea\" aria-pressed=\"false\">Idea</button>\n<button type=\"button\" class=\"pill\" data-f=\"Drafted\" aria-pressed=\"false\">Drafted</button>\n<button type=\"button\" class=\"pill\" data-f=\"Rehearsed\" aria-pressed=\"false\">Rehearsed</button>\n</nav>\n<p class=\"hint\">Confirmed counts talks marked Rehearsed. Click a card, or press Enter/Space, to cycle Idea &rarr; Drafted &rarr; Rehearsed.</p>\n<section class=\"grid\" id=\"grid\" aria-live=\"polite\"></section>\n<form class=\"add\" id=\"form\" novalidate>\n<h2>Add a talk</h2>\n<label for=\"title\">Title</label>\n<input id=\"title\" name=\"title\" type=\"text\" placeholder=\"Talk title\">\n<label for=\"speaker\">Speaker</label>\n<input id=\"speaker\" name=\"speaker\" type=\"text\" placeholder=\"Speaker name\">\n<label for=\"minutes\">Duration (minutes)</label>\n<input id=\"minutes\" name=\"minutes\" type=\"number\" min=\"1\" step=\"1\" placeholder=\"25\">\n<p class=\"err\" id=\"err\" role=\"alert\"></p>\n<button type=\"submit\" class=\"submit\">Add talk</button>\n</form>\n</main>\n<script src=\"app.js\"></script>\n</body>\n</html>\n",
      "styles.css": "/* Crewboard — warm paper, one accent */\n*{box-sizing:border-box}\nbody{margin:0;background:#F7F7F5;color:#111827;font:15px/1.5 system-ui,-apple-system,\"Segoe UI\",Roboto,sans-serif}\n.wrap{max-width:1080px;margin:0 auto;padding:36px 32px 64px}\n.top{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-bottom:24px}\n.top h1{font:700 24px/1.2 Georgia,\"Times New Roman\",serif;margin:0}\n.meta{display:flex;align-items:center;gap:12px;font-size:13px;color:#6B7280}\n.badge{border:1px solid #E5E7EB;border-radius:999px;padding:3px 9px;background:#fff;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#6B7280}\n.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-bottom:22px}\n.stat{background:#fff;border:1px solid #E5E7EB;border-radius:12px;padding:16px 20px}\n.lbl{display:block;margin-bottom:4px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#6B7280}\n.stat b{font-size:30px;line-height:1.1}\n.filters{display:flex;flex-wrap:wrap;gap:8px}\n.pill{border:1px solid #E5E7EB;border-radius:999px;background:transparent;color:#6B7280;font:inherit;font-size:13px;padding:6px 14px;cursor:pointer;transition:140ms}\n.pill:hover{border-color:#4F6BFF;color:#4F6BFF}\n.pill.on{background:#4F6BFF;border-color:#4F6BFF;color:#fff}\n.pill:focus-visible{outline:2px solid #4F6BFF;outline-offset:2px}\n.hint{margin:10px 0 24px;font-size:13px;color:#6B7280}\n.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:20px;margin-bottom:34px}\n.card{display:flex;flex-direction:column;gap:8px;background:#fff;border:1px solid #E5E7EB;border-radius:12px;padding:20px;cursor:pointer;transition:border-color 140ms,transform 140ms}\n.card:hover{border-color:#C7D0FF;transform:translateY(-1px)}\n.card:focus-visible{outline:2px solid #4F6BFF;outline-offset:2px}\n.track{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#6B7280}\n.card h3{margin:0;font:400 20px/1.25 Georgia,\"Times New Roman\",serif}\n.sp{margin:0;font-size:13px;color:#6B7280;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px}\n.dur{font-size:13px;color:#6B7280}\n.st{border-radius:999px;padding:3px 10px;font-size:11px;font-weight:600;background:#F3F4F6;color:#6B7280}\n.st.drafted{background:rgba(79,107,255,.1);color:#4F6BFF}\n.st.rehearsed{background:#4F6BFF;color:#fff}\n.empty{grid-column:1/-1;border:1px dashed #E5E7EB;border-radius:12px;padding:36px;text-align:center;font-size:14px;color:#6B7280}\n.add{max-width:420px;margin:0 auto;display:flex;flex-direction:column;gap:6px;background:#fff;border:1px solid #E5E7EB;border-radius:12px;padding:24px}\n.add h2{margin:0 0 8px;font-size:15px}\nlabel{margin-top:6px;font-size:13px;color:#374151}\ninput{width:100%;font:inherit;padding:9px 11px;border:1px solid #E5E7EB;border-radius:8px;background:#fff;color:#111827}\ninput:focus{outline:none;border-color:#4F6BFF;box-shadow:0 0 0 3px rgba(79,107,255,.18)}\n.err{margin:6px 0 0;font-size:13px;color:#B42318}\n.submit{align-self:flex-start;margin-top:14px;border:0;border-radius:8px;background:#4F6BFF;color:#fff;font:inherit;font-weight:600;padding:10px 18px;cursor:pointer}\n.submit:focus-visible{outline:2px solid #4F6BFF;outline-offset:2px}\n@media(max-width:640px){.wrap{padding:24px 18px 48px}.stats{grid-template-columns:1fr}.add{max-width:none}.submit{align-self:stretch}}\n"
    },
    "summary": {
      "added": [
        "app.js",
        "styles.css"
      ],
      "removed": [],
      "modified": [
        "index.html"
      ]
    }
  },
  {
    "number": 3,
    "source": "ai",
    "label": "AI · Add a search box directly above the talk grid th",
    "prompt": "Add a search box directly above the talk grid that filters talks by title or speaker as you type, case-insensitively, and shows how many talks match the current filter and search together. Keep the existing status cycling and stat strip working exactly as they do now.",
    "files": {
      "app.js": "/* Crewboard — one state array, one render */\nconst KEY='crewboard.talks.v1';\nconst SEED=[\n{id:1,track:'Platform',title:'Zero-downtime schema migrations',speaker:'Priya Raman',minutes:25,status:'Rehearsed'},\n{id:2,track:'Design',title:'Designing calm interfaces',speaker:'Ola Berg',minutes:20,status:'Drafted'},\n{id:3,track:'Data',title:'Streaming quality signals',speaker:'Dan Whitfield',minutes:30,status:'Idea'},\n{id:4,track:'People',title:'Mentoring without meetings',speaker:'Ines Marchetti',minutes:15,status:'Idea'},\n{id:5,track:'Platform',title:'Feature flags that age well',speaker:'Sam Okoro',minutes:25,status:'Drafted'}];\nconst NEXT={Idea:'Drafted',Drafted:'Rehearsed',Rehearsed:'Idea'};\nconst grid=document.getElementById('grid'),filters=document.getElementById('filters'),form=document.getElementById('form'),err=document.getElementById('err'),q=document.getElementById('q'),cnt=document.getElementById('count');\nconst sT=document.getElementById('sTalks'),sC=document.getElementById('sConf'),sM=document.getElementById('sMin');\nlet talks=load(),filter='All',searchQuery='';\n\nfunction load(){try{const r=JSON.parse(localStorage.getItem(KEY));return Array.isArray(r)&&r.length?r:SEED.slice()}catch(e){return SEED.slice()}}\nfunction save(){try{localStorage.setItem(KEY,JSON.stringify(talks))}catch(e){}}\nconst esc=s=>String(s).replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c]));\nconst card=t=>`<article class=\"card\" tabindex=\"0\" role=\"button\" data-id=\"${t.id}\" title=\"Click or press Enter/Space to cycle status\" aria-label=\"${esc(t.title)} by ${esc(t.speaker)}, ${t.minutes} minutes, status ${t.status}\"><span class=\"track\">${esc(t.track)}</span><h3>${esc(t.title)}</h3><p class=\"sp\">${esc(t.speaker)}</p><div class=\"row\"><span class=\"dur\">${t.minutes} min</span><span class=\"st ${t.status.toLowerCase()}\">${t.status}</span></div></article>`;\n\nfunction render(){\n  const s=searchQuery.trim().toLowerCase();\n  const list=talks.filter(t=>(filter==='All'||t.status===filter)&&(!s||t.title.toLowerCase().includes(s)||t.speaker.toLowerCase().includes(s)));\n  const empty=s?`No talks match your search${filter==='All'?'':` in ${esc(filter)}`}.`:`No ${filter==='All'?'':esc(filter)+' '}talks to show.`;\n  grid.innerHTML=list.length?list.map(card).join(''):`<p class=\"empty\">${empty}</p>`;\n  cnt.textContent=`${list.length} of ${talks.length} talks`;\n  cnt.classList.toggle('zero',!list.length);\n  filters.querySelectorAll('.pill').forEach(b=>{const on=b.dataset.f===filter;b.classList.toggle('on',on);b.setAttribute('aria-pressed',on)});\n  sT.textContent=talks.length;\n  sC.textContent=talks.filter(t=>t.status==='Rehearsed').length;\n  sM.textContent=talks.reduce((n,t)=>n+(Number(t.minutes)||0),0);\n}\n\nfunction cycle(id){\n  const t=talks.find(x=>x.id===id);\n  if(!t)return;\n  t.status=NEXT[t.status]||'Idea';\n  save();render();\n  const el=grid.querySelector('.card[data-id=\"'+id+'\"]');\n  if(el)el.focus();\n}\n\nq.addEventListener('input',()=>{searchQuery=q.value;render()});\nfilters.addEventListener('click',e=>{const b=e.target.closest('button[data-f]');if(!b)return;filter=b.dataset.f;render()});\ngrid.addEventListener('click',e=>{const c=e.target.closest('.card');if(c)cycle(Number(c.dataset.id))});\ngrid.addEventListener('keydown',e=>{\n  if(e.key!=='Enter'&&e.key!==' ')return;\n  const c=e.target.closest('.card');\n  if(c){e.preventDefault();cycle(Number(c.dataset.id))}\n});\n\nform.addEventListener('submit',e=>{\n  e.preventDefault();\n  const title=form.elements.title.value.trim(),speaker=form.elements.speaker.value.trim(),min=parseInt(form.elements.minutes.value,10);\n  if(!title||!speaker){err.textContent='Add both a title and a speaker.';return}\n  if(!(min>0)){err.textContent='Duration must be a positive number of minutes.';return}\n  err.textContent='';\n  talks.push({id:talks.reduce((m,t)=>Math.max(m,t.id),0)+1,track:'General',title,speaker,minutes:min,status:'Idea'});\n  form.reset();save();render();\n});\n\nrender();\n",
      "index.html": "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<title>Crewboard 2026</title>\n<link rel=\"stylesheet\" href=\"styles.css\">\n</head>\n<body>\n<main class=\"wrap\">\n<header class=\"top\">\n<h1>Crewboard 2026</h1>\n<div class=\"meta\"><span>14 May 2026</span><span class=\"badge\">Internal</span></div>\n</header>\n<section class=\"stats\" aria-label=\"Summary\">\n<div class=\"stat\"><span class=\"lbl\">Talks</span><b id=\"sTalks\">0</b></div>\n<div class=\"stat\"><span class=\"lbl\">Confirmed</span><b id=\"sConf\">0</b></div>\n<div class=\"stat\"><span class=\"lbl\">Minutes</span><b id=\"sMin\">0</b></div>\n</section>\n<nav class=\"filters\" id=\"filters\" aria-label=\"Filter talks by status\">\n<button type=\"button\" class=\"pill on\" data-f=\"All\" aria-pressed=\"true\">All</button>\n<button type=\"button\" class=\"pill\" data-f=\"Idea\" aria-pressed=\"false\">Idea</button>\n<button type=\"button\" class=\"pill\" data-f=\"Drafted\" aria-pressed=\"false\">Drafted</button>\n<button type=\"button\" class=\"pill\" data-f=\"Rehearsed\" aria-pressed=\"false\">Rehearsed</button>\n</nav>\n<p class=\"hint\">Confirmed counts talks marked Rehearsed. Click a card, or press Enter/Space, to cycle Idea &rarr; Drafted &rarr; Rehearsed.</p>\n<div class=\"search\">\n<input id=\"q\" type=\"search\" autocomplete=\"off\" aria-label=\"Search talks by title or speaker\" placeholder=\"Search title or speaker\">\n<p class=\"count\" id=\"count\" aria-live=\"polite\"></p>\n</div>\n<section class=\"grid\" id=\"grid\" aria-live=\"polite\"></section>\n<form class=\"add\" id=\"form\" novalidate>\n<h2>Add a talk</h2>\n<label for=\"title\">Title</label>\n<input id=\"title\" name=\"title\" type=\"text\" placeholder=\"Talk title\">\n<label for=\"speaker\">Speaker</label>\n<input id=\"speaker\" name=\"speaker\" type=\"text\" placeholder=\"Speaker name\">\n<label for=\"minutes\">Duration (minutes)</label>\n<input id=\"minutes\" name=\"minutes\" type=\"number\" min=\"1\" step=\"1\" placeholder=\"25\">\n<p class=\"err\" id=\"err\" role=\"alert\"></p>\n<button type=\"submit\" class=\"submit\">Add talk</button>\n</form>\n</main>\n<script src=\"app.js\"></script>\n</body>\n</html>\n",
      "styles.css": "/* Crewboard — warm paper, one accent */\n*{box-sizing:border-box}\nbody{margin:0;background:#F7F7F5;color:#111827;font:15px/1.5 system-ui,-apple-system,\"Segoe UI\",Roboto,sans-serif}\n.wrap{max-width:1080px;margin:0 auto;padding:36px 32px 64px}\n.top{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-bottom:24px}\n.top h1{font:700 24px/1.2 Georgia,\"Times New Roman\",serif;margin:0}\n.meta{display:flex;align-items:center;gap:12px;font-size:13px;color:#6B7280}\n.badge{border:1px solid #E5E7EB;border-radius:999px;padding:3px 9px;background:#fff;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#6B7280}\n.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-bottom:22px}\n.stat{background:#fff;border:1px solid #E5E7EB;border-radius:12px;padding:16px 20px}\n.lbl{display:block;margin-bottom:4px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#6B7280}\n.stat b{font-size:30px;line-height:1.1}\n.filters{display:flex;flex-wrap:wrap;gap:8px}\n.pill{border:1px solid #E5E7EB;border-radius:999px;background:transparent;color:#6B7280;font:inherit;font-size:13px;padding:6px 14px;cursor:pointer;transition:140ms}\n.pill:hover{border-color:#4F6BFF;color:#4F6BFF}\n.pill.on{background:#4F6BFF;border-color:#4F6BFF;color:#fff}\n.pill:focus-visible{outline:2px solid #4F6BFF;outline-offset:2px}\n.hint{margin:10px 0 18px;font-size:13px;color:#6B7280}\n.search{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin:0 0 22px}\n.search input{width:100%;max-width:320px;padding:11px 14px;border:1px solid #E5E7EB;border-radius:10px;background:#fff;font:inherit;color:#111827}\n.search input::placeholder{color:#9CA3AF}\n.search input:focus{outline:none;border-color:#4F6BFF;box-shadow:0 0 0 3px rgba(79,107,255,.18)}\n.count{margin:0;font-size:13px;color:#6B7280}\n.count.zero{color:#4F6BFF}\n.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:20px;margin-bottom:34px}\n.card{display:flex;flex-direction:column;gap:8px;background:#fff;border:1px solid #E5E7EB;border-radius:12px;padding:20px;cursor:pointer;transition:border-color 140ms,transform 140ms}\n.card:hover{border-color:#C7D0FF;transform:translateY(-1px)}\n.card:focus-visible{outline:2px solid #4F6BFF;outline-offset:2px}\n.track{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#6B7280}\n.card h3{margin:0;font:400 20px/1.25 Georgia,\"Times New Roman\",serif}\n.sp{margin:0;font-size:13px;color:#6B7280;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px}\n.dur{font-size:13px;color:#6B7280}\n.st{border-radius:999px;padding:3px 10px;font-size:11px;font-weight:600;background:#F3F4F6;color:#6B7280}\n.st.drafted{background:rgba(79,107,255,.1);color:#4F6BFF}\n.st.rehearsed{background:#4F6BFF;color:#fff}\n.empty{grid-column:1/-1;border:1px dashed #E5E7EB;border-radius:12px;padding:36px;text-align:center;font-size:14px;color:#6B7280}\n.add{max-width:420px;margin:0 auto;display:flex;flex-direction:column;gap:6px;background:#fff;border:1px solid #E5E7EB;border-radius:12px;padding:24px}\n.add h2{margin:0 0 8px;font-size:15px}\nlabel{margin-top:6px;font-size:13px;color:#374151}\ninput{width:100%;font:inherit;padding:9px 11px;border:1px solid #E5E7EB;border-radius:8px;background:#fff;color:#111827}\ninput:focus{outline:none;border-color:#4F6BFF;box-shadow:0 0 0 3px rgba(79,107,255,.18)}\n.err{margin:6px 0 0;font-size:13px;color:#B42318}\n.submit{align-self:flex-start;margin-top:14px;border:0;border-radius:8px;background:#4F6BFF;color:#fff;font:inherit;font-weight:600;padding:10px 18px;cursor:pointer}\n.submit:focus-visible{outline:2px solid #4F6BFF;outline-offset:2px}\n@media(max-width:640px){.wrap{padding:24px 18px 48px}.stats{grid-template-columns:1fr}.search input{max-width:none}.add{max-width:none}.submit{align-self:stretch}}\n"
    },
    "summary": {
      "added": [],
      "removed": [],
      "modified": [
        "app.js",
        "index.html",
        "styles.css"
      ]
    }
  }
];

const messages: SeedMessage[] = [
  {
    "role": "user",
    "agent": null,
    "content": "Build \"Crewboard\", a single-page conference talk tracker for a small internal tech conference. Use exactly three files: index.html, styles.css, app.js. Structure: a top bar with the event name \"Crewboard 2026\", the date and a small \"Internal\" badge; a stat strip with three cards (Talks, Confirmed, Minutes); a filter row (All / Idea / Drafted / Rehearsed); a responsive grid of talk cards; an \"Add a talk\" form below the grid. Each talk card shows a track label, the title in a serif face, a one-line speaker name, a duration and a status pill. Clicking a card cycles its status: Idea -> Drafted -> Rehearsed -> Idea. The add-talk form takes a title, a speaker and a duration, appends a card and recalculates the stat strip. Persist the talks in localStorage so a reload keeps them. Style: warm paper background (#F7F7F5), one accent colour #4F6BFF, generous spacing, 1px #E5E7EB borders, system fonts only, no external assets, no CDN. Keep all three files together under 9,000 characters.",
    "events": [],
    "versionNumber": 2
  },
  {
    "role": "assistant",
    "agent": "Alex",
    "content": "Crewboard is built as three self-contained files: index.html holds the semantic shell (top bar with \"Crewboard 2026\", date and Internal badge, the Talks/Confirmed/Minutes stat strip, the four filter pills, the card grid and the add-talk form); styles.css delivers the warm paper palette, 1px borders, single #4F6BFF accent, serif titles and responsive single-column behaviour under 640px; app.js keeps one talks array persisted under 'crewboard.talks.v1', seeded with five sample talks, and re-renders grid, filters and stats through a single render(). Cards cycle Idea → Drafted → Rehearsed → Idea on click or Enter/Space with a visible focus ring, filters narrow the grid with an empty state, and the form validates title, speaker and a positive duration before appending an Idea and recalculating the stats.",
    "events": [
      {
        "mode": "direct",
        "type": "run.started",
        "runId": "2abffd4b-090b-44d4-bfa2-b0ad2ac42a6d",
        "trigger": "prompt",
        "projectId": "p_d155250a-2d9d-43be-81d9-bf943cd35c2c",
        "requestId": "fb3eaf27-4097-4d3f-9491-255d5204b0f1",
        "startedAt": "2026-12-15T20:48:44.161Z"
      },
      {
        "role": "Team Leader",
        "type": "agent.switch",
        "agent": "Mike",
        "runId": "2abffd4b-090b-44d4-bfa2-b0ad2ac42a6d"
      },
      {
        "text": "Build Crewboard as exactly three files: index.html, styles.css and app.js, with no inline styles, no frameworks, no CDN and no external assets. index.html holds the semantic shell: a top bar with the serif event name \"Crewboard 2026\", a date line and a small \"Internal\" badge; a stat strip of three cards (Talks, Confirmed, Minutes); a filter row of four buttons (All / Idea / Drafted / Rehearsed); a responsive talk-card grid; and an \"Add a talk\" form with title, speaker and duration inputs plus a submit button. app.js holds a single state array of talks ({id, track, title, speaker, minutes, status}), seeded with 4-5 sample talks when localStorage is empty, persisted under key 'crewboard.talks.v1', and re-rendered through one render() function that updates the grid, the filter row's active state and the stat strip together. Clicking a card (or pressing Enter/Space on it) cycles its status Idea -> Drafted -> Rehearsed -> Idea and saves; the filter row filters by status; the add-talk form validates that title, speaker and a positive duration are present, appends the new talk as status \"Idea\", resets the form, saves and re-renders, and stats recalculate: Talks = total count, Confirmed = count of Rehearsed talks, Minutes = sum of durations. 'Confirmed' means Rehearsed - state that in a small helper caption or title attribute on the card. Keep the whole codebase under 9,000 characters total by writing tight, minified-ish but readable HTML/CSS/JS with no comments beyond one short header line per file.",
        "type": "plan",
        "agent": "Mike",
        "runId": "2abffd4b-090b-44d4-bfa2-b0ad2ac42a6d"
      },
      {
        "role": "Engineer",
        "type": "agent.switch",
        "agent": "Alex",
        "runId": "2abffd4b-090b-44d4-bfa2-b0ad2ac42a6d"
      },
      {
        "text": "Build Crewboard as three files: semantic shell in index.html, warm-paper styling in styles.css, and a single-state/render app in app.js.",
        "type": "plan",
        "agent": "Alex",
        "runId": "2abffd4b-090b-44d4-bfa2-b0ad2ac42a6d"
      },
      {
        "path": "index.html",
        "type": "file.start",
        "runId": "2abffd4b-090b-44d4-bfa2-b0ad2ac42a6d"
      },
      {
        "path": "index.html",
        "type": "file.end",
        "bytes": 1863,
        "runId": "2abffd4b-090b-44d4-bfa2-b0ad2ac42a6d"
      },
      {
        "path": "styles.css",
        "type": "file.start",
        "runId": "2abffd4b-090b-44d4-bfa2-b0ad2ac42a6d"
      },
      {
        "path": "styles.css",
        "type": "file.end",
        "bytes": 3432,
        "runId": "2abffd4b-090b-44d4-bfa2-b0ad2ac42a6d"
      },
      {
        "path": "app.js",
        "type": "file.start",
        "runId": "2abffd4b-090b-44d4-bfa2-b0ad2ac42a6d"
      },
      {
        "path": "app.js",
        "type": "file.end",
        "bytes": 3502,
        "runId": "2abffd4b-090b-44d4-bfa2-b0ad2ac42a6d"
      },
      {
        "type": "version.created",
        "label": "AI · Build \"Crewboard\", a single-page conference talk",
        "runId": "2abffd4b-090b-44d4-bfa2-b0ad2ac42a6d",
        "number": 2,
        "source": "ai",
        "versionId": "p_d155250a-2d9d-43be-81d9-bf943cd35c2c__v2"
      }
    ],
    "versionNumber": 2
  },
  {
    "role": "user",
    "agent": null,
    "content": "Add a search box directly above the talk grid that filters talks by title or speaker as you type, case-insensitively, and shows how many talks match the current filter and search together. Keep the existing status cycling and stat strip working exactly as they do now.",
    "events": [],
    "versionNumber": 3
  },
  {
    "role": "assistant",
    "agent": "Alex",
    "content": "Crewboard now has a quiet search field sitting between the filter row and the grid, capped at 320px on desktop and full-width under 640px, with a muted \"N of M talks\" count on the same row. render() applies the status pill and a case-insensitive title/speaker substring match together, so the count always reflects both; zero results reuse the existing dashed empty state with a plain-text no-matches line. Status cycling, card focus, the stat strip (still computed from all talks), the add-talk form and localStorage under 'crewboard.talks.v1' are unchanged.",
    "events": [
      {
        "mode": "direct",
        "type": "run.started",
        "runId": "c3971481-9800-4c34-9455-17770f0adfeb",
        "trigger": "prompt",
        "projectId": "p_d155250a-2d9d-43be-81d9-bf943cd35c2c",
        "requestId": "e3340abe-ad41-4224-a92f-85d522117faf",
        "startedAt": "2026-12-15T20:50:01.035Z"
      },
      {
        "role": "Team Leader",
        "type": "agent.switch",
        "agent": "Mike",
        "runId": "c3971481-9800-4c34-9455-17770f0adfeb"
      },
      {
        "text": "Add a live search input directly above the talk grid in index.html, placed between the filter row and the grid, with a small match-count line (e.g. \"3 of 5 talks\") rendered right under or beside the input. In app.js, keep a single searchQuery string updated on the input event, and extend the existing render() so the grid is filtered by the active status pill AND a case-insensitive substring match against talk title or speaker; the match count must always reflect the combined filter + search result, not just the search. Reuse the existing empty state to show a no-matches message when the combination yields zero talks, and make sure the status pills, card click/Enter/Space cycle (Idea → Drafted → Rehearsed → Idea), stat strip recalculation, add-talk form and localStorage persistence under 'crewboard.talks.v1' all keep working exactly as they do now. In styles.css style the search box to match the existing system: warm paper surface, 1px #E5E7EB border, subtle focus ring in #4F6BFF, generous padding, and stack it full-width under the existing 640px breakpoint.",
        "type": "plan",
        "agent": "Mike",
        "runId": "c3971481-9800-4c34-9455-17770f0adfeb"
      },
      {
        "role": "Engineer",
        "type": "agent.switch",
        "agent": "Alex",
        "runId": "c3971481-9800-4c34-9455-17770f0adfeb"
      },
      {
        "text": "Add a full-width/capped search field plus live match count between the filter row and grid, filter inside render() by status AND title/speaker substring, and style the field to match the warm paper system.",
        "type": "plan",
        "agent": "Alex",
        "runId": "c3971481-9800-4c34-9455-17770f0adfeb"
      },
      {
        "path": "index.html",
        "type": "file.start",
        "runId": "c3971481-9800-4c34-9455-17770f0adfeb"
      },
      {
        "path": "index.html",
        "type": "file.end",
        "bytes": 2075,
        "runId": "c3971481-9800-4c34-9455-17770f0adfeb"
      },
      {
        "path": "styles.css",
        "type": "file.start",
        "runId": "c3971481-9800-4c34-9455-17770f0adfeb"
      },
      {
        "path": "styles.css",
        "type": "file.end",
        "bytes": 3901,
        "runId": "c3971481-9800-4c34-9455-17770f0adfeb"
      },
      {
        "path": "app.js",
        "type": "file.start",
        "runId": "c3971481-9800-4c34-9455-17770f0adfeb"
      },
      {
        "path": "app.js",
        "type": "file.end",
        "bytes": 3973,
        "runId": "c3971481-9800-4c34-9455-17770f0adfeb"
      },
      {
        "type": "version.created",
        "label": "AI · Add a search box directly above the talk grid th",
        "runId": "c3971481-9800-4c34-9455-17770f0adfeb",
        "number": 3,
        "source": "ai",
        "versionId": "p_d155250a-2d9d-43be-81d9-bf943cd35c2c__v3"
      }
    ],
    "versionNumber": 3
  }
];

export const CREWBOARD_SEED: SeedProject = {
  seedKey: 'crewboard',
  title: 'Crewboard 2026 — internal talk tracker',
  mode: 'team',
  versions,
  messages,
};
