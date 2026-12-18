export function lectureLocations(total, limit) {
  const count = Math.min(total, limit);
  return Array.from({ length: count }, (_, index) =>
    count <= 1 ? 1 : 1 + Math.round(index * (total - 1) / (count - 1)));
}
