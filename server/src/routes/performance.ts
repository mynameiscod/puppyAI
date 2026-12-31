import { Router, type Request, type Response } from 'express';
import { body, param, validationResult } from 'express-validator';
import { CALL_FIELDS, computePlan, CRM_CHOICES, CRM_FIELDS, type PlanInput, FUNNEL_STEPS, RATE_STEPS, REASON_GROUPS, type CrmRow, type PerformanceDto, type PerformanceSettings, type PlanningSettings } from '@puppy/shared';
import { queueCalls, queueCrm } from '../jobs/queue';
import { requireOwner, requireUser, type Session } from '../middleware/auth';
import { Alert, Call, CallBatch, Crm, CrmLead, IssueNote, logActivity, Plan, Product, Tenant } from '../models';
import { CrmError, saveNameLinks, saveRows, sealToken, testCrm, toCrmDto, tokenContext } from '../services/crm';
import { open } from '../services/crypto';
import { pickAccounts } from '../services/dashboard';
import { mailReady } from '../services/mail';
import { buildBrief, settingsOf, toAlertDto } from '../services/performance';
import { buildPlanning, toProductDto } from '../services/planning';
import { buildLeaks } from '../services/leaks';
import { buildCalls, testCalls, toCallsSetupDto } from '../services/calls';
import { buildReport } from '../services/report';
import { buildPlanContext, planActuals, toPlanDto } from '../services/plans';

export const performance = Router();
const me = (req: Request) => req.session as Session;
const bad = (req: Request, res: Response, message: string) => (validationResult(req).isEmpty() ? false : (res.status(400).json({ error: message }), true));

// Only these addresses: this router shares /api with others.
performance.use(['/performance', '/crm', '/calls'], requireUser);

performance.get('/performance', async (req, res) => {
  const { tenantId } = me(req);
  const [{ tenant, allAccounts }, brief, alerts, crm] = await Promise.all([
    pickAccounts(tenantId), buildBrief(tenantId),
    Alert.find({ tenantId }).sort({ createdAt: -1 }).limit(60),
    Crm.findOne({ tenantId }),
  ]);
  const dto: PerformanceDto = {
    mode: !allAccounts.length ? 'empty' : allAccounts.some((a) => a.isDemo) ? 'demo' : 'live',
    brief, alerts: alerts.map(toAlertDto), settings: settingsOf(tenant),
    crm: { provider: (crm?.provider as PerformanceDto['crm']['provider']) ?? null, leads: crm ? await CrmLead.countDocuments({ tenantId }) : 0, lastSyncAt: crm?.lastSyncAt?.toISOString() ?? null, lastError: crm?.lastError ?? null },
    emailReady: mailReady(),
  };
  res.json(dto);
});

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
performance.put('/performance/settings', requireOwner,
  body('monthlyBudget').custom((v) => v === null || (typeof v === 'number' && v >= 0 && v <= 1e10)),
  body('dailyBudgetLimit').optional({ values: 'undefined' }).custom((v) => v === null || (typeof v === 'number' && v >= 1 && v <= 1e9)),
  body('alerts').isObject(), body('spikePercent').isInt({ min: 10, max: 500 }), body('minSpend').isFloat({ min: 0, max: 1e9 }),
  body('channels.email').isBoolean(), body('channels.emails').isArray({ max: 10 }),
  async (req: Request, res: Response) => {
    if (bad(req, res, 'Check the settings and try again.')) return;
    const emails = [...new Set((req.body.channels.emails as unknown[]).map((e) => String(e).trim().toLowerCase()).filter(Boolean))];
    if (emails.some((e) => !EMAIL.test(e) || e.length > 200)) return void res.status(400).json({ error: 'One of the email addresses does not look right.' });
    if (req.body.channels.email && !emails.length) return void res.status(400).json({ error: 'Add at least one email address, or turn email off.' });
    const { tenantId, name } = me(req);
    const now = settingsOf(null);
    // A page opened before this setting existed does not send it. The saved limit then stays.
    const daily = req.body.dailyBudgetLimit !== undefined ? req.body.dailyBudgetLimit : settingsOf(await Tenant.findById(tenantId)).dailyBudgetLimit;
    const next: PerformanceSettings = {
      monthlyBudget: req.body.monthlyBudget ? Math.round(req.body.monthlyBudget) : null,
      ...(daily !== undefined && { dailyBudgetLimit: daily === null ? null : Math.round(daily) }),
      alerts: Object.fromEntries(Object.keys(now.alerts).map((k) => [k, req.body.alerts[k] !== false])) as PerformanceSettings['alerts'],
      spikePercent: Number(req.body.spikePercent), minSpend: Number(req.body.minSpend),
      // WhatsApp is listed in the settings but not offered yet.
      channels: { email: !!req.body.channels.email, emails, whatsapp: false },
    };
    await Tenant.updateOne({ _id: tenantId }, { performance: next });
    await logActivity(tenantId, name, 'Changed the performance alerts and budget settings');
    res.json(next);
  });

