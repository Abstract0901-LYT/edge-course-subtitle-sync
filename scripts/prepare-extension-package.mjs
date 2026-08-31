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
const packageJson = JSON.parse(
  await readFile(resolve(projectRoot, "package.json"), "utf8")
);

// 安装包目录名和安装说明都来自 manifest 的版本号，两个文件必须一致。
if (manifest.version !== packageJson.version) {
  throw new Error(
    `版本号不一致：manifest.json 是 ${manifest.version}，package.json 是 ${packageJson.version}`
  );
}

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
  // 内容脚本的样式表不需要打包，manifest 直接引用它的源文件。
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
  "dist/content.js",
  "dist/popup.html",
  "dist/ai-subtitle-tasks.html",
  "dist/offscreen.html",
  "src/content.css",
  "安装说明.md"
];

for (const file of requiredFiles) {
  await access(resolve(outputDirectory, file));
}

console.log(`Prepared extension package: ${outputDirectory}`);
