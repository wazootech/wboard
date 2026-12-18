import { readFileSync } from "node:fs";
for (const f of process.argv.slice(2)) {
  let n = 0;
  let inimp = false;
  for (const l of readFileSync(f, "utf8").split("\n")) {
    const from = /from[ \t]*["'][^"']+["'];?[ \t]*$/;
    if (inimp) {
      if (from.test(l) || /^[ \t]*\}/.test(l)) inimp = false;
      continue;
    }
    if (/^[ \t]*(import[ \t]|export[ \t]+(type[ \t]+)?(\{|\*))/.test(l)) {
      if (!from.test(l) && !/^[ \t]*import[ \t]*["']/.test(l) && !/\}/.test(l)) inimp = true;
      continue;
    }
    if (/^[ \t]*($|\/\/|\/\*|\*)/.test(l)) continue;
    n++;
  }
  console.log(n, f);
}
