import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPacoteSource, describeFetchError, envConfig, nerfDart, parseLockfile, parseNpmrc, parseYarnrc, readRegistryConfig, withOrigins, type RegistryConfig,
} from "../src";

const env = { TOKEN: "s3cret" } as NodeJS.ProcessEnv;

describe("registry config", () => {
  it("parses .npmrc: scope registries, per-host auth, env expansion, TLS and proxy keys", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bs-npmrc-"));
    writeFileSync(path.join(dir, "corp.pem"), "-----BEGIN CERTIFICATE-----\nX\n-----END CERTIFICATE-----\n");
    const out = parseNpmrc(
      [
        "# comment",
        "registry=https://npm.acme.dev/repo",
        "@acme:registry=https://npm.acme.dev/private",
        "//npm.acme.dev/:_authToken=${TOKEN}",
        "//other.dev/:_authToken=${MISSING?}",
        "strict-ssl=false",
        "cafile=corp.pem",
        "https-proxy=http://proxy:3128",
        "noproxy=localhost",
        "ca[]=A",
        "ca[]=B",
        "always-auth=true",
        "email=me@example.com",
      ].join("\n"),
      env,
      dir,
    );
    expect(out.registry).toBe("https://npm.acme.dev/repo/");
    expect(out["@acme:registry"]).toBe("https://npm.acme.dev/private/");
    expect(out["//npm.acme.dev/:_authToken"]).toBe("s3cret");
    expect(out["//other.dev/:_authToken"]).toBe("");
    expect(out.strictSSL).toBe(false);
    expect(out.httpsProxy).toBe("http://proxy:3128");
    expect(out.noProxy).toBe("localhost");
    expect(out.ca).toEqual(["A", "B"]); // the later ca[] lines replace cafile, as in npm
    expect(out).not.toHaveProperty("email");
    expect(out).not.toHaveProperty("always-auth");
    rmSync(dir, { recursive: true, force: true });
  });

  it("parses .yarnrc.yml: default and scoped servers, tokens, idents, npmRegistries", () => {
    const out = parseYarnrc(
      [
        'npmRegistryServer: "https://yarn.acme.dev"',
        "npmAuthToken: ${TOKEN}",
        "npmScopes:",
        "  acme:",
        '    npmRegistryServer: "https://npm.acme.dev/private"',
        '    npmAuthIdent: "user:pass"',
        "npmRegistries:",
        '  "//mirror.dev/npm":',
        "    npmAuthToken: ${MIRROR:-fallback}",
        "enableStrictSsl: false",
      ].join("\n"),
      env,
      "/",
    );
    expect(out.registry).toBe("https://yarn.acme.dev/");
    expect(out["//yarn.acme.dev/:_authToken"]).toBe("s3cret");
    expect(out["@acme:registry"]).toBe("https://npm.acme.dev/private/");
    expect(out["//npm.acme.dev/private/:_auth"]).toBe(Buffer.from("user:pass").toString("base64"));
    expect(out["//mirror.dev/npm/:_authToken"]).toBe("fallback");
    expect(out.strictSSL).toBe(false);
  });

  it("reads npm_config_* variables with npm's key rules, plus standard proxy variables", () => {
    const out = envConfig({
      "npm_config_@acme:registry": "https://npm.acme.dev",
      "NPM_CONFIG_//npm.acme.dev/:_authToken": "tok",
      npm_config_strict_ssl: "false",
      npm_config_user_agent: "pnpm/11",
      HTTPS_PROXY: "http://proxy:8080",
    } as NodeJS.ProcessEnv);
    expect(out["@acme:registry"]).toBe("https://npm.acme.dev/");
    expect(out["//npm.acme.dev/:_authToken"]).toBe("tok");
    expect(out.strictSSL).toBe(false);
    expect(out.httpsProxy).toBe("http://proxy:8080");
    expect(out).not.toHaveProperty("user-agent");
  });

  it("layers user config, repo root to cwd, then env; resolves the registry per scope", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "bs-reg-"));
    const home = path.join(root, "home");
    const repo = path.join(root, "repo");
    const app = path.join(repo, "apps", "web");
    mkdirSync(home, { recursive: true });
    mkdirSync(path.join(repo, ".git"), { recursive: true });
    mkdirSync(app, { recursive: true });
    const ci = path.join(root, "ci.npmrc");
    writeFileSync(path.join(home, ".npmrc"), "registry=https://ignored.dev/\n");
    writeFileSync(ci, "registry=https://user.dev/\n//npm.acme.dev/:_authToken=${TOKEN}\n");
    writeFileSync(path.join(repo, ".npmrc"), "@acme:registry=https://npm.acme.dev/\n@other:registry=https://root.dev/\n");
    writeFileSync(path.join(app, ".npmrc"), "@other:registry=https://app.dev/\n");
    const cfg = readRegistryConfig(app, { ...env, NPM_CONFIG_USERCONFIG: ci, "npm_config_@env:registry": "https://env.dev" }, home);
    expect(cfg.files).toEqual([ci, path.join(repo, ".npmrc"), path.join(app, ".npmrc")]);
    expect(cfg.registryFor("react")).toBe("https://user.dev/");
    expect(cfg.registryFor("@acme/ui")).toBe("https://npm.acme.dev/");
    expect(cfg.registryFor("@other/x")).toBe("https://app.dev/");
    expect(cfg.registryFor("@env/x")).toBe("https://env.dev/");
    expect(cfg.opts["//npm.acme.dev/:_authToken"]).toBe("s3cret");
    rmSync(root, { recursive: true, force: true });
  });

  it("names only the host in fetch errors", () => {
    expect(describeFetchError({ code: "E401" }, "npm.acme.dev")).toMatch(/^401 from npm.acme.dev: credentials/);
    expect(describeFetchError({ code: "E404" }, "npm.acme.dev")).toMatch(/not found on npm.acme.dev/);
    expect(describeFetchError({ code: "EINTEGRITY" }, "registry.npmjs.org")).toMatch(/does not match the lockfile's integrity/);
    expect(describeFetchError({ code: "ENOTFOUND" }, "npm.acme.dev")).toBe("cannot reach npm.acme.dev (ENOTFOUND)");
    expect(describeFetchError({ code: "SELF_SIGNED_CERT_IN_CHAIN" }, "npm.acme.dev")).toMatch(/cafile/);
    expect(nerfDart("https://npm.acme.dev/repo")).toBe("//npm.acme.dev/repo/");
  });
});

