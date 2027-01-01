/**
 * A person's name in a report filter (owner 2027-01-01: a list of full names such as "HIRWA Nkindi Paula" matched
 * nobody): every word of the value must appear in the first or the last name, in any order and any case — so
 * "IZERE Henock Tresor" finds the account named "Tresor Henock IZERE". One word: first or last name contains it.
 */
const ins = { mode: 'insensitive' as const };

export function personNameWhere(v: unknown): object {
  const words = String(v ?? '').trim().split(/\s+/).filter(Boolean);
  const word = (w: string) => ({ OR: [{ firstName: { contains: w, ...ins } }, { lastName: { contains: w, ...ins } }] });
  if (words.length === 0) return word('');
  return words.length === 1 ? word(words[0]) : { AND: words.map(word) };
}
