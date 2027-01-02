/**
 * What of its settings one workspace can let another follow (owner,
 * 2026-12-31: "share its settings … with the new FundMyOrg workspace").
 *
 * One list for the server, which copies the columns, and the Sharing page,
 * which names them. Never here: a pause switch, sign-in and security rules,
 * billing and spending limits, keys, webhooks, a person's id, email that is
 * sent without anybody approving it (aiAutoSend*), and "last run" times.
 */
export type SharedSetting = {
  /** The workspace_settings column, or a brand voice field as "voice.<field>". */
  key: string;
  label: string;
  /** Its value in words; the default handles text, numbers, switches and lists. */
  show?: (v: unknown) => string;
  /** Said only as "different": the value is long, or names something members don't see. */
  quiet?: true;
};

export type SettingGroupId = "company" | "brand" | "region" | "sending" | "campaigns" | "autopilots" | "models";
export type SettingGroup = { id: SettingGroupId; label: string; what: string; settings: SharedSetting[] };

const MODE: Record<string, string> = { off: "Off", approval: "Approve", auto: "Auto", draft: "On" };
const mode = (v: unknown) => MODE[String(v)] ?? String(v);
const AUTONOMY: Record<string, string> = { full: "Full autonomy", batch_approval: "Batch approval", review_release: "Batch approval" };
const hour = (v: unknown) => { const h = Number(v); return h === 0 || h === 24 ? "midnight" : h === 12 ? "noon" : h < 12 ? `${h} AM` : `${h - 12} PM`; };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const words = (v: unknown) => String(v).replace(/_/g, " ");
const dial = (key: string, label: string): SharedSetting[] => [{ key: `${key}Mode`, label, show: mode }, { key: `${key}DailyCap`, label: `${label}, a day at most` }];

