import { Schema, model, Types, type InferSchemaType, type HydratedDocument } from 'mongoose';

const tenantId = { type: Schema.Types.ObjectId, required: true, index: true } as const;

const tenantSchema = new Schema({
  name: { type: String, required: true },
  timezone: { type: String, default: 'Asia/Kolkata' },
  // Brief, alerts and budget ceiling. Empty means the defaults in @puppy/shared.
  performance: { type: Schema.Types.Mixed, default: null },
  lastBriefDay: { type: String, default: null },
  // Funnel rates, counselor capacity and other planning defaults. Empty means DEFAULT_PLANNING.
  planning: { type: Schema.Types.Mixed, default: null },
}, { timestamps: true });

const userSchema = new Schema({
  tenantId,
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: ['owner', 'viewer'], required: true },
  emailConfirmed: { type: Boolean, default: false },
  // Set only by deploy/make-admin.sh on the server. No page or API can grant it.
  platformAdmin: { type: Boolean, default: false },
  // Part of every session cookie. Raising it signs the person out everywhere.
  sessionVersion: { type: Number, default: 0 },
}, { timestamps: true });

const availableSchema = new Schema({
  externalId: String, name: String, currency: String, timezone: String,
  health: String, healthNote: String, managerId: { type: String, default: null },
}, { _id: false });

const connectionSchema = new Schema({
  tenantId,
  network: { type: String, enum: ['meta', 'google', 'openai'], required: true },
  externalUserId: { type: String, required: true },
  login: { type: String, default: '' },
  status: { type: String, enum: ['choose_accounts', 'connected', 'needs_reconnect'], required: true },
  isDemo: { type: Boolean, default: false },
  sealedToken: { type: String, select: false },
  tokenExpiresAt: { type: Date, default: null },
  available: { type: [availableSchema], default: [] },
  warnings: { type: [String], default: [] },
  grantedScopes: { type: [String], default: [] },
  // Meta: turned on only by the ad creation sign-in, never by a normal one. ChatGPT Ads: the owner's own switch.
  canPublish: { type: Boolean, default: false },
  // ChatGPT Ads only: the owner lets Puppy pause and restart with this key. At Meta, canPublish covers it.
  canControl: { type: Boolean, default: false },
  connectedAt: { type: Date, required: true },
}, { timestamps: true });
connectionSchema.index({ tenantId: 1, network: 1, externalUserId: 1 }, { unique: true });

const accountSchema = new Schema({
  tenantId,
  connectionId: { type: Schema.Types.ObjectId, required: true, index: true },
  network: { type: String, enum: ['meta', 'google', 'openai'], required: true },
  externalId: { type: String, required: true },
  managerId: { type: String, default: null },
  name: { type: String, required: true },
  currency: { type: String, required: true },
  timezone: { type: String, required: true },
  health: { type: String, default: 'unknown' },
  healthNote: { type: String, default: '' },
  isDemo: { type: Boolean, default: false },
  syncState: { type: String, enum: ['queued', 'syncing', 'ok', 'error'], default: 'queued' },
  syncError: { type: String, default: null },
  lastSyncedAt: { type: Date, default: null },
  // Ad sets and ads are read after the campaigns. If only they fail, campaign numbers still update.
  adsError: { type: String, default: null },
}, { timestamps: true });
accountSchema.index({ tenantId: 1, network: 1, externalId: 1 }, { unique: true });

const metricSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, required: true },
  accountId: { type: Schema.Types.ObjectId, required: true },
  campaignId: { type: String, required: true },
  campaignName: { type: String, default: '' },
  campaignStatus: { type: String, default: '' },
  date: { type: String, required: true },
  // Integer millionths of the account currency, so daily sums never pick up float error.
  spendMicros: { type: Number, required: true },
  impressions: { type: Number, required: true },
  clicks: { type: Number, required: true },
  results: { type: Number, required: true },
  syncId: { type: String, required: true },
});
metricSchema.index({ accountId: 1, campaignId: 1, date: 1 }, { unique: true });
metricSchema.index({ tenantId: 1, accountId: 1, date: 1 });

const adMetricSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, required: true },
  accountId: { type: Schema.Types.ObjectId, required: true },
  campaignId: { type: String, required: true },
  campaignName: { type: String, default: '' },
  adsetId: { type: String, required: true },
  adsetName: { type: String, default: '' },
  adsetStatus: { type: String, default: '' },
  adId: { type: String, required: true },
  adName: { type: String, default: '' },
  adStatus: { type: String, default: '' },
  creativeId: { type: String, default: '' },
  date: { type: String, required: true },
  spendMicros: { type: Number, required: true },
  impressions: { type: Number, required: true },
  clicks: { type: Number, required: true },
  results: { type: Number, required: true },
  syncId: { type: String, required: true },
});
adMetricSchema.index({ accountId: 1, adId: 1, date: 1 }, { unique: true });
adMetricSchema.index({ tenantId: 1, accountId: 1, date: 1 });

const creativeSchema = new Schema({
  tenantId,
  accountId: { type: Schema.Types.ObjectId, required: true },
  creativeId: { type: String, required: true },
  kind: { type: String, enum: ['image', 'video', 'text'], required: true },
  title: { type: String, default: '' },
  body: { type: String, default: '' },
  cta: { type: String, default: '' },
  // The network's link expires within days, so the picture itself is kept.
  sourceUrl: { type: String, default: null },
  image: { type: Buffer, select: false },
  imageType: { type: String, default: null },
  imageTriedAt: { type: Date, default: null },
}, { timestamps: true });
creativeSchema.index({ accountId: 1, creativeId: 1 }, { unique: true });

const watchSchema = new Schema({
  tenantId,
  kind: { type: String, enum: ['keyword', 'meta_page', 'google_advertiser'], required: true },
  value: { type: String, required: true },
  label: { type: String, default: '' },
  mediaType: { type: String, enum: ['all', 'video', 'image'], default: 'all' },
  languages: { type: [String], default: [] },
  lastRunAt: { type: Date, default: null },
  lastError: { type: String, default: null },
  adsFound: { type: Number, default: 0 },
}, { timestamps: true });
watchSchema.index({ tenantId: 1, kind: 1, value: 1, mediaType: 1 }, { unique: true });

const mediaSchema = new Schema({ kind: { type: String, enum: ['image', 'video'] }, file: String, type: String, size: Number }, { _id: false });
const competitorAdSchema = new Schema({
  tenantId,
  source: { type: String, enum: ['meta', 'google'], required: true },
  externalId: { type: String, required: true },
  advertiser: { type: String, default: '' },
  advertiserId: { type: String, default: '' },
  format: { type: String, enum: ['video', 'image', 'carousel', 'text'], default: 'text' },
  body: { type: String, default: '' },
  title: { type: String, default: '' },
  cta: { type: String, default: '' },
  link: { type: String, default: '' },
  startDate: { type: Date, default: null },
  endDate: { type: Date, default: null },
  active: { type: Boolean, default: false },
  versions: { type: Number, default: 1 },
  platforms: { type: [String], default: [] },
  language: { type: String, default: 'en' },
  cities: { type: [String], default: [] },
  sourceLink: { type: String, default: null },
  // Links from the network expire within days, so the files are copied once and kept.
  mediaUrls: { type: [{ kind: String, url: String, alt: String, _id: false }], default: [] },
  media: { type: [mediaSchema], default: [] },
  mediaTriedAt: { type: Date, default: null },
  mediaTries: { type: Number, default: 0 },
  watchIds: { type: [Schema.Types.ObjectId], default: [] },
  firstSeenAt: { type: Date, required: true },
  lastSeenAt: { type: Date, required: true },
});
competitorAdSchema.index({ tenantId: 1, source: 1, externalId: 1 }, { unique: true });
competitorAdSchema.index({ tenantId: 1, lastSeenAt: -1 });

