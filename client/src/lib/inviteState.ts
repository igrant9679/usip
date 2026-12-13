export type InviteState = "active" | "pending" | "expired" | "deactivated";

/**
 * Where a member's invitation stands. Outstanding (invitePending) is the same
 * test the server uses to let anyone in: until it is accepted the person is
 * not a member, whatever their account looks like. It used to be read from the
 * account's login method, so somebody who already used Velocity elsewhere
 * showed as active while they had never joined, with no Resend (sweep
 * 2026-12-12). An invitation past its date shows as expired before the nightly
 * job gets to it.
 */
export function inviteStateOf(m: {
  deactivatedAt?: unknown; invitePending?: unknown; loginMethod?: string | null; hasPassword?: unknown; inviteExpiresAt?: string | Date | null;
}): InviteState {
  if (m.deactivatedAt) return "deactivated";
  const neverSignedIn = (m.loginMethod === "invite" || m.loginMethod === "expired_invite") && !Number(m.hasPassword);
  if (!Number(m.invitePending) && !neverSignedIn) return "active";
  const expiredByDate = m.inviteExpiresAt && new Date(m.inviteExpiresAt).getTime() <= Date.now();
  // The account's "expired" mark is about whichever invitation lapsed; this
  // workspace's own date decides when it has one.
  if (expiredByDate || (m.loginMethod === "expired_invite" && !m.inviteExpiresAt)) return "expired";
  return "pending";
}
