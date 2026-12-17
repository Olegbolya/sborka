// N-02 · GS-03 · нагрузочный тест «Совместной игры»: 20 игр по 10 участников (по умолчанию 200 одновременно), опрос состояния раз в 3 секунды,
// голоса в открытых голосованиях и сообщения в ленту.
// Запуск: k6 run -e BASE_URL=https://blokker.ru -e CODES=код1,код2,… infra/load/rooms.js
// Коды — это адреса игр (`/g/{код}`), начатых организатором заранее (по одному коду на игру, до 20 кодов; участники делятся между ними поровну).
// Лимиты на вход с одного адреса на время замера поднимают так же, как для плеера (см. docs/LOAD-TEST.md).
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const BASE = (__ENV.BASE_URL || 'http://127.0.0.1:3100').replace(/\/$/, '');
const API = `${BASE}${__ENV.API_PREFIX || '/api/v1'}`;
const CODES = (__ENV.CODES || '').split(',').map((s) => s.trim()).filter(Boolean);
const VUS = Number(__ENV.VUS || 200);
const HOLD = __ENV.HOLD || '2m';
const RAMP = __ENV.RAMP || '30s';
const POLL_S = Number(__ENV.POLL_S || 3);
/** Каждый участник пишет в ленту раз в столько опросов; между сообщениями — не меньше 2 секунд (правило игры). */
const MESSAGE_EVERY = Number(__ENV.MESSAGE_EVERY || 10);

const stateTime = new Trend('state_request_ms', true);
const joined = new Counter('members_joined');
const joinFailed = new Counter('members_join_failed');
const ballots = new Counter('ballots_cast');
const messages = new Counter('messages_sent');

export const options = {
  scenarios: {
    members: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: RAMP, target: VUS },
        { duration: HOLD, target: VUS },
        { duration: '10s', target: 0 },
      ],
      gracefulRampDown: '30s',
    },
  },
  thresholds: {
    // N-02, P13.14: 95-й процентиль ответа `GET /rooms/{код}/state` ниже 300 мс при 200 участниках.
    state_request_ms: ['p(95)<300'],
    http_req_failed: ['rate<0.01'],
    members_joined: [`count==${VUS}`],
    members_join_failed: ['count==0'],
  },
};

const headers = { 'Content-Type': 'application/json', Origin: BASE, 'X-Blokum-CSRF': '1' };

export function setup() {
  if (CODES.length === 0) throw new Error('Укажите адреса игр: -e CODES=код1,код2,…');
  for (const code of CODES) {
    const res = http.get(`${API}/rooms/${code}`);
    if (res.status !== 200) throw new Error(`Игра ${code} не открывается (ответ ${res.status}): начните её заранее.`);
  }
}

// У каждого виртуального участника своё состояние: он вошёл один раз и дальше опрашивает.
let memberParams = null;
let since = 0;
let polls = 0;

function join(code) {
  const name = `Игрок ${__VU}`;
  const res = http.post(`${API}/rooms/${code}/join`, JSON.stringify({ name, consent: true }), { headers });
  const key = `bk_room_${code}`;
  const cookie = res.cookies[key]?.[0]?.value;
  const ok = check(res, { 'вход в игру': (r) => r.status === 200 && Boolean(cookie) });
  if (!ok) {
    joinFailed.add(1);
    return null;
  }
  joined.add(1);
  // The load runner calls the local HTTP listener; production sends a Secure cookie.
  return { headers: { ...headers, Cookie: `${key}=${cookie}` } };
}

export default function () {
  const code = CODES[(__VU - 1) % CODES.length];
  if (memberParams === null) {
    memberParams = join(code);
    if (memberParams === null) {
      sleep(POLL_S);
      return;
    }
  }

  const res = http.get(`${API}/rooms/${code}/state?since=${since}`, { ...memberParams, tags: { name: 'state' } });
  stateTime.add(res.timings.duration);
  if (!check(res, { 'состояние отвечает': (r) => r.status === 200 })) {
    sleep(POLL_S);
    return;
  }
  const state = res.json();
  if (typeof state.seq === 'number') since = state.seq;
  polls += 1;

  // Голосование открыто и участник ещё не голосовал — отдаёт голос за первого кандидата, кроме себя.
  for (const vote of state.votes || []) {
    if (vote.status !== 'OPEN' || !vote.canVote || vote.myVote) continue;
    const candidate = (vote.candidates || []).find((c) => c.id !== state.me.id);
    if (!candidate) continue;
    const ballot = http.post(`${API}/rooms/${code}/votes/${vote.id}/ballot`, JSON.stringify({ candidateId: candidate.id }), memberParams);
    check(ballot, { 'голос принят': (r) => r.status === 200 });
    if (ballot.status === 200) ballots.add(1);
  }

  if (polls % MESSAGE_EVERY === 0) {
    const sent = http.post(`${API}/rooms/${code}/messages`, JSON.stringify({ text: `Привет от участника ${__VU}, опрос ${polls}` }), memberParams);
    check(sent, { 'сообщение отправлено': (r) => r.status === 200 });
    if (sent.status === 200) messages.add(1);
  }

  sleep(POLL_S);
}