performance.get('/performance/leaks', async (req, res) => {
  res.json({ leaks: await buildLeaks(me(req).tenantId) });
});

performance.get('/performance/report', async (req, res) => {
  res.json({ report: await buildReport(me(req).tenantId) });
});

performance.put('/performance/report/issues/:key', requireOwner,
  param('key').matches(/^[a-z][a-zA-Z:-]{1,59}$/), body('owner').isString().isLength({ max: 80 }),
  body('due').custom((v) => v === null || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v))), body('done').isBoolean(),
  async (req: Request, res: Response) => {
    if (bad(req, res, 'Check the owner and the date.')) return;
    const { tenantId, name } = me(req);
    const note = { owner: String(req.body.owner).trim(), due: req.body.due, done: req.body.done };
    await IssueNote.updateOne({ tenantId, key: req.params.key }, note, { upsert: true });
    if (req.body.done) await logActivity(tenantId, name, `Marked a report issue done (${req.params.key})`);
    res.json(note);
  });

const MAX_PLANS = 100;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const planRules = [
  body('name').isString().trim().isLength({ min: 1, max: 100 }),
  body('productId').custom((v) => v === null || (typeof v === 'string' && /^[a-f\d]{24}$/i.test(v))),
  body('product.name').isString().isLength({ max: 100 }),
  ...['fee', 'deliveryCost', 'otherCost', 'profitWanted'].map((k) => body(`product.${k}`).isFloat({ min: 0, max: 1e9 })),
  body('startDate').matches(DAY_RE), body('startTime').custom((v) => v === '' || (typeof v === 'string' && TIME.test(v))),
  body('seats').isInt({ min: 1, max: 5000 }), body('mode').isIn(['online', 'offline', 'hybrid']),
  body('city').isString().isLength({ max: 100 }), body('language').isIn(['en', 'te', 'hi', 'mixed']),
  body('channels').isArray({ min: 1, max: 2 }), body('channels.*').isIn(['meta', 'google']),
  body('maxBudget').custom((v) => v === null || (typeof v === 'number' && v > 0 && v <= 1e10)),
  body('rateSource').isIn(['own', 'typed', 'estimate']),
  body('cplOverride').custom((v) => v === null || (typeof v === 'number' && v > 0 && v <= 1e6)),
  body('campaigns').optional().isArray({ max: 50 }), body('campaigns.*.id').isString().isLength({ min: 1, max: 80 }), body('campaigns.*.name').isString().isLength({ max: 200 }),
];
const planInputOf = (b: Request['body']): PlanInput => ({
  name: String(b.name).trim(), productId: b.productId,
  product: { name: String(b.product.name).trim(), fee: Number(b.product.fee), deliveryCost: Number(b.product.deliveryCost), otherCost: Number(b.product.otherCost), profitWanted: Number(b.product.profitWanted) },
  startDate: b.startDate, startTime: b.startTime, seats: Number(b.seats), mode: b.mode, city: String(b.city).trim(), language: b.language,
  channels: [...new Set(b.channels as PlanInput['channels'])], maxBudget: b.maxBudget, rateSource: b.rateSource, cplOverride: b.cplOverride,
  campaigns: [...new Map(((b.campaigns ?? []) as { id: string; name: string }[]).map((c) => [c.id, { id: c.id, name: String(c.name).trim() }])).values()],
});
/** Checks that need the context: a real product, and a date after today. */
async function workOut(req: Request, res: Response) {
  if (bad(req, res, 'Check the plan: a name, a start date, seats, and at least one channel.')) return null;
  const { tenantId } = me(req);
  const input = planInputOf(req.body);
  const ctx = await buildPlanContext(tenantId);
  if (input.productId && !ctx.products.some((p) => p.id === input.productId)) return void res.status(400).json({ error: 'That product is no longer saved. Pick another or type the fee.' }), null;
  if (input.startDate <= ctx.today) return void res.status(400).json({ error: 'The batch must start after today.' }), null;
  return { input, result: computePlan(input, ctx) };
}

