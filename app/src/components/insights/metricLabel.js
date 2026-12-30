// The name of a network's own number: the locale's word, else the engine's English label, else the key.
export const makeMetricLabel = (t, labels = {}) => (k) => {
  const key = `metric.${k}`;
  const v = t(key);
  return v === key ? (labels[k] || k) : v;
};
