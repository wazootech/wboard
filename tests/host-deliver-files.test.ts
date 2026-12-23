import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LINK_IN_WORK } from "@/core/scm/host-failures.ts";
import { readWorkFile } from "@/host/deliver-files.ts";

let root: string;
let tree: string;
const refused = expect.objectContaining({ said: LINK_IN_WORK });
const inTree = (path: string) => join(tree, path);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wboard-files-"));
  tree = join(root, "tree");
  for (const folder of ["private", "tree/d"]) mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, "private", "s.txt"), "private\n");
  writeFileSync(inTree("d/s.txt"), "innocent\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a plain file's content is read", () => {
  expect(readWorkFile(tree, "d/s.txt").bytes.toString()).toBe("innocent\n");
});

test("a hard link put there before the file is opened is refused", () => {
  const open: typeof openSync = (path, flags) => {
    unlinkSync(path);
    linkSync(join(root, "private", "s.txt"), path);
    return openSync(path, flags);
  };
  expect(() => readWorkFile(tree, "d/s.txt", open)).toThrow(refused);
});

test("a junction that is there only while the file is opened is refused", () => {
  const open: typeof openSync = (path, flags) => {
    renameSync(inTree("d"), inTree("e"));
    symlinkSync(join(root, "private"), inTree("d"), "junction");
    const handle = openSync(path, flags);
    rmSync(inTree("d"), { recursive: false });
    renameSync(inTree("e"), inTree("d"));
    return handle;
  };
  expect(() => readWorkFile(tree, "d/s.txt", open)).toThrow(refused);
});