performance.get('/performance/plans', async (req, res) => {
  const { tenantId } = me(req);
  const [plans, context] = await Promise.all([Plan.find({ tenantId }).sort({ updatedAt: -1 }).lean(), buildPlanContext(tenantId)]);
  const actual = await planActuals(tenantId, plans.map(toPlanDto), context);
  res.json({ plans: plans.map((p, i) => ({ ...toPlanDto(p), actual: actual[i] })), context });
});

performance.post('/performance/plans', requireOwner, ...planRules, async (req: Request, res: Response) => {
  const done = await workOut(req, res);
  if (!done) return;
  const { tenantId, name } = me(req);
  if (await Plan.countDocuments({ tenantId }) >= MAX_PLANS) return void res.status(409).json({ error: `Up to ${MAX_PLANS} plans. Remove an old one first.` });
  const plan = await Plan.create({ tenantId, ...done, createdBy: name });
  await logActivity(tenantId, name, `Made the plan "${done.input.name}"`);
  res.json(toPlanDto(plan));
});

performance.put('/performance/plans/:id', requireOwner, param('id').isMongoId(), ...planRules, async (req: Request, res: Response) => {
  const done = await workOut(req, res);
  if (!done) return;
  const { tenantId, name } = me(req);
  const plan = await Plan.findOneAndUpdate({ _id: req.params.id, tenantId }, done, { returnDocument: 'after' });
  if (!plan) return void res.status(404).json({ error: 'Not found.' });
  await logActivity(tenantId, name, `Changed the plan "${done.input.name}"`);
  res.json(toPlanDto(plan));
});

performance.put('/performance/plans/:id/ticks', requireOwner, param('id').isMongoId(), body('ticked').isArray({ max: 50 }), body('ticked.*').isString().isLength({ max: 40 }), async (req: Request, res: Response) => {
  if (bad(req, res, 'Not found.')) return;
  const plan = await Plan.findOneAndUpdate({ _id: req.params.id, tenantId: me(req).tenantId }, { ticked: [...new Set(req.body.ticked as string[])] }, { returnDocument: 'after' });
  if (!plan) return void res.status(404).json({ error: 'Not found.' });
  res.json(toPlanDto(plan));
});

performance.delete('/performance/plans/:id', requireOwner, param('id').isMongoId(), async (req: Request, res: Response) => {
  if (bad(req, res, 'Not found.')) return;
  const { tenantId, name } = me(req);
  const plan = await Plan.findOneAndDelete({ _id: req.params.id, tenantId });
  if (!plan) return void res.status(404).json({ error: 'Not found.' });
  await logActivity(tenantId, name, `Removed the plan "${(plan.input as PlanInput).name}"`);
  res.json({ ok: true });
});

