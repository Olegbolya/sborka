import { Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { fail } from '../admin/errors.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { neutralizeFormula } from '../projects/export.service.js';
import { RoomStateService } from './room-state.service.js';
import { RoomsService } from './rooms.service.js';

const STATUS_RU = { IN_GAME: 'в игре', LEFT: 'вышел из игры', EXCLUDED: 'исключён' } as const;
const MOSCOW = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** D-25 · the results of a game as a table, the same two formats as the answers (D-06): the plan of the project decides which. */
@Injectable()
export class RoomExportService {
  constructor(
    private readonly rooms: RoomsService,
    private readonly state: RoomStateService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /**
   * One row per member who plays (service members are characters, not people): name, status, when they came and left, the role, and each
   * number of the game that is «у каждого своя». The organizer gets every value, the hidden ones too — it is their game.
   */
  async build(userId: string, projectId: string, code: string, format: 'csv' | 'xlsx'): Promise<Buffer> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    const { plan } = await this.entitlements.limitsOfProject(userId, projectId);
    if (!plan.limits.exportFormats.includes(format)) throw fail(402, 'PLAN_LIMIT', `Выгрузка в ${format.toUpperCase()} недоступна на тарифе «${plan.title}».`);
    const doc = await this.state.doc(room.versionId);
    const mine = doc.variables.filter((v) => v.room?.scope === 'member');
    const roles = new Map((doc.settings.room?.roles ?? []).map((r) => [r.id, r.name]));
    const members = (await this.rooms.membersOf(room.id)).filter((m) => !m.isService);
    const header = ['Имя', 'Статус', 'Вошёл (МСК)', 'Вышел (МСК)', 'Роль', ...mine.map((v) => v.name)];
    const lines = members.map((m) => {
      const own = room.state.members[m.id] ?? {};
      return [
        m.name,
        STATUS_RU[m.status as keyof typeof STATUS_RU] ?? m.status,
        MOSCOW.format(m.joinedAt),
        m.leftAt ? MOSCOW.format(m.leftAt) : '',
        m.role ? (roles.get(m.role) ?? '') : '',
        ...mine.map((v) => cell(own[v.id] ?? v.initial)),
      ];
    });
    if (format === 'csv') return Buffer.from(`\uFEFF${[header, ...lines].map((r) => r.map(csvCell).join(',')).join('\r\n')}`, 'utf8');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Игра');
    ws.addRow(header);
    for (const l of lines) ws.addRow(l.map((x) => (/^-?\d{1,15}$/u.test(x) ? Number(x) : neutralizeFormula(x))));
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.join('; ');
  if (typeof value === 'boolean') return value ? 'да' : 'нет';
  return typeof value === 'number' || typeof value === 'string' ? String(value) : JSON.stringify(value);
}

function csvCell(raw: string): string {
  const v = neutralizeFormula(raw);
  return /[",\r\n]/u.test(v) ? `"${v.replace(/"/gu, '""')}"` : v;
}
