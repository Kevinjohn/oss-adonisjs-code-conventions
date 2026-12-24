/** The oldest Node release the suite supports. */
export const NODE_MINIMUM = '24.11.1';

/** Whether every `||` branch of a range, or one plain version, starts at the minimum release or later. */
export function meetsNodeFloor(range) {
  const floor = NODE_MINIMUM.split('.').map(Number);
  return String(range ?? '')
    .split('||')
    .every((branch) => {
      // An omitted minor or patch is 0, so `>=24` starts at 24.0.0. A wildcard does not match.
      const bound = branch.trim().match(/^(?:>=|\^|~|=)?\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\s+[^*x]*)?$/i);
      if (!bound) return false;
      const release = bound.slice(1, 4).map((part) => Number(part ?? 0));
      const index = release.findIndex((part, position) => part !== floor[position]);
      return index === -1 || release[index] > floor[index];
    });
}
