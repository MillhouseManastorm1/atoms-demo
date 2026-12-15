import { readFileSync } from 'node:fs';

const s = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const file = process.argv[3];
if (file) {
  console.log(s.files[file]);
} else {
  for (const [path, body] of Object.entries(s.files)) {
    console.log(`===== ${path} (${body.length} chars) =====`);
    console.log(body);
  }
}
