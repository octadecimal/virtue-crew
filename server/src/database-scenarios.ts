import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EntityManager } from 'typeorm';
import { partitionWeeklyRules } from './availability';
import { hashPassword } from './credentials';
import { assignMentionHandle } from './mention-handles';
import { storePhoto } from './profile-photo';
import { day, legacyTimeZone, minute, zonedDate, zonedTime } from './schedule';

const [sun, mon, tue, wed, thu, fri, sat] = [0, 1, 2, 3, 4, 5, 6];
const [northwest, southwest, eastside, henderson] = ['Northwest', 'Southwest', 'Eastside', 'Henderson'];

const seedFieldDefaults = (username: string) => ({
  display_name: username, phone: '', email: '', areas: '[]', is_admin: 0,
});

function crewDemo(now: number) {
  const today = zonedDate(now, legacyTimeZone);
  const monday = today + (7 - ((new Date(today).getUTCDay() + 6) % 7)) * day;
  const wallDate = (weekday: number) => monday + ((weekday + 6) % 7) * day;
  const date = (weekday: number) => new Date(wallDate(weekday)).toISOString().slice(0, 10);
  const time = (weekday: number, clock: string) => {
    const [hours, minutes] = clock.split(':').map(Number);
    return zonedTime(wallDate(weekday) + (hours * 60 + minutes) * minute, legacyTimeZone);
  };
  const weekly = (days: number[], start: string, end: string, exceptions: {
    date: string; start: string | null; end: string | null;
  }[] = []) => ({ days, start, end, exceptions });
  // Each shift has two active members who share their chat availability.
  const weekdays = [mon, tue, wed, thu, fri];
  const weekend = [sat, sun];
  const weekdayOvernight = weekly(weekdays, '00:00', '08:00');
  const weekdayDaytime = weekly(weekdays, '08:00', '16:00');
  const weekdayEvening = weekly(weekdays, '16:00', '00:00');
  const weekendOvernight = weekly(weekend, '00:00', '08:00');
  const weekendDaytime = weekly(weekend, '08:00', '16:00');
  const weekendEvening = weekly(weekend, '16:00', '00:00');
  const dated = (weekday: number, start: string, end: string) =>
    ({ start: time(weekday, start), end: time(weekday, end) });
  interface DemoMember {
    name: string;
    areas: string[];
    weekly: ReturnType<typeof weekly>[];
    window?: ReturnType<typeof dated>;
    phone?: 'hidden' | 'blank';
    email?: string;
    chatOff?: true;
    admin?: true;
    inactive?: true;
    photo?: string;
  }
  const members: DemoMember[] = [
    { name: 'Maya Chen', photo: 'maya', email: 'maya.chen@example.com', areas: [northwest], admin: true, weekly: [weekdayEvening, weekly([sat], '09:00', '12:00')] },
    { name: 'Jordan Lee', email: 'jordan.lee@example.com', areas: [southwest], weekly: [weekdayEvening, weekly([sun], '12:00', '16:00')] },
    { name: 'Priya Shah', areas: [henderson], phone: 'hidden', weekly: [weekendOvernight, weekly([fri], '18:00', '22:00'), weekly([sat], '09:00', '12:00')] },
    { name: 'Alex Rivera', areas: [northwest, eastside], chatOff: true, weekly: [weekly([fri], '18:00', '21:00'), weekly([sat], '10:00', '12:00')] },
    { name: 'Sam Brooks', photo: 'sam', email: 'sam.brooks@example.com', areas: [eastside], weekly: [weekendDaytime, weekly([fri], '19:00', '22:00')] },
    { name: 'Riley Park', areas: [henderson], weekly: [weekendDaytime, weekly([fri], '18:00', '21:00', [{ date: date(fri), start: null, end: null }])] },
    { name: 'Cameron Diaz', email: 'cameron.diaz@example.com', areas: [southwest], phone: 'hidden', weekly: [weekdayOvernight, weekendEvening, weekly([sat], '09:00', '13:00')] },
    { name: 'Casey Nguyen', areas: [eastside], weekly: [weekdayOvernight, weekly([sun], '11:00', '15:00')] },
    { name: 'Avery Reed', photo: 'avery', email: 'avery.reed@example.com', areas: [northwest], chatOff: true, weekly: [weekly([mon, wed], '18:00', '21:00')] },
    { name: 'Drew Patel', areas: [henderson], weekly: [weekdayDaytime, weekly([sat], '09:00', '12:00', [{ date: date(sat), start: '12:00', end: '15:00' }])] },
    { name: 'Morgan Bell', email: 'morgan.bell@example.com', areas: [southwest], phone: 'hidden', weekly: [weekendOvernight, weekly([fri], '22:00', '02:00')] },
    { name: 'Jamie Cruz', areas: [northwest, henderson], weekly: [weekdayDaytime, weekly([mon], '19:00', '22:00'), weekly([sun], '12:00', '15:00')] },
    { name: 'Quinn Baker', areas: [eastside], chatOff: true, weekly: [weekly([mon], '17:30', '20:30')], window: dated(fri, '18:00', '20:00') },
    { name: 'Rowan Kim', areas: [southwest], phone: 'hidden', chatOff: true, weekly: [weekly([wed], '17:00', '19:30')], window: dated(fri, '19:00', '21:00') },
    { name: 'Taylor James', areas: [henderson], weekly: [weekendEvening, weekly([mon], '12:00', '14:00')], window: dated(thu, '18:00', '19:00') },
    { name: 'Devon Ellis', areas: [eastside], chatOff: true, weekly: [weekly([wed], '18:30', '21:00')], window: dated(thu, '18:30', '19:30') },
    { name: 'Skyler Moore', areas: [northwest], chatOff: true, weekly: [weekly([mon, wed], '08:00', '10:00')], window: dated(sat, '10:00', '12:00') },
    { name: 'Reese Young', email: 'reese.young@example.com', areas: [], phone: 'blank', chatOff: true, weekly: [weekly([mon], '20:00', '22:00')] },
    { name: 'Robin Scott', areas: [northwest, southwest, eastside, henderson], phone: 'hidden', chatOff: true, weekly: [weekly([wed], '14:00', '17:00')] },
    { name: 'Finley Adams', areas: [eastside], inactive: true, weekly: [weekly([fri], '18:00', '22:00')] },
  ];
  const meetups = [
    { title: 'Crew Dinner', organizer: 1, weekday: fri, duration: 60 },
    { title: 'Planning Workshop', organizer: 15, weekday: thu, duration: 540 },
    { title: 'Tuesday Coffee', organizer: 9, weekday: tue, duration: 30 },
    { title: 'Coffee and a Walk', organizer: 3, weekday: sat, duration: 60, confirmed: '10:00' },
    { title: 'Board Game Afternoon', organizer: 5, weekday: sun, duration: 120, confirmed: '13:00' },
  ];
  return { members, meetups, date, time };
}