performance.get('/performance/planning', async (req, res) => {
  res.json(await buildPlanning(me(req).tenantId));
});

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
performance.put('/performance/planning', requireOwner,
  body('rateSource').isIn(['own', 'typed', 'estimate']),
  ...RATE_STEPS.map((r) => body(`rates.${r.id}`).isFloat({ min: 0.1, max: 100 })),
  body('counselorMethod').isIn(['capacity', 'crm', 'fixed']),
  body('leadsPerCounselor').isInt({ min: 1, max: 500 }), body('fixedLeadsPerCounselor').isInt({ min: 1, max: 500 }),
  body('workStart').matches(TIME), body('workEnd').matches(TIME),
  body('lagDays').isInt({ min: 0, max: 120 }), body('budgetStep').isInt({ min: 5, max: 100 }), body('safetyMargin').isInt({ min: 0, max: 200 }),
  async (req: Request, res: Response) => {
    if (bad(req, res, 'Check the planning settings and try again.')) return;
    if (req.body.counselorMethod === 'crm') return void res.status(400).json({ error: 'Counting from CRM call data needs a CRM that shares calls. Pick another way for now.' });
    if (req.body.workStart >= req.body.workEnd) return void res.status(400).json({ error: 'The working day must end after it starts.' });
    const next: PlanningSettings = {
      rateSource: req.body.rateSource,
      rates: Object.fromEntries(RATE_STEPS.map((r) => [r.id, Math.round(Number(req.body.rates[r.id]) * 10) / 10])) as unknown as PlanningSettings['rates'],
      counselorMethod: req.body.counselorMethod,
      leadsPerCounselor: Number(req.body.leadsPerCounselor), fixedLeadsPerCounselor: Number(req.body.fixedLeadsPerCounselor),
      workStart: req.body.workStart, workEnd: req.body.workEnd,
      lagDays: Number(req.body.lagDays), budgetStep: Number(req.body.budgetStep), safetyMargin: Number(req.body.safetyMargin),
    };
    const { tenantId, name } = me(req);
    await Tenant.updateOne({ _id: tenantId }, { planning: next });
    await logActivity(tenantId, name, 'Changed the planning settings');
    res.json(await buildPlanning(tenantId));
  });

const MAX_PRODUCTS = 50;
const productRules = [
  body('name').isString().trim().isLength({ min: 1, max: 100 }),
  body('fee').isFloat({ gt: 0, max: 1e9 }),
  ...['deliveryCost', 'otherCost', 'profitWanted'].map((k) => body(k).isFloat({ min: 0, max: 1e9 })),
  body('campaigns').isArray({ max: 200 }),
  body('campaigns.*.id').isString().isLength({ min: 1, max: 40 }), body('campaigns.*.name').isString().isLength({ max: 300 }),
];
const productOf = (b: Request['body']) => ({
  name: String(b.name).trim(), fee: Number(b.fee), deliveryCost: Number(b.deliveryCost), otherCost: Number(b.otherCost), profitWanted: Number(b.profitWanted),
  campaigns: (b.campaigns as { id: string; name: string }[]).map((c) => ({ id: c.id, name: String(c.name).slice(0, 300) })),
});

performance.post('/performance/products', requireOwner, ...productRules, async (req: Request, res: Response) => {
  if (bad(req, res, 'Give the product a name and a fee above zero; costs cannot be negative.')) return;
  const { tenantId, name } = me(req);
  if (await Product.countDocuments({ tenantId }) >= MAX_PRODUCTS) return void res.status(409).json({ error: `Up to ${MAX_PRODUCTS} products. Remove one first.` });
  const product = await Product.create({ tenantId, ...productOf(req.body) });
  await logActivity(tenantId, name, `Added the product "${product.name}"`);
  res.json(toProductDto(product));
});

performance.put('/performance/products/:id', requireOwner, param('id').isMongoId(), ...productRules, async (req: Request, res: Response) => {
  if (bad(req, res, 'Give the product a name and a fee above zero; costs cannot be negative.')) return;
  const { tenantId, name } = me(req);
  const product = await Product.findOneAndUpdate({ _id: req.params.id, tenantId }, productOf(req.body), { returnDocument: 'after' });
  if (!product) return void res.status(404).json({ error: 'Not found.' });
  await logActivity(tenantId, name, `Changed the product "${product.name}"`);
  res.json(toProductDto(product));
});

performance.delete('/performance/products/:id', requireOwner, param('id').isMongoId(), async (req: Request, res: Response) => {
  if (bad(req, res, 'Not found.')) return;
  const { tenantId, name } = me(req);
  const product = await Product.findOneAndDelete({ _id: req.params.id, tenantId });
  if (!product) return void res.status(404).json({ error: 'Not found.' });
  await logActivity(tenantId, name, `Removed the product "${product.name}"`);
  res.json({ ok: true });
});

