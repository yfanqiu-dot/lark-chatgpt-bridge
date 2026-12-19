import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pendingApprovalChats, prepareDeployment, verifyDeployment } from './deployment';
import { parseTopicConfig, TopicRegistry, validateTopicScope, type TopicConfig } from './topics';
import { intakePath } from './topic-intake';
import { syncPath } from './sync-journal';

// Offline only. The operator must separately prove exclusive access and a stopped
// consumer. This module never switches services, restores a ledger or sends input.
export interface StateReference { stage: string; manifestSha256: string }
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const serialize = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
const inside = (parent: string, path: string) => {
  const rel = relative(parent, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
};

async function checkFile(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || relative(resolve(path), await realpath(path))) {
    throw new Error('Expected an independent regular state file');
  }
}

export async function inspectRelocationSource(ref: StateReference) {
  const manifest = join(ref.stage, 'manifest.json');
  const checkManifest = async () => {
    if (!isAbsolute(ref.stage) || sha(await readFile(manifest)) !== ref.manifestSha256) {
      throw new Error('Untrusted relocation source');
    }
  };
  await checkManifest();
  const { snapshot, host, topics, ledgers } = await verifyDeployment(ref.stage);
  if (snapshot.spec.scope !== 'registered-topics' || !topics.existing || !topics.directControl || host.desktopQuitPolicy) {
    throw new Error('Expected a registered source stage with group and DM');
  }
  const file = topics.registryFile;
  for (const marker of [file + '.lock', file + '.stop', topics.connectionFile, topics.connectionFile + '.lock']) {
    try { await lstat(marker); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    throw new Error('State ownership or stop marker present');
  }
  const registry = new TopicRegistry(file);
  await registry.load(true);
  const rows = registry.all();
  if (rows.some(r => r.stage !== 'active') || rows.length + 2 !== ledgers.length) {
    throw new Error('Incomplete topic provisioning');
  }
  // This migration expects both journals. An absent file must not silently
  // become an empty journal or make a retired topic visible again.
  const files = new Map([
    ['topics-registry.json', file],
    ['topics-registry.json.retired.json', file + '.retired.json'],
    ['topics-registry.json.approvals.json', file + '.approvals.json'],
    ['entry-ledger.json', topics.existing.stateFile],
    ['direct-control-ledger.json', topics.directControl.stateFile],
  ]);
  const names = new Set(rows.map(r => r.chatId + '.json'));
  const actual = await readdir(topics.stateDir);
  if (names.size !== actual.length || actual.some(n => !names.has(n))) throw new Error('Unexpected ledger inventory');
  for (const name of [...names].sort()) files.set('ledgers/' + name, join(topics.stateDir, name));
  for (const ledger of ledgers.filter(l=>l.intake).sort((a,b)=>a.binding.chatId.localeCompare(b.binding.chatId))) {
    if (ledger.intake!.pending) throw Error('Outstanding intake work');
    const path=intakePath(file,ledger.binding.chatId);
    if (sha(await readFile(path))!==ledger.intake!.sha256) throw Error('Intake changed during inspection');
    files.set(intakePath('topics-registry.json',ledger.binding.chatId),path);
  }
  for (const ledger of ledgers.filter(l=>l.sync).sort((a,b)=>a.binding.chatId.localeCompare(b.binding.chatId))) {
    if (ledger.sync!.pending) throw Error('Outstanding desktop share');
    const path=syncPath(file,ledger.binding.chatId);
    if (sha(await readFile(path))!==ledger.sync!.sha256) throw Error('Desktop sharing changed during inspection');
    files.set(syncPath('topics-registry.json',ledger.binding.chatId),path);
  }
  if (new Set(files.values()).size !== files.size) throw new Error('Overlapping state files');
  const hashes = new Map<string, string>();
  for (const [name, path] of files) {
    await checkFile(path);
    hashes.set(name, sha(await readFile(path)));
  }
  const retired = rows.length - (await registry.visible()).length;
  // The journal keeps absolute evidence references. They must still resolve
  // independently of the directories being retired.
  const retirement = JSON.parse(await readFile(file + '.retired.json', 'utf8'));
  for (const entry of retirement.topics) {
    const proof = await realpath(entry.evidenceFile);
    if (!(await lstat(proof)).isFile() || inside(dirname(file), proof) || inside(dirname(topics.connectionFile), proof)) {
      throw new Error('Retirement evidence depends on the old state directory');
    }
  }
  if ((await pendingApprovalChats(topics)).length) throw new Error('Approval still pending');
  for (const ledger of ledgers) {
    const c = ledger.counts;
    if (c.queued || c.running || c.submitting || c.uncertain || ledger.savedResultsPending) {
      throw new Error('Outstanding ledger work');
    }
    if (sha(await readFile(ledger.file)) !== ledger.sha256) throw new Error('Ledger changed during inspection');
  }
  await checkManifest();
  const digest = sha(JSON.stringify([...hashes]));
  return { host, topics, spec: snapshot.spec, files, hashes, digest, retired };
}

// Rerun immediately before any handoff or fallback. Once either side has new
// business data the old copy must no longer be used as an interchangeable store.
export async function verifyStateParity(source: StateReference, target: StateReference, expected: string,
  change?:{experience:TopicConfig['experience']}) {
  const a = await inspectRelocationSource(source), b = await inspectRelocationSource(target);
  if (a.digest !== expected || b.digest !== expected) throw new Error('State diverged; preserve both copies');
  const layout = relocatedConfig(a, dirname(target.stage));
  if(change) replaceExperience(layout.topics,change.experience);
  if (JSON.stringify(layout.host) !== JSON.stringify(b.host) || JSON.stringify(layout.topics) !== JSON.stringify(b.topics)
      || JSON.stringify(layout.spec) !== JSON.stringify(b.spec)) throw new Error('Configuration changed outside relocation');
}

function replaceExperience(topics:TopicConfig,experience:TopicConfig['experience']) {
  if(experience) topics.experience=experience;
  else delete topics.experience;
}

// A complete replacement list makes removals explicit. Package, app, owner,
// project and native thread bindings always come from the trusted source.
export async function prepareExperienceStage(raw:unknown,directory:string) {
  const request=raw as {source:StateReference;bindings:unknown[]};
  if(!request || !Array.isArray(request.bindings) || !request.source ||
    Object.keys(request).some(k=>!['source','bindings'].includes(k)) ||
    Object.keys(request.source).some(k=>!['stage','manifestSha256'].includes(k)) ||
    typeof request.source.stage!=='string' || !/^[a-f0-9]{64}$/.test(request.source.manifestSha256))
    throw Error('Invalid experience preparation request');
  return stageCopy(request.source,directory,request.bindings);
}

function relocatedConfig(source: Awaited<ReturnType<typeof inspectRelocationSource>>, root: string) {
  const state = join(root, 'state'), connectionFile = join(root, 'runtime', 'connection.json');
  const registryFile = join(state, 'topics-registry.json');
  const host = { ...source.host, connectionFile, topicRegistryFile: registryFile };
  const topics = { ...source.topics, connectionFile, registryFile, stateDir: join(state, 'ledgers'),
    existing: { ...source.topics.existing!, stateFile: join(state, 'entry-ledger.json') },
    directControl: { ...source.topics.directControl!, stateFile: join(state, 'direct-control-ledger.json') } };
  const spec = { ...source.spec, hostConfigFile: join(root, 'config', 'host.json'), topicConfigFile: join(root, 'config', 'topics.json') };
  return { host, topics, spec };
}

/** Prepare a new private directory, never overwrite a target or copy runtime proofs.
 * A partial directory without a returned, validated reference is not deployable. */
export async function prepareStateRelocation(source: StateReference, directory: string) {
  return stageCopy(source,directory);
}

async function stageCopy(source:StateReference,directory:string,bindings?:unknown[]) {
  if (!isAbsolute(directory)) throw new Error('Expected an absolute destination');
  const original = await inspectRelocationSource(source);
  const root = resolve(directory);
  if (relative(dirname(root), await realpath(dirname(root))) ||
      [source.stage, ...original.topics.projects.map(p => p.projectRoot),
        ...[...original.files.values()].map(p => dirname(p))].some(p => inside(p, root))) {
    throw new Error('Choose an independent private destination');
  }
  const { host, topics, spec } = relocatedConfig(original, root);
  if(bindings) {
    const parsed=parseTopicConfig({...topics,experience:{version:1,bindings}});
    const registry=new TopicRegistry(original.topics.registryFile);
    await registry.load(true);
    validateTopicScope(parsed,await registry.visible());
    replaceExperience(topics,bindings.length?parsed.experience:undefined);
  }
  for (const folder of [root, join(root, 'config'), join(root, 'runtime'), join(root, 'state'), topics.stateDir]) {
    await mkdir(folder, { mode: 0o700 });
  }
  for (const [name, path] of original.files) {
    const bytes = await readFile(path);
    if (sha(bytes) !== original.hashes.get(name)) throw new Error('State changed during relocation');
    await writeFile(join(root, 'state', name), bytes, { flag: 'wx', mode: 0o600 });
  }
  await writeFile(spec.hostConfigFile, serialize(host), { flag: 'wx', mode: 0o600 });
  await writeFile(spec.topicConfigFile, serialize(topics), { flag: 'wx', mode: 0o600 });
  const stage = join(root, 'stage');
  await prepareDeployment(spec, stage);
  const target = { stage, manifestSha256: sha(await readFile(join(stage, 'manifest.json'))) };
  await verifyStateParity(source, target, original.digest,bindings?{experience:topics.experience}:undefined);
  return { target, stateDigest: original.digest, files: original.files.size, retired: original.retired, servicesChanged: false };
}
