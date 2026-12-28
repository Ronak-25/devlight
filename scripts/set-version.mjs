// Sets DevLite's version everywhere it is written:   node scripts/set-version.mjs 0.2.0
// Checks it without changing anything (release.yml): node scripts/set-version.mjs --check 0.2.0
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const check = args[0] === '--check';
const version = args[check ? 1 : 0] ?? '';
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('Give a version like 0.2.0');
  process.exit(1);
}

// Each pattern: the text before the version, the version, the text after it.
const places = [
  ['package.json', /^(\{\s*"name": "devlite",[^}]*?"version": ")([^"]+)(")/],
  ['package-lock.json', /^(\{\s*"name": "devlite",\s*"version": ")([^"]+)(")/],
  ['package-lock.json', /("packages": \{\s*"": \{\s*"name": "devlite",\s*"version": ")([^"]+)(")/],
  ['src-tauri/tauri.conf.json', /("productName": "DevLite",\s*"version": ")([^"]+)(")/],
  ['src-tauri/Cargo.toml', /(\[package\]\s*name = "devlite"\s*version = ")([^"]+)(")/],
  ['src-tauri/Cargo.lock', /(name = "devlite"\s*version = ")([^"]+)(")/],
];

let wrong = false;
for (const [file, pattern] of places) {
  const path = fileURLToPath(new URL(`../${file}`, import.meta.url));
  const text = readFileSync(path, 'utf8');
  const found = pattern.exec(text)?.[2];
  if (found === undefined) {
    console.error(`${file}: no version found`);
    wrong = true;
  } else if (check && found !== version) {
    console.error(`${file} says ${found}, not ${version}`);
    wrong = true;
  } else if (!check) {
    writeFileSync(path, text.replace(pattern, (_, before, _old, after) => `${before}${version}${after}`));
  }
}
if (wrong) process.exit(1);
console.log(check ? `Version ${version} everywhere.` : `Version set to ${version}. Commit it, then push the tag v${version}.`);
