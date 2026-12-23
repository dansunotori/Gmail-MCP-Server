// What the scripts in this directory share about being run.
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// Runs a command and returns its stdout, as text unless options.encoding is 'buffer', with stdin
// fed from options.input and stderr captured; throws as execFileSync does when the command
// cannot start or exits non-zero. The scripts here take it as their runner, so a test can pass
// one that answers by command line instead.
/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ encoding?: 'utf8' | 'buffer', cwd?: string, env?: NodeJS.ProcessEnv, input?: string, maxBuffer?: number }} [options]
 * @returns {any}
 */
export const runCaptured =(command, args, { encoding = 'utf8', ...options } = {}) =>
  execFileSync(command, args, { stdio: ['pipe', 'pipe', 'pipe'], ...options, ...(encoding === 'buffer' ? {} : { encoding }) });

// The process a script runs as, for a main(args, io) that takes it: stdin read whole, stdout
// and stderr written, the runner, the environment and the working directory.
export const processIo = {
  stdin: () => fs.readFileSync(0, 'utf8'),
  stdout: text => process.stdout.write(text),
  stderr: text => process.stderr.write(text),
  run: runCaptured,
  env: process.env,
  cwd: process.cwd(),
};

// Variables that point git at a repository other than its working directory's; git sets some
// of them when it runs a hook.
const GIT_LOCATION = /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM)$/;

// env without the variables that point git at another repository, so git run with it in a
// directory reads that directory's repository.
/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
export const withoutGitLocation = env => Object.fromEntries(Object.entries(env).filter(([key]) => !GIT_LOCATION.test(key)));

// The directory holding the common git dir, from the output of `git rev-parse
// --path-format=absolute --git-dir --git-common-dir`, when the two differ, as in a linked
// worktree, whose common dir sits in the main checkout; null when they are the same.
export function checkoutOfGitDirs(output) {
  const [gitDir, commonDir] = output.trim().split('\n');
  return gitDir === commonDir ? null : path.dirname(commonDir);
}

// The main checkout, by its real path, when cwd is in a linked worktree, or null in the main
// checkout itself.
export function mainCheckoutOf(cwd, env = process.env) {
  const checkout = checkoutOfGitDirs(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], { cwd, env, encoding: 'utf8' }));
  return checkout === null ? null : fs.realpathSync(checkout);
}

// What a path under root is on disk, the path itself and not what a link points to: 'file' for a
// regular file, 'missing' when there is nothing there, and 'other' for a symbolic link, a
// directory or a special file, which a script reading tracked files does not follow or read.
/**
 * @param {string} root
 * @param {string} file
 * @returns {'file' | 'missing' | 'other'}
 */
export function pathKind(root, file) {
  const stat = fs.lstatSync(path.join(root, file), { throwIfNoEntry: false });
  if (stat === undefined) return 'missing';
  return stat.isFile() ? 'file' : 'other';
}

// What a tracked path under root is, as pathKind gives it, with each directory on the way to it
// read too: 'other' when one of them is a symbolic link or not a directory, so that a file read
// is the checkout's own; 'missing' when one of them is; 'unreadable' when the permissions of one
// of them keep it from being read.
/**
 * @param {string} root
 * @param {string} file
 * @returns {'file' | 'missing' | 'other' | 'unreadable'}
 */
export function checkoutPathKind(root, file) {
  try {
    const parts = file.split('/');
    for (let depth = 1; depth < parts.length; depth += 1) {
      const kind = fs.lstatSync(path.join(root, ...parts.slice(0, depth)), { throwIfNoEntry: false });
      if (kind === undefined) return 'missing';
      if (!kind.isDirectory()) return 'other';
    }
    return pathKind(root, file);
  } catch (error) {
    if (error.code === 'EACCES' || error.code === 'EPERM') return 'unreadable';
    throw error;
  }
}

// Whether the module at moduleUrl (its import.meta.url) is the script node was started with,
// rather than a module a test imported. Node reports the module by its real path, so the script
// path is resolved the same way; a script run from a symlinked checkout would otherwise do nothing.
export const runDirectly = moduleUrl =>
  Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(moduleUrl);

// The objects of a `git cat-file --batch` output, in the order they were asked for: each found
// one as "<sha> <type> <size>\n<content>\n", read as { type, content } with content the bytes its
// size gives, and each one git cannot find as "<name> missing\n", read as { missing: name }.
/**
 * @param {Buffer} output
 * @returns {Array<{ type: string, content: Buffer } | { missing: string }>}
 */
export function readBatch(output) {
  const objects = [];
  let offset = 0;
  while (offset < output.length) {
    const headerEnd = output.indexOf(10, offset);
    const header = output.subarray(offset, headerEnd).toString('utf8');
    const start = headerEnd + 1;
    if (header.endsWith(' missing')) {
      objects.push({ missing: header.slice(0, -' missing'.length) });
      offset = start;
      continue;
    }
    const [, type, size] = header.split(' ');
    objects.push({ type, content: output.subarray(start, start + Number(size)) });
    offset = start + Number(size) + 1;
  }
  return objects;
}

// Blocks the thread for the given seconds: the hooks and watchers here run synchronously.
export const sleep = seconds => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);
