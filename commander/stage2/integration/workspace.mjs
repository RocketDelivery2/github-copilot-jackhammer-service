import {mkdtempSync,writeFileSync,lstatSync,realpathSync} from 'node:fs';
import path from 'node:path';
// Local fixture only; not a security sandbox or Git worktree.
export function createFixtureWorkspace(root) {
  if(!path.isAbsolute(root)||!lstatSync(root).isDirectory()||lstatSync(root).isSymbolicLink()||realpathSync(root)!==path.resolve(root))throw new Error('UNSAFE_ROOT');
  const dir=mkdtempSync(path.join(root,'fixture-'));
  writeFileSync(path.join(dir,'FIXTURE_ONLY.txt'),'No repository or credentials copied.\n',{flag:'wx'});return dir;
}