const sceneSchema = new Schema({ seconds: Number, shows: String, onScreen: String, voiceover: String }, { _id: false });
const ideaSchema = new Schema({
  name: String, why: String, format: String, language: String, primaryText: String, headline: String, description: String, cta: String,
  scenes: { type: [sceneSchema], default: [] }, careful: { type: String, default: '' },
  status: { type: String, enum: ['new', 'approved', 'rejected'], default: 'new' },
}, { _id: false });
const ideaSetSchema = new Schema({
  tenantId,
  brief: { product: String, offer: String, city: String, language: String, notes: String },
  state: { type: String, enum: ['writing', 'done', 'failed'], default: 'writing' },
  error: { type: String, default: null },
  ideas: { type: [ideaSchema], default: [] },
  basis: { competitorAds: Number, winners: Number, ownAds: Number },
  model: { type: String, default: null },
  inputTokens: { type: Number, default: 0 },
  outputTokens: { type: Number, default: 0 },
  cost: { type: Number, default: null },
  createdBy: { type: String, required: true },
}, { timestamps: true });
ideaSetSchema.index({ tenantId: 1, createdAt: -1 });

// An ad being prepared in Puppy. It reaches Meta only after the owner approves it, and always paused.
/** One platform's part of an ad. */
const adTargetSchema = new Schema({
  accountId: { type: Schema.Types.ObjectId, default: null },
  connectionId: { type: Schema.Types.ObjectId, default: null },
  // Whole units of the ad account's currency.
  dailyBudget: { type: Number, default: 0 },
  // Meta only.
  pageId: { type: String, default: '' },
  pageName: { type: String, default: '' },
  leadFormId: { type: String, default: '' },
  // ChatGPT Ads only.
  title: { type: String, default: '' }, body: { type: String, default: '' }, link: { type: String, default: '' },
  places: { type: [{ id: String, name: String, _id: false }], default: [] },
  hints: { type: [String], default: [] },
  goalId: { type: String, default: '' }, goalName: { type: String, default: '' },
  bid: { type: Number, default: 0 },
  status: { type: String, enum: ['draft', 'approved', 'publishing', 'published', 'in_review', 'active', 'rejected', 'failed'], default: 'draft' },
  // Each is saved the moment the platform returns it, so a retry never makes the same thing twice.
  ids: { type: Schema.Types.Mixed, default: undefined },
  // The last day as it was approved. A later edit for another platform does not change it.
  endsOn: { type: String, default: null },
  error: { type: String, default: null },
  reviewNote: { type: String, default: null },
  // When Puppy saw that the ad was deleted or archived there. It can no longer spend.
  removedAt: { type: Date, default: null },
  publishedAt: { type: Date, default: null },
}, { _id: false });

