import {
  access,
  cp,
  mkdir,
  readFile,
  rm
} from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(scriptDirectory, "..");
const releaseRoot = resolve(projectRoot, "release");
const manifestPath = resolve(projectRoot, "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const packageName = `Edge-Course-Subtitle-Sync-v${manifest.version}`;
const outputDirectory = resolve(releaseRoot, packageName);
const outputRelativePath = relative(releaseRoot, outputDirectory);

if (
  !outputRelativePath ||
  outputRelativePath.startsWith("..") ||
  isAbsolute(outputRelativePath)
) {
  throw new Error("安装包输出目录不在 release 目录内");
}

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(resolve(outputDirectory, "src"), { recursive: true });

await Promise.all([
  cp(manifestPath, resolve(outputDirectory, "manifest.json")),
  cp(resolve(projectRoot, "dist"), resolve(outputDirectory, "dist"), {
    recursive: true
  }),
  cp(
    resolve(projectRoot, "src", "content.js"),
    resolve(outputDirectory, "src", "content.js")
  ),
  cp(
    resolve(projectRoot, "src", "content.css"),
    resolve(outputDirectory, "src", "content.css")
  ),
  cp(
    resolve(projectRoot, "本地安装说明.md"),
    resolve(outputDirectory, "安装说明.md")
  )
]);

const requiredFiles = [
  "manifest.json",
  "dist/background.js",
  "dist/popup.html",
  "dist/ai-subtitle-tasks.html",
  "dist/offscreen.html",
  "src/content.js",
  "src/content.css",
  "安装说明.md"
];

for (const file of requiredFiles) {
  await access(resolve(outputDirectory, file));
}

console.log(`Prepared extension package: ${outputDirectory}`);
