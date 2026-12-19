/** Vector is a diff with its file count, binary shas, and head modes. */
export interface Vector {
  diff: string;
  files: number;
  binaryShas: Record<string, string>;
  modes?: Record<string, string>;
}

const IDX = "index 1111111..2222222";

/** MODIFY is a one-file edit with a change line and context. */
export const MODIFY = `diff --git a/src/a.ts b/src/a.ts
${IDX} 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,5 +1,5 @@
 one
 two
-three
+THREE
 four
 five
`;

/** VECTORS are the golden vectors by name. */
export const VECTORS: Record<string, Vector> = {
  add: {
    diff: `diff --git a/n.txt b/n.txt\nnew file mode 100644\n${IDX}\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+hi\n+there\n`,
    files: 1,
    binaryShas: {},
  },
  delete: {
    diff: `diff --git a/o.txt b/o.txt\ndeleted file mode 100644\n${IDX}\n--- a/o.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-hi\n-there\n`,
    files: 1,
    binaryShas: {},
  },
  renameWithEdits: {
    diff: `diff --git a/x.ts b/y.ts\nsimilarity index 80%\nrename from x.ts\nrename to y.ts\n${IDX} 100644\n--- a/x.ts\n+++ b/y.ts\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n`,
    files: 1,
    binaryShas: {},
  },
  pureRename: {
    diff: "diff --git a/x.ts b/y.ts\nsimilarity index 100%\nrename from x.ts\nrename to y.ts\n",
    files: 1,
    binaryShas: {},
    modes: { "y.ts": "100644" },
  },
  copy: {
    diff: "diff --git a/x.ts b/z.ts\nsimilarity index 100%\ncopy from x.ts\ncopy to z.ts\n",
    files: 1,
    binaryShas: {},
    modes: { "z.ts": "100755" },
  },
  modeOnly: {
    diff: "diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n",
    files: 1,
    binaryShas: {},
  },
  binary: {
    diff: `diff --git a/i.png b/i.png\nnew file mode 100644\n${IDX}\nBinary files /dev/null and b/i.png differ\n`,
    files: 1,
    binaryShas: { "i.png": "abc123def456" },
  },
  crlf: {
    diff: `diff --git a/w.txt b/w.txt\n${IDX} 100644\n--- a/w.txt\n+++ b/w.txt\n@@ -1,2 +1,2 @@\n a\r\n-b\r\n+c\r\n`,
    files: 1,
    binaryShas: {},
  },
  noNewline: {
    diff: `diff --git a/e.txt b/e.txt\n${IDX} 100644\n--- a/e.txt\n+++ b/e.txt\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n`,
    files: 1,
    binaryShas: {},
  },
  symlink: {
    diff: `diff --git a/l b/l\nnew file mode 120000\n${IDX}\n--- /dev/null\n+++ b/l\n@@ -0,0 +1 @@\n+target\n\\ No newline at end of file\n`,
    files: 1,
    binaryShas: {},
  },
};