/** An ad filled in once and created on every platform in `targets`, each with its own budget and outcome. */
const adDraftSchema = new Schema({
  tenantId,
  name: { type: String, default: 'New ad' },
  targets: {
    meta: { type: adTargetSchema, default: undefined },
    google: { type: adTargetSchema, default: undefined },
    openai: { type: adTargetSchema, default: undefined },
  },
  ideaSetId: { type: Schema.Types.ObjectId, default: null },
  ideaIndex: { type: Number, default: null },
  objective: { type: String, enum: ['leads', 'traffic'], default: 'leads' },
  link: { type: String, default: '' },
  // Calendar days in the account's time zone, the last one included.
  startDate: { type: String, default: '' },
  endDate: { type: String, default: null },
  targeting: {
    // Cities, and with a `kind` pincodes and whole states or countries.
    cities: { type: [{ key: String, name: String, radius: { type: Number, default: null }, kind: { type: String, enum: ['region', 'country', 'zip'] }, country: String, region: String, city: String, _id: false }], default: [] },
    ageMin: { type: Number, default: 18 }, ageMax: { type: Number, default: 65 },
    genders: { type: String, enum: ['all', 'men', 'women'], default: 'all' },
    // Meta's own number for each language, with its name to show. Empty means every language.
    languages: { type: [{ key: Number, name: String, _id: false }], default: [] },
    advantageAudience: { type: Boolean, default: false },
    // No placements means Meta chooses.
    where: { placements: { type: [String], default: [] }, devices: { type: String, enum: ['all', 'mobile', 'desktop'], default: 'all' } },
    who: { details: { type: [{ id: String, name: String, kind: String, _id: false }], default: [] }, education: { type: [Number], default: [] } },
  },
  creative: {
    format: { type: String, enum: ['image', 'video'], default: 'image' },
    primaryText: { type: String, default: '' }, headline: { type: String, default: '' }, description: { type: String, default: '' },
    cta: { type: String, default: 'LEARN_MORE' },
    mediaFile: { type: String, default: null },
  },
  createdBy: { type: String, required: true },
  approvedBy: { type: String, default: null },
  approvedAt: { type: Date, default: null },
}, { timestamps: true });
adDraftSchema.index({ tenantId: 1, createdAt: -1 });

const alertSchema = new Schema({
  tenantId,
  kind: { type: String, required: true },
  // The same problem on the same day is one alert, however often the check runs.
  key: { type: String, required: true },
  urgent: { type: Boolean, default: false },
  title: { type: String, required: true },
  detail: { type: String, default: '' },
  day: { type: String, required: true },
  dismissedAt: { type: Date, default: null },
  emailedAt: { type: Date, default: null },
}, { timestamps: true });
alertSchema.index({ tenantId: 1, key: 1 }, { unique: true });
alertSchema.index({ tenantId: 1, createdAt: -1 });

const crmSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, required: true, unique: true },
  provider: { type: String, required: true },
  url: { type: String, default: '' },
  authHeader: { type: String, default: '' },
  sealedToken: { type: String, default: null, select: false },
  recordsPath: { type: String, default: '' },
  mapping: { type: Schema.Types.Mixed, default: {} },
  // Stage name as the client writes it -> funnel step.
  stageMap: { type: Schema.Types.Mixed, default: {} },
  // Names in the CRM the owner linked to a campaign: [{ key, campaignId }].
  nameLinks: { type: Schema.Types.Mixed, default: [] },
  // The owner's choice of group for lost reasons, where it differs from Puppy's guess.
  reasonMap: { type: Schema.Types.Mixed, default: [] },
  syncing: { type: Boolean, default: false },
  lastSyncAt: { type: Date, default: null },
  lastError: { type: String, default: null },
  // Call recordings: a second address of the same CRM, read with the same key.
  calls: {
    url: { type: String, default: '' },
    recordsPath: { type: String, default: '' },
    mapping: { type: Schema.Types.Mixed, default: {} },
    source: { type: String, enum: ['auto', 'recording'], default: 'auto' },
    monthlyMinutes: { type: Number, default: 1000 },
    minSeconds: { type: Number, default: 60 },
    lastReadAt: { type: Date, default: null },
    lastError: { type: String, default: null },
  },
}, { timestamps: true });

