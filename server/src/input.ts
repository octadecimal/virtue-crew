import { BadRequestException } from '@nestjs/common';
import { meetupDescriptionMaxLength, type MeetupType } from './meetup-limits';

export function meetupType(value: unknown): MeetupType {
  if (value !== 'inPerson' && value !== 'virtual') throw new BadRequestException('Choose In Person or Virtual.');
  return value;
}

export function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('Send a JSON object.');
  }
  return value as Record<string, unknown>;
}

export function trimmed(value: unknown, label: string, max: number, min = 1) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (typeof value !== 'string' || result.length < min || result.length > max) {
    throw new BadRequestException(`${label} must be ${min}–${max} characters.`);
  }
  return result;
}

export function displayName(value: unknown) {
  return trimmed(value, 'Display name', 80);
}

export function optionalDescription(value: unknown) {
  return value == null ? null : trimmed(value, 'Description', meetupDescriptionMaxLength, 0) || null;
}

export function optionalLocation(value: unknown, label: 'Location name' | 'Location address') {
  return value == null ? null : trimmed(value, label, 200, 0) || null;
}

export function username(value: unknown) {
  const name = trimmed(value, 'Username', 32, 3);
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
    throw new BadRequestException('Use letters, numbers, underscores, or hyphens for your username.');
  }
  return name;
}

export function password(value: unknown, min = 8) {
  if (typeof value !== 'string' || value.length < min || value.length > 128 || !value.trim()) {
    throw new BadRequestException(`Password must be ${min}–128 characters.`);
  }
  return value;
}

export function flag(value: unknown, label: string) {
  if (typeof value !== 'boolean') throw new BadRequestException(`${label} must be true or false.`);
  return value;
}

export function id(value: unknown) {
  const number = typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) {
    throw new BadRequestException('Invalid ID.');
  }
  return number;
}
