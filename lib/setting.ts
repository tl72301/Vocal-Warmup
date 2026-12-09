/**
 * Server settings are read as VOCAL_WARMUP_<NAME> (see `.env.example`). The
 * product was once called On Deck, so a deployment still set up with
 * ON_DECK_<NAME> keeps working where the new name isn't set.
 */
export function setting(name: string): string | undefined {
  return process.env[`VOCAL_WARMUP_${name}`] ?? process.env[`ON_DECK_${name}`];
}