// One recorded call. Only what the analysis found is kept: never the audio, the words said, or the student's details.
const callObjectionSchema = new Schema({ kind: String, note: String, handled: Boolean }, { _id: false });
const callSchema = new Schema({
  tenantId,
  externalId: { type: String, required: true },
  leadId: { type: String, default: '' },
  counselor: { type: String, default: '' },
  at: { type: Date, required: true },
  seconds: { type: Number, default: null },
  // Kept only until the review is done: the link to the audio, and the CRM's transcript when it gives one.
  recordingUrl: { type: String, default: '', select: false },
  transcript: { type: String, default: '', select: false },
  // Where the words came from: the CRM's transcript, or Sarvam from the recording.
  via: { type: String, default: '' },
  state: { type: String, enum: ['waiting', 'sent', 'done', 'skipped', 'failed'], default: 'waiting' },
  note: { type: String, default: '' },
  batchId: { type: Schema.Types.ObjectId, default: null },
  fileName: { type: String, default: '' },
  talkedTo: { type: String, default: '' },
  language: { type: String, default: '' },
  outcome: { type: String, default: '' },
  score: { type: Number, default: null },
  summary: { type: String, default: '' },
  tip: { type: String, default: '' },
  objections: { type: [callObjectionSchema], default: [] },
  checks: { type: Schema.Types.Mixed, default: {} },
  // Length of the call reviewed, counted against the month's minutes.
  speechSeconds: { type: Number, default: 0 },
  // Rupees.
  cost: { type: Number, default: 0 },
  model: { type: String, default: '' },
  doneAt: { type: Date, default: null },
}, { timestamps: true });
callSchema.index({ tenantId: 1, externalId: 1 }, { unique: true });
callSchema.index({ tenantId: 1, state: 1, at: -1 });

// One Sarvam job: up to 20 recordings turned into text together.
const callBatchSchema = new Schema({
  tenantId,
  jobId: { type: String, required: true },
  state: { type: String, enum: ['running', 'done', 'failed'], default: 'running' },
  polls: { type: Number, default: 0 },
}, { timestamps: true });

// One lead from the client's CRM. Only what ties it to an ad and its stage: never a name, phone or email.
const crmLeadSchema = new Schema({
  tenantId,
  externalId: { type: String, required: true },
  created: { type: String, required: true },
  campaign: { type: String, default: '' },
  campaignKey: { type: String, default: '' },
  campaignId: { type: String, default: '' },
  // Set when campaignId comes from a name the owner linked: what the CRM itself had there, so the link can be undone.
  linkedFrom: { type: String, default: null },
  adId: { type: String, default: '' },
  stage: { type: String, default: '' },
  // Amount paid so far, when the client's CRM shares it. Null when unknown.
  fee: { type: Number, default: null },
  // When the lead came in and was first called, to measure speed. Null when the CRM does not share the time.
  createdAt: { type: Date, default: null },
  firstCallAt: { type: Date, default: null },
  // Where the lead came from (website, walk-in), when the CRM keeps it apart from the campaign.
  source: { type: String, default: '' },
  // The staff member who handles the lead (never the lead's own name), and why a lost lead was lost.
  counselor: { type: String, default: '' },
  lostReason: { type: String, default: '' },
  // Since when the lead is in its stage: the CRM's own time when it shares one, otherwise the first CRM read that saw the stage.
  stageAt: { type: Date, default: null },
  // Every stage Puppy has seen the lead in, to tell how far a lost lead had got.
  stagesSeen: { type: [String], default: [] },
  syncedAt: { type: Date, required: true },
});
crmLeadSchema.index({ tenantId: 1, externalId: 1 }, { unique: true });
crmLeadSchema.index({ tenantId: 1, created: 1 });

// A course or product the client sells, with the money that decides what an admission may cost.
const productSchema = new Schema({
  tenantId,
  name: { type: String, required: true },
  fee: { type: Number, required: true },
  deliveryCost: { type: Number, default: 0 },
  otherCost: { type: Number, default: 0 },
  profitWanted: { type: Number, default: 0 },
  campaigns: { type: [{ id: String, name: String, _id: false }], default: [] },
}, { timestamps: true });

// Who owns an issue in the report, by when, and whether it is done. The issue itself is worked out each time.
const issueNoteSchema = new Schema({
  tenantId,
  key: { type: String, required: true },
  owner: { type: String, default: '' },
  due: { type: String, default: null },
  done: { type: Boolean, default: false },
}, { timestamps: true });
issueNoteSchema.index({ tenantId: 1, key: 1 }, { unique: true });

