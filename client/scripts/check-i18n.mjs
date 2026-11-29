import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "src/i18n/locales");

const dicts = readdirSync(dir)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) => [name, JSON.parse(readFileSync(join(dir, name), "utf8"))]);

const files = [];

function walk(base) {
  for (const name of readdirSync(base)) {
    const path = join(base, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path);
    else if (/\.(ts|tsx)$/.test(name)) files.push(path);
  }
}

walk(join(root, "src"));

const calls = new Map();
const pattern = /(?:^|[^\w$.])t\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/gm;

for (const file of files) {
  const src = readFileSync(file, "utf8");
  for (const match of src.matchAll(pattern)) {
    const key =
      match[1] !== undefined ? JSON.parse(`"${match[1]}"`) : match[2].replace(/\\(['\\])/g, "$1");
    if (!calls.has(key)) calls.set(key, file.slice(root.length + 1));
  }
}

function placeholders(text) {
  return [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort().join(",");
}

const keys = new Set(dicts.flatMap(([, dict]) => Object.keys(dict)));
const errors = [];

if (!dicts.length) errors.push("No locale dictionaries found");

for (const [name, dict] of dicts) {
  for (const key of new Set([...keys, ...calls.keys()])) {
    if (!Object.prototype.hasOwnProperty.call(dict, key)) {
      errors.push(`${name}: missing ${JSON.stringify(key)} (${calls.get(key) ?? "dictionary parity"})`);
      continue;
    }

    const value = dict[key];
    if (typeof value !== "string" || !value.trim()) {
      errors.push(`${name}: empty or non-string value for ${JSON.stringify(key)}`);
    } else if (placeholders(value) !== placeholders(key)) {
      errors.push(`${name}: placeholder mismatch for ${JSON.stringify(key)}`);
    }
  }

  console.log(`i18n: ${calls.size} literal keys checked against ${Object.keys(dict).length} ${name} entries`);
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
