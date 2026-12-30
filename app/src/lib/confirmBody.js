// Sending a post again after a refusal that asks first (needs_confirm): why it asks. Facebook never
// confirmed the first try, the project came back from a copy and the post may be out already, or the
// platform holds the slot.
export const unconfirmedBody = (err) => ({
  publish_unconfirmed: 'reschedule.confirm.unconfirmedBody',
  restored_check: 'reschedule.confirm.restoredBody',
}[err?.error] || 'reschedule.confirm.body');
