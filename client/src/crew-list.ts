import type { CrewMember } from './app-types';

export interface CrewPlacement {
  ids: number[];
  free: ReadonlySet<number>;
  people: ReadonlyMap<number, CrewMember>;
}

// Where each member sits on Crew. While rows are in use, pass the placement on
// screen: those still in the Crew keep their place and group.
export function placeCrew(crew: CrewMember[], viewerId: number, held?: CrewPlacement): CrewPlacement {
  const current = new Map(crew.map(person => [person.id, person]));
  if (!held) {
    return {
      ids: [...current.keys()],
      free: new Set(crew.filter(person => person.availableToChat && person.id !== viewerId).map(person => person.id)),
      people: current,
    };
  }
  const ids = [...held.ids.filter(id => current.has(id)), ...[...current.keys()].filter(id => !held.people.has(id))];
  return { ids, free: held.free, people: current };
}

const searchable = (text: string) =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

export function matchesName(name: string, query: string) {
  return searchable(name).includes(searchable(query));
}