performance.post('/performance/alerts/:id/dismiss', param('id').isMongoId(), async (req: Request, res: Response) => {
  if (bad(req, res, 'Not found.')) return;
  const done = await Alert.updateOne({ _id: req.params.id, tenantId: me(req).tenantId }, { dismissedAt: new Date() });
  if (!done.matchedCount) return void res.status(404).json({ error: 'Not found.' });
  res.json({ ok: true });
});

performance.get('/crm', async (req, res) => {
  res.json(await toCrmDto(me(req).tenantId));
});

const READY = CRM_CHOICES.filter((c) => c.ready).map((c) => c.id);
const HEADER = /^[A-Za-z0-9-]{1,60}$/;
const mappingRules = [
  body('mapping').isObject(),
  ...CRM_FIELDS.map((f) => f.id).map((k) => body(`mapping.${k}`).optional().isString().isLength({ max: 120 })),
];

performance.post('/crm/test', requireOwner, body('url').isString().isLength({ min: 10, max: 500 }), body('authHeader').optional().isString(), body('token').optional().isString().isLength({ max: 2000 }), body('recordsPath').optional().isString().isLength({ max: 120 }),
  async (req: Request, res: Response) => {
    if (bad(req, res, 'Fill in the address of your CRM.')) return;
    const { tenantId } = me(req);
    const header = String(req.body.authHeader ?? '').trim();
    if (header && !HEADER.test(header)) return void res.status(400).json({ error: 'The header name can only use letters, numbers and dashes.' });
    // An empty key box means "use the saved key", so a test after saving needs no retyping.
    let token = String(req.body.token ?? '').trim();
    if (!token) {
      const saved = await Crm.findOne({ tenantId }).select('+sealedToken');
      if (saved?.sealedToken) token = open(saved.sealedToken, tokenContext(tenantId));
    }
    try {
      res.json(await testCrm(String(req.body.url).trim(), header, token, String(req.body.recordsPath ?? '')));
    } catch (e) {
      if (e instanceof CrmError) return void res.status(422).json({ error: e.message });
      throw e;
    }
  });

performance.put('/crm', requireOwner, body('provider').isIn(READY), body('url').optional().isString().isLength({ max: 500 }), body('authHeader').optional().isString(), body('token').optional().isString().isLength({ max: 2000 }), body('recordsPath').optional().isString().isLength({ max: 120 }), ...mappingRules,
  async (req: Request, res: Response) => {
    if (bad(req, res, 'Check the CRM settings and try again.')) return;
    const { tenantId, name } = me(req);
    const { provider } = req.body;
    const mapping = Object.fromEntries(CRM_FIELDS.map((f) => f.id).map((k) => [k, String(req.body.mapping[k] ?? '').trim()]));
    if (!mapping.id || !mapping.created || !mapping.stage) return void res.status(400).json({ error: 'Pick the fields for Lead ID, Created date and Stage.' });
    if (!mapping.campaign && !mapping.campaignId && !mapping.adId) return void res.status(400).json({ error: 'Pick at least one of Campaign name, Campaign ID or Ad ID, so leads can be matched to ads.' });
    const update: Record<string, unknown> = { provider, mapping };
    if (provider === 'custom_api') {
      const url = String(req.body.url ?? '').trim();
      const header = String(req.body.authHeader ?? '').trim();
      if (!/^https:\/\//.test(url)) return void res.status(400).json({ error: 'The address must start with https://' });
      if (header && !HEADER.test(header)) return void res.status(400).json({ error: 'The header name can only use letters, numbers and dashes.' });
      Object.assign(update, { url, authHeader: header, recordsPath: String(req.body.recordsPath ?? '').trim() });
      const token = String(req.body.token ?? '').trim();
      if (token) update.sealedToken = sealToken(tenantId, token);
    } else {
      Object.assign(update, { url: '', authHeader: '', recordsPath: '', sealedToken: null });
    }
    const before = await Crm.findOne({ tenantId });
    // A different CRM's leads would mix with the old ones.
    if (before && before.provider !== provider) await Promise.all([CrmLead.deleteMany({ tenantId }), Call.deleteMany({ tenantId }), CallBatch.deleteMany({ tenantId })]);
    const same = before?.provider === provider;
    await Crm.updateOne({ tenantId }, { $set: { ...update, ...(same ? {} : { stageMap: [], reasonMap: [], lastSyncAt: null, lastError: null, 'calls.url': '', 'calls.lastReadAt': null, 'calls.lastError': null }) } }, { upsert: true });
    await logActivity(tenantId, name, `Set up the CRM connection (${CRM_CHOICES.find((c) => c.id === provider)!.name})`);
    if (provider === 'custom_api') await queueCrm(tenantId);
    res.json(await toCrmDto(tenantId));
  });

performance.post('/crm/import', requireOwner, body('rows').isArray({ min: 1, max: 50_000 }), async (req: Request, res: Response) => {
  if (bad(req, res, 'The file has no rows, or more than 50,000.')) return;
  const { tenantId, name } = me(req);
  const crm = await Crm.findOne({ tenantId });
  if (crm?.provider !== 'csv') return void res.status(409).json({ error: 'Choose "Upload a CSV file" as your CRM first.' });
  const cell = (v: unknown, n: number) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, n) : '');
  const rows: CrmRow[] = (req.body.rows as Record<string, unknown>[]).map((r) => ({
    id: cell(r?.id, 100), created: cell(r?.created, 40), campaign: cell(r?.campaign, 200), campaignId: cell(r?.campaignId, 40), adId: cell(r?.adId, 40), stage: cell(r?.stage, 80), fee: cell(r?.fee, 40),
    source: cell(r?.source, 80), counselor: cell(r?.counselor, 60), firstCall: cell(r?.firstCall, 40), lostReason: cell(r?.lostReason, 80), stageAt: cell(r?.stageAt, 40),
  }));
  const result = await saveRows(tenantId, rows);
  await Crm.updateOne({ _id: crm._id }, { lastSyncAt: new Date(), lastError: null });
  await logActivity(tenantId, name, `Uploaded ${result.saved} CRM leads from a file`);
  res.json({ ...result, crm: await toCrmDto(tenantId) });
});