// A saved plan for a batch: what the owner entered, the numbers worked out when saved, and the checklist ticks.
const planSchema = new Schema({
  tenantId,
  input: { type: Schema.Types.Mixed, required: true },
  result: { type: Schema.Types.Mixed, required: true },
  ticked: { type: [String], default: [] },
  createdBy: { type: String, default: '' },
}, { timestamps: true });

const oauthStateSchema = new Schema({
  _id: { type: String },
  tenantId, userId: { type: Schema.Types.ObjectId, required: true },
  network: { type: String, required: true },
  purpose: { type: String, enum: ['connect', 'publish'], default: 'connect' },
  // The connection being upgraded, when the purpose is publish.
  connectionId: { type: Schema.Types.ObjectId, default: null },
  expiresAt: { type: Date, required: true, expires: 0 },
});

const emailTokenSchema = new Schema({
  _id: { type: String },
  userId: { type: Schema.Types.ObjectId, required: true, index: true },
  email: { type: String, required: true },
  purpose: { type: String, enum: ['reset', 'confirm'], required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
});

const settingSchema = new Schema({
  _id: { type: String },
  sealed: { type: String, required: true },
}, { timestamps: true });

const activitySchema = new Schema({
  tenantId, actor: { type: String, required: true }, text: { type: String, required: true },
  at: { type: Date, default: Date.now },
});
activitySchema.index({ tenantId: 1, at: -1 });

export const Tenant = model('Tenant', tenantSchema);
export const User = model('User', userSchema);
export const Connection = model('Connection', connectionSchema);
export const Account = model('AdAccount', accountSchema);
export const Metric = model('MetricDaily', metricSchema);
export const AdMetric = model('AdMetricDaily', adMetricSchema);
export const Creative = model('Creative', creativeSchema);
export const Watch = model('CompetitorWatch', watchSchema);
export const CompetitorAd = model('CompetitorAd', competitorAdSchema);
export const IdeaSet = model('IdeaSet', ideaSetSchema);
export const AdDraft = model('AdDraft', adDraftSchema);
/** Where cities and states lie. Public facts, the same for every workspace. */
const mapAreaSchema = new Schema({ _id: String, area: { type: Schema.Types.Mixed, default: null }, expiresAt: { type: Date, required: true, expires: 0 } });
export const MapArea = model('MapArea', mapAreaSchema);
export const Alert = model('Alert', alertSchema);
export const Crm = model('CrmConnection', crmSchema);
export const CrmLead = model('CrmLead', crmLeadSchema);
export const Call = model('CrmCall', callSchema);
export const CallBatch = model('CallBatch', callBatchSchema);
export const Product = model('Product', productSchema);
export const IssueNote = model('IssueNote', issueNoteSchema);
export const Plan = model('Plan', planSchema);
export const OAuthState = model('OAuthState', oauthStateSchema);
export const EmailToken = model('EmailToken', emailTokenSchema);
export const Setting = model('Setting', settingSchema);
export const Activity = model('Activity', activitySchema);

export type ConnectionDoc = HydratedDocument<InferSchemaType<typeof connectionSchema>>;
export type AccountDoc = HydratedDocument<InferSchemaType<typeof accountSchema>>;
export type AdDraftDoc = HydratedDocument<InferSchemaType<typeof adDraftSchema>>;
export type UserDoc = HydratedDocument<InferSchemaType<typeof userSchema>>;
export type EmailTokenDoc = HydratedDocument<InferSchemaType<typeof emailTokenSchema>>;
export type OAuthStateDoc = HydratedDocument<InferSchemaType<typeof oauthStateSchema>>;
export type Id = Types.ObjectId;
export type WatchDoc = HydratedDocument<InferSchemaType<typeof watchSchema>>;
export type CompetitorAdDoc = HydratedDocument<InferSchemaType<typeof competitorAdSchema>>;

export const logActivity = (tenant: Id, actor: string, text: string) => Activity.create({ tenantId: tenant, actor, text });
