/**
 * Everest's Mod Options menu is alphabetical until `Mods/modoptionsorder.txt`
 * lists Mod folders or archives: the listed ones are shown first, in file
 * order, and every other Mod stays alphabetical behind them.  CeleMod keeps
 * the pinned Mods in that file, so the order is shared with the game and
 * survives restarts.
 */
const normalize = (entry: string) => entry.trim().toLocaleLowerCase();

export const isPinnedToModOptions = (
  order: readonly string[],
  file: string | null | undefined,
): boolean => {
  if (!file) return false;
  const key = normalize(file);
  return order.some((entry) => normalize(entry) === key);
};

/** Adds the Mod at the end of the pinned block, or removes it again. */
export const toggleModOptionsPin = (
  order: readonly string[],
  file: string,
): string[] =>
  isPinnedToModOptions(order, file)
    ? order.filter((entry) => normalize(entry) !== normalize(file))
    : [...order, file.trim()];