performance.put('/crm/stages', requireOwner, body('stages').isArray({ max: 300 }), async (req: Request, res: Response) => {
  if (bad(req, res, 'Check the stages and try again.')) return;
  const { tenantId } = me(req);
  const steps = FUNNEL_STEPS.map((s) => s.id) as string[];
  const stages = (req.body.stages as { name?: unknown; step?: unknown }[]).filter((s) => typeof s?.name === 'string' && steps.includes(String(s.step)))
    .map((s) => ({ name: String(s.name).slice(0, 80), step: s.step }));
  const done = await Crm.updateOne({ tenantId }, { stageMap: stages });
  if (!done.matchedCount) return void res.status(404).json({ error: 'Set up a CRM first.' });
  res.json(await toCrmDto(tenantId));
});

performance.put('/crm/names', requireOwner, body('names').isArray({ min: 1, max: 300 }), body('names.*.name').isString().isLength({ min: 1, max: 500 }), body('names.*.campaignId').isString().isLength({ max: 100 }), async (req: Request, res: Response) => {
  if (bad(req, res, 'Check the campaign names and try again.')) return;
  const { tenantId } = me(req);
  try { await saveNameLinks(tenantId, req.body.names); } catch (e) {
    if (!(e instanceof CrmError)) throw e;
    return void res.status(400).json({ error: e.message });
  }
  res.json(await toCrmDto(tenantId));
});

performance.put('/crm/reasons', requireOwner, body('reasons').isArray({ max: 300 }), async (req: Request, res: Response) => {
  if (bad(req, res, 'Check the reasons and try again.')) return;
  const { tenantId } = me(req);
  const groups = REASON_GROUPS.map((g) => g.id) as string[];
  const reasons = (req.body.reasons as { name?: unknown; group?: unknown }[]).filter((r) => typeof r?.name === 'string' && groups.includes(String(r.group)))
    .map((r) => ({ name: String(r.name).slice(0, 80), group: r.group }));
  const done = await Crm.updateOne({ tenantId }, { reasonMap: reasons });
  if (!done.matchedCount) return void res.status(404).json({ error: 'Set up a CRM first.' });
  res.json(await toCrmDto(tenantId));
});

