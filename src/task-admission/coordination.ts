export type CoordinationProposal = {
  id: 'lock_plus_github_history' | 'durable_reservation';
  approvedPolicy: false;
  sameHostExclusion: true;
  crossHostExclusion: 'no' | 'only_when_store_is_shared_and_atomic';
  settlesAmbiguousCreate: false;
  settlesNonceReplay: 'only_after_a_visible_marker' | 'only_for_hosts_sharing_the_store';
  notes: string;
};

export type CoordinationComparison = {
  proposals: readonly CoordinationProposal[];
  q2LiveIssueCreationAuthorized: false;
  q3q4Requirement: string;
};

/**
 * Comparison only. Neither proposal is approved policy, and this module does
 * not enable live issue creation.
 */
export function compareCoordinationProposals(): CoordinationComparison {
  return {
    proposals: [
      {
        id: 'lock_plus_github_history',
        approvedPolicy: false,
        sameHostExclusion: true,
        crossHostExclusion: 'no',
        settlesAmbiguousCreate: false,
        settlesNonceReplay: 'only_after_a_visible_marker',
        notes: 'A local lock serializes one host. GitHub issue creation has no idempotency key. Two hosts that both observe an empty scan, or a host that loses the create response, can publish more than once. A later scan can report APPROVAL_FORKED. That is detection, not exactly-once delivery.',
      },
      {
        id: 'durable_reservation',
        approvedPolicy: false,
        sameHostExclusion: true,
        crossHostExclusion: 'only_when_store_is_shared_and_atomic',
        settlesAmbiguousCreate: false,
        settlesNonceReplay: 'only_for_hosts_sharing_the_store',
        notes: 'A reservation written before create stops a second create on hosts that share that store, including after a crash. It does not prove whether GitHub created the issue. A store that stays on one host does not coordinate any other host.',
      },
    ],
    q2LiveIssueCreationAuthorized: false,
    q3q4Requirement: 'Unattended multi-host publication needs a shared atomic reservation visible to every publisher, plus reconciliation of publisher-authored markers. Neither proposal here is that design.',
  };
}
