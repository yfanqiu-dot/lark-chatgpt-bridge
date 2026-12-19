import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseDeploymentSpec, prepareDeployment, verifyDeployment } from './deployment';
import type { HostConfig } from './host';
import { inspectRelocationSource, type StateReference } from './state-relocation';

export interface DesktopObservation {
  desktopVersion: string;
  desktopExe: string;
  desktopSha256: string;
  codexSha256: string;
  expectedToolNames: string[];
}
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const hash = async (file: string) => sha(await readFile(file));
type Manifest = Awaited<ReturnType<typeof verifyDeployment>>['snapshot'];

// Offline only. The service's pinned digest is required even when Windows has
// removed the old package. Normal verification never receives an exception.
async function inspectUpgrade(source: StateReference, observed: DesktopObservation) {
  const bytes = await readFile(join(source.stage, 'manifest.json'));
  if (!isAbsolute(source.stage) || sha(bytes) !== source.manifestSha256) throw Error('Untrusted upgrade source');
  const prior: Manifest = JSON.parse(bytes.toString('utf8'));
  const spec = parseDeploymentSpec(prior.spec);
  if (prior.version !== 1 || spec.scope !== 'registered-topics' || !prior.bindings.length ||
      prior.backupFiles.length !== 3) throw Error('Incomplete upgrade source');
  const backup = async (name: string) => {
    const data = await readFile(join(source.stage, name));
    if (sha(data) !== prior.backupFiles.find(f => f.path === name)?.sha256) throw Error('Upgrade backup changed');
    return JSON.parse(data.toString('utf8'));
  };
  const host: HostConfig = await backup('host.json');
  await backup('topics.json');
  await backup('legacy-launch.json');
  const retained = new Set([spec.hostConfigFile, spec.topicConfigFile, ...spec.artifactFiles,
    spec.legacy.executable, spec.legacy.entryPoint, ...spec.legacy.configFiles]);
  const pinned = new Map(prior.files.map(f => [f.path, f.sha256]));
  if (pinned.size !== retained.size + 2 || pinned.size !== prior.files.length ||
      !pinned.has(host.desktopExe) || pinned.get(host.codexBinary) !== host.codexSha256 ||
      !isAbsolute(host.desktopExe) || !isAbsolute(host.codexBinary) || host.desktopExe === host.codexBinary ||
      retained.has(host.desktopExe) || retained.has(host.codexBinary)) throw Error('Incomplete upgrade proofs');
  for (const file of retained) {
    if (await hash(file) !== pinned.get(file)) throw Error('Retained deployment file changed');
  }
  for (const file of [host.desktopExe, host.codexBinary]) {
    try { if (await hash(file) !== pinned.get(file)) throw Error('Original binary changed in place'); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  }
  const desktopExe = await realpath(observed.desktopExe);
  const codexBinary = join(dirname(desktopExe), 'resources', 'codex.exe');
  const desktopVersion = /[\\/]OpenAI\.Codex_(\d+\.\d+\.\d+\.\d+)_x64__2p2nqsd0c76g0[\\/]app[\\/]ChatGPT\.exe$/i.exec(desktopExe)?.[1];
  if (!desktopVersion || desktopVersion !== observed.desktopVersion || desktopVersion === host.desktopVersion ||
      desktopExe !== observed.desktopExe || relative(codexBinary, await realpath(codexBinary)) ||
      await hash(desktopExe) !== observed.desktopSha256 || await hash(codexBinary) !== observed.codexSha256) {
    throw Error('Desktop package does not match observation');
  }
  const next = parseDeploymentSpec({ ...spec, expectedToolNames: observed.expectedToolNames });
  const report = {
    sourceSha256: source.manifestSha256, previousVersion: host.desktopVersion,
    desktopVersion, desktopSha256: observed.desktopSha256, codexSha256: observed.codexSha256,
    catalogSha256: sha(JSON.stringify(next.expectedToolNames)), toolCount: next.expectedToolNames.length,
    added: next.expectedToolNames.filter(n => !spec.expectedToolNames.includes(n)),
    removed: spec.expectedToolNames.filter(n => !next.expectedToolNames.includes(n)),
    retainedFiles: retained.size, originalBindings: prior.bindings.length,
  };
  const review = { ...report, reviewSha256: sha(JSON.stringify({ report, desktopExe, codexBinary })) };
  return { prior, next, review, pinned, host: { ...host, desktopVersion, desktopExe, codexBinary, codexSha256: observed.codexSha256 } };
}

export async function reviewDesktopUpgrade(source: StateReference, observed: DesktopObservation) {
  return (await inspectUpgrade(source, observed)).review;
}

// Supply the digest from a separately reviewed protocol and catalog comparison.
// No service, pointer, task, ledger or connection is created or replaced.
export async function prepareDesktopUpgrade(source: StateReference, observed: DesktopObservation, reviewSha256: string, directory: string) {
  const { prior, next, review, host, pinned } = await inspectUpgrade(source, observed);
  if (review.reviewSha256 !== reviewSha256) throw Error('Desktop upgrade review changed');
  if (!isAbsolute(directory) || directory !== resolve(directory) || relative(dirname(directory), await realpath(dirname(directory)))) {
    throw Error('Use an independent upgrade directory');
  }
  for (const parent of [source.stage, host.projectRoot, dirname(host.connectionFile), dirname(next.topicConfigFile),
    ...host.topicProjects?.map(p => p.projectRoot) ?? []]) {
    const path = relative(parent, directory);
    if (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)) throw Error('Upgrade directory overlaps source');
  }
  await mkdir(directory, { mode: 0o700 });
  const hostConfigFile = join(directory, 'host.json'), stage = join(directory, 'stage');
  const config = JSON.stringify(host, null, 2) + '\n';
  await writeFile(hostConfigFile, config, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  const snapshot = await prepareDeployment({ ...next, hostConfigFile }, stage);
  const expected = new Map(pinned);
  expected.set(hostConfigFile, sha(config));
  expected.set(host.desktopExe, review.desktopSha256);
  expected.set(host.codexBinary, review.codexSha256);
  if (snapshot.files.some(f => expected.get(f.path) !== f.sha256) ||
      prior.bindings.some(b => !snapshot.bindings.some(n => JSON.stringify(n) === JSON.stringify(b)))) {
    throw Error('Upgrade changed retained files or bindings');
  }
  const manifest = await readFile(join(stage, 'manifest.json'));
  if (JSON.stringify(snapshot) !== JSON.stringify(JSON.parse(manifest.toString('utf8')))) throw Error('Upgrade manifest changed');
  const target = { stage, manifestSha256: sha(manifest) };
  const state = await inspectRelocationSource(target);
  if ((await reviewDesktopUpgrade(source, observed)).reviewSha256 !== reviewSha256) throw Error('Upgrade source changed');
  return { target, stateDigest: state.digest, bindings: snapshot.bindings.length, retired: state.retired, servicesChanged: false };
}
