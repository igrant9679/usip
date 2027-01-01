/** Said when a deal is made: how many people a campaign was writing to, or about to, get no more of it (services/are/businessBegins.ts). */
export const outOfCampaigns = (stopped: number | undefined): string | undefined =>
  !stopped ? undefined
    : stopped === 1 ? "One person there was in a campaign: its emails to them stop."
      : `${stopped} people there were in campaigns: the emails to them stop.`;