describe("lockfile origins", () => {
  it("npm v3: resolved + integrity", () => {
    const lock = parseLockfile("package-lock.json", JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { name: "app" },
        "node_modules/@acme/ui": { version: "2.0.0", resolved: "https://npm.acme.dev/@acme/ui/-/ui-2.0.0.tgz", integrity: "sha512-abc=" },
        "node_modules/local": { version: "1.0.0", resolved: "file:../local" },
      },
    }));
    expect(lock.origins.get("@acme/ui@2.0.0")).toEqual({ resolved: "https://npm.acme.dev/@acme/ui/-/ui-2.0.0.tgz", integrity: "sha512-abc=" });
    expect(lock.origins.has("local@1.0.0")).toBe(false);
  });

  it("pnpm v9: resolution.tarball and integrity", () => {
    const lock = parseLockfile("pnpm-lock.yaml", [
      "lockfileVersion: '9.0'",
      "packages:",
      "  '@acme/ui@2.0.0':",
      "    resolution: {integrity: sha512-xyz=, tarball: https://npm.acme.dev/@acme/ui/-/ui-2.0.0.tgz}",
      "  react@18.3.1:",
      "    resolution: {integrity: sha512-r=}",
      "snapshots:",
      "  '@acme/ui@2.0.0': {}",
      "  react@18.3.1: {}",
    ].join("\n"));
    expect(lock.origins.get("@acme/ui@2.0.0")).toEqual({ resolved: "https://npm.acme.dev/@acme/ui/-/ui-2.0.0.tgz", integrity: "sha512-xyz=" });
    expect(lock.origins.get("react@18.3.1")).toEqual({ integrity: "sha512-r=" });
  });

  it("yarn classic: resolved without the #hash fragment", () => {
    const lock = parseLockfile("yarn.lock", [
      '"@acme/ui@^2.0.0":',
      '  version "2.0.0"',
      '  resolved "https://npm.acme.dev/@acme/ui/-/ui-2.0.0.tgz#deadbeef"',
      "  integrity sha512-q=",
      "",
      "react@^18:",
      '  version "18.3.1"',
    ].join("\n"));
    expect(lock.origins.get("@acme/ui@2.0.0")).toEqual({ resolved: "https://npm.acme.dev/@acme/ui/-/ui-2.0.0.tgz", integrity: "sha512-q=" });
    expect(lock.origins.has("react@18.3.1")).toBe(false);
  });
});

/** A minimal ustar + gzip tarball with `package/<file>` entries, as npm publishes them. */
function tarball(files: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text);
    const h = Buffer.alloc(512);
    h.write(`package/${name}`, 0);
    h.write("0000644\0", 100);
    h.write("0000000\0", 108);
    h.write("0000000\0", 116);
    h.write(body.length.toString(8).padStart(11, "0") + "\0", 124);
    h.write("00000000000\0", 136);
    h.write("        ", 148);
    h.write("0", 156);
    h.write("ustar\0", 257);
    h.write("00", 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    blocks.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}
const sri = (buf: Buffer) => `sha512-${createHash("sha512").update(buf).digest("base64")}`;

