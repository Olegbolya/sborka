// Keep the load-test assertion independent of k6 so CI can test it without any network.
export const BOARD_THRESHOLDS = {
  http_req_duration: ['p(95)<300'],
  http_req_failed: ['rate<0.01'],
  // A fast HTTP 200 with a broken body is a failed load-test sample too.
  checks: ['rate>0.99'],
};

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonnegativeInt = (value) => Number.isInteger(value) && value >= 0;

export function boardResponseOk(response) {
  if (response.status !== 200) return false;
  try {
    const board = response.json();
    return object(board)
      && typeof board.title === 'string'
      && typeof board.slug === 'string' && board.slug.length > 0
      && ['teams', 'participants', 'room'].includes(board.groupBy)
      && ['score', 'variable'].includes(board.metric)
      && typeof board.metricTitle === 'string'
      && (board.prize === null || typeof board.prize === 'string')
      && ['sum', 'avg'].includes(board.aggregate)
      && typeof board.frozen === 'boolean'
      && nonnegativeInt(board.total)
      && typeof board.updatedAt === 'string'
      && Number.isFinite(Date.parse(board.updatedAt))
      && object(board.theme)
      && Array.isArray(board.rows)
      && board.rows.every((row) => object(row)
        && Number.isInteger(row.rank) && row.rank > 0
        && typeof row.name === 'string'
        && Number.isFinite(row.value)
        && nonnegativeInt(row.count));
  } catch {
    // Invalid JSON (including HTML from a proxy/auth page) must fail the check, not stop polling.
    return false;
  }
}
