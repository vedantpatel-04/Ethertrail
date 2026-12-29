import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const workerPath = resolve(projectRoot, "dist/server/index.js");
const manifestPath = resolve(projectRoot, "dist/.openai/hosting.json");

const [source, manifest] = await Promise.all([
  readFile(workerPath, "utf8"),
  readFile(manifestPath, "utf8"),
]);
JSON.parse(manifest);

// A data URL forces ESM parsing even though the generated output has no package.json.
const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const workerModule = await import(moduleUrl);
assert.equal(
  typeof workerModule.default?.fetch,
  "function",
  `${pathToFileURL(workerPath)} must export default.fetch`,
);

assert.doesNotMatch(source, /eth_sendTransaction|eth_requestAccounts/);
for (const path of ["/signer.js", "/api/recipient", "/api/index"]) {
  const res = await workerModule.default.fetch(new Request("https://example.test" + path));
  assert.equal(res.status, 404);
}
for (const path of ["/", "/app.js", "/checkout.js", "/payments.js"]) {
  const res = await workerModule.default.fetch(new Request("https://example.test" + path));
  assert.equal(res.status, 200);
  assert.doesNotMatch(await res.text(), /data-backend="sqlite"/);
}
console.log("Artifact is valid ESM with watch-only routes and demo assets");
