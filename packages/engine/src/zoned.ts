/** The clock of a time zone (TR-19, CN-07, AC-25): a time on it as a moment in UTC. */

/** The offset of the time zone from UTC at a moment, in ms (Moscow: +3 h). */
export function zoneOffset(timeZone: string, at: number): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(at / 1000) * 1000;
}

/** A time on the clock of a time zone (`2026-12-31T18:00` or with seconds) as a moment in UTC. */
export function zonedToUtc(local: string, timeZone: string): number {
  const [date = '', time = ''] = local.split('T');
  const [y = 0, mo = 1, d = 1] = date.split('-').map(Number);
  const [h = 0, mi = 0, s = 0] = time.split(':').map(Number);
  const naive = Date.UTC(y, mo - 1, d, h, mi, s);
  // The offset is taken at the guess and once more at the result: right also on a day the clock of the zone moved.
  const first = naive - zoneOffset(timeZone, naive);
  return naive - zoneOffset(timeZone, first);
}
