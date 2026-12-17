// The kit's command line: where the kit is (`taskdesk`) and how a shell here runs it. A POSIX shell runs the script
// through its shebang; Windows has no shebang and its shell is cmd.exe (server/terminal.ts), which takes one command
// line of double-quoted words and no single quotes, so there the kit runs through node.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isServer } from './mode.ts';

/** Where the kit is (its `taskdesk` command): on a server the copy every person can run, else this checkout's. */
export const kitDir = () => (isServer() ? '/opt/taskdesk/kit' : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'kit'));

/** The kit on its own, as a shell here runs it (`'…/bin/taskdesk'` on POSIX, `node …\bin\taskdesk` on Windows). */
const kitPart = (): string =>
  process.platform === 'win32' ? `"${process.execPath}" "${path.join(kitDir(), 'bin', 'taskdesk')}"` : `'${kitDir()}/bin/taskdesk'`;

/** A kit command line for a shell to run (`taskdesk …`): the script itself on POSIX, through node on Windows. `args`
 *  is the kit's own command line (`github login`, `login <name>`), its words already plain and safe unquoted; without
 *  any, the kit on its own (a command that adds its own words, providers.ts `keyCommand`). */
export const kitCommandLine = (args = ''): string => [kitPart(), args].filter(Boolean).join(' ');
