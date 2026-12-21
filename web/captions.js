export const STAGE_INFO = {
  requirement: {
    what: 'A person describes what they need in plain English.',
    why: 'Everything starts with a human goal. The agents work for you, not the other way around.',
  },
  planner: {
    what: 'The planning agent reads the request and the existing code, then writes a short step-by-step plan.',
    why: 'A plan you can read in seconds means you can spot a wrong turn before any code is written.',
  },
  coder: {
    what: 'The coding agent makes the change and writes tests for it. Green lines are added, red lines are removed.',
    why: 'Every change is visible line by line, so nothing happens behind your back.',
  },
  tester: {
    what: 'The tests run for real. Each square is one check, and it turns green when it passes.',
    why: 'If anything fails, the run stops here and nothing ships. Tests are the safety net.',
  },
  security: {
    what: 'A second agent reviews the change, looking for security and robustness problems.',
    why: 'A fresh pair of eyes catches what the author missed. A serious finding stops the run.',
  },
  deployer: {
    what: 'After a person approves, the change goes to staging.',
    why: 'Agents do the legwork, but people keep the final say on what ships.',
  },
  fix: {
    what: 'The tests failed, so the coding agent reads the failure, works out what went wrong, and fixes its own work.',
    why: 'Agents make mistakes, just like people do. What matters is that the checks catch them and the agent corrects course before anything ships.',
  },
  testFailed: {
    what: 'A red square means a check failed. The run does not move on. It goes back to the coding agent with the failure details.',
    why: 'A failing test is the safety net doing its job. Nothing reaches review or deploy until every check is green.',
  },
};

STAGE_INFO.securityFix = {
  what: 'The reviewer found a problem in the change. A medium finding goes back to the coding agent to fix, and the tests and the review run again. A high finding stops the run.',
  why: 'Review is a loop, not a gate you hope to pass. Problems are fixed where they are found, and a serious one never reaches deploy.',
};

const failedRun = (outputs) => outputs.some((o) => o.kind === 'tests' && /[1-9]\d* failed/.test(o.content));

// The caption for a stage, taking the fix loop into account.
export function captionFor(stages, id) {
  if (id === 'coder' && failedRun(stages.tester?.outputs ?? [])) return STAGE_INFO.fix;
  if (id === 'tester' && failedRun(stages.tester?.outputs ?? [])) return STAGE_INFO.testFailed;
  if (id === 'security' && stages.security?.status === 'failed') return STAGE_INFO.securityFix;
  return STAGE_INFO[id];
}
