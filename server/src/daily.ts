import { ServiceUnavailableException } from '@nestjs/common';

type RoomReference = { daily_room_name: string | null };
const dailyApi = 'https://api.daily.co/v1';

function failure() {
  return new ServiceUnavailableException('Daily video is temporarily unavailable. Try again.');
}

function dailyRequest(signal: AbortSignal) {
  const key = process.env.DAILY_API_KEY?.trim();
  if (!key) throw new ServiceUnavailableException('Daily video is not configured. Contact an administrator and try again.');
  return async (path: string, method: 'GET' | 'POST' | 'DELETE', body?: object) => {
    try {
      return await fetch(dailyApi + path, {
        method, signal, redirect: 'error',
        headers: { Authorization: `Bearer ${key}`, ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body),
      });
    } catch {
      throw failure();
    }
  };
}

async function responseObject(response: Response): Promise<Record<string, unknown>> {
  if (!response.ok) throw failure();
  const data: unknown = await response.json().catch(() => null);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw failure();
  return data as Record<string, unknown>;
}

export async function createDailyRoom(name: string, opensAt: number, closesAt: number) {
  const request = dailyRequest(AbortSignal.timeout(5000));
  const properties = {
    nbf: opensAt / 1000, exp: closesAt / 1000, enable_knocking: false, eject_at_room_exp: true,
  };
  let response = await request('/rooms', 'POST', { name, privacy: 'private', properties });
  // Daily rejects a duplicate name if an earlier creation succeeded before its response was lost.
  if (response.status === 400 || response.status === 409) {
    response = await request(`/rooms/${encodeURIComponent(name)}`, 'GET');
  }
  const { name: actualName, url, privacy, config } = await responseObject(response);
  if (actualName !== name || privacy !== 'private' || typeof url !== 'string'
    || !/^https:\/\/[a-z0-9-]+\.daily\.co\/[a-z0-9-]+$/.test(url) || !url.endsWith('/' + name)
    || !config || typeof config !== 'object'
    || Object.entries(properties).some(([key, value]) => Reflect.get(config, key) !== value)) {
    throw failure();
  }
  return url;
}

export async function dailyJoinUrl(roomName: string, roomUrl: string, displayName: string,
  isOwner: boolean, expiresAt: number) {
  const request = dailyRequest(AbortSignal.timeout(5000));
  const response = await request('/meeting-tokens', 'POST', {
    properties: {
      room_name: roomName, exp: expiresAt / 1000, is_owner: isOwner,
      ...(!isOwner && { permissions: { canAdmin: false } }),
      user_name: displayName, enable_recording_ui: false,
    },
  });
  const { token } = await responseObject(response);
  if (typeof token !== 'string' || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw failure();
  const url = new URL(roomUrl);
  url.searchParams.set('t', token);
  return url.href;
}

export async function deleteDailyRooms(rooms: RoomReference[]) {
  const names = rooms.flatMap(room => room.daily_room_name ?? []);
  if (!names.length) return;
  const signal = AbortSignal.timeout(5000);
  try {
    const request = dailyRequest(signal);
    const results = await Promise.allSettled(names.map(async name => {
      const response = await request(`/rooms/${encodeURIComponent(name)}`, 'DELETE');
      if (!response.ok && response.status !== 404) throw failure();
    }));
    const failed = names.filter((_, index) => results[index].status === 'rejected');
    if (failed.length) console.warn(`Daily cleanup failed for rooms: ${failed.join(', ')}. Room expiration remains in effect.`);
  } catch {
    console.warn(`Daily cleanup failed for rooms: ${names.join(', ')}. Room expiration remains in effect.`);
  }
}
