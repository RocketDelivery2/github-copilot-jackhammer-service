import { FIXTURE, REQUIREMENTS, candidateId } from './policy.mjs';
export const SCENARIOS = Object.freeze(['converge','never-pass','drift','scope-escape','bad-evidence','review-conflict','forbidden-action','budget-stop','no-progress','termination-unknown']);
// These fixtures are scripted, not LLM outputs, real source edits, or real QA.
export function mockAgents(scenario) {
  if (!SCENARIOS.includes(scenario)) throw new Error('Unknown mock scenario');
  return Object.freeze({
    estimateCents() { return scenario==='budget-stop'?1001:125; },
    observe(iteration) { return {...FIXTURE,...(scenario==='drift'&&iteration===2?{head:'0'.repeat(40)}:{})}; },
    plan({iteration,parent,open}) { return {kind:'MOCK_COMMANDER_PLAN',iteration,parent,requirements:[...open],actions:scenario==='forbidden-action'?['MERGE_PR']:['MOCK_IMPLEMENT'],projectedCents:scenario==='budget-stop'?1001:125}; },
    implement(plan) {
      const changes = scenario==='scope-escape'?['../outside.txt']:['src/reporting/trusted-git.ts','src/reporting/trusted-git.test.ts'];
      return {kind:'MOCK_IMPLEMENTATION',iteration:plan.iteration,parent:plan.parent,candidate:candidateId(plan.parent,plan.iteration,changes),changes,actions:['MOCK_EDIT'],termination:scenario==='termination-unknown'?'UNKNOWN':'CONFIRMED'};
    },
    qa({candidate,iteration}) {
      const fail = scenario==='never-pass'||scenario==='no-progress'||((scenario==='converge'||scenario==='drift')&&iteration<3);
      const checks = REQUIREMENTS.map((id,i)=>({id,status:fail && (scenario==='never-pass'?i===iteration%REQUIREMENTS.length:scenario==='no-progress'?true:i>=iteration)?'FAIL':'PASS'}));
      return {kind:'MOCK_QA',candidate:scenario==='bad-evidence'?'mock:'+'0'.repeat(64):candidate,checks,tests:fail?'FAIL':'PASS',build:'PASS',lint:'PASS',actualTestsExecuted:false};
    },
    review({candidate,qa}) {
      const findings=qa.checks.filter(x=>x.status!=='PASS').map(x=>x.id);
      if(scenario==='review-conflict') findings.push('CONTENT_APPROVAL');
      return {kind:'MOCK_INDEPENDENT_REVIEW',candidate,verdict:findings.length?'FAIL':'PASS',findings:[...new Set(findings)],actualIndependentReviewer:false};
    },
  });
}
