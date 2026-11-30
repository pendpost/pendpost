// P1 (owner decision 19.11.2026): the engine refuses an approve of a post whose slot has
// passed with code late_choice while posting.lateApproval is 'ask' (lib/late-approval.mjs).
// Pure helpers the approve surfaces share, so each one turns the refusal into the same
// inline choice (components/LateApproveChoice.jsx) instead of an error.
export const isLateChoice = (err) => err?.code === 'late_choice';
