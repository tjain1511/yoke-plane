const bounds = (range: string): [number, number] => {
  const [first = '', last = first] = range.split('-');
  return [Number(first), Number(last)];
};

/** Whether one of the ranges contains the whole of `item`, itself a port or a range. */
export function coversPorts(ranges: readonly string[], item: string): boolean {
  const [first, last] = bounds(item);
  return ranges.some((range) => {
    const [low, high] = bounds(range);
    return low <= first && last <= high;
  });
}
