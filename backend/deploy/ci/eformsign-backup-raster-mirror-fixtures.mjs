import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { prepareRasterArchive, publishRasterArchive } from '../eformsign-backup/raster-mirror.mjs';

const raw = (name) => Buffer.from('%PDF-1.7\nsynthetic signed ' + name);
const image = (source) => Buffer.concat([Buffer.from('%PDF-1.7\nimage\0\xff', 'latin1'), Buffer.from(sha(source), 'hex')]);
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');

async function assertRenderHandle(outputPath, outputHandle, empty = false) {
    assert.ok(outputHandle, 'the mirror must supply the caller-owned descriptor');
    const file = await fs.lstat(outputPath);
    const opened = await outputHandle.stat();
    assert.ok(file.isFile());
    assert.deepEqual([opened.dev, opened.ino, opened.nlink], [file.dev, file.ino, 1]);
    assert.deepEqual([file.nlink, file.mode & 0o777, file.uid], [1, 0o600, process.getuid()]);
    if (empty) assert.equal(file.size, 0);
    assert.deepEqual(await fs.readdir(dirname(outputPath)), ['output.pdf']);
}

async function writeRender(outputPath, outputHandle, bytes) {
    await assertRenderHandle(outputPath, outputHandle, true);
    assert.equal((await outputHandle.write(bytes, 0, bytes.length, 0)).bytesWritten, bytes.length);
    await outputHandle.sync();
    await assertRenderHandle(outputPath, outputHandle);
}

const localRcloneFlags = [
    '--retries', '1', '--low-level-retries', '2', '--contimeout', '10s', '--timeout', '45s',
    '--log-level', 'ERROR', '--log-file=', '--drive-skip-dangling-shortcuts=false',
    '--drive-use-trash=true', '--local-unicode-normalization=false', '--links=true', '--copy-links=false',
    '--drive-skip-shortcuts=true',
];

const fake = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.join(__dirname, 'drive');
const controlPath = path.join(__dirname, 'control.json');
const control = JSON.parse(fs.readFileSync(controlPath));
const [command, ...args] = process.argv.slice(2);
const stop = () => { console.error('private stderr test marker'); process.exit(4); };
const at = args.indexOf('--');
const operands = args.slice(at + 1);
const flags = args.slice(0, at);
const common = ${JSON.stringify(localRcloneFlags)};
const expected = {
    listremotes: [['--long']],
    lsjson: [[], ['--stat'], ['--hash-type', 'MD5'], ['--recursive', '--hash-type', 'MD5']],
    cat: [[]],
    copyto: [['--ignore-times']],
    deletefile: [[]],
};
const valid = Object.hasOwn(expected, command) && expected[command].some((specific) =>
    JSON.stringify(flags) === JSON.stringify(specific.concat(common)));
