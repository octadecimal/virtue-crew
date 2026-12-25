/** The background for a member's initials, the same one wherever it is used. */
export const avatarTint = (memberId: number) => `avatar-tint-${memberId % 5 + 1}`;
