// Follow-up scheduling rules.
//
// The cadence is deliberately simple and explicit: how many days after the
// last touch a lead in each pipeline stage should be contacted again.
// Terminal stages (won / lost) never get a follow-up.

export const STATUSES = ["new", "contacted", "qualified", "proposal", "won", "lost"];

export const TERMINAL_STATUSES = new Set(["won", "lost"]);

// Allowed status transitions. A lead moves forward through the pipeline,
// can be marked lost from any open stage, and a lost lead can be reopened.
export const TRANSITIONS = {
  new: ["contacted", "qualified", "lost"],
  contacted: ["qualified", "proposal", "lost"],
  qualified: ["proposal", "won", "lost"],
  proposal: ["won", "lost"],
  won: [],
  lost: ["new"],
};

// Days until the next follow-up, per open status.
export const CADENCE_DAYS = {
  new: 1,
  contacted: 2,
  qualified: 3,
  proposal: 2,
  won: null,
  lost: null,
};

export function isValidStatus(status) {
  return STATUSES.includes(status);
}

export function canTransition(from, to) {
  if (from === to) return true;
  return (TRANSITIONS[from] ?? []).includes(to);
}

/**
 * Compute the next follow-up timestamp for a lead in `status`,
 * counting from `from` (a Date). Returns an ISO string, or null for
 * terminal statuses.
 */
export function computeNextFollowUp(status, from = new Date()) {
  const days = CADENCE_DAYS[status];
  if (days == null) return null;
  const next = new Date(from.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString();
}

/**
 * A lead is due when it is still open and its scheduled follow-up time
 * is at or before `asOf`.
 */
export function isDue(lead, asOf = new Date()) {
  if (TERMINAL_STATUSES.has(lead.status)) return false;
  if (!lead.nextFollowUpAt) return false;
  return new Date(lead.nextFollowUpAt).getTime() <= asOf.getTime();
}

/** Leads that are due, oldest scheduled follow-up first. */
export function dueLeads(leads, asOf = new Date()) {
  return leads
    .filter((lead) => isDue(lead, asOf))
    .sort((a, b) => new Date(a.nextFollowUpAt) - new Date(b.nextFollowUpAt));
}
