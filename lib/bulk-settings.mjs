// bulk-settings.mjs - posting.bulk: how posts from a table and changes of many posts behave
// (docs/ux/s3-bulk-frame.md, "Settings"). The two switches are posting.beta.bulkImport and
// posting.beta.bulkEdit. NOT owner-only: nothing here approves, publishes or costs.
//   noTime    a row without a time: 'next' takes the next free slot, 'out' stays out
//   dayMax    say so when a day has more posts than this on one network
//   approved  approved posts in a change: 'take' takes them along, 'out' leaves them out at first
//   tracking  the utm part of a link that is changed: 'keep' moves along, 'drop' is dropped
export const BULK_CHOICES = Object.freeze({
  noTime: Object.freeze(['next', 'out']),
  dayMax: Object.freeze([2, 3, 5, 10]),
  approved: Object.freeze(['take', 'out']),
  tracking: Object.freeze(['keep', 'drop']),
});
export const BULK_DEFAULTS = Object.freeze({ noTime: 'next', dayMax: 3, approved: 'take', tracking: 'keep' });

// Accepts a PARTIAL subtree (setConfig shallow-merges).
export const isBulkConfig = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
  && Object.entries(v).every(([k, x]) => Object.hasOwn(BULK_CHOICES, k) && BULK_CHOICES[k].includes(x));
export const BULK_CONFIG_ERROR = "bulk must be an object { noTime?: 'next'|'out', dayMax?: 2|3|5|10, approved?: 'take'|'out', tracking?: 'keep'|'drop' }";
