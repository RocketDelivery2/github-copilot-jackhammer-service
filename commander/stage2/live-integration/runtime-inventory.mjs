import path from 'node:path';
import {readdirSync,lstatSync,realpathSync} from 'node:fs';
import {hashFile} from '../deployment/preflight.mjs';
import {digest} from '../src/policy.mjs';
// Read-only evidence collection for a separately obtained standalone runtime directory.
// This does NOT execute the runtime or establish publisher trust, loaded DLL provenance, or egress.
export function inventoryRuntime(root,executable){
 if(!path.isAbsolute(root)||path.normalize(root)!==root||realpathSync(root)!==root||!lstatSync(root).isDirectory()||!['codex.exe','copilot.exe'].includes(executable))throw Error('RUNTIME_DIRECTORY_INVALID');
 const files=[];let bytes=0;const names=new Set();function walk(dir,depth){if(depth>5)throw Error('RUNTIME_DEPTH');for(const n of readdirSync(dir).sort()){if(!/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(n)||n.endsWith('.')||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(n))throw Error('RUNTIME_PATH_INVALID');const f=path.join(dir,n),s=lstatSync(f),rel=path.relative(root,f).split(path.sep).join('/');if(s.isSymbolicLink()||realpathSync(f)!==f||names.has(rel.toLowerCase()))throw Error('RUNTIME_PATH_INVALID');names.add(rel.toLowerCase());if(names.size>250)throw Error('RUNTIME_INVENTORY_LIMIT');if(s.isDirectory())walk(f,depth+1);else{const h=hashFile(f);bytes+=h.size;if(bytes>512*1024*1024)throw Error('RUNTIME_INVENTORY_LIMIT');files.push({path:rel,...h});}}}walk(root,0);const exe=files.find(x=>x.path===executable);if(!exe)throw Error('RUNTIME_EXECUTABLE_MISSING');return {schema:1,status:'CANDIDATE_BYTES_ONLY',executable:{file:path.join(root,executable),hash:exe.hash},files,inventoryHash:digest(files),executed:false};
}
