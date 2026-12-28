import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { releaseAssets } from "./release-github.mjs";
import { prepareSiteUpdate, publishSite, validateSiteUpdate } from "./site-publish.mjs";
import { verifySite } from "./verify-site.mjs";
import { sitemapEntries } from "./site-document.mjs";
import { sitemapDocument } from "../site/prerender";

const buildDate = new Date("2026-02-01T12:00:00.000Z");
const previousDate = new Date("2026-01-01T12:00:00.000Z");

const temporary: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function directory() {
  const root = await mkdtemp(path.join(tmpdir(), "website-publication-"));
  temporary.push(root);
  return root;
}

function fixture() {
  const keys = generateKeyPairSync("ed25519");
  const packet = Buffer.alloc(74);
  packet.write("ED", "ascii");
  const publicPacket = Buffer.concat([Buffer.from("Ed"), packet.subarray(2, 10), keys.publicKey.export({ format: "der", type: "spki" }).subarray(-32)]);
  const publicKey = Buffer.from(`untrusted comment: fixture public key\n${publicPacket.toString("base64")}\n`).toString("base64");
  const comment = "timestamp:1\tfile:fixture\tversion:0.0.1";
  const signature = Buffer.from(`untrusted comment: fixture signature\n${packet.toString("base64")}\ntrusted comment: ${comment}\n${sign(null, Buffer.concat([packet.subarray(10), Buffer.from(comment)]), keys.privateKey).toString("base64")}\n`).toString("base64");
  const tag = "v0.0.1";
  const repository = "maintainer/sample-app";
  const assets = ["latest.json", ...releaseAssets(tag).flatMap((target: { name: string; installer?: string }) => [target.name, `${target.name}.sig`, ...(target.installer ? [target.installer] : [])])]
    .map((name: string) => ({ name, size: 100, state: "uploaded", browser_download_url: `https://github.com/${repository}/releases/download/${tag}/${name}` }));
  const platforms = Object.fromEntries(releaseAssets(tag).map((target: { platform: string; name: string }) => [target.platform, { signature, url: `https://github.com/${repository}/releases/download/${tag}/${target.name}` }]));
  return {
    tag, repository, publicKey,
    release: { tag_name: tag, draft: false, prerelease: false, assets },
    manifest: { version: "0.0.1", pub_date: "2026-01-01T00:00:00Z", notes: "Release notes", platforms },
  };
}

describe("website update publication", () => {
  it("copies the signed release manifest byte for byte and deploys only the publication branch", async () => {
    const input = fixture();
    const root = await directory();
    const manifestBytes = Buffer.from(`${JSON.stringify(input.manifest, null, 2)}\n`);
    await prepareSiteUpdate({ ...input, directory: root, manifestBytes });
    expect(await readFile(path.join(root, "updates/latest.json"))).toEqual(manifestBytes);
    const config = JSON.parse(await readFile(path.join(root, "vercel.json"), "utf8"));
    expect(config.git.deploymentEnabled).toEqual({ "*": false, website: true });
    expect(config.headers[0].headers).toContainEqual({ key: "Vercel-CDN-Cache-Control", value: "no-store" });
  });

  it("rejects mismatched, incomplete, redirected, or incorrectly signed updates", () => {
    const invalid = [
      (input: ReturnType<typeof fixture>) => { input.manifest.version = "0.0.2"; },
      (input: ReturnType<typeof fixture>) => { input.release.draft = true; },
      (input: ReturnType<typeof fixture>) => { input.release.assets[0].state = "pending"; },
      (input: ReturnType<typeof fixture>) => { input.manifest.platforms["windows-x86_64"].url = "https://example.test/update.exe"; },
      (input: ReturnType<typeof fixture>) => { input.manifest.platforms["windows-x86_64"].signature = "invalid"; },
      (input: ReturnType<typeof fixture>) => { input.publicKey = fixture().publicKey; },
    ];
    for (const mutate of invalid) {
      const input = fixture();
      mutate(input);
      expect(() => validateSiteUpdate(input)).toThrow();
    }
  });
});

async function publication() {
  vi.stubEnv("GITHUB_TRIGGERING_ACTOR", "maintainer");
  const root = await directory();
  for (const filename of ["index.html", "zh-CN/index.html", "analytics/index.html", "updates/latest.json", "vercel.json"]) {
    await mkdir(path.dirname(path.join(root, filename)), { recursive: true });
    await writeFile(path.join(root, filename), filename);
  }
  await writeFile(path.join(root, "sitemap.xml"), sitemapDocument(buildDate));
  const context = { eventName: "workflow_dispatch", ref: "refs/heads/master", actor: "maintainer", repo: { owner: "maintainer", repo: "sample-app" } };
  const latest = { data: { tag_name: "v0.0.1", draft: false, prerelease: false } };
  const getLatestRelease = vi.fn(async () => latest);
  const github = { rest: { repos: { getLatestRelease } } };
  const remote = await directory();
  execFileSync("git", ["init", "--bare", "--quiet", remote]);
  const git = (...args: string[]) => execFileSync("git", [
    "-c", "user.name=Fixture", "-c", "user.email=test@example.test", ...args,
  ], { cwd: remote, encoding: "utf8" }).trim();
  return { github, context, directory: root, tag: latest.data.tag_name, remote, git, latest, getLatestRelease };
}

async function seed(input: Awaited<ReturnType<typeof publication>>, sitemap = sitemapDocument(previousDate)) {
  const file = path.join(input.directory, "sitemap.xml");
  await writeFile(file, sitemap);
  input.git("--work-tree", input.directory, "-c", "core.autocrlf=false", "add", "--force", "--all");
  const sha = input.git("commit-tree", input.git("write-tree"), "-m", "Prior website");
  input.git("update-ref", "refs/heads/website", sha);
  await writeFile(file, sitemapDocument(buildDate));
  return sha;
}