const operandCount = command === 'listremotes' ? 0 : command === 'copyto' ? 2 : 1;
if (at < 0 || !valid || operands.length !== operandCount) stop();
function getKey(operand) {
    if (!operand.startsWith('fake:')) stop();
    const key = operand.slice(5);
    if (key.startsWith('/') || key.split('/').includes('..')) stop();
    return key;
}
const key = command === 'listremotes' ? null : getKey(operands.at(-1));
let locked = false;
try { fs.fstatSync(3); locked = fs.readlinkSync('/proc/self/fd/3') === path.join(__dirname, 'lock'); } catch {}
const hash = (bytes, kind = 'sha256') => crypto.createHash(kind).update(bytes).digest('hex');
const input = command === 'copyto' ? fs.readFileSync(operands[0]) : null;
fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify({ command, key, locked, sha: input && hash(input), flags }) + '\n');
if (command === 'listremotes') {
    process.stdout.write('fake: local\n');
    process.exit(0);
}
const file = path.join(root, key);
function info(key, relative) {
    const full = path.join(root, key);
    const stat = fs.lstatSync(full);
    const isDir = stat.isDirectory();
    const md5 = flags.includes('--hash-type') && !isDir && !control.noHashes && hash(fs.readFileSync(full), 'md5');
    return {
        Name: path.basename(relative), Path: relative, IsDir: isDir, Size: isDir ? -1 : stat.size,
        ...(control.noMtime ? {} : { ModTime: stat.mtime.toISOString() }),
        ...(control.noIds ? {} : { ID: control.ids?.[key] ?? 'id:' + key }),
        ...(md5
            ? { Hashes: control.hashes === undefined ? { md5 } : JSON.parse(control.hashes.replaceAll('DIGEST', md5)) } : {}),
    };
}
function list(base, prefix = '') {
    return fs.readdirSync(path.join(root, base, prefix)).flatMap((name) => {
        const relative = prefix ? prefix + '/' + name : name;
        const key = base ? base + '/' + relative : relative;
        const entry = info(key, relative);
        const records = control.duplicate === key ? [entry, { ...entry, ID: 'duplicate' }] : [entry];
        return entry.IsDir && flags.includes('--recursive') ? records.concat(list(base, relative)) : records;
    });
}
if (command === 'lsjson') {
    if (control.listFail || !fs.existsSync(file)) stop();
    const result = flags.includes('--stat') ? info(key, key) : list(key);
    process.stdout.write(JSON.stringify(result));
    if (control.warnOnRecursiveList && flags.includes('--recursive')) {
        if (!result.length) stop();
        process.stderr.write('ERROR : QA-synthetic-customer.pdf: incomplete listing\n');
    }
} else if (command === 'cat') {
    if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) stop();
    process.stdout.write(fs.readFileSync(file));
} else {
    if (control.failBefore === command) stop();
    if (command === 'copyto') {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, input);
        const source = fs.statSync(operands[0]);
        if (!control.resetMtimeOnCopy) fs.utimesSync(file, source.atime, source.mtime);
        if (control.changeIdOnCopy) {
            control.ids = { ...control.ids, [key]: 'replacement-id' };
            fs.writeFileSync(controlPath, JSON.stringify(control));
        }
        if (control.duplicateOnCopy) {
            control.duplicate = key;
            fs.writeFileSync(controlPath, JSON.stringify(control));
        }
    } else {
        fs.unlinkSync(file);
    }
    if (control.failAfter === command) stop();
}
`;

async function put(root, name, bytes) {
    const path = join(root, name);
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, bytes);
    return path;
}

async function fixture(t, { localOnly = false, defaultOriginals = false } = {}) {
    const root = await fs.mkdtemp(join(tmpdir(), 'raster-mirror-test-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const settings = {
        archiveDir: join(root, 'visible'),
        stateDir: join(root, 'state'),
        ...(!defaultOriginals && { originalArchiveDir: join(root, 'separate-private') }),
        ...(!localOnly && { rcloneRemote: 'fake:archive', rcloneBin: join(root, 'rclone') }),
    };
    const original = settings.originalArchiveDir ?? settings.archiveDir + '.originals';
    const remote = join(root, 'drive', 'archive');
    await fs.mkdir(settings.archiveDir);
    await fs.mkdir(remote, { recursive: true });
    await fs.writeFile(join(root, 'rclone'), fake, { mode: 0o700 });
    const control = (options) => fs.writeFile(join(root, 'control.json'), JSON.stringify(options));
    await control({});
    const calls = async () => (await fs.readFile(join(root, 'calls.jsonl'), 'utf8').catch(() => ''))
        .trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const renders = [];
    const renderRasterPdf = async ({ sourcePath, outputPath, outputHandle, lockFd }) => {
        const source = await fs.readFile(sourcePath);
        renders.push({ sha: sha(source), lockFd });
        await writeRender(outputPath, outputHandle, image(source));
    };
    const publish = (options) => publishRasterArchive(settings, { renderRasterPdf, ...options });
    return { root, settings, original, remote, control, calls, renders, renderRasterPdf, publish };
}

const manifestPath = (f) => join(f.settings.stateDir, 'raster-mirror', 'manifest.json');
const readManifest = async (f) => JSON.parse(await fs.readFile(manifestPath(f), 'utf8'));
const blobPath = (f, bytes) => join(f.settings.stateDir, 'raster-mirror', 'original-blobs', sha(bytes) + '.pdf');
const mutations = async (f) => (await f.calls()).filter(({ command }) => command === 'copyto' || command === 'deletefile');
const absent = (path) => assert.rejects(fs.lstat(path), { code: 'ENOENT' });

async function seed(f, name, bytes) {
    await put(f.settings.archiveDir, name, bytes);
    await put(f.remote, name, bytes);
    await prepareRasterArchive(f.settings);
}

async function movePrivate(f, from, to) {
    await fs.mkdir(dirname(join(f.original, to)), { recursive: true, mode: 0o700 });
    await fs.rename(join(f.original, from), join(f.original, to));
}

async function treeSnapshot(root) {
    const paths = (await fs.readdir(root, { recursive: true })).sort();
    return Promise.all(['.', ...paths].map(async (path) => {
        const full = join(root, path);
        const { ino, mode, mtimeNs, ctimeNs } = await fs.lstat(full, { bigint: true });
        return { path, ino, mode, mtimeNs, ctimeNs, bytes: (mode & 0o170000n) === 0o100000n ? await fs.readFile(full) : null };
    }));
}

const systemRclone = '/usr/bin/rclone';
async function useLocalRclone(f) {
    const config = await put(f.root, 'rclone.conf', '[sandbox]\ntype = local\n');
    const wrapper = `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const delimiter = args.indexOf('--');
