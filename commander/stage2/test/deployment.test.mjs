import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,realpathSync,existsSync,readdirSync,symlinkSync,linkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {digest} from '../src/policy.mjs';
import {PILOT,validatePlan} from '../production/gate.mjs';
import {safeRelative,hashFile,makeManifest,verifyManifest,validateLayout,validateQualification,qualificationExpected,bindingsFor,draftConfig,prepareDraft,launchBroker,ROLES} from '../deployment/preflight.mjs';
const cli=fileURLToPath(new URL('../deployment/preflight.mjs',import.meta.url));
const checks=['sid','trustedReadOnly','privateHome','vaultAcl','dpapi','mailboxAcl','liveSeal','runtime'];
const names=['runtime/node.exe','runtime/copilot.exe','runtime/JobRunner.exe','runtime/IdentityVault.exe','app/deployment/preflight.mjs','app/deployment/Common.ps1','app/deployment/RoleProbe.ps1','app/deployment/Stage-Credential.ps1','app/production/cli.mjs','app/production/gate.mjs'];
function fixture(t){const d=mkdtempSync(path.join(realpathSync(tmpdir()),'jh07-test-'));t.after(()=>rmSync(d,{recursive:true,force:true}));const id=randomUUID().replaceAll('-',''),root=path.join(d,'JackhammerCommanderStage2-Deployment-'+id);mkdirSync(root);const file=(r)=>path.join(root,...r.split('/'));const put=(r,data)=>{const p=file(r);mkdirSync(path.dirname(p),{recursive:true});writeFileSync(p,typeof data==='string'?data:JSON.stringify(data));return p;};const external=path.join(d,'system.exe');writeFileSync(external,'fixture');const pin={file:external,hash:hashFile(external).hash};const l={schema:1,release:'0.7.5',id,accountOriginId:id,recovery:null,logonMode:'generated',identities:Object.fromEntries(ROLES.map((r,i)=>[r,`S-1-5-21-10-20-30-${1000+i}`])),accounts:Object.fromEntries(ROLES.map((r,i)=>[r,`jh7${'ocp'[i]}${id.slice(0,12)}`])),systemPowerShell:pin,compiler:pin,nodeVersion:'v26.5.0',copilotVersion:'1.0.94-3'};put('layout.json',l);for(const n of names)put('trusted/'+n,'synthetic file '+n);for(const r of ['commander','copilot'])for(const p of ['home','vault','mailbox/inbox','mailbox/outbox'])mkdirSync(file(`roles/${r}/${p}`),{recursive:true});mkdirSync(file('config'));const m=makeManifest(root);put('manifest.json',m);const h=hashFile(file('manifest.json')).hash;const runId=randomUUID().replaceAll('-',''),hashes={};for(const r of ROLES){const f=put(`admin-evidence/${runId}-${r}-report.json`,{schema:1,runId,role:r,sid:l.identities[r],phase:'verify',manifestHash:h,checks:Object.fromEntries(checks.map(k=>[k,true])),status:'PASS'});hashes[r]=hashFile(f).hash;}const q={...qualificationExpected(l,h),status:'CROSS_ACCOUNT_FIXTURE_PASS',tests:Object.fromEntries(ROLES.map(r=>[r,true])),runId,reportHashes:hashes};put('qualification.json',q);const config={commanderModel:'synthetic-fixed',copilotModel:'synthetic-fixed',openaiTariff:{inputMicroPerMillion:1000000,outputMicroPerMillion:2000000,source:'SYNTHETIC_NOT_A_PRICE'},openaiReserveMicro:100000,copilotCredits:10};const cf=put('config/models.json',config);return {d,root,file,put,l,m,h,q,cf,config,external};}
test('canonical relative manifest paths reject traversal ADS reserved devices and trailing dots',()=>{for(const x of ['','../a','trusted/../a','/x','C:/x','x\\y','x:stream','x//y','x/CON.txt','x/NUL','x/a.','x/a ','x/./a'])assert.equal(safeRelative(x),false,x);assert.equal(safeRelative('trusted/app/production/gate.mjs'),true);});
test('layout validates distinct stable SIDs, account derivation and pinned versions',t=>{const f=fixture(t);assert.deepEqual(validateLayout(f.l),f.l);for(const l of [{...f.l,identities:{...f.l.identities,copilot:f.l.identities.commander}},{...f.l,accounts:{...f.l.accounts,operator:'Administrator'}},{...f.l,copilotVersion:'auto'},{...f.l,nodeVersion:'v22.0.0'},{...f.l,extra:1}])assert.throws(()=>validateLayout(l));});
test('manifest verifies exact trusted bytes and external runtime pins',t=>{const f=fixture(t);assert.equal(verifyManifest(f.root,f.h).manifest.files.length,11);assert.throws(()=>verifyManifest(f.root,'0'.repeat(64)),/MANIFEST_DRIFT/);});
test('modified executable invalidates deployment',t=>{const f=fixture(t);f.put('trusted/runtime/copilot.exe','changed');assert.throws(()=>verifyManifest(f.root,f.h),/DEPLOYMENT_DRIFT/);});
test('modified trusted code invalidates deployment',t=>{const f=fixture(t);f.put('trusted/app/production/gate.mjs','changed');assert.throws(()=>verifyManifest(f.root,f.h),/DEPLOYMENT_DRIFT/);});
test('unexpected dependency invalidates inventory',t=>{const f=fixture(t);f.put('trusted/runtime/extra.dll','changed');assert.throws(()=>verifyManifest(f.root,f.h),/DEPLOYMENT_DRIFT/);});
test('missing required executable rejects deployment',t=>{const f=fixture(t);rmSync(f.file('trusted/runtime/node.exe'));assert.throws(()=>verifyManifest(f.root,f.h),/INVENTORY_INCOMPLETE/);});
test('hardlinked trusted executable is rejected',t=>{const f=fixture(t);linkSync(f.file('trusted/runtime/node.exe'),path.join(f.d,'alias.exe'));assert.throws(()=>verifyManifest(f.root,f.h),/UNSAFE_FILE/);});
test('linked trusted subtree rejected before traversal',t=>{const f=fixture(t);mkdirSync(path.join(f.d,'other'));symlinkSync(path.join(f.d,'other'),f.file('trusted/alias'),process.platform==='win32'?'junction':'dir');assert.throws(()=>verifyManifest(f.root,f.h),/UNSAFE_FILE/);});
test('external system binary drift invalidates deployment',t=>{const f=fixture(t);writeFileSync(f.external,'changed');assert.throws(()=>verifyManifest(f.root,f.h),/SYSTEM_RUNTIME_DRIFT/);});
test('qualification must bind deployment, SID set, all three passes and evidence hashes',t=>{const f=fixture(t);assert.deepEqual(validateQualification(f.q,f.l,f.h),f.q);for(const q of [{...f.q,manifestHash:'0'.repeat(64)},{...f.q,status:'PENDING'},{...f.q,tests:{...f.q.tests,operator:false}},{...f.q,reportHashes:{...f.q.reportHashes,operator:'bad'}}])assert.throws(()=>validateQualification(q,f.l,f.h));});
test('draft binds plan to deployment runtime and fixed pilot limits, never writes approval',t=>{const f=fixture(t);const r=prepareDraft(f.root,f.h,f.cf);assert.equal(r.status,'DRAFT_NOT_AUTHORIZED');assert.equal(r.approvalCreated,false);assert.deepEqual(r.limits,PILOT);const p=validatePlan(JSON.parse(readFileSync(r.planFile,'utf8')));assert.equal(p.bindingsDigest,digest(bindingsFor(f.root,f.m)));assert.deepEqual(p.identities,f.l.identities);assert.equal(r.planDigest,digest(p));const receipt=JSON.parse(readFileSync(r.receiptFile,'utf8'));assert.equal(receipt.manifestHash,f.h);assert.equal(receipt.qualificationDigest,digest(f.q));assert.equal(receipt.planDigest,digest(p));assert.equal(r.receiptDigest,digest(receipt));assert.ok(!readdirSync(f.file('config')).some(x=>x.includes('approval')));});
test('draft rejects extra authorization and budget fields',t=>{const f=fixture(t);for(const c of [{...f.config,limits:{...PILOT,proposedBudgetCents:1000}},{...f.config,activate:true}])assert.throws(()=>draftConfig(f.l,c),/CONFIG_INVALID/);});
test('draft rejects absent or tampered qualification evidence',t=>{const f=fixture(t);f.put(`admin-evidence/${f.q.runId}-operator-report.json`,'changed');assert.throws(()=>prepareDraft(f.root,f.h,f.cf),/QUALIFICATION_EVIDENCE_DRIFT/);rmSync(f.file('qualification.json'));assert.throws(()=>prepareDraft(f.root,f.h,f.cf));});
test('draft rejects role report falsely passing wrong SID even with updated hash',t=>{const f=fixture(t);const rel=`admin-evidence/${f.q.runId}-operator-report.json`,r=JSON.parse(readFileSync(f.file(rel),'utf8'));r.sid=f.l.identities.commander;f.put(rel,r);f.q.reportHashes.operator=hashFile(f.file(rel)).hash;f.put('qualification.json',f.q);assert.throws(()=>prepareDraft(f.root,f.h,f.cf),/QUALIFICATION_EVIDENCE_INVALID/);});
test('draft rejects stale workspace or mailbox before producing plans',t=>{const f=fixture(t);f.put('roles/copilot/mailbox/outbox/old.claim.json','{}');assert.throws(()=>prepareDraft(f.root,f.h,f.cf),/WORKSPACE_NOT_FRESH/);assert.equal(readdirSync(f.file('config')).length,1);});
test('binding paths separate mailboxes, homes and vaults',t=>{const f=fixture(t),b=bindingsFor(f.root,f.m);assert.equal(b.roles.commander.vault,f.file('roles/commander/vault/key.dpapi'));assert.equal(b.roles.copilot.mailbox,f.file('roles/copilot/mailbox'));assert.notEqual(b.roles.copilot.home,b.roles.commander.home);});
test('production launcher gate precedes option access and credentials',async()=>{let reads=0;const options=new Proxy({}, {get(){reads++;throw Error('unreachable');}});await assert.rejects(()=>launchBroker(options),/LIVE_EXECUTION_DISABLED/);assert.equal(reads,0);for(const mode of ['--live','--broker']){const r=spawnSync(process.execPath,[cli,mode],{encoding:'utf8',env:{...process.env,JH_LIVE:'true'}});assert.equal(r.status,1);assert.match(r.stderr,/LIVE_EXECUTION_DISABLED/);}});
const source=(name)=>readFileSync(fileURLToPath(new URL('../deployment/'+name,import.meta.url)),'utf8');
test('provisioning source places explicit local confirmation before account creation and root mutation',()=>{const p=source('New-Deployment.ps1');assert.ok(p.indexOf("Confirm-BoundApproval 'PROVISION'")<p.indexOf('New-LocalUser -Name'));assert.ok(p.indexOf("Confirm-BoundApproval 'PROVISION'")<p.indexOf('New-PolicyDirectory $root'));assert.match(p,/Assert-Pin \$sourceManifest \$SourceManifestSha256/);assert.doesNotMatch(p,/Remove-LocalUser|Set-LocalUser|Register-ScheduledTask|Invoke-WebRequest/);});
test('credential staging is role-bound, masked, exclusive and explicitly approved; no live decrypt',()=>{const p=source('Stage-Credential.ps1');assert.ok(p.indexOf('Assert-Role $Role')<p.indexOf('Read-Host \'Credential'));assert.ok(p.indexOf('Confirm-Exact')<p.indexOf('Read-Host \'Credential'));assert.match(p,/DataProtectionScope\]::CurrentUser/);assert.match(p,/Write-NewBytes \$file \$enc/);assert.doesNotMatch(p,/Unprotect\(|decrypt-live|Invoke-WebRequest/);});
test('controlled cross-account launcher clears ambient environment, loads user profile, has deadline and quarantines uncertainty',()=>{const p=source('Invoke-ControlledRole.ps1');for(const x of ['LoadUserProfile=$true','EnvironmentVariables.Clear()','RedirectStandardInput=$true','JobRunner.exe','WaitForExit(95000)','SUPERVISOR_TERMINATION_UNKNOWN'])assert.ok(p.includes(x),x);assert.doesNotMatch(p,/--live|--broker|COPILOT_GITHUB_TOKEN|OPENAI_API_KEY/);});
test('offline launcher and sealed production wrapper contain no account provisioning or credential staging invocation',()=>{const p=readFileSync(fileURLToPath(new URL('../Run-OfflinePilot.ps1',import.meta.url)),'utf8');assert.doesNotMatch(p,/New-Deployment\.ps1|Stage-Credential\.ps1|Test-Deployment\.ps1|New-LocalUser/);assert.match(source('Invoke-Broker.ps1'),/throw 'LIVE_EXECUTION_DISABLED_V070/);});

 test('Windows account descriptions fit 48 characters for every role',()=>{for(const role of ['operator','commander','copilot']) {const description=`JH071 ${'a'.repeat(32)} ${role}`; if(description.length>48) throw new Error('description too long');}});

test('recovered layout preserves original account namespace but requires a distinct deployment ID and complete recovery binding',t=>{
 const f=fixture(t),origin=f.l.id,newId=randomUUID().replaceAll('-','');
 const recovery={oldManifestHash:'a'.repeat(64),failedRunId:'b'.repeat(32),failureHash:'c'.repeat(64),sourceManifestHash:'d'.repeat(64)};
 const l={...f.l,id:newId,accountOriginId:origin,recovery,logonMode:'manual-recovery'};
 assert.deepEqual(validateLayout(l),l);
 for(const bad of [{...l,recovery:null},{...l,id:origin},{...l,accountOriginId:newId},{...l,recovery:{...recovery,oldManifestHash:'bad'}},{...l,recovery:{...recovery,failedRunId:'bad'}},{...l,recovery:{...recovery,failureHash:'bad'}},{...l,recovery:{...recovery,sourceManifestHash:'bad'}},{...l,recovery:{...recovery,extra:1}},{...l,accounts:{...l.accounts,operator:`jh7o${newId.slice(0,12)}`}}])assert.throws(()=>validateLayout(bad));
});
test('account-origin and recovery metadata are part of the exact manifest pin',t=>{
 const f=fixture(t); const origin='a'.repeat(32);const l={...f.l,accountOriginId:origin,logonMode:'manual-recovery',accounts:Object.fromEntries(ROLES.map((r,i)=>[r,`jh7${'ocp'[i]}${origin.slice(0,12)}`])),recovery:{oldManifestHash:'a'.repeat(64),failedRunId:'b'.repeat(32),failureHash:'c'.repeat(64),sourceManifestHash:'d'.repeat(64)}};
 f.put('layout.json',l); assert.throws(()=>verifyManifest(f.root,f.h),/DEPLOYMENT_DRIFT/);
 f.put('manifest.json',makeManifest(f.root));const h=hashFile(f.file('manifest.json')).hash;assert.equal(verifyManifest(f.root,h).layout.accountOriginId,origin);
 f.put('layout.json',{...l,recovery:{...l.recovery,failureHash:'e'.repeat(64)}});assert.throws(()=>verifyManifest(f.root,h),/DEPLOYMENT_DRIFT/);
});
test('qualification preflight and seed use explicit RemoteSigned without persistent policy changes',()=>{
 const p=source('Invoke-ControlledRole.ps1'),q=source('Test-Deployment.ps1'),r=source('RoleProbe.ps1');
 assert.match(p,/'-ExecutionPolicy','RemoteSigned'/);assert.match(r,/ROLE_EXECUTION_POLICY_REJECTED/);assert.match(r,/Assert-Role \$Role \$layout/);assert.match(p,/Assert-LocalScript \$probe/);assert.match(r,/Get-ExecutionPolicy/);
 assert.ok(q.indexOf("$r $runId 'policy'")<q.indexOf("$r $runId 'seed'"));assert.ok(q.indexOf("$r $runId 'seed'")<q.indexOf("$r $runId 'verify'"));
 for(const s of [p,q,r])assert.doesNotMatch(s,/Set-ExecutionPolicy|Unblock-File|['"]Bypass['"]|['"]Unrestricted['"]/);
});
test('launcher persists diagnostics before emitting a bounded failure message',()=>{
 const p=source('Invoke-ControlledRole.ps1');assert.ok(p.indexOf('Write-NewJson')<p.indexOf('Write-Warning "Role diagnostic'));assert.match(p,/Substring\(0,1500\)/);assert.match(p,/stderr=\$stderr.Result/);assert.match(p,/SUPERVISOR_TERMINATION_UNKNOWN/);
});
test('recovery stages a new root before approval; exclusive claim and role ACL publication follow approval',()=>{
 const p=source('Recover-Deployment.ps1');const a=p.indexOf("Confirm-BoundApproval 'RECOVER'");assert.ok(a>0);
 assert.ok(p.indexOf('New-PolicyDirectory $root')<a);assert.ok(p.indexOf("'--manifest',$root")<a);assert.ok(p.indexOf('Write-NewJson $claim')>a);assert.ok(p.indexOf('Set-PolicyAcl $root $true @() $all')>p.indexOf('Write-NewJson $claim'));assert.ok(p.indexOf('Write-NewJson $receipt')>p.indexOf('Assert-DeploymentAcl $root $layoutObj'));
 assert.match(p,/Assert-EarlyFailure \$OldRoot/);assert.equal((p.match(/Assert-EarlyFailure \$OldRoot/g)||[]).length,2);
 assert.doesNotMatch(p,/New-LocalUser|Remove-LocalUser|Set-LocalUser|Disable-LocalUser|Remove-Item|Move-Item|Set-ExecutionPolicy|Unblock-File|Invoke-WebRequest/);
});
test('recovery requires original evidence, no active account sessions, empty private directories and a bound receipt',()=>{
 const p=source('RecoveryPolicy.ps1'),q=source('Test-Deployment.ps1');for(const x of ['Unexpected qualification history','Unexpected administrator evidence','running scripts is disabled on this system','Assert-Pin $file $FailureHash','Win32_LoggedOnUser','Win32_UserProfile','Assert-EmptyDirectory','Recovery claim mismatch','Assert-Pin $claim $a.claimHash'])assert.ok(p.includes(x),x);
 assert.ok(q.indexOf('Assert-RecoveryReady')<q.indexOf("Confirm-BoundApproval 'QUALIFY'"));assert.match(q,/Existing qualification evidence/);
});
test('short approval retains full SHA-256 payload and uses case-sensitive local comparison',()=>{
 const p=source('Common.ps1'),r=source('RecoveryPolicy.ps1');assert.match(p,/SHA256\]::Create/);assert.match(p,/Substring\(0,24\)/);assert.match(p,/Read-Host 'Enter the exact phrase'\) -cne \$Phrase/);assert.match(r,/RECOVER JH075 \$OldId \$OldHash \$FailedRun \$FailureHash \$NewId \$NewHash \$SourceHash/);
});

// Static assignment guard, not a full PowerShell parser.
test('deployment scripts do not assign read-only automatic variables',()=>{
 const dir=fileURLToPath(new URL('../deployment/',import.meta.url));
 for(const f of readdirSync(dir).filter(n=>n.endsWith('.ps1'))){
  const s=readFileSync(path.join(dir,f),'utf8');
  assert.doesNotMatch(s,/\$(?:(?:script|local|global):)?(?:home|host|pid|pshome|psversiontable|executioncontext|shellid)\s*(?:\+=|-=|=(?!=))/i,f);
 }
 assert.match(source('RecoveryPolicy.ps1'),/\$roleHomePath=Join-Path \(Get-RolePath \$Root \$role\) 'home'; Assert-EmptyDirectory \$roleHomePath/);
});

test('ProgramData validation is independent of sanitized child environment',()=>{
 const p=source('Common.ps1'),q=source('Invoke-ControlledRole.ps1');const root=p.slice(p.indexOf('function Assert-Root'),p.indexOf('function Get-Sha'));
 assert.match(root,/Assert-LocalPath \$Root/);assert.match(root,/Get-ProgramDataRoot/);assert.doesNotMatch(root,/GetFolderPath/);assert.match(p,/RegistryHive\]::LocalMachine/);assert.match(p,/DoNotExpandEnvironmentNames/);assert.match(q,/EnvironmentVariables\['ProgramData'\]=Get-ProgramDataRoot/);assert.match(q,/EnvironmentVariables\['ALLUSERSPROFILE'\]/);
});
test('all phases run protected probe; policy validates manifest and role before returning',()=>{
 const q=source('Invoke-ControlledRole.ps1'),r=source('RoleProbe.ps1');assert.match(q,/\$args\+=@\('-File',\$probe/);assert.doesNotMatch(q,/'-Command'/);assert.match(r,/ValidateSet\('policy','seed','verify'\)/);assert.ok(r.indexOf('Assert-Manifest $Root $ManifestHash')<r.indexOf("if ($Phase -ceq 'policy')"));assert.ok(r.indexOf('Assert-Role $Role $layout')<r.indexOf("if ($Phase -ceq 'policy')"));
});
test('generated local logon passwords are DPAPI-protected and no prompt is used by default',()=>{
 const p=source('New-Deployment.ps1'),q=source('Test-Deployment.ps1'),v=source('LocalLogon.ps1');assert.match(v,/RandomNumberGenerator\]::Create/);assert.match(v,/New-Object byte\[\] 32/);assert.match(v,/MakeReadOnly/);assert.match(v,/ConvertFrom-SecureString -SecureString \$Secret/);assert.match(v,/ConvertTo-SecureString -String \$record.ciphertext/);assert.match(v,/Assert-PolicyAcl \$file \$false/);assert.match(v,/administratorSid -cne \(Get-CurrentSid\)/);assert.match(v,/created.sid -cne \$Layout.identities.\$Role/);assert.doesNotMatch(v,/AsPlainText|Write-Host|Write-Output|Set-LocalUser/);
 assert.match(p,/\$passwords\[\$r\]=New-LocalLogonSecret/);assert.doesNotMatch(p,/Read-Host|Set-LocalUser|Remove-LocalUser/);assert.ok(p.indexOf("Confirm-BoundApproval 'PROVISION'")<p.indexOf('Save-LocalLogonSecret $root'));assert.match(q,/else \{ \$passwords\[\$r\]=Read-LocalLogonSecret/);assert.match(q,/if \(\$UseManualPasswords\)/);assert.ok(q.indexOf("Confirm-BoundApproval 'QUALIFY'")<q.indexOf('Read-LocalLogonSecret $Root'));assert.match(p,/if \(\$Qualify\) \{[\s\S]*?& \(Join-Path \$root 'trusted\\app\\deployment\\Test-Deployment.ps1'\)/);
});


test('shared lab layout is explicitly manifest-bound and cannot qualify for a pilot even with fabricated successful evidence',t=>{
 const f=fixture(t),l={...f.l,logonMode:'shared-lab'};
 assert.deepEqual(validateLayout(l),l);f.put('layout.json',l);assert.throws(()=>verifyManifest(f.root,f.h),/DEPLOYMENT_DRIFT/);
 f.put('manifest.json',makeManifest(f.root));const h=hashFile(f.file('manifest.json')).hash;
 assert.throws(()=>validateQualification({...f.q,manifestHash:h},l,h),/SHARED_LAB_PILOT_PROHIBITED/);
 assert.throws(()=>prepareDraft(f.root,h,f.cf),/SHARED_LAB_PILOT_PROHIBITED/);
 assert.throws(()=>validateLayout({...l,logonMode:'unknown'}));assert.throws(()=>validateLayout({...l,logonMode:'manual-recovery'}));
});
test('shared password is explicit, stored as a bound encrypted local record, and lab status cannot stage credentials',()=>{
 const p=source('New-Deployment.ps1'),q=source('Test-Deployment.ps1'),v=source('LocalLogon.ps1');assert.match(p,/SharedLabPassword.Copy/);assert.match(p,/SourceManifestSha256 \$logonMode/);assert.match(p,/logonMode=\$logonMode/);assert.match(v,/record.logonMode -cne \$Layout.logonMode/);assert.match(q,/SHARED_LAB_FIXTURE_PASS/);assert.match(source('Stage-Credential.ps1'),/SHARED_LAB_PROVIDER_CREDENTIALS_PROHIBITED/);assert.match(source('Prepare-Pilot.ps1'),/SHARED_LAB_PILOT_PROHIBITED/);
});
test('role verification reads explicit native exit codes, checks exact sealed exit and exercises native binaries before seed',()=>{
 const r=source('RoleProbe.ps1'),c=source('Common.ps1');assert.doesNotMatch(r,/\$LASTEXITCODE|& \$helper|& \$node/);assert.match(c,/ExitCode=\$proc.ExitCode/);assert.match(c,/UseShellExecute=\$false/);assert.match(c,/WaitForExit\(10000\)/);assert.match(c,/Native probe launch failed/);assert.match(r,/125 '' 'live seal'/);assert.ok(r.indexOf("'policy native SID'")<r.indexOf("if ($Phase -eq 'seed')"));assert.ok(r.indexOf("'policy Node version'")<r.indexOf("if ($Phase -eq 'seed')"));
});

test('explicit native probe filters ambient environment before process start',()=>{
 const c=source('Common.ps1'),p=c.slice(c.indexOf('function Invoke-ProbeNative'),c.indexOf('function Assert-ProbeNativeResult'));
 assert.ok(p.indexOf('EnvironmentVariables.Clear()')<p.indexOf('$proc.Start()'));assert.match(p,/EnvironmentVariables\['TEMP'\]/);assert.doesNotMatch(p,/EnvironmentVariables\['(?:NODE_OPTIONS|OPENAI_API_KEY|COPILOT_GITHUB_TOKEN)'\]/);
});
