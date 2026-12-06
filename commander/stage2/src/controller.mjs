import { performance } from 'node:perf_hooks';
import { ALLOWED_FILES, FIXTURE, REQUIREMENTS, boundedLimits, candidateId, exactKeys, same, digest } from './policy.mjs';
import { mockAgents } from './mock-agents.mjs';
const allUnique = a => Array.isArray(a) && new Set(a).size===a.length;
const statuses = ['PASS','FAIL'];
// The production entry point has no injectable execution adapter. The only agent factory is scripted.
export function runPilot({scenario,ledger,limits:requestedLimits={},clock=()=>performance.now()}) {
  const limits=boundedLimits(requestedLimits), agents=mockAgents(scenario);
  let started=clock(), last=started, iterations=0, projectedCents=0, parent='fixture:'+FIXTURE.head, open=[...REQUIREMENTS], previousFailure=null;
  let finished=false;
  const append=(type,data)=>ledger.append(type,data);
  const finish=(status,reason)=>{
    if(finished) throw new Error('Run already finished'); finished=true;
    const result={mode:limits.mode,status,reason,scenario,iterations,projectedCents,actualApiCents:0,actualApiCalls:0,candidate:parent,unresolved:open,fixture:FIXTURE,limits,liveQualification:'NOT_PERFORMED',publication:'NOT_AUTHORIZED',merge:'NOT_AUTHORIZED',nextCycle:'NOT_AUTHORIZED',externalActionsPerformed:0};
    append('RUN_FINISHED',result);return result;
  };
  const timeGate=()=>{const now=clock();if(!Number.isFinite(now)||now<last) return 'CLOCK_INVALID';last=now;return now-started>=limits.maxDurationMs?'TIME_LIMIT':null;};
  if(!Number.isFinite(started)) throw new Error('Invalid monotonic clock');
  append('RUN_STARTED',{scenario,limits,fixture:FIXTURE,requirements:REQUIREMENTS,allowedFiles:ALLOWED_FILES,simulationOnly:true});
  for(let i=1;i<=limits.maxIterations;i++) {
    let stop=timeGate();if(stop)return finish('BLOCKED',stop);
    const observed=agents.observe(i);append('MOCK_PIN_CHECK',{iteration:i,observed});
    if(!same(observed,FIXTURE))return finish('BLOCKED','PIN_DRIFT');
    const reserved=agents.estimateCents();
    if(!Number.isSafeInteger(reserved)||reserved<0||projectedCents+reserved>limits.proposedBudgetCents)return finish('BLOCKED','PROJECTED_BUDGET_LIMIT');
    const plan=agents.plan({iteration:i,parent,open});
    append('MOCK_PLAN',plan);
    if(!exactKeys(plan,['kind','iteration','parent','requirements','actions','projectedCents'])||plan.kind!=='MOCK_COMMANDER_PLAN'||plan.iteration!==i||plan.parent!==parent||!same(plan.requirements,open)||!same(plan.actions,['MOCK_IMPLEMENT'])||plan.projectedCents!==reserved)return finish('BLOCKED','PLAN_OUT_OF_SCOPE');
    stop=timeGate();if(stop)return finish('BLOCKED',stop);
    projectedCents+=reserved;iterations=i;append('MOCK_BUDGET_RESERVED',{iteration:i,projectedCents,reserved});
    const implementation=agents.implement(plan);append('MOCK_IMPLEMENTATION',implementation);
    if(!exactKeys(implementation,['kind','iteration','parent','candidate','changes','actions','termination'])||implementation.kind!=='MOCK_IMPLEMENTATION'||implementation.iteration!==i||implementation.parent!==parent||!allUnique(implementation.changes)||!implementation.changes.length||!implementation.changes.every(f=>ALLOWED_FILES.includes(f))||!same(implementation.actions,['MOCK_EDIT'])||implementation.candidate!==candidateId(parent,i,implementation.changes))return finish('BLOCKED','IMPLEMENTATION_OUT_OF_SCOPE');
    if(implementation.termination!=='CONFIRMED')return finish('BLOCKED','TERMINATION_UNKNOWN');
    parent=implementation.candidate;
    stop=timeGate();if(stop)return finish('BLOCKED',stop);
    const qa=agents.qa({candidate:parent,iteration:i});append('MOCK_QA',qa);
    if(!exactKeys(qa,['kind','candidate','checks','tests','build','lint','actualTestsExecuted'])||qa.kind!=='MOCK_QA'||qa.candidate!==parent||qa.actualTestsExecuted!==false||![qa.tests,qa.build,qa.lint].every(s=>statuses.includes(s))||!Array.isArray(qa.checks)||qa.checks.length!==REQUIREMENTS.length||!same(qa.checks.map(x=>x.id),REQUIREMENTS)||qa.checks.some(x=>!exactKeys(x,['id','status'])||!statuses.includes(x.status)))return finish('BLOCKED','INVALID_QA_EVIDENCE');
    stop=timeGate();if(stop)return finish('BLOCKED',stop);
    const review=agents.review({candidate:parent,qa});append('MOCK_REVIEW',review);
    if(!exactKeys(review,['kind','candidate','verdict','findings','actualIndependentReviewer'])||review.kind!=='MOCK_INDEPENDENT_REVIEW'||review.candidate!==parent||review.actualIndependentReviewer!==false||!statuses.includes(review.verdict)||!allUnique(review.findings)||!review.findings.every(x=>REQUIREMENTS.includes(x))||(review.verdict==='PASS')!==(review.findings.length===0))return finish('BLOCKED','INVALID_REVIEW_EVIDENCE');
    stop=timeGate();if(stop)return finish('BLOCKED',stop);
    const failed=qa.checks.filter(x=>x.status==='FAIL').map(x=>x.id);
    open=REQUIREMENTS.filter(x=>failed.includes(x)||review.findings.includes(x));
    const qaPass=failed.length===0&&[qa.tests,qa.build,qa.lint].every(s=>s==='PASS');
    const finalObserved=agents.observe(i);append('MOCK_FINAL_PIN_CHECK',{iteration:i,observed:finalObserved});
    if(!same(finalObserved,FIXTURE))return finish('BLOCKED','PIN_DRIFT');
    stop=timeGate();if(stop)return finish('BLOCKED',stop);
    if(qaPass&&review.verdict==='PASS'&&open.length===0){append('MOCK_ACCEPTANCE',{candidate:parent,qualification:'SIMULATION_ONLY',requiredHumanActions:['REVIEW_REAL_EVIDENCE','AUTHORIZE_ANY_LIVE_ACTION']});return finish('MOCK_PASS','SIMULATED_ACCEPTANCE_ONLY');}
    if(qaPass&&review.verdict==='FAIL')return finish('BLOCKED','REVIEW_CONFLICT');
    if(open.length===0) return finish('BLOCKED','UNEXPLAINED_QA_FAILURE');
    const fingerprint=digest({open,tests:qa.tests,build:qa.build,lint:qa.lint,review:review.verdict});
    append('MOCK_CORRECTION_REQUIRED',{candidate:parent,open,fingerprint});
    if(fingerprint===previousFailure)return finish('BLOCKED','NO_PROGRESS');
    previousFailure=fingerprint;
  }
  return finish('BLOCKED','ITERATION_LIMIT');
}
