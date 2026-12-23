import { trainScore, otherWalls, digest } from './model.js';

const WALLS = 2000;
const weights = trainScore();
postMessage({ weights });
onmessage = ({ data }) => {
  for (const leavers of data.order) postMessage({ digest: digest(otherWalls(weights, leavers, 0, WALLS), leavers) });
};
