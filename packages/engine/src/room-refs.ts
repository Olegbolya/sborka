import { type ActionLeaf, type Action, type Block, type Rule, walkBlocks } from '@blokum/schema';

/** VR-05 · the places of the actions «Изменить переменную» in the rules (ADR-181): the browser names the place, the server finds the action. */

export type RoomSetVariable = Extract<ActionLeaf, { kind: 'setVariable' }>;

/**
 * The place of an action in the rules: the id of the rule and the way down its actions. A step is the index in the list; after an
 * «Если» the next step is 0 for «то» and 1 for «иначе», then the index in that list; a «Повторить» goes straight to its index.
 */
export interface RoomActionRef {
  ruleId: string;
  path: number[];
}

export interface RulesDoc {
  rules: Rule[];
  screens: Array<{ rules: Rule[]; blocks: Block[] }>;
}

/** Every rule of the document: of the document, of its screens and of every block. */
export function* allRules(doc: RulesDoc): Generator<Rule> {
  yield* doc.rules;
  for (const screen of doc.screens) {
    yield* screen.rules;
    for (const block of walkBlocks(screen.blocks)) yield* block.rules;
  }
}

/** The places of all the actions «Изменить переменную», keyed by the action object (the runtime runs these very objects). */
export function actionRefs(doc: RulesDoc): Map<object, RoomActionRef> {
  const refs = new Map<object, RoomActionRef>();
  const walk = (list: Action[], ruleId: string, prefix: number[]) => {
    list.forEach((a, i) => {
      const path = [...prefix, i];
      if (a.kind === 'if') {
        walk(a.then, ruleId, [...path, 0]);
        walk(a.else, ruleId, [...path, 1]);
      } else if (a.kind === 'repeat') walk(a.do, ruleId, path);
      else if (a.kind === 'setVariable') refs.set(a, { ruleId, path });
    });
  };
  for (const rule of allRules(doc)) walk(rule.do, rule.id, []);
  return refs;
}

/** The action at a place, or null when the place leads nowhere or not to an «Изменить переменную». */
export function actionAt(doc: RulesDoc, ref: RoomActionRef): RoomSetVariable | null {
  if (!Array.isArray(ref.path) || ref.path.length === 0 || ref.path.length > 64 || !ref.path.every((n) => Number.isInteger(n) && n >= 0)) return null;
  for (const rule of allRules(doc)) {
    if (rule.id !== ref.ruleId) continue;
    let list: Action[] = rule.do;
    let found: Action | undefined;
    let i = 0;
    while (i < ref.path.length) {
      found = list[ref.path[i]!];
      i += 1;
      if (!found) break;
      if (i === ref.path.length) break;
      if (found.kind === 'if') {
        const branch = ref.path[i];
        i += 1;
        if (branch !== 0 && branch !== 1) {
          found = undefined;
          break;
        }
        list = branch === 0 ? found.then : found.else;
      } else if (found.kind === 'repeat') list = found.do;
      else {
        found = undefined;
        break;
      }
    }
    if (found?.kind === 'setVariable' && i === ref.path.length) return found;
  }
  return null;
}