async function prepareCrewDemo(password: string) {
  const { members, meetups, date, time } = crewDemo(Date.now());
  const hashes: string[] = [];
  for (const _member of members) hashes.push(await hashPassword(password));

  return async (db: EntityManager) => {
    const ids: number[] = [];
    for (const [index, member] of members.entries()) {
      const number = String(index + 1).padStart(2, '0');
      const [inserted] = await db.query<{ id: number }[]>(`
        INSERT INTO members(username, password_hash, display_name, phone, email, phone_audience, share_phone, share_chat, areas,
          weekly_availability, is_admin, active, has_edited_profile, is_seeded, seed_password, seed_fields, seed_weekly_rules, home_time_zone)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, ?, ?, ?) RETURNING id
      `, [
        'demo' + number, hashes[index], member.name, member.phone === 'blank' ? '' : '+170255501' + number,
        member.email ?? '', member.phone === undefined ? 'everyone' : 'onlyMe', Number(member.phone === undefined),
        Number(!member.chatOff), JSON.stringify(member.areas),
        JSON.stringify(member.weekly), Number(Boolean(member.admin)), Number(!member.inactive),
        JSON.stringify(Object.keys(seedFieldDefaults(''))), JSON.stringify(member.weekly), legacyTimeZone,
      ]);
      await assignMentionHandle(db, inserted.id, member.name);
      ids.push(inserted.id);
      if (member.photo) {
        await storePhoto(db, inserted.id, await readFile(join(__dirname, 'assets', `${member.photo}.jpg`)), true);
      }
      if (member.window) {
        await db.query('INSERT INTO member_availability (member_id, start, end, is_seeded) VALUES (?, ?, ?, 1)',
          [inserted.id, member.window.start, member.window.end]);
      }
    }

    for (const { title, organizer, weekday, duration, confirmed } of meetups) {
      const meetupDate = date(weekday);
      await db.query(`
        INSERT INTO meetups(title, start_date, end_date, duration_minutes, organizer_id, confirmed_start, is_seeded, photos_open)
        VALUES (?, ?, ?, ?, ?, ?, 1, 1)
      `, [title, meetupDate, meetupDate, duration, ids[organizer - 1], confirmed ? time(weekday, confirmed) : null]);
    }
  };
}