performance.post('/crm/sync', requireOwner, async (req, res) => {
  const { tenantId } = me(req);
  const crm = await Crm.findOne({ tenantId });
  if (crm?.provider !== 'custom_api') return void res.status(409).json({ error: 'Only a CRM web address can be read again. Upload a new file instead.' });
  await Crm.updateOne({ _id: crm._id }, { syncing: true });
  await queueCrm(tenantId);
  res.status(202).json({ ok: true });
});

performance.delete('/crm', requireOwner, async (req, res) => {
  const { tenantId, name } = me(req);
  await Promise.all([Crm.deleteOne({ tenantId }), CrmLead.deleteMany({ tenantId }), Call.deleteMany({ tenantId }), CallBatch.deleteMany({ tenantId })]);
  await logActivity(tenantId, name, 'Removed the CRM connection and its leads');
  res.json({ ok: true });
});

performance.get('/calls', async (req, res) => {
  res.json(await buildCalls(me(req).tenantId));
});

performance.get('/calls/setup', requireOwner, async (req, res) => {
  res.json(await toCallsSetupDto(me(req).tenantId));
});

performance.post('/calls/test', requireOwner, body('url').isString().isLength({ min: 10, max: 500 }), body('recordsPath').optional().isString().isLength({ max: 120 }), async (req: Request, res: Response) => {
  if (bad(req, res, 'Fill in the address of your calls.')) return;
  try {
    res.json(await testCalls(me(req).tenantId, String(req.body.url).trim(), String(req.body.recordsPath ?? '')));
  } catch (e) {
    if (e instanceof CrmError) return void res.status(422).json({ error: e.message });
    throw e;
  }
});

performance.put('/calls/setup', requireOwner, body('url').isString().isLength({ max: 500 }), body('recordsPath').optional().isString().isLength({ max: 120 }),
  body('mapping').isObject(), ...CALL_FIELDS.map((f) => body(`mapping.${f.id}`).optional().isString().isLength({ max: 120 })),
  body('monthlyMinutes').isInt({ min: 0, max: 100_000 }), body('minSeconds').isInt({ min: 0, max: 600 }), body('source').optional().isIn(['auto', 'recording']),
  async (req: Request, res: Response) => {
    if (bad(req, res, 'Check the call settings and try again.')) return;
    const { tenantId, name } = me(req);
    const crm = await Crm.findOne({ tenantId });
    if (crm?.provider !== 'custom_api') return void res.status(409).json({ error: 'Connect your CRM by its web address first.' });
    const url = String(req.body.url).trim();
    const mapping = Object.fromEntries(CALL_FIELDS.map((f) => [f.id, String(req.body.mapping[f.id] ?? '').trim()]));
    if (url && !/^https:\/\//.test(url)) return void res.status(400).json({ error: 'The address must start with https://' });
    if (url && (!mapping.id || !mapping.at)) return void res.status(400).json({ error: 'Pick the fields for Call ID and Call time.' });
    if (url && !mapping.recording && !mapping.transcript) return void res.status(400).json({ error: 'Pick the field for the Transcript, the Recording link, or both.' });
    await Crm.updateOne({ _id: crm._id }, { $set: {
      'calls.url': url, 'calls.recordsPath': String(req.body.recordsPath ?? '').trim(), 'calls.mapping': mapping,
      'calls.source': req.body.source === 'recording' ? 'recording' : 'auto', 'calls.monthlyMinutes': Number(req.body.monthlyMinutes), 'calls.minSeconds': Number(req.body.minSeconds), ...(url ? {} : { 'calls.lastError': null }),
    } });
    await logActivity(tenantId, name, url ? 'Set up call recordings' : 'Turned off call recordings');
    if (url) await queueCalls(tenantId);
    res.json(await toCallsSetupDto(tenantId));
  });

performance.post('/calls/read', requireOwner, async (req, res) => {
  const { tenantId } = me(req);
  const crm = await Crm.findOne({ tenantId });
  if (!crm?.calls?.url) return void res.status(409).json({ error: 'Set up the calls address first.' });
  await queueCalls(tenantId);
  res.status(202).json({ ok: true });
});
