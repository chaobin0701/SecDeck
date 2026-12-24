export function shortEntityId(id: string, prefixLength = 8, suffixLength = 6) {
  const value = id.trim();
  if (value.length <= prefixLength + suffixLength + 1) return value;
  return `${value.slice(0, prefixLength)}…${value.slice(-suffixLength)}`;
}
