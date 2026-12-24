import type { CrewMember } from './app-types';

export interface CrewPlacement {
  ids: number[];
  free: ReadonlySet<number>;
  people: ReadonlyMap<number, CrewMember>;
  // Members who left while their row held a place.
  left: ReadonlySet<number>;
}

// Where each member sits on Crew. While rows are in use, pass the placement on
// screen: they keep their place and group, so a refresh never moves them.
export function placeCrew(crew: CrewMember[], viewerId: number, held?: CrewPlacement): CrewPlacement {
  const current = new Map(crew.map(person => [person.id, person]));
  if (!held) {
    return {
      ids: [...current.keys()],
      free: new Set(crew.filter(person => person.availableToChat && person.id !== viewerId).map(person => person.id)),
      people: current,
      left: new Set(),
    };
  }
  const people = new Map(held.people);
  const left = new Set(held.ids.filter(id => !current.has(id)));
  for (const id of left) people.set(id, { ...people.get(id)!, phone: null, email: null, availableToChat: false });
  for (const person of crew) people.set(person.id, person);
  return { ids: [...held.ids, ...[...current.keys()].filter(id => !held.people.has(id))], free: held.free, people, left };
}

const searchable = (text: string) =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

export function matchesName(name: string, query: string) {
  return searchable(name).includes(searchable(query));
}
