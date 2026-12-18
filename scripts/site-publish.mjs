import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import path from "node:path";
import { assertReleaseOwner, releaseAssets, validateUpdaterSignature } from "./release-github.mjs";
import { parseReleaseTag } from "./release-version.mjs";
import { sitemapEntries, validSitemapDate, validateSiteSitemap } from "./site-document.mjs";

export const WEBSITE_BRANCH = "website";

export function validateSiteUpdate({ release, manifest, publicKey, repository, tag }) {
  const version = parseReleaseTag(tag);
  if (release.tag_name !== tag || release.draft !== false || release.prerelease !== false
    || manifest.version !== version || !Number.isFinite(Date.parse(manifest.pub_date))
    || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new Error("Website updates must describe the selected public stable release.");
  }
  const targets = releaseAssets(tag);
  const expectedNames = ["latest.json", ...targets.flatMap((target) => [
    target.name, `${target.name}.sig`, ...(target.installer ? [target.installer] : []),
  ])];
  for (const name of expectedNames) {
    const assets = release.assets.filter((asset) => asset.name === name);
    if (assets.length !== 1 || assets[0].state !== "uploaded" || !(assets[0].size > 0)) {
      throw new Error(`The public release is missing a complete asset: ${name}.`);
    }
  }
  if (!manifest.platforms || Object.keys(manifest.platforms).length !== targets.length) {
    throw new Error("The website update manifest has unexpected platforms.");
  }
  for (const target of targets) {
    const update = manifest.platforms[target.platform];
    const expected = `https://github.com/${repository}/releases/download/${tag}/${target.name}`;
    if (!update || update.url !== expected
      || release.assets.find((asset) => asset.name === target.name).browser_download_url !== expected) {
      throw new Error(`Unexpected website update address for ${target.platform}.`);
    }
    validateUpdaterSignature(update.signature ?? "", { version, publicKey });
  }
}

export async function prepareSiteUpdate({ directory, release, manifestBytes, publicKey, repository, tag }) {
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  validateSiteUpdate({ release, manifest, publicKey, repository, tag });
  await mkdir(path.join(directory, "updates"), { recursive: true });
  await writeFile(path.join(directory, "updates/latest.json"), manifestBytes);
  await writeFile(path.join(directory, "vercel.json"), await readFile(new URL("../vercel.json", import.meta.url)));
}

async function siteFiles(directory, prefix = "") {
  const files = [];
  for (const entry of await readdir(path.join(directory, prefix), { withFileTypes: true })) {
    const filename = path.posix.join(prefix, entry.name);
    if (entry.isSymbolicLink() || entry.name.startsWith(".")) throw new Error(`Invalid website asset: ${filename}.`);
    if (entry.isDirectory()) files.push(...await siteFiles(directory, filename));
    else if (entry.isFile()) files.push(filename);
  }
  return files.sort();
}

const run = promisify(execFile);

async function preserveSitemapDates(git, previous, sitemap) {
  if (!(await git("ls-tree", "--name-only", previous, "--", "sitemap.xml"))) return sitemap;
  const published = await git("show", `${previous}:sitemap.xml`);
  const dates = new Map(sitemapEntries(published).map(entry => [entry.location, entry.lastModified]));
  const changed = new Set((await git("diff", "--cached", "--no-renames", "--name-only", previous)).split("\n"));
  for (const entry of sitemapEntries(sitemap)) {
    const lastModified = dates.get(entry.location);
    const filename = `${new URL(entry.location).pathname.slice(1)}index.html`;
    if (validSitemapDate(lastModified) && !changed.has(filename)) {
      sitemap = sitemap.replace(entry.xml, entry.xml.replace(/<lastmod>[^<]+<\/lastmod>/, `<lastmod>${lastModified}</lastmod>`));
    }
  }
  return sitemap;
}

export async function publishSite({
  github, context, directory, tag,
  remote = `https://github.com/${context.repo.owner}/${context.repo.repo}.git`,
}) {
  assertReleaseOwner({
    eventName: context.eventName, ref: context.ref, actor: context.actor,
    triggeringActor: process.env.GITHUB_TRIGGERING_ACTOR, owner: context.repo.owner,
  });
  parseReleaseTag(tag);
  const assertLatest = async () => {
    const { data: latest } = await github.rest.repos.getLatestRelease(context.repo);
    if (latest.tag_name !== tag || latest.draft || latest.prerelease) {
      throw new Error("Only the latest public stable release may update the website.");
    }
  };
  await assertLatest();
  const files = await siteFiles(directory);
  for (const required of ["index.html", "zh-CN/index.html", "analytics/index.html", "updates/latest.json", "vercel.json", "sitemap.xml"]) {
    if (!files.includes(required)) throw new Error(`Missing website asset: ${required}.`);
  }
  const sitemap = await readFile(path.join(directory, "sitemap.xml"), "utf8");
  const violations = validateSiteSitemap(sitemap);
  if (violations.length) throw new Error(violations.join("\n"));

  // Ship one Git pack instead of making a write request per asset. A fresh index
  // contains only this build, so removed assets disappear without touching the checkout.
  const staging = await mkdtemp(path.join(tmpdir(), "website-publish-"));
  try {
    await run("git", ["init", "--quiet", staging]);
    const git = async (...args) => {
      const { stdout } = await run("git", [
        `--git-dir=${path.join(staging, ".git")}`, `--work-tree=${path.resolve(directory)}`,
        "-c", "core.autocrlf=false", "-c", "core.filemode=false",
        "-c", "credential.helper=", "-c", "credential.https://github.com.helper=!gh auth git-credential",
        ...args,
      ], { cwd: directory, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
      return stdout.trim();
    };
    const ref = `refs/heads/${WEBSITE_BRANCH}`;
    const [previous] = (await git("ls-remote", "--refs", remote, ref)).split("\t");
    await git("add", "--force", "--all", "--", ".");
    if (previous) {
      await git("fetch", "--quiet", "--no-tags", "--depth=1", remote, previous);
      const updated = await preserveSitemapDates(git, previous, sitemap);
      if (updated !== sitemap) {
        await writeFile(path.join(directory, "sitemap.xml"), updated);
        await git("add", "--force", "--", "sitemap.xml");
      }
    }
    const tree = await git("write-tree");
    const sha = await git(
      "-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "commit-tree", tree, ...(previous ? ["-p", previous] : []), "-m", `chore(site): publish ${tag}`,
    );
    await assertLatest();
    await git("push", remote, `${sha}:${ref}`);
    return sha;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
