export const moveItem = <T>(list: readonly T[], from: number, to: number): T[] => {
  const out = [...list]
  out.splice(to, 0, ...out.splice(from, 1))
  return out
}
