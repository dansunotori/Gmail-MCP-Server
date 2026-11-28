#!/usr/bin/env node
// Prints a Gmail CLI's Result fields sections, read from its --help by the reader the help test
// uses, as JSON {section: {field: {type, meaning}}}; with <field>, that field's {type, meaning} in
// every section that has it, as {section: {type, meaning}}. Exit 0 when it prints, 1 when no
// section has the field or the command's --help fails, 2 on a usage error or a name that is not one
// of the Gmail CLIs, refused before anything runs. It imports the build and runs the command's
// entry in it, dist/cli/<command>.js, the file npm run install-cli links the command to, with the
// node running the script, so it needs only npm run build, on any platform, and no shell.
//
//   npm run --silent help:fields -- <command> [<field>]
import path from 'path';
import { fileURLToPath } from 'url';
import { COMMANDS } from '../dist/cli/commands.js';
import { readResultSections } from '../dist/cli/common.js';
import { processIo, runDirectly } from './script-support.mjs';

const CLI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli');

const USAGE = 'usage: npm run --silent help:fields -- <command> [<field>]';

/** @param {string[]} args @param {typeof processIo} io */
export function main(args, io) {
  if (args.length < 1 || args.length > 2 || args.some(arg => arg.startsWith('-'))) {
    io.stderr(`${USAGE}\n`);
    return 2;
  }
  const [command, field] = args;
  const names = COMMANDS.map(candidate => candidate.name);
  if (!names.includes(command)) {
    io.stderr(`help:fields: ${command} is not one of the Gmail CLIs: ${names.join(', ')}\n`);
    return 2;
  }
  let help;
  try {
    help = io.run(process.execPath, [path.join(CLI_DIR, `${command}.js`), '--help'], { env: io.env, cwd: io.cwd });
  } catch (error) {
    io.stderr(`help:fields: ${command} --help failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  const sections = readResultSections(help);
  if (field === undefined) {
    const all = Object.fromEntries([...sections].map(([section, fields]) => [section, Object.fromEntries(fields)]));
    io.stdout(`${JSON.stringify(all, null, 2)}\n`);
    return 0;
  }
  const found = Object.fromEntries([...sections].filter(([, fields]) => fields.has(field)).map(([section, fields]) => [section, fields.get(field)]));
  if (Object.keys(found).length === 0) {
    const read = [...sections.keys()].map(section => JSON.stringify(section)).join(', ');
    io.stderr(`help:fields: ${field} is in none of the sections of ${command}'s --help: ${read}\n`);
    return 1;
  }
  io.stdout(`${JSON.stringify(found, null, 2)}\n`);
  return 0;
}

if (runDirectly(import.meta.url)) process.exitCode = main(process.argv.slice(2), processIo);
