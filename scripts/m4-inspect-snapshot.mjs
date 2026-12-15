import { readFileSync } from 'node:fs';

const path = process.argv[2];
const s = JSON.parse(readFileSync(path, 'utf8'));
console.log('project:', s.project.title, '| mode:', s.project.mode, '| runId:', s.runId, '| model:', s.model);
console.log('files:', Object.keys(s.files).map((k) => `${k}=${s.files[k].length}`).join(' '));
console.log('total chars:', Object.values(s.files).join('').length);
console.log('versions:', JSON.stringify(s.versions));
console.log('messages:', s.messages.map((m) => `${m.role}/${m.agent || '-'}/events=${m.events.length}/v=${m.versionNumber}`).join(' | '));
const plans = s.messages.flatMap((m) => m.events).filter((e) => e.type === 'plan');
console.log('plan events:', plans.length);
for (const plan of plans) console.log(`  ${plan.agent}: ${String(plan.text).slice(0, 120)}`);
const last = s.versions[s.versions.length - 1];
console.log('summary:', JSON.stringify(last.summary).slice(0, 400));
console.log('assistant content:', s.messages.filter((m) => m.role === 'assistant').map((m) => String(m.content).slice(0, 300)).join(' || '));
