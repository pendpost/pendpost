// P1 (owner decision 19.11.2026): the engine refuses an approve of a post whose slot has
// passed with code late_choice while posting.lateApproval is 'ask' (lib/late-approval.mjs).
// Pure helpers the approve surfaces share, so each one turns the refusal into the same
// inline choice (components/LateApproveChoice.jsx) instead of an error.
export const isLateChoice = (err) => err?.code === 'late_choice';

// What the choice may offer. A post a platform already holds as scheduled cannot move to a free
// slot by approving it (the engine's `choices` then lacks 'next-slot').
export const lateAskOf = (err) => ({
  nextSlot: err?.nextSlot || null,
  canMove: !Array.isArray(err?.choices) || err.choices.includes('next-slot'),
});
