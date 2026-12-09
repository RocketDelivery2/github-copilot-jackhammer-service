import {spawn} from 'node:child_process';
import {lstatSync,realpathSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {decode,MAX_BYTES,boundedText} from './protocol.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export function pin(file){if(!path.isAbsolute(file))throw Error('EXECUTABLE_PATH');const real=realpathSync(file),s=lstatSync(real);if(!s.isFile()||s.isSymbolicLink())throw Error('EXECUTABLE_PATH');return {file:real,hash:createHash('sha256').update(readFileSync(real)).digest('hex')};}
function check(p){const now=pin(p.file);if(now.file!==p.file||now.hash!==p.hash)throw Error('EXECUTABLE_DRIFT');return now.file;}
export function isolatedEnvironment(home,source=process.env){if(!path.isAbsolute(home))throw Error('HOME_INVALID');const env={HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,COPILOT_HOME:path.join(home,'copilot'),CODEX_HOME:path.join(home,'codex'),TEMP:home,TMP:home,PATH:path.dirname(process.execPath),GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:path.join(home,'empty'),GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'',COPILOT_AUTO_UPDATE:'false',LC_ALL:'C'};for(const k of ['SystemRoot','WINDIR'])if(process.platform==='win32'&&typeof source[k]==='string')env[k]=source[k];return env;}
function groupExists(pid){try{process.kill(-pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;return true;}}
// Controlled child processes. Windows uses native helper, Linux a new session/process group.
// A process group is not a sandbox; setsid escape and same-user file access remain unqualified.
export async function runPinned(p,args,{cwd,env,input='',timeout=3000,helper}={}){
 const exe=check(p);if(!Array.isArray(args)||!args.every(x=>typeof x==='string'&&!x.includes('\0'))||!path.isAbsolute(cwd)||!env||!Number.isInteger(timeout)||timeout<1||timeout>7200000)throw Error('PROCESS_INVALID');boundedText(input);
 const win=process.platform==='win32';if(!win&&process.platform!=='linux')throw Error('PLATFORM_UNQUALIFIED');if(win&&!helper)throw Error('JOB_HELPER_REQUIRED');const command=win?check(helper):exe,argv=win?[String(timeout),exe,...args]:args;
 const started=performance.now();let child,reason=null,exited=false,closed=false,code=null,signal=null,bytes=0,chunks=[];
 try{child=spawn(command,argv,{cwd,env,detached:!win,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});}catch{return {status:'TERMINATION_UNKNOWN'};}
 const kill=()=>{try{if(win)child.kill('SIGKILL');else if(child.pid)process.kill(-child.pid,'SIGKILL');}catch{}};
 const overflow=c=>{bytes+=c.length;if(bytes>MAX_BYTES){reason='OUTPUT_LIMIT';kill();return true;}return !!reason;};
 child.stdout.on('data',c=>{if(!overflow(c))chunks.push(c);});child.stderr.on('data',overflow);child.stdin.on('error',()=>{});child.on('error',()=>{reason='SPAWN_UNKNOWN';});child.on('exit',(c,s)=>{exited=true;code=c;signal=s;});child.on('close',()=>{closed=true;});child.stdin.end(input);
 const deadline=started+timeout+(win?2000:0);while(!closed&&!reason&&performance.now()<deadline)await sleep(10);
 if(!closed||reason||!exited){reason=reason||'TIME_LIMIT';kill();}
 // Do not leave a descendant group running even if parent exited normally.
 if(!win&&child.pid&&groupExists(child.pid)){reason=reason||'DESCENDANT_REMAINED';kill();}
 const end=performance.now()+1500;while(performance.now()<end&&(!closed||(!win&&child.pid&&groupExists(child.pid))))await sleep(10);
 const confirmed=closed&&exited&&(win?(!reason&&code!==125&&code!==126&&signal===null):!!child.pid&&!groupExists(child.pid));
 if(!confirmed)return {status:'TERMINATION_UNKNOWN'};
 if(reason||signal||code===124)return {status:'BLOCKED',reason:reason||'TIME_LIMIT',terminationConfirmed:true};
 if(code!==0)return {status:'FAIL',code,terminationConfirmed:true};
 if(performance.now()-started>timeout+(win?2000:0))return {status:'BLOCKED',reason:'TIME_LIMIT',terminationConfirmed:true};
 return {status:'PASS',code:0,terminationConfirmed:true,stdout:decode(Buffer.concat(chunks))};
}
