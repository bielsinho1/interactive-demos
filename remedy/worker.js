// Runs the many-day studies off the main thread. A new job of the same kind replaces the old one.
import { createStudy } from './model.js';

const current = {};

onmessage = ({ data }) => {
  const { kind, id, parts, seed, days } = data;
  current[kind] = id;
  const out = [];
  let p = 0;
  let s = createStudy(parts[0].cfg, parts[0].moves, seed);
  const tick = () => {
    if (current[kind] !== id) return;
    const until = performance.now() + 30;
    while (performance.now() < until) {
      if (s.days < days) { s.step(); continue; }
      out.push(s.result());
      if (++p === parts.length) { postMessage({ kind, id, out }); return; }
      s = createStudy(parts[p].cfg, parts[p].moves, seed);
    }
    setTimeout(tick, 0);
  };
  tick();
};
