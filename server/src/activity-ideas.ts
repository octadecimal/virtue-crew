import { Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { EntityManager } from 'typeorm';
import { Accounts, type Member } from './auth';
import type { ActivityIdea } from './activity-idea-types';
import { ChatNotices } from './chat';
import { flag, id, object, optionalDescription, trimmed } from './input';

const lifetime = 30 * 24 * 60 * 60 * 1000;

interface IdeaRow {
  id: number;
  title: string;
  description: string | null;
  author_id: number | null;
  author_name: string | null;
  volunteer_id: number | null;
  volunteer_name: string | null;
  expires_at: number;
  closed_reason: 'closed' | 'converted' | null;
  meetup_id: number | null;
  organizer_id: number | null;
  interest_count: number;
  interested: number;
}

function status(idea: IdeaRow, now: number) {
  return idea.closed_reason ?? (idea.expires_at <= now ? 'expired' : 'open');
}

function ideaView(idea: IdeaRow, member: Member, now: number): ActivityIdea {
  const state = status(idea, now);
  const myOffer = idea.volunteer_id === member.id;
  return {
    id: idea.id, title: idea.title, description: idea.description, authorName: idea.author_name,
    volunteerName: idea.volunteer_name, expiresAt: idea.expires_at, state, meetupId: idea.meetup_id,
    interestCount: idea.interest_count, interested: Boolean(idea.interested),
    canConvert: state === 'open' && myOffer,
    canClose: state === 'open' && Boolean(member.is_admin || myOffer || idea.author_id === member.id),
  };
}

function loadIdeas(db: EntityManager, member: Member, ideaId?: number) {
  return db.query<IdeaRow[]>(`
    SELECT i.*, a.display_name AS author_name, v.display_name AS volunteer_name, m.organizer_id,
      (SELECT count(*) FROM activity_idea_interests r JOIN members active ON active.id = r.member_id
        WHERE r.idea_id = i.id AND active.active = 1) AS interest_count,
      EXISTS (SELECT 1 FROM activity_idea_interests r WHERE r.idea_id = i.id AND r.member_id = ?) AS interested
    FROM activity_ideas i
    LEFT JOIN members a ON a.id = i.author_id AND a.active = 1
    LEFT JOIN members v ON v.id = i.volunteer_id AND v.active = 1
    LEFT JOIN meetups m ON m.id = i.meetup_id
    ${ideaId === undefined ? 'ORDER BY i.created_at DESC, i.id DESC' : 'WHERE i.id = ?'}
  `, ideaId === undefined ? [member.id] : [member.id, ideaId]);
}

async function findIdea(db: EntityManager, member: Member, ideaId: unknown) {
  const [idea] = await loadIdeas(db, member, id(ideaId));
  if (!idea) throw new NotFoundException('Activity idea not found.');
  return idea;
}

function requireOpen(idea: IdeaRow, now: number) {
  if (status(idea, now) !== 'open') throw new ConflictException('This idea is no longer open.');
}

export async function ideaForConversion(db: EntityManager, member: Member, ideaId: unknown) {
  const idea = await findIdea(db, member, ideaId);
  if (idea.closed_reason === 'converted' && idea.meetup_id !== null && idea.organizer_id === member.id) return idea;
  requireOpen(idea, Date.now());
  if (idea.volunteer_id !== member.id) throw new ForbiddenException('Only the current volunteer can create a meetup from this idea.');
  return idea;
}

export async function linkIdeaMeetup(db: EntityManager, idea: IdeaRow, meetupId: number) {
  const now = Date.now();
  requireOpen(idea, now);
  await db.query(`UPDATE activity_ideas SET closed_at = ?, closed_reason = 'converted', meetup_id = ? WHERE id = ?`,
    [now, meetupId, idea.id]);
}

@Controller('activity-ideas')
export class ActivityIdeaController {
  constructor(private readonly accounts: Accounts, private readonly notices: ChatNotices) {}

  @Get()
  list(@Req() request: Request) {
    return this.accounts.asMember(request, async (db, member) => {
      const rows = await loadIdeas(db, member);
      const now = Date.now();
      return rows.map(idea => ideaView(idea, member, now));
    });
  }

  @Get(':id')
  get(@Req() request: Request, @Param('id') ideaId: string) {
    return this.accounts.asMember(request, async (db, member) => ideaView(await findIdea(db, member, ideaId), member, Date.now()));
  }

  @Post()
  async create(@Req() request: Request, @Body() raw: unknown) {
    const idea = await this.accounts.asMember(request, async (db, member) => {
      const body = object(raw);
      const now = Date.now();
      const [idea] = await db.query<{ id: number }[]>(`
        INSERT INTO activity_ideas(author_id, title, description, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?) RETURNING id
      `, [member.id, trimmed(body.title, 'Title', 120), optionalDescription(body.description), now, now + lifetime]);
      return ideaView(await findIdea(db, member, idea.id), member, now);
    }, { transaction: true });
    await this.notices.publishActivityIdeasChange();
    return idea;
  }

  @Put(':id/interest')
  @HttpCode(204)
  async interest(@Req() request: Request, @Param('id') ideaId: string, @Body() raw: unknown) {
    const changed = await this.accounts.asMember(request, async (db, member) => {
      const interested = flag(object(raw).interested, 'Interest');
      const idea = await findIdea(db, member, ideaId);
      requireOpen(idea, Date.now());
      const [change] = await db.query<{ idea_id: number }[]>(interested
        ? 'INSERT INTO activity_idea_interests(idea_id, member_id) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING idea_id'
        : 'DELETE FROM activity_idea_interests WHERE idea_id = ? AND member_id = ? RETURNING idea_id', [idea.id, member.id]);
      return change;
    }, { transaction: true });
    if (changed) await this.notices.publishActivityIdeasChange();
  }

  @Put(':id/volunteer')
  @HttpCode(204)
  async volunteer(@Req() request: Request, @Param('id') ideaId: string, @Body() raw: unknown) {
    const changed = await this.accounts.asMember(request, async (db, member) => {
      const volunteering = flag(object(raw).volunteering, 'Volunteer offer');
      const idea = await findIdea(db, member, ideaId);
      requireOpen(idea, Date.now());
      if (idea.volunteer_id !== null && idea.volunteer_id !== member.id) {
        throw new ConflictException('Another member has offered to organize this idea.');
      }
      const volunteerId = volunteering ? member.id : null;
      if (idea.volunteer_id === volunteerId) return false;
      await db.query('UPDATE activity_ideas SET volunteer_id = ? WHERE id = ?', [volunteerId, idea.id]);
      return true;
    }, { transaction: true });
    if (changed) await this.notices.publishActivityIdeasChange();
  }

  @Post(':id/close')
  @HttpCode(204)
  async close(@Req() request: Request, @Param('id') ideaId: string) {
    await this.accounts.asMember(request, async (db, member) => {
      const idea = await findIdea(db, member, ideaId);
      const now = Date.now();
      requireOpen(idea, now);
      if (idea.author_id !== member.id && idea.volunteer_id !== member.id && !member.is_admin) {
        throw new ForbiddenException('Only the author, volunteer, or an administrator can close this idea.');
      }
      await db.query("UPDATE activity_ideas SET closed_at = ?, closed_reason = 'closed' WHERE id = ?", [now, idea.id]);
    }, { transaction: true });
    await this.notices.publishActivityIdeasChange();
  }
}
