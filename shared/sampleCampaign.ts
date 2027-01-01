/**
 * The campaign that comes with the sample data (server/seedAreDemo.ts). Its
 * people are made up, so no engine works it, it can't be started, and it isn't
 * a workspace's own first campaign (2027-01-01). Known by its name, like the
 * rest of the sample data (services/sampleData.ts).
 */
export const isSampleCampaign = (name?: string | null): boolean => /^\s*\[demo\]/i.test(name ?? "");

/** The same in SQL: MySQL's LIKE ignores case here, and "[" stands for itself. */
export const SAMPLE_CAMPAIGN_LIKE = "[demo]%";

export const SAMPLE_CANT_START = "This is the sample campaign. Its people are made up, so it can't be started. Make a campaign of your own instead.";