appendFileSync(${JSON.stringify(join(f.root, 'calls.jsonl'))}, JSON.stringify({
    command: args[0], flags: args.slice(1, delimiter), operands: args.slice(delimiter + 1),
}) + '\\n');
const result = spawnSync(${JSON.stringify(systemRclone)}, args, {
    cwd: ${JSON.stringify(join(f.root, 'drive'))}, stdio: 'inherit',
    env: { PATH: '/usr/bin:/bin', RCLONE_CONFIG: ${JSON.stringify(config)} },
});
process.exit(result.status ?? 1);
`;
    await fs.writeFile(f.settings.rcloneBin, wrapper);
    f.settings.rcloneRemote = 'sandbox:archive';
}

const crashProgram = `
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { prepareRasterArchive, publishRasterArchive, rollbackRasterArchive } from
    ${JSON.stringify(new URL('../eformsign-backup/raster-mirror.mjs', import.meta.url).href)};
const { settings, point, action, root } = JSON.parse(process.argv[1]);
const kill = () => process.kill(process.pid, 'SIGKILL');
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');
const image = ${image.toString()};
${assertRenderHandle.toString()}
${writeRender.toString()}
const lock = await fs.open(join(root, 'lock'), 'r');
const prototype = Object.getPrototypeOf(lock);
const pathOf = (handle) => fs.readlink('/proc/self/fd/' + handle.fd);
const rename = fs.rename;
fs.rename = async (from, to) => {
    if (point === 'public-ready' && basename(from) === 'payload.tmp') kill();
    if (point === 'render-empty' && basename(to) === 'manifest.json') {
        const state = JSON.parse(await fs.readFile(from, 'utf8'));
        if (state.renderStage?.phase === 'prepared') kill();
    }
    await rename(from, to);
    if (point === 'render-promoted' && basename(from).startsWith('.render-')) {
        const parent = await fs.open(dirname(to), 'r');
        await parent.sync();
        await parent.close();
        kill();
    }
};
const unlink = fs.unlink;
fs.unlink = async (path) => {
    await unlink(path);
    if ((point === 'public-unlinked' && basename(path) === 'payload.tmp')
        || (point === 'render-unlinked' && basename(path) === 'output.pdf')) kill();
};
const rmdir = fs.rmdir;
fs.rmdir = async (path) => {
    await rmdir(path);
    if (point === 'public-dir-removed' && basename(path).startsWith('.raster-mirror-')) kill();
};
const write = prototype.write;
prototype.write = async function (...args) {
    const [bytes, offset, length, position] = args;
    if (['public-partial', 'public-complete'].includes(point) && basename(await pathOf(this)) === 'payload.tmp') {
        const count = point === 'public-partial' ? Math.floor(length / 2) : length;
        assert.ok(count > 0);
        assert.equal((await write.call(this, bytes, offset, count, position)).bytesWritten, count);
        await this.sync();
        kill();
    }
    return write.apply(this, args);
};
syncBuiltinESMExports();
const options = {
    lockFd: lock.fd, gsBin: 'synthetic-gs', qpdfBin: 'synthetic-qpdf',
    async renderRasterPdf({ sourcePath, outputPath, outputHandle, lockFd, gsBin, qpdfBin }) {
        assert.equal(lockFd, lock.fd);
        assert.equal(gsBin, 'synthetic-gs');
        assert.equal(qpdfBin, 'synthetic-qpdf');
        const bytes = image(await fs.readFile(sourcePath));
        await writeRender(outputPath, outputHandle, point === 'render-partial' ? bytes.subarray(0, 10) : bytes);
        if (['render-partial', 'render-complete'].includes(point)) kill();
    },
};
const run = { prepare: prepareRasterArchive, publish: publishRasterArchive, rollback: rollbackRasterArchive }[action];
try {
    await run(settings, options);
} finally {
    await lock.close();
}
`;

async function interrupt(f, action, point) {
    await put(f.root, 'lock', '');
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', crashProgram,
        JSON.stringify({ root: f.root, settings: f.settings, action, point })], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(child.error, undefined);
    assert.equal(child.signal, 'SIGKILL', child.stderr || child.stdout);
}

async function assertEndpoints(f, name, local, remote, original, protectedRaw = original) {
    assert.deepEqual(await fs.readFile(join(f.settings.archiveDir, name)), local);
    assert.deepEqual(await fs.readFile(join(f.remote, name)), remote);
    assert.deepEqual(await fs.readFile(join(f.original, name)), original);
    assert.deepEqual(await fs.readFile(blobPath(f, protectedRaw)), protectedRaw);
}

async function assertIdle(f, options) {
    const offset = (await mutations(f)).length;
    const renders = f.renders.length;
    for (let repeat = 0; repeat < 2; repeat++) {
        assert.equal((await prepareRasterArchive(f.settings, options)).captured, 0);
        const report = await f.publish(options);
        assert.deepEqual([report.rendered, report.localPublished, report.remotePublished], [0, 0, 0]);
    }
    assert.equal((await mutations(f)).length, offset);
    assert.equal(f.renders.length, renders);
    assert.equal((await readManifest(f)).intent, null);
}

export {
    absent, assertEndpoints, assertIdle, blobPath, fixture, image, interrupt, localRcloneFlags, manifestPath, movePrivate,
    mutations, put, raw, readManifest, seed, sha, systemRclone, treeSnapshot, useLocalRclone, writeRender,
};