describe("private registry fetch (real pacote, local registry)", () => {
  const TOKEN = "s3cret";
  const good = tarball({ "package.json": JSON.stringify({ name: "@acme/ui", version: "2.0.0", types: "index.d.ts" }), "index.d.ts": "export declare const x: number;\n" });
  const requests: string[] = [];
  let server: Server;
  let base = "";
  let host = "";
  let work = "";

  beforeAll(async () => {
    server = createServer((req, res) => {
      requests.push(`${req.method} ${req.url} ${req.headers.authorization ? "auth" : "anon"}`);
      if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401).end(); return; }
      const url = decodeURIComponent(req.url ?? "");
      if (url === "/@acme/ui") {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
          name: "@acme/ui", "dist-tags": { latest: "2.0.0" },
          versions: { "2.0.0": { name: "@acme/ui", version: "2.0.0", dist: { tarball: `${base}/@acme/ui/-/ui-2.0.0.tgz`, integrity: sri(good) } } },
        }));
      } else if (url === "/@acme/ui/-/ui-2.0.0.tgz" || url === "/direct/ui-2.0.0.tgz") {
        res.writeHead(200, { "content-type": "application/octet-stream" }).end(good);
      } else res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    base = `http://${host}`;
    work = mkdtempSync(path.join(os.tmpdir(), "bs-privreg-"));
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    rmSync(work, { recursive: true, force: true });
  });

  const config = (withToken: boolean): RegistryConfig => {
    const opts = parseNpmrc([`@acme:registry=${base}/`, withToken ? `//${host}/:_authToken=${TOKEN}` : ""].join("\n"), {}, work);
    return { opts, files: [], registryFor: (n) => (n.startsWith("@acme/") ? `${base}/` : "https://registry.npmjs.org/") };
  };
  const cache = (name: string) => path.join(work, name, "pkgs");

  it("fetches a scoped package from its registry with the token and caches it per host", async () => {
    const src = createPacoteSource({ cwd: work, cacheDir: cache("a"), registry: config(true) });
    const dir = await src.fetch("@acme/ui", "2.0.0", { integrity: sri(good) });
    expect(dir).toBe(path.join(cache("a"), "_r", host.replace(":", "_"), "@acme+ui@2.0.0"));
    expect(src.isPrivate?.("@acme/ui")).toBe(true);
    expect(src.isPrivate?.("react")).toBe(false);
  });

  it("uses the lockfile's tarball URL first", async () => {
    requests.length = 0;
    const src = withOrigins(createPacoteSource({ cwd: work, cacheDir: cache("b"), registry: config(true) }), new Map([["@acme/ui@2.0.0", { resolved: `${base}/direct/ui-2.0.0.tgz`, integrity: sri(good) }]]));
    expect(await src.fetch("@acme/ui", "2.0.0")).toBeTruthy();
    expect(requests).toEqual(["GET /direct/ui-2.0.0.tgz auth"]);
  });

  it("explains a missing token and does not leak it", async () => {
    const src = createPacoteSource({ cwd: work, cacheDir: cache("c"), registry: config(false) });
    expect(await src.fetch("@acme/ui", "2.0.0")).toBeUndefined();
    expect(src.failure?.("@acme/ui", "2.0.0")).toBe(`401 from ${host}: credentials missing or rejected (set //${host}/:_authToken in .npmrc, or npmAuthToken in .yarnrc.yml)`);
  });

  it("rejects a tarball whose integrity differs from the lockfile", async () => {
    const src = createPacoteSource({ cwd: work, cacheDir: cache("d"), registry: config(true) });
    expect(await src.fetch("@acme/ui", "2.0.0", { integrity: sri(Buffer.from("something else")) })).toBeUndefined();
    expect(src.failure?.("@acme/ui", "2.0.0")).toMatch(/does not match the lockfile's integrity/);
  });

  it("offline: cache only, with a reason", async () => {
    const src = createPacoteSource({ cwd: work, cacheDir: cache("e"), registry: config(true), offline: true });
    expect(await src.fetch("@acme/ui", "2.0.0")).toBeUndefined();
    expect(src.failure?.("@acme/ui", "2.0.0")).toBe("not in the cache (--offline)");
  });

  it("treats configured globs and private lockfile hosts as private", () => {
    const src = createPacoteSource({ cwd: work, cacheDir: cache("f"), registry: config(true), privatePackages: ["@internal/*"] });
    expect(src.isPrivate?.("@internal/kit")).toBe(true);
    expect(src.isPrivate?.("left-pad", { resolved: "https://artifactory.corp/npm/left-pad/-/left-pad-1.0.0.tgz" })).toBe(true);
    expect(src.isPrivate?.("left-pad", { resolved: "https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz" })).toBe(false);
  });
});