export function databaseScenarios() {
  const requiresDemoPassword = process.env.NODE_ENV === 'production';
  if (!requiresDemoPassword && process.env.DEMO_SCENARIOS !== '1') return [];
  return [{ id: 'crew-demo', title: 'Crew demo', requiresDemoPassword, prepare: prepareCrewDemo }];
}

export async function removeSeededData(db: EntityManager) {
  const meetups = await db.query<{ id: number }[]>(
    `DELETE FROM meetups WHERE is_seeded = 1 AND seed_edited = 0 AND seed_confirmed = 0 AND proposed_start IS NULL
      AND NOT EXISTS (SELECT 1 FROM meetup_photos WHERE meetup_id = meetups.id AND removed_at IS NULL) RETURNING id`,
  );
  const retainedMeetups = await db.query<{ id: number; title: string; reason: string }[]>(`
    SELECT id, title, CASE WHEN seed_edited = 1 THEN 'edited after loading'
      WHEN seed_confirmed = 1 THEN 'confirmed after loading' WHEN proposed_start IS NOT NULL THEN 'time proposed after loading'
      ELSE 'meetup photos' END AS reason
    FROM meetups WHERE is_seeded = 1 ORDER BY id
  `);
  const windows = await db.query('DELETE FROM member_availability WHERE is_seeded = 1 RETURNING member_id');
  const photos = await db.query('DELETE FROM member_photos WHERE is_seeded = 1 RETURNING member_id');

  // Any remaining record that refers to a seeded account must keep its owner.
  const members = await db.query<{
    id: number; username: string; profile: number; availability: number; meetups: number; replies: number; messages: number; links: number;
    reports: number; meetupPhotos: number; meetupPhotoReports: number; boundaries: number; ideas: number;
    seed_access_edited: number; seed_password: number; password_hash: string; seed_fields: string;
    weekly_availability: string; seed_weekly_rules: string;
  }[]>(`
    SELECT m.id, m.username, m.seed_access_edited, m.seed_password, m.password_hash, m.seed_fields,
      m.weekly_availability, m.seed_weekly_rules,
      m.seed_profile_edited OR EXISTS (SELECT 1 FROM member_photos p WHERE p.member_id = m.id) AS profile,
      m.seed_weekly_edited OR EXISTS (SELECT 1 FROM member_availability a WHERE a.member_id = m.id)
        OR EXISTS (SELECT 1 FROM member_availability_exceptions e WHERE e.member_id = m.id) AS availability,
      (EXISTS (SELECT 1 FROM meetups WHERE organizer_id = m.id)
        OR EXISTS (SELECT 1 FROM spontaneous_invitations WHERE organizer_id = m.id)) AS meetups,
      (EXISTS (SELECT 1 FROM meetup_rsvps WHERE member_id = m.id)
        OR EXISTS (SELECT 1 FROM spontaneous_interests WHERE member_id = m.id)) AS replies,
      (EXISTS (SELECT 1 FROM activity_ideas WHERE m.id IN (author_id, volunteer_id))
        OR EXISTS (SELECT 1 FROM activity_idea_interests WHERE member_id = m.id)) AS ideas,
      EXISTS (SELECT 1 FROM chat_messages WHERE sender_id = m.id OR member_low = m.id OR member_high = m.id) AS messages,
      EXISTS (SELECT 1 FROM meetup_photos WHERE uploader_id = m.id AND removed_at IS NULL) AS meetupPhotos,
      EXISTS (SELECT 1 FROM message_reports WHERE source_type = 'message' AND (reporter_id = m.id OR sender_id = m.id)) AS reports,
      EXISTS (SELECT 1 FROM message_reports WHERE source_type = 'meetup_photo' AND (reporter_id = m.id OR sender_id = m.id)) AS meetupPhotoReports,
      (EXISTS (SELECT 1 FROM member_blocks WHERE owner_id = m.id OR peer_id = m.id)
        OR EXISTS (SELECT 1 FROM chat_mutes WHERE member_id = m.id OR peer_id = m.id)
        OR EXISTS (SELECT 1 FROM announcement_mutes WHERE member_id = m.id)) AS boundaries,
      EXISTS (SELECT 1 FROM access_links WHERE m.id IN (created_by, target_id, used_by)) AS links
    FROM members m
    WHERE m.is_seeded = 1 AND m.root_credential_id IS NULL
    ORDER BY m.username
  `);

  const retainedMembers: { username: string; reasons: string[]; needsPasswordReset: boolean }[] = [];
  for (const member of members) {
    const reasons: string[] = [];
    if (member.profile) reasons.push('profile edits');
    if (member.availability) reasons.push('availability');
    if (member.meetups) reasons.push('meetups');
    if (member.replies) reasons.push('meetup replies');
    if (member.ideas) reasons.push('activity ideas');
    if (member.links) reasons.push('access links');
    if (member.messages) reasons.push('messages');
    if (member.reports) reasons.push('message reports');
    if (member.meetupPhotos) reasons.push('meetup photos');
    if (member.meetupPhotoReports) reasons.push('meetup photo reports');
    if (member.boundaries) reasons.push('conversation settings');
    if (member.seed_access_edited) reasons.push('access changes');
    if (reasons.length) {
      const needsPasswordReset = Boolean(member.seed_password) || member.password_hash === '';
      retainedMembers.push({ username: member.username, reasons, needsPasswordReset });
      const untouched: string[] = JSON.parse(member.seed_fields);
      const defaults = Object.entries(seedFieldDefaults(member.username)).filter(([field]) => untouched.includes(field));
      const weekly = partitionWeeklyRules(JSON.parse(member.weekly_availability), JSON.parse(member.seed_weekly_rules)).unmatched;
      if (member.seed_password) {
        await db.query('DELETE FROM sessions WHERE member_id = ?', [member.id]);
      }
      await db.query(`
        UPDATE members SET weekly_availability = ?, seed_weekly_rules = '[]', seed_fields = '[]',
          password_hash = ?, seed_password = 0, has_edited_profile = seed_profile_edited
          ${defaults.map(([field]) => `, ${field} = ?`).join('')}
        WHERE id = ?
      `, [JSON.stringify(weekly), needsPasswordReset ? '' : member.password_hash,
        ...defaults.map(([, value]) => value), member.id]);
    } else {
      await db.query('DELETE FROM sessions WHERE member_id = ?', [member.id]);
      await db.query('DELETE FROM members WHERE id = ?', [member.id]);
    }
  }

  return {
    removed: { members: members.length - retainedMembers.length, meetups: meetups.length,
      windows: windows.length, photos: photos.length },
    retained: { members: retainedMembers, meetups: retainedMeetups },
  };
}
