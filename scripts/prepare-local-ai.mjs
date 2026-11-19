// Pinned, checksum-verified llama.cpp runtime. Models are downloaded by the app separately.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile, chmod } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = 'b12532';
const sha256 = 'e3162c7d47e796435bcdef4ca348c56f4a315eebefc90109ca15d40e1d136ca8';
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Bundled local AI currently supports macOS Apple Silicon.');
const destination = path.join(root, 'src-tauri/runtime');
const manifest = path.join(destination, 'runtime.json');
try {
  const saved = JSON.parse(await readFile(manifest, 'utf8'));
  if (saved.version === version && saved.archiveSha256 === sha256 && Object.keys(saved.files).length > 3) {
    let valid = true;
    for (const [file, digest] of Object.entries(saved.files)) {
      if (path.basename(file) !== file || createHash('sha256').update(await readFile(path.join(destination, file))).digest('hex') !== digest) valid = false;
    }
    if (valid) process.exit(0);
  }
} catch { /* Prepare a missing or damaged runtime. */ }
const temporary = await mkdtemp(path.join(os.tmpdir(), 'notesdive-runtime-'));
try {
  const archive = path.join(temporary, 'runtime.tar.gz');
  execFileSync('curl', ['--fail', '--location', '--retry', '2', '--proto', '=https', `https://github.com/ggml-org/llama.cpp/releases/download/${version}/llama-${version}-bin-macos-arm64.tar.gz`, '-o', archive], { stdio: 'inherit' });
  if (createHash('sha256').update(await readFile(archive)).digest('hex') !== sha256) throw new Error('llama.cpp archive checksum mismatch');
  execFileSync('tar', ['-xzf', archive, '-C', temporary]);
  const source = path.join(temporary, `llama-${version}`);
  await mkdir(destination, { recursive: true });
  const files = {};
  for (const file of await readdir(source)) {
    if (file !== 'llama-server' && !file.endsWith('.dylib') && file !== 'LICENSE') continue;
    await copyFile(path.join(source, file), path.join(destination, file));
    if (file !== 'LICENSE') await chmod(path.join(destination, file), 0o755);
    files[file] = createHash('sha256').update(await readFile(path.join(destination, file))).digest('hex');
  }
  if (!files['llama-server']) throw new Error('llama-server is missing');
  // The main app build signs the nested runtime and its libraries.
  await writeFile(manifest, JSON.stringify({ version, archiveSha256: sha256, files }, null, 2) + '\n');
  console.log(`Prepared bundled llama.cpp ${version}`);
} finally { await rm(temporary, { recursive: true, force: true }); }