describe("atomic website branch", { timeout: 30000 }, () => {
  it("publishes a complete snapshot with binary assets and drops obsolete files on the next push", async () => {
    const input = await publication();
    const obsolete = path.join(input.directory, "old.woff2");
    await writeFile(obsolete, "obsolete");
    const previous = await seed(input);
    await rm(obsolete);
    const binary = Buffer.from([0, 255, 13, 10, 128, 0]);
    await writeFile(path.join(input.directory, "new.woff2"), binary);
    const sha = await publishSite(input);
    expect(input.git("for-each-ref", "--format=%(refname)")).toBe("refs/heads/website");
    expect(input.git("rev-parse", "website")).toBe(sha);
    expect(input.git("rev-parse", "website^")).toBe(previous);
    expect(input.git("ls-tree", "--name-only", "website", "old.woff2")).toBe("");
    expect(execFileSync("git", ["show", "website:new.woff2"], { cwd: input.remote })).toEqual(binary);
  });

  it("preserves unchanged pages' lastmod in the published and local sitemaps", async () => {
    const input = await publication();
    await seed(input);
    await publishSite(input);
    const sitemap = await readFile(path.join(input.directory, "sitemap.xml"), "utf8");
    expect(sitemap).toBe(sitemapDocument(previousDate));
    expect(input.git("show", "website:sitemap.xml")).toBe(sitemap.trim());
  });

  it("updates only the changed language page's lastmod", async () => {
    const input = await publication();
    await seed(input);
    await writeFile(path.join(input.directory, "zh-CN/index.html"), "Updated translated product metadata and content");
    await publishSite(input);
    expect(sitemapEntries(input.git("show", "website:sitemap.xml"))
      .map((entry: { lastModified: string }) => entry.lastModified))
      .toEqual([previousDate.toISOString(), buildDate.toISOString()]);
  });

  it("uses build timestamps for the first publication and migration from an undated sitemap", async () => {
    const input = await publication();
    await publishSite(input);
    expect(input.git("show", "website:sitemap.xml")).toBe(sitemapDocument(buildDate).trim());

    const legacy = await publication();
    const undated = sitemapDocument(previousDate).replace(/<lastmod>[^<]+<\/lastmod>/g, "");
    await seed(legacy, undated);
    await publishSite(legacy);
    expect(legacy.git("show", "website:sitemap.xml")).toBe(sitemapDocument(buildDate).trim());
  });

  it("does not overwrite a concurrent website publication", async () => {
    const input = await publication();
    const previous = await seed(input);
    input.getLatestRelease.mockResolvedValueOnce(input.latest).mockImplementationOnce(async () => {
      const tree = input.git("rev-parse", previous + "^{tree}");
      const other = input.git("commit-tree", tree, "-p", previous, "-m", "Concurrent update");
      input.git("update-ref", "refs/heads/website", other);
      return input.latest;
    });
    await expect(publishSite(input)).rejects.toThrow();
    expect(input.git("log", "-1", "--format=%s", "website")).toBe("Concurrent update");
  });

  it("rejects hidden files before publishing the build directory", async () => {
    const input = await publication();
    await writeFile(path.join(input.directory, ".unexpected"), "hidden");
    await expect(publishSite(input)).rejects.toThrow("Invalid website asset");
    expect(input.git("for-each-ref")).toBe("");
  });

  it("does not publish a stale release or an upload interrupted by a newer release", async () => {
    for (const late of [false, true]) {
      const input = await publication();
      if (late) input.getLatestRelease.mockResolvedValueOnce(input.latest);
      input.getLatestRelease.mockResolvedValue({ data: { tag_name: "v0.0.2", draft: false, prerelease: false } });
      await expect(publishSite(input)).rejects.toThrow("latest public stable release");
      expect(input.git("for-each-ref")).toBe("");
    }
  });

  it.each([{ ref: "refs/heads/dev" }, { actor: "other" }])("rejects unauthorized publication from %j", async override => {
    const input = await publication();
    Object.assign(input.context, override);
    await expect(publishSite(input)).rejects.toThrow("Only the repository owner");
    expect(input.git("for-each-ref")).toBe("");
  });
});

describe("production website verification", () => {
  it("checks deployed HTML, the sitemap, analytics, and the exact JSON with a revalidation policy", async () => {
    const input = await publication();
    const routes: Record<string, string> = { "/": "index.html", "/zh-CN/": "zh-CN/index.html", "/analytics/": "analytics/index.html", "/updates/latest.json": "updates/latest.json", "/sitemap.xml": "sitemap.xml" };
    const request = async (url: URL) => new Response(await readFile(path.join(input.directory, routes[url.pathname])), {
      headers: { "content-type": url.pathname.endsWith(".json") ? "application/json" : "text/html", "cache-control": "no-cache, must-revalidate" },
    });
    await expect(verifySite({ baseUrl: "https://site.example.test/", directory: input.directory, request })).resolves.toBeUndefined();
    await expect(verifySite({ baseUrl: "https://site.example.test/", directory: input.directory,
      request: async (url: URL) => url.pathname === "/sitemap.xml" ? new Response("outdated sitemap") : request(url),
    })).rejects.toThrow("route sitemap.xml does not match");
    await expect(verifySite({ baseUrl: "https://site.example.test/", directory: input.directory, request: async () => new Response("outdated") })).rejects.toThrow("does not match");
  });
});
