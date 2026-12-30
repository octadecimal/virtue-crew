import type { OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { DataSource, type EntityManager } from 'typeorm';
import { normalizeActivityName, pruneActivity } from './admin-activity';
import { pruneAvailabilityExceptions } from './availability';
import { pruneMessageReports } from './message-reports';
import { refillSeries } from './meetup-series';
import { backfillMentionHandles } from './mention-handles';
import {
  InitialSchema1760000000000, MemberAvailability1760000000001, RootAdmin1760000000002,
  MemberLastLogin1760000000003, MemberProfileEdited1760000000004, MeetupSpot1760000000005,
  MemberEmail1760000000005, MemberPhoto1760000000006, MemberEmailSharing1760000000006,
  MemberAboutMe1760000000007,
  MeetupProposals1760000000008, DemoDataProvenance1760000000008, MemberContactAudiences1760000000009,
  MeetupDescription1760000000010, ChatMessages1760000000010, MeetupManagement1760000000011,
  InviteRecipient1760000000012, AdminRecordIdSequences1760000000013, MemberSetup1760000000013, MemberSetupName1760000000014,
  MemberSetupOnNextOpen1760000000015, ChatMessageActions1760000000015, PushNotifications1760000000015,
  MemberSetupCrewCode1760000000016, MemberNotificationSetup1760000000016, ChatJoinNotices1760000000017,
  AdminActivity1760000000018, VirtualMeetups1760000000019, ChatMentions1760000000019, MemberLastActive1760000000019,
  ChatPhotos1760000000020, ChatReactions1760000000020, NotificationReminders1760000000021,
  MemberReminders1760000000022, ScheduleTimeZones1760000000023, ChatReplies1760000000024, ChatConversationDetails1760000000024,
  DeviceCheckinTimeZones1760000000025, MemberBoundaries1760000000026, NativePush1760000000026, DeviceNotificationTiming1760000000027,
  ChatPolls1760000000028, ChatAnnouncements1760000000028, ChatPollResultVisibility1760000000029, SobrietyMilestones1760000000030, MeetupAttendancePrivacy1760000000031,
  MemberAvailabilityExceptions1760000000032, ChatAttendanceNotices1760000000033,
  ActivityIdeas1760000000034, MeetupFeedback1760000000034, SpontaneousInvitations1760000000034, MeetupPhotos1760000000034,
  MeetupSeries1760000000034,
  MeetupPhotoReports1760000000035, MeetupWelcome1760000000035,
  ConnectionReminders1760000000036, MeetupSeriesWelcomeNote1760000000036, ChatQuickInvites1760000000036,
  VirtualQuickInvites1760000000037, HomeActivity1760000000038, MemberTerms1760000000039, SoberDateReminders1760000000040, ChatMeetupPhotos1760000000041,
  ChatDailyTips1760000000041, MeetupLocationAddress1760000000042, QuickInviteLocationAddress1760000000043, MemberGoogleIdentity1760000000043,
  MeetupSeriesFrequency1760000000044, ChatDailyRoundups1760000000045, LazyMeetupSeries1760000000046,
  ChatRoundupEditions1760000000047, ChatRoundupSnapshots1760000000048, HomeMeetupChangeDetails1760000000049,
  ChatRoundupUpcoming1760000000050, ChatClosedConversations1760000000051,
} from './migration';
import { pruneHomeMeetupChanges } from './home-meetup-changes';
import { provisionRootAdmin, type RootCredential } from './root-admin';
import { inQuietHours } from './schedule';

export class Database implements OnApplicationBootstrap, OnApplicationShutdown {
  private pending = Promise.resolve();
  private activityCleanup?: NodeJS.Timeout;
  private availabilityCleanup?: NodeJS.Timeout;
  private seriesRefill?: NodeJS.Timeout;
  onMeetupsGenerated?: (ids: number[]) => void;

  constructor(private readonly source: DataSource, readonly rootCredential?: RootCredential) {}

  run<T>(operation: (db: EntityManager) => Promise<T>): Promise<T> {
    // TypeORM shares one SQLite connection, so requests must stay outside each other's transactions.
    const result = this.pending.then(() => operation(this.source.manager));
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }

  async onApplicationBootstrap() {
    this.availabilityCleanup = setInterval(() => {
      void this.run(pruneAvailabilityExceptions).catch(() => console.error('Availability exception cleanup failed.'));
    }, 60 * 1000);
    this.availabilityCleanup.unref();
    this.activityCleanup = setInterval(() => {
      void this.run(pruneActivity).catch(() => console.error('Admin activity cleanup failed.'));
      void this.run(pruneMessageReports).catch(() => console.error('Message report cleanup failed.'));
      void this.run(pruneHomeMeetupChanges).catch(() => console.error('Home activity cleanup failed.'));
    }, 60 * 60 * 1000);
    this.activityCleanup.unref();
    const refill = () => this.run(refillSeries).then(ids => this.onMeetupsGenerated?.(ids))
      .catch(() => console.error('Meetup series refill failed.'));
    this.seriesRefill = setInterval(() => void refill(), 60 * 1000);
    this.seriesRefill.unref();
    await refill();
  }

  onApplicationShutdown() {
    clearInterval(this.activityCleanup);
    clearInterval(this.availabilityCleanup);
    clearInterval(this.seriesRefill);
    return this.run(() => this.source.destroy());
  }
}

export async function openDatabase(path = process.env.DB_PATH || resolve(__dirname, '../../data/virtue-crew.sqlite'), rootCredential?: RootCredential) {
  const database = path === ':memory:' ? path : resolve(path);
  if (database !== ':memory:') await mkdir(dirname(database), { recursive: true });
  const source = new DataSource({
    type: 'better-sqlite3',
    database,
    enableWAL: true,
    prepareDatabase: db => {
      db.function('activity_name', { deterministic: true }, normalizeActivityName);
      db.function('in_quiet_hours', { deterministic: true }, inQuietHours);
    },
    migrations: [
      InitialSchema1760000000000, MemberAvailability1760000000001, RootAdmin1760000000002,
      MemberLastLogin1760000000003, MemberProfileEdited1760000000004, MeetupSpot1760000000005,
      // Email preview DBs already record these names. TypeORM keys migrations by name.
      MemberEmail1760000000005, MemberPhoto1760000000006, MemberEmailSharing1760000000006,
      MemberAboutMe1760000000007,
      MeetupProposals1760000000008, DemoDataProvenance1760000000008, MemberContactAudiences1760000000009,
      MeetupDescription1760000000010, ChatMessages1760000000010, MeetupManagement1760000000011,
      InviteRecipient1760000000012, AdminRecordIdSequences1760000000013, MemberSetup1760000000013, MemberSetupName1760000000014,
      // Each recorded migration keeps its original name even when timestamps coincide.
      MemberSetupOnNextOpen1760000000015, ChatMessageActions1760000000015, PushNotifications1760000000015,
      MemberSetupCrewCode1760000000016, MemberNotificationSetup1760000000016, ChatJoinNotices1760000000017,
      AdminActivity1760000000018, VirtualMeetups1760000000019, ChatMentions1760000000019, MemberLastActive1760000000019,
      ChatPhotos1760000000020, ChatReactions1760000000020, NotificationReminders1760000000021,
      MemberReminders1760000000022, ScheduleTimeZones1760000000023, ChatReplies1760000000024, ChatConversationDetails1760000000024,
      DeviceCheckinTimeZones1760000000025, MemberBoundaries1760000000026, NativePush1760000000026, DeviceNotificationTiming1760000000027,
      ChatPolls1760000000028, ChatAnnouncements1760000000028, ChatPollResultVisibility1760000000029, SobrietyMilestones1760000000030, MeetupAttendancePrivacy1760000000031,
      MemberAvailabilityExceptions1760000000032, ChatAttendanceNotices1760000000033,
      ActivityIdeas1760000000034, MeetupFeedback1760000000034, SpontaneousInvitations1760000000034, MeetupPhotos1760000000034,
      MeetupSeries1760000000034,
      MeetupPhotoReports1760000000035, MeetupWelcome1760000000035,
      ConnectionReminders1760000000036, MeetupSeriesWelcomeNote1760000000036, ChatQuickInvites1760000000036,
      VirtualQuickInvites1760000000037, HomeActivity1760000000038, MemberTerms1760000000039, SoberDateReminders1760000000040, ChatMeetupPhotos1760000000041,
      ChatDailyTips1760000000041, MeetupLocationAddress1760000000042, QuickInviteLocationAddress1760000000043, MemberGoogleIdentity1760000000043,
      MeetupSeriesFrequency1760000000044, ChatDailyRoundups1760000000045, LazyMeetupSeries1760000000046,
      ChatRoundupEditions1760000000047, ChatRoundupSnapshots1760000000048, HomeMeetupChangeDetails1760000000049,
      ChatRoundupUpcoming1760000000050,
      ChatClosedConversations1760000000051,
    ],
    migrationsRun: true,
  });
  await source.initialize();
  try {
    await source.transaction(async db => {
      if (rootCredential) await provisionRootAdmin(db, rootCredential.id);
      // An older deployed binary can add members after the migration has run.
      await backfillMentionHandles(db);
    });
    await pruneActivity(source.manager);
    await pruneMessageReports(source.manager);
    await pruneHomeMeetupChanges(source.manager);
    await pruneAvailabilityExceptions(source.manager);
    return new Database(source, rootCredential);
  } catch (error) {
    await source.destroy();
    throw error;
  }
}
