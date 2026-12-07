import { type Block } from './blocks.js';
import { type ProjectDocument } from './document.js';
import { type Action, type Variable } from './scenario.js';
import { walkBlocks } from './walk.js';

/**
 * What the participant's browser receives (docs/02-ARCHITECTURE.md §4 п. 3, L-03, PL-15): the same
 * document without the answer key (correct options, scores, result tags), without the result rules
 * and without wheel weights (RN-01). Results, scores and server-side draws are computed by the API.
 */
export type PublicDocument = Omit<ProjectDocument, 'results'> & { results: [] };

/** Field names that must never reach the participant (checked by tests on random documents). */
export const PRIVATE_FIELDS = ['correct', 'score', 'resultTags', 'weight', 'operatorInfo'] as const;

const stripBlock = (b: Block): Block => {
  const children = b.children.map(stripBlock);
  const behaviors = b.behaviors.map((bh) =>
    bh.kind === 'wheel' ? { ...bh, sectors: bh.sectors.map(({ blockId }) => ({ blockId })) } : bh,
  ) as Block['behaviors'];
  if (b.type === 'singleChoice' || b.type === 'multiChoice') {
    const options = b.props.options.map(({ id, blockId }) => ({ id, blockId }));
    return { ...b, children, behaviors, props: { ...b.props, options } } as Block;
  }
  return { ...b, children, behaviors };
};

/** VR-06 · a caption «за что» marked «скрыто» stays on the server: the browser gets the change without it. */
const stripAction = (a: Action): Action => {
  if (a.kind === 'if') return { ...a, then: a.then.map(stripAction), else: a.else.map(stripAction) };
  if (a.kind === 'repeat') return { ...a, do: a.do.map(stripAction) };
  if (a.kind === 'setVariable' && a.noteHidden) {
    const { note: _note, ...rest } = a;
    return rest;
  }
  return a;
};

/** The empty value of a type: what the browser holds for a variable of a room whose value is hidden from the members (VR-05). */
const EMPTY: Record<Variable['type'], Variable['initial']> = { number: 0, text: '', bool: false, list: [] };

export function toPublicDocument(doc: ProjectDocument): PublicDocument {
  const copy = structuredClone(doc);
  const rules = [...copy.rules, ...copy.screens.flatMap((s) => [...s.rules, ...[...walkBlocks(s.blocks)].flatMap((b) => b.rules)])];
  for (const rule of rules) rule.do = rule.do.map(stripAction);
  // AC-21 · the roles of the game (their words and numbers) are told to a member by the server, only their own — not by the document.
  if (copy.settings.room?.roles) delete copy.settings.room.roles;
  return {
    ...copy,
    screens: copy.screens.map((s) => ({ ...s, blocks: s.blocks.map(stripBlock) })),
    variables: copy.variables.map((v) => (v.room?.hidden ? { ...v, initial: structuredClone(EMPTY[v.type]) } : v)),
    results: [],
  };
}
