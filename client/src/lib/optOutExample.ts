/**
 * The opt-out line both forms show as an example. It was only ever a grey hint:
 * switched on with the box still empty, nothing was added to any email
 * (2026-12-31). Switching it on now puts the example in, ready to change.
 */
export const OPT_OUT_EXAMPLE = "If you don't want to hear from me again, please <%let me know%>.";

export const optOutTurnedOn = (message: string): string => (message.trim() ? message : OPT_OUT_EXAMPLE);
