/**
 * Serves one packed file as an npm registry would, so Deno installs it the way it installs a published package. Deno
 * installs no `.tgz` file. Every other package comes from the real registry. Prints its address, then serves.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { gunzipSync } from "node:zlib";

const UPSTREAM = "https://registry.npmjs.org";

/** manifest is the package.json inside a packed file: a tar of 512-byte headers, each followed by its file. */
function manifest(tar: Buffer): { name: string; version: string } {
  for (let at = 0; at + 512 <= tar.length;) {
    const name = tar.toString("utf8", at, at + 100).replace(/\0.*$/s, "");
    const size = Number.parseInt(tar.toString("ascii", at + 124, at + 136), 8) || 0;
    if (name === "package/package.json") return JSON.parse(tar.toString("utf8", at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error("the packed file has no package.json");
}

const file = await readFile(process.argv[2] ?? "");
const packed = manifest(gunzipSync(file));
const integrity = `sha512-${createHash("sha512").update(file).digest("base64")}`;

const server = createServer(async (request, response) => {
  const path = decodeURIComponent(request.url ?? "/");
  const self = `http://${request.headers.host}`;
  if (path === "/packed.tgz") return void response.end(file);
  if (path === `/${packed.name}`) {
    const version = { ...packed, dist: { tarball: `${self}/packed.tgz`, integrity } };
    response.setHeader("content-type", "application/json");
    const versions = { [packed.version]: version };
    return void response.end(JSON.stringify({ name: packed.name, "dist-tags": { latest: packed.version }, versions }));
  }
  const upstream = await fetch(`${UPSTREAM}${request.url}`, { headers: { accept: "application/json" } });
  response.statusCode = upstream.status;
  response.setHeader("content-type", upstream.headers.get("content-type") ?? "application/json");
  response.end(Buffer.from(await upstream.arrayBuffer()));
});
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (typeof address === "object" && address) console.log(`http://127.0.0.1:${address.port} ${packed.version}`);
});
