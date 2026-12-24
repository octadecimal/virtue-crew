import type { CrewMember } from './app-types';

export interface CrewPlacement { ids: number[]; free: ReadonlySet<number> }

// Where each member sits on Crew. While rows are in use, pass the placement on
// screen: they keep their order and group, so a refresh never moves them.
export function placeCrew(crew: CrewMember[], viewerId: number, held?: CrewPlacement): CrewPlacement {
  if (!held) {
    return {
      ids: crew.map(person => person.id),
      free: new Set(crew.filter(person => person.availableToChat && person.id !== viewerId).map(person => person.id)),
    };
  }
  const current = new Set(crew.map(person => person.id));
  const shown = new Set(held.ids);
  return {
    ids: [...held.ids.filter(id => current.has(id)), ...crew.map(person => person.id).filter(id => !shown.has(id))],
    free: held.free,
  };
}

export function matchesName(name: string, query: string) {
  return name.toLowerCase().includes(query.trim().toLowerCase());
}