export const SETTING_GROUPS: SettingGroup[] = [
  {
    id: "company", label: "Company profile",
    what: "What the company does, its value proposition, industry, website, keywords and topics. The AI writers go by it.",
    settings: [
      { key: "companyDescription", label: "What the company does" },
      { key: "valueProposition", label: "Value proposition" },
      { key: "companyIndustry", label: "Industry" },
      { key: "companyWebsite", label: "Website" },
      { key: "companyKeywords", label: "Keywords" },
      { key: "companyTopics", label: "Topics" },
    ],
  },
  {
    id: "brand", label: "Brand",
    what: "The two brand colours, the brand voice and the default email signature.",
    settings: [
      { key: "brandPrimary", label: "Main colour" },
      { key: "brandAccent", label: "Second colour" },
      { key: "voice.tone", label: "Tone", show: words },
      { key: "voice.vocabulary", label: "Words to use" },
      { key: "voice.avoidWords", label: "Words to avoid" },
      { key: "voice.applyToAI", label: "Brand voice in AI writing" },
      { key: "emailSignature", label: "Default email signature" },
    ],
  },
  {
    id: "region", label: "Time zone and currency",
    what: "The time zone the send window and calendars go by, the currency, and when the fiscal year starts.",
    settings: [
      { key: "timezone", label: "Time zone", show: words },
      { key: "currency", label: "Currency" },
      { key: "fiscalYearStartMonth", label: "Fiscal year starts in", show: (v) => MONTHS[Number(v) - 1] ?? String(v) },
    ],
  },
  {
    id: "sending", label: "Sending rules",
    what: "The send window, open and click tracking, the opt-out line, and what happens to addresses that aren't valid.",
    settings: [
      { key: "sendWindowStartHour", label: "Sends from", show: hour },
      { key: "sendWindowEndHour", label: "Sends until", show: hour },
      { key: "sendWindowDays", label: "Sends on", show: (v) => String(v).split(",").map((d) => DAYS[Number(d)] ?? d).join(", ") },
      { key: "emailOpenTracking", label: "Open tracking" },
      { key: "emailClickTracking", label: "Click tracking" },
      { key: "emailUnsubscribeHeader", label: "One-click unsubscribe" },
      { key: "emailSequenceOptOutEnabled", label: "Opt-out line in sequences" },
      { key: "emailSequenceOptOutMessage", label: "Opt-out text" },
      { key: "blockInvalidEmailsFromSequences", label: "Keep invalid addresses out of sequences" },
      { key: "reverifyIntervalDays", label: "Check addresses again after", show: (v) => `${v} days` },
      { key: "reverifyStatuses", label: "Which addresses are checked again", show: (v) => (Array.isArray(v) ? v.map(words).join(", ") : String(v)) },
    ],
  },
  {
    id: "campaigns", label: "Campaign defaults",
    what: "What a new Revenue Engine campaign starts with, how many run at once, its notices, and which prospect sources are searched in which order.",
    settings: [
      { key: "areDefaultAutonomyMode", label: "Autonomy", show: (v) => AUTONOMY[String(v)] ?? words(v) },
      { key: "areDefaultDailySendCap", label: "Emails a day" },
      { key: "areDefaultAutoApproveThreshold", label: "Approves by itself from a score of" },
      { key: "areDefaultSignalToOpportunity", label: "A booked meeting makes a deal" },
      { key: "areDefaultChannels", label: "Channels" },
      { key: "areDefaultSequenceTemplate", label: "Sequence template", show: words },
      { key: "areMaxConcurrentCampaigns", label: "Campaigns at once" },
      { key: "areNotifyOnMeetingBooked", label: "Notice when a meeting is booked" },
      { key: "areNotifyOnAutoApprove", label: "Notice when people are approved by themselves" },
      { key: "areNotifyOnIcpUpdate", label: "Notice when the ideal customer profile changes" },
      { key: "areIcpRegenSchedule", label: "Ideal customer profile is worked out again", show: words },
      { key: "areSequenceQualityThreshold", label: "Lowest quality an email may have" },
      { key: "areScraperSources", label: "Prospect sources that are on", quiet: true },
      { key: "areSourceOrder", label: "Order the sources are tried in", quiet: true },
    ],
  },
  {
    id: "autopilots", label: "Autopilots",
    what: "The Off, Approve and Auto dials, each with its limit a day. Email auto-send and chat agents keep their own.",
    settings: [
      ...dial("taskAutopilot", "Task Autopilot"),
      { key: "autoTaskDailyCap", label: "Tasks other parts of Velocity may add, a day" },
      ...dial("meetingAutopilot", "Meeting Autopilot"),
      ...dial("conversationAutopilot", "Conversation Autopilot"),
      { key: "replyStartsDeal", label: "An answer with interest starts a deal" },
      ...dial("dealAutopilot", "Deal Autopilot"),
      { key: "stageMoveAutopilotMode", label: "Stage Moves", show: mode },
      ...dial("socialAutopilot", "Social Autopilot"),
      ...dial("jobChangeAutopilot", "Job Change Autopilot"),
      ...dial("enrichmentSweep", "Enrichment Sweep"),
      ...dial("companyBackfill", "Company Backfill"),
      { key: "followUpAutopilotMode", label: "Follow-up Autopilot", show: mode },
      ...dial("optimization", "Continuous Optimisation"),
      { key: "campaignRoutingMode", label: "Campaign Routing", show: mode },
      { key: "campaignRoutingDailyCap", label: "Campaign Routing, a day at most" },
      { key: "mondayBriefMode", label: "Monday brief", show: mode },
      { key: "nightlyPipelineEnabled", label: "AI Nightly Pipeline" },
      { key: "nightlyScoreThreshold", label: "AI Nightly Pipeline, from a score of" },
    ],
  },
  {
    id: "models", label: "AI models",
    what: "Which AI provider and model each kind of work uses. The keys are shared separately, below.",
    settings: [
      { key: "aiDefaultProvider", label: "Default provider" },
      { key: "anthropicModel", label: "Anthropic model" },
      { key: "openaiModel", label: "OpenAI model" },
      { key: "geminiModel", label: "Google Gemini model" },
      { key: "deepseekModel", label: "DeepSeek model" },
      { key: "openrouterModel", label: "OpenRouter model" },
      { key: "aiTierModels", label: "Models of the three tiers", quiet: true },
      { key: "aiTaskTiers", label: "Work moved to another tier", quiet: true },
      { key: "researchModel", label: "Research model" },
    ],
  },
];

export const SETTING_GROUP_IDS = SETTING_GROUPS.map((g) => g.id) as [SettingGroupId, ...SettingGroupId[]];
/** "Sending rules" in the middle of a sentence; "AI models" stays as it is. */
export const groupInText = (g: SettingGroup): string => (/^[A-Z]{2}/.test(g.label) ? g.label : g.label[0]!.toLowerCase() + g.label.slice(1));
export const settingGroup = (id: string): SettingGroup | undefined => SETTING_GROUPS.find((g) => g.id === id);

/** A setting's value as somebody reads it. */
export function showSetting(s: SharedSetting, v: unknown): string {
  if (v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) return "not set";
  if (s.quiet) return "set";
  if (s.show) return s.show(v);
  if (typeof v === "boolean") return v ? "on" : "off";
  const text = Array.isArray(v) ? v.map(String).join(", ")
    : typeof v === "object" ? Object.entries(v as Record<string, unknown>).filter(([, on]) => on).map(([k]) => words(k)).join(", ") || "none"
      : String(v);
  const one = text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return one.length > 90 ? `${one.slice(0, 88).trimEnd()}…` : one;
}
