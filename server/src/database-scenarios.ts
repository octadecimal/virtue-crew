import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EntityManager } from 'typeorm';
import { hashPassword } from './credentials';
import { storePhoto } from './profile-photo';
import { day, minute, pacificDate, pacificTime } from './schedule';

const [sun, mon, tue, wed, thu, fri, sat] = [0, 1, 2, 3, 4, 5, 6];
const [northwest, southwest, eastside, henderson] = ['Northwest', 'Southwest', 'Eastside', 'Henderson'];

function crewDemo(now: number) {
  const today = pacificDate(now);
  const monday = today + (7 - ((new Date(today).getUTCDay() + 6) % 7)) * day;
  const wallDate = (weekday: number) => monday + ((weekday + 6) % 7) * day;
  const date = (weekday: number) => new Date(wallDate(weekday)).toISOString().slice(0, 10);
  const time = (weekday: number, clock: string) => {
    const [hours, minutes] = clock.split(':').map(Number);
    return pacificTime(wallDate(weekday) + (hours * 60 + minutes) * minute);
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
        INSERT INTO members(username, password_hash, display_name, phone, email, share_phone, share_chat, areas, weekly_availability, is_admin, active, has_edited_profile)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1) RETURNING id
      `, [
        'demo' + number, hashes[index], member.name, member.phone === 'blank' ? '' : '+170255501' + number,
        member.email ?? '', Number(member.phone === undefined), Number(!member.chatOff), JSON.stringify(member.areas),
        JSON.stringify(member.weekly), Number(Boolean(member.admin)), Number(!member.inactive),
      ]);
      ids.push(inserted.id);
      if (member.photo) {
        await storePhoto(db, inserted.id, await readFile(join(__dirname, 'assets', `${member.photo}.jpg`)));
      }
      if (member.window) {
        await db.query('INSERT INTO member_availability (member_id, start, end) VALUES (?, ?, ?)',
          [inserted.id, member.window.start, member.window.end]);
      }
    }

    for (const { title, organizer, weekday, duration, confirmed } of meetups) {
      const meetupDate = date(weekday);
      await db.query(`
        INSERT INTO meetups(title, start_date, end_date, duration_minutes, organizer_id, confirmed_start)
        VALUES (?, ?, ?, ?, ?, ?)
      `, [title, meetupDate, meetupDate, duration, ids[organizer - 1], confirmed ? time(weekday, confirmed) : null]);
    }
  };
}

export function databaseScenarios() {
  const requiresDemoPassword = process.env.NODE_ENV === 'production';
  if (!requiresDemoPassword && process.env.DEMO_SCENARIOS !== '1') return [];
  return [{ id: 'crew-demo', title: 'Crew demo', requiresDemoPassword, prepare: prepareCrewDemo }];
}
