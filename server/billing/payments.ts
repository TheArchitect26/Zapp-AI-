import crypto from 'crypto';
import { db, getSetting, withSqliteBusyRetry } from '../db.ts';
import type { PaymentGatewayId, PlanTier } from '../types.ts';
import { getBillingConfig, getPlanById, getTopupPackageById } from './config.ts';
import {
  activateVerifiedSubscription,
  allocateVerifiedTopup,
  ensureUserWalletAndSubscription,
  getUserCreditSummary,
  type UserCreditSummary,
} from './wallet.ts';

export interface GatewayStatusInfo {
  activeProvider: PaymentGatewayId;
  configured: boolean;
  missingEnvVars: string[];
  supportedProviders: Array<{ id: PaymentGatewayId; label: string; configured: boolean; envVars: string[] }>;
}

export class PaymentGatewayNotConfiguredError extends Error {
  provider: PaymentGatewayId;
  missingEnvVars: string[];

  constructor(provider: PaymentGatewayId, missingEnvVars: string[]) {
    super(
      `South African payment gateway (${provider.toUpperCase()}) is not configured on this server yet. Set ${missingEnvVars.join(', ')} in server environment variables.`
    );
    this.name = 'PaymentGatewayNotConfiguredError';
    this.provider = provider;
    this.missingEnvVars = missingEnvVars;
  }
}

export class WebhookVerificationError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 401) {
    super(message);
    this.name = 'WebhookVerificationError';
    this.statusCode = statusCode;
  }
}

function getProviderMissingVars(provider: PaymentGatewayId): string[] {
  const missing: string[] = [];
  if (provider === 'payfast') {
    if (!process.env.PAYFAST_MERCHANT_ID?.trim()) missing.push('PAYFAST_MERCHANT_ID');
    if (!process.env.PAYFAST_MERCHANT_KEY?.trim()) missing.push('PAYFAST_MERCHANT_KEY');
    if (!process.env.PAYFAST_PASSPHRASE?.trim() && !process.env.PAYMENT_WEBHOOK_SECRET?.trim()) {
      missing.push('PAYFAST_PASSPHRASE');
    }
  } else if (provider === 'paystack') {
    if (!process.env.PAYSTACK_SECRET_KEY?.trim()) missing.push('PAYSTACK_SECRET_KEY');
  } else if (provider === 'yoco') {
    if (!process.env.YOCO_SECRET_KEY?.trim()) missing.push('YOCO_SECRET_KEY');
    if (!process.env.YOCO_WEBHOOK_SECRET?.trim() && !process.env.PAYMENT_WEBHOOK_SECRET?.trim()) {
      missing.push('YOCO_WEBHOOK_SECRET');
    }
  } else if (provider === 'ozow') {
    if (!process.env.OZOW_SITE_CODE?.trim()) missing.push('OZOW_SITE_CODE');
    if (!process.env.OZOW_PRIVATE_KEY?.trim()) missing.push('OZOW_PRIVATE_KEY');
  }
  return missing;
}

export function getPaymentGatewayStatus(): GatewayStatusInfo {
  const cfg = getBillingConfig();
  const providers: Array<{ id: PaymentGatewayId; label: string; envVars: string[] }> = [
    { id: 'payfast', label: 'PayFast (South Africa)', envVars: ['PAYFAST_MERCHANT_ID', 'PAYFAST_MERCHANT_KEY', 'PAYFAST_PASSPHRASE'] },
    { id: 'paystack', label: 'Paystack ZA', envVars: ['PAYSTACK_SECRET_KEY'] },
    { id: 'yoco', label: 'Yoco Online', envVars: ['YOCO_SECRET_KEY', 'YOCO_WEBHOOK_SECRET'] },
    { id: 'ozow', label: 'Ozow Instant EFT', envVars: ['OZOW_SITE_CODE', 'OZOW_PRIVATE_KEY', 'OZOW_API_KEY'] },
  ];

  const supportedProviders = providers.map((p) => {
    const missing = getProviderMissingVars(p.id);
    return {
      ...p,
      configured: missing.length === 0,
    };
  });

  const activeMissing = getProviderMissingVars(cfg.activePaymentGateway);
  return {
    activeProvider: cfg.activePaymentGateway,
    configured: activeMissing.length === 0,
    missingEnvVars: activeMissing,
    supportedProviders,
  };
}

function timingSafeHexEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a.trim().toLowerCase(), 'utf8');
  const bufB = Buffer.from(b.trim().toLowerCase(), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function buildPayFastSignature(fields: Record<string, string>, passphrase: string): string {
  const orderedKeys = Object.keys(fields).filter((k) => k !== 'signature' && fields[k] !== '');
  const paramString = orderedKeys
    .map((k) => `${k}=${encodeURIComponent(fields[k]).replace(/%20/g, '+')}`)
    .join('&');
  const finalStr = passphrase ? `${paramString}&passphrase=${encodeURIComponent(passphrase).replace(/%20/g, '+')}` : paramString;
  return crypto.createHash('md5').update(finalStr).digest('hex');
}

const PAYSTACK_API_BASE = 'https://api.paystack.co';

function upsertSystemSetting(key: string, value: string): void {
  db.prepare(
    `INSERT INTO system_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

async function paystackApiRequest<T>(
  method: 'GET' | 'POST',
  endpoint: string,
  body?: Record<string, unknown>
): Promise<T> {
  const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
  if (!secretKey) {
    throw new PaymentGatewayNotConfiguredError('paystack', ['PAYSTACK_SECRET_KEY']);
  }

  const res = await fetch(`${PAYSTACK_API_BASE}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    status?: boolean;
    message?: string;
    data?: T;
  };

  if (!res.ok || !payload.status || !payload.data) {
    throw new Error(payload.message || `Paystack request failed with status ${res.status}`);
  }

  return payload.data;
}

async function ensurePaystackPlanCode(params: {
  planId: PlanTier;
  planName: string;
  monthlyCredits: number;
  amountCents: number;
}): Promise<string> {
  const envKey = `PAYSTACK_PLAN_${params.planId.toUpperCase()}`;
  const envOverride = process.env[envKey]?.trim();
  if (envOverride) {
    upsertSystemSetting(`paystack_plan_code:${envOverride}`, params.planId);
    return envOverride;
  }

  const settingKey = `paystack_plan_${params.planId}_${params.amountCents}`;
  const cachedCode = getSetting(settingKey, '').trim();
  if (cachedCode) {
    upsertSystemSetting(`paystack_plan_code:${cachedCode}`, params.planId);
    return cachedCode;
  }

  const created = await paystackApiRequest<{ plan_code?: string }>('POST', '/plan', {
    name: `Zapp AI ${params.planName} Monthly`,
    amount: params.amountCents,
    interval: 'monthly',
    currency: 'ZAR',
    description: `Zapp AI ${params.planName} subscription (${params.monthlyCredits.toLocaleString()} monthly credits)`,
  });

  const planCode = String(created.plan_code || '').trim();
  if (!planCode) {
    throw new Error('Paystack did not return a subscription plan code.');
  }

  upsertSystemSetting(settingKey, planCode);
  upsertSystemSetting(`paystack_plan_code:${planCode}`, params.planId);
  return planCode;
}

function resolvePlanIdFromPaystackPlanCode(planCode?: string | null): PlanTier | null {
  if (!planCode) return null;
  const code = planCode.trim();
  if (!code) return null;

  for (const tier of ['starter', 'plus', 'pro'] as const) {
    const envCode = process.env[`PAYSTACK_PLAN_${tier.toUpperCase()}`]?.trim();
    if (envCode && envCode === code) return tier;
  }

  const mapped = getSetting(`paystack_plan_code:${code}`, '').trim();
  if (mapped === 'starter' || mapped === 'plus' || mapped === 'pro') {
    return mapped;
  }
  return null;
}

export async function initiateSubscriptionCheckout(params: {
  user: { id: string; email: string; full_name: string };
  planId: PlanTier;
  originUrl: string;
}): Promise<{
  transactionId: string;
  gateway: PaymentGatewayId;
  gatewayReference: string;
  checkoutUrl: string;
  method: 'GET' | 'POST';
  formFields?: Record<string, string>;
  amountZar: number;
}> {
  ensureUserWalletAndSubscription(params.user.id);
  const plan = getPlanById(params.planId);
  if (!plan.is_active || plan.monthly_price_zar <= 0) {
    throw new Error('Selected plan does not require paid checkout.');
  }

  const cfg = getBillingConfig();
  const provider = cfg.activePaymentGateway;
  const missing = getProviderMissingVars(provider);
  const nowIso = new Date().toISOString();
  const transactionId = crypto.randomUUID();
  const gatewayRef = `ZAPP-SUB-${transactionId.slice(0, 12).toUpperCase()}`;

  // Always record checkout attempt server-side; never mark 'paid' until verified webhook / verify API
  db.prepare(`
    INSERT INTO payment_transactions (
      id, user_id, kind, target_id, gateway, gateway_reference, amount_zar, fee_zar,
      status, metadata_json, created_at, updated_at
    ) VALUES (?, ?, 'subscription', ?, ?, ?, ?, 0, 'pending', ?, ?, ?)
  `).run(
    transactionId,
    params.user.id,
    plan.id,
    provider,
    gatewayRef,
    plan.monthly_price_zar,
    JSON.stringify({ planName: plan.name, initiatedEmail: params.user.email }),
    nowIso,
    nowIso
  );

  if (missing.length > 0) {
    db.prepare(`UPDATE payment_transactions SET status = 'cancelled', failure_reason = ?, updated_at = ? WHERE id = ?`).run(
      `Gateway ${provider} missing configuration: ${missing.join(', ')}`,
      new Date().toISOString(),
      transactionId
    );
    throw new PaymentGatewayNotConfiguredError(provider, missing);
  }

  try {
    return await buildGatewayCheckoutPayload({
      provider,
      transactionId,
      gatewayRef,
      userId: params.user.id,
      kind: 'subscription',
      targetId: plan.id,
      planName: plan.name,
      monthlyCredits: plan.monthly_credits,
      amountZar: plan.monthly_price_zar,
      itemName: `Zapp AI ${plan.name} Monthly Subscription`,
      userEmail: params.user.email,
      userName: params.user.full_name,
      originUrl: params.originUrl,
      isRecurring: true,
    });
  } catch (err) {
    db.prepare(`UPDATE payment_transactions SET status = 'cancelled', failure_reason = ?, updated_at = ? WHERE id = ?`).run(
      err instanceof Error ? err.message.slice(0, 200) : 'Gateway checkout initialization failed',
      new Date().toISOString(),
      transactionId
    );
    throw err;
  }
}

export async function initiateTopupCheckout(params: {
  user: { id: string; email: string; full_name: string };
  packageId: string;
  originUrl: string;
}): Promise<{
  transactionId: string;
  gateway: PaymentGatewayId;
  gatewayReference: string;
  checkoutUrl: string;
  method: 'GET' | 'POST';
  formFields?: Record<string, string>;
  amountZar: number;
}> {
  ensureUserWalletAndSubscription(params.user.id);
  const pkg = getTopupPackageById(params.packageId);
  if (!pkg || !pkg.is_active) {
    throw new Error('Top-up package is unavailable.');
  }

  const cfg = getBillingConfig();
  const provider = cfg.activePaymentGateway;
  const missing = getProviderMissingVars(provider);
  const nowIso = new Date().toISOString();
  const transactionId = crypto.randomUUID();
  const gatewayRef = `ZAPP-TOP-${transactionId.slice(0, 12).toUpperCase()}`;

  db.prepare(`
    INSERT INTO payment_transactions (
      id, user_id, kind, target_id, gateway, gateway_reference, amount_zar, fee_zar,
      status, metadata_json, created_at, updated_at
    ) VALUES (?, ?, 'topup', ?, ?, ?, ?, 0, 'pending', ?, ?, ?)
  `).run(
    transactionId,
    params.user.id,
    pkg.id,
    provider,
    gatewayRef,
    pkg.price_zar,
    JSON.stringify({ packageName: pkg.name, credits: pkg.credits }),
    nowIso,
    nowIso
  );

  if (missing.length > 0) {
    db.prepare(`UPDATE payment_transactions SET status = 'cancelled', failure_reason = ?, updated_at = ? WHERE id = ?`).run(
      `Gateway ${provider} missing configuration: ${missing.join(', ')}`,
      new Date().toISOString(),
      transactionId
    );
    throw new PaymentGatewayNotConfiguredError(provider, missing);
  }

  try {
    return await buildGatewayCheckoutPayload({
      provider,
      transactionId,
      gatewayRef,
      userId: params.user.id,
      kind: 'topup',
      targetId: pkg.id,
      amountZar: pkg.price_zar,
      itemName: `Zapp AI ${pkg.name} (${pkg.credits} Credits)`,
      userEmail: params.user.email,
      userName: params.user.full_name,
      originUrl: params.originUrl,
      isRecurring: false,
    });
  } catch (err) {
    db.prepare(`UPDATE payment_transactions SET status = 'cancelled', failure_reason = ?, updated_at = ? WHERE id = ?`).run(
      err instanceof Error ? err.message.slice(0, 200) : 'Gateway checkout initialization failed',
      new Date().toISOString(),
      transactionId
    );
    throw err;
  }
}

async function buildGatewayCheckoutPayload(params: {
  provider: PaymentGatewayId;
  transactionId: string;
  gatewayRef: string;
  userId: string;
  kind: 'subscription' | 'topup';
  targetId: string;
  planName?: string;
  monthlyCredits?: number;
  amountZar: number;
  itemName: string;
  userEmail: string;
  userName: string;
  originUrl: string;
  isRecurring: boolean;
}): Promise<{
  transactionId: string;
  gateway: PaymentGatewayId;
  gatewayReference: string;
  checkoutUrl: string;
  method: 'GET' | 'POST';
  formFields?: Record<string, string>;
  amountZar: number;
}> {
  const cleanOrigin = params.originUrl.replace(/\/$/, '');
  const returnUrl = `${cleanOrigin}/?billing=return&ref=${encodeURIComponent(params.gatewayRef)}`;
  const cancelUrl = `${cleanOrigin}/?billing=cancelled&ref=${encodeURIComponent(params.gatewayRef)}`;
  const notifyUrl = `${cleanOrigin}/api/billing/webhook/${params.provider}`;

  if (params.provider === 'paystack') {
    const amountCents = Math.round(params.amountZar * 100);
    const body: Record<string, unknown> = {
      email: params.userEmail,
      amount: amountCents,
      currency: 'ZAR',
      reference: params.gatewayRef,
      callback_url: returnUrl,
      metadata: {
        transactionId: params.transactionId,
        userId: params.userId,
        kind: params.kind,
        targetId: params.targetId,
        itemName: params.itemName,
        cancel_action: cancelUrl,
      },
    };

    if (params.isRecurring) {
      const planCode = await ensurePaystackPlanCode({
        planId: params.targetId as PlanTier,
        planName: params.planName || params.targetId,
        monthlyCredits: params.monthlyCredits || 500,
        amountCents,
      });
      body.plan = planCode;
    }

    const initialized = await paystackApiRequest<{
      authorization_url?: string;
      access_code?: string;
      reference?: string;
    }>('POST', '/transaction/initialize', body);

    const authUrl = String(initialized.authorization_url || '').trim();
    if (!authUrl) {
      throw new Error('Paystack did not return a checkout URL.');
    }

    const parsedAuthUrl = new URL(authUrl);
    if (parsedAuthUrl.protocol !== 'https:' || !parsedAuthUrl.hostname.endsWith('paystack.com')) {
      throw new Error('Unexpected checkout host returned by Paystack.');
    }

    if (initialized.access_code) {
      db.prepare(`UPDATE payment_transactions SET metadata_json = ?, updated_at = ? WHERE id = ?`).run(
        JSON.stringify({
          itemName: params.itemName,
          accessCode: initialized.access_code,
          planCode: body.plan || null,
        }),
        new Date().toISOString(),
        params.transactionId
      );
    }

    return {
      transactionId: params.transactionId,
      gateway: 'paystack',
      gatewayReference: params.gatewayRef,
      checkoutUrl: authUrl,
      method: 'GET',
      amountZar: params.amountZar,
    };
  }

  if (params.provider === 'payfast') {
    const merchantId = process.env.PAYFAST_MERCHANT_ID!.trim();
    const merchantKey = process.env.PAYFAST_MERCHANT_KEY!.trim();
    const passphrase = (process.env.PAYFAST_PASSPHRASE || process.env.PAYMENT_WEBHOOK_SECRET || '').trim();
    const sandbox = process.env.PAYFAST_SANDBOX === 'true';

    const fields: Record<string, string> = {
      merchant_id: merchantId,
      merchant_key: merchantKey,
      return_url: returnUrl,
      cancel_url: cancelUrl,
      notify_url: notifyUrl,
      email_address: params.userEmail,
      m_payment_id: params.gatewayRef,
      amount: params.amountZar.toFixed(2),
      item_name: params.itemName.slice(0, 95),
      custom_str1: params.transactionId,
    };

    if (params.isRecurring) {
      fields.subscription_type = '1';
      fields.recurring_amount = params.amountZar.toFixed(2);
      fields.frequency = '3'; // Monthly
      fields.cycles = '0'; // Until cancelled
    }

    fields.signature = buildPayFastSignature(fields, passphrase);
    return {
      transactionId: params.transactionId,
      gateway: 'payfast',
      gatewayReference: params.gatewayRef,
      checkoutUrl: sandbox ? 'https://sandbox.payfast.co.za/eng/process' : 'https://www.payfast.co.za/eng/process',
      method: 'POST',
      formFields: fields,
      amountZar: params.amountZar,
    };
  }

  if (params.provider === 'ozow') {
    const siteCode = process.env.OZOW_SITE_CODE!.trim();
    const privateKey = process.env.OZOW_PRIVATE_KEY!.trim();
    const amountStr = params.amountZar.toFixed(2);
    const isTest = process.env.OZOW_TEST === 'true' ? 'true' : 'false';
    const hashInput = `${siteCode}ZA${'ZAR'}${amountStr}${params.gatewayRef}${params.gatewayRef}${cancelUrl}${notifyUrl}${notifyUrl}${returnUrl}${notifyUrl}${isTest}${privateKey}`.toLowerCase();
    const hashCheck = crypto.createHash('sha512').update(hashInput).digest('hex');

    const formFields: Record<string, string> = {
      SiteCode: siteCode,
      CountryCode: 'ZA',
      CurrencyCode: 'ZAR',
      Amount: amountStr,
      TransactionReference: params.gatewayRef,
      BankReference: params.gatewayRef,
      CancelUrl: cancelUrl,
      ErrorUrl: cancelUrl,
      SuccessUrl: returnUrl,
      NotifyUrl: notifyUrl,
      IsTest: isTest,
      HashCheck: hashCheck,
    };

    return {
      transactionId: params.transactionId,
      gateway: 'ozow',
      gatewayReference: params.gatewayRef,
      checkoutUrl: 'https://pay.ozow.com',
      method: 'POST',
      formFields,
      amountZar: params.amountZar,
    };
  }

  // Yoco redirect or server-initialized URL reference
  return {
    transactionId: params.transactionId,
    gateway: params.provider,
    gatewayReference: params.gatewayRef,
    checkoutUrl: returnUrl,
    method: 'GET',
    amountZar: params.amountZar,
  };
}

export async function verifyPaystackPayment(
  userId: string,
  reference: string
): Promise<{
  ok: boolean;
  status: string;
  alreadyVerified?: boolean;
  kind?: 'subscription' | 'renewal' | 'topup';
  targetId?: string;
  message?: string;
  summary: UserCreditSummary;
}> {
  const cleanRef = reference.trim();
  if (!cleanRef) {
    throw new Error('Payment reference is required.');
  }

  const payment = db
    .prepare(`SELECT * FROM payment_transactions WHERE gateway_reference = ? AND user_id = ?`)
    .get(cleanRef, userId) as
    | {
        id: string;
        user_id: string;
        kind: 'subscription' | 'renewal' | 'topup';
        target_id: string;
        gateway: string;
        amount_zar: number;
        status: string;
      }
    | undefined;

  if (!payment) {
    throw new Error('Payment reference not found for your account.');
  }

  if (payment.status === 'paid') {
    return {
      ok: true,
      status: 'paid',
      alreadyVerified: true,
      kind: payment.kind,
      targetId: payment.target_id,
      summary: getUserCreditSummary(userId),
    };
  }

  const verified = await paystackApiRequest<{
    id?: number | string;
    status?: string;
    amount?: number;
    fees?: number;
    currency?: string;
    gateway_response?: string;
    subscription?: { subscription_code?: string; email_token?: string };
  }>('GET', `/transaction/verify/${encodeURIComponent(cleanRef)}`);

  const txStatus = String(verified.status || '').toLowerCase();
  if (txStatus === 'success') {
    const currency = String(verified.currency || 'ZAR').toUpperCase();
    if (currency !== 'ZAR') {
      throw new Error(`Unexpected Paystack currency: ${currency}`);
    }

    const amountZar = Number(verified.amount || 0) / 100;
    const feeZar =
      verified.fees !== undefined && verified.fees !== null
        ? Number((Number(verified.fees) / 100).toFixed(2))
        : undefined;

    if (verified.subscription?.subscription_code && verified.subscription?.email_token) {
      upsertSystemSetting(
        `paystack_sub_token:${verified.subscription.subscription_code}`,
        verified.subscription.email_token
      );
    }

    const settled = processVerifiedPaymentEvent('paystack', {
      gatewayReference: cleanRef,
      eventType: 'payment_succeeded',
      amountZar,
      amountProvided: true,
      feeZar,
      gatewaySubscriptionRef: verified.subscription?.subscription_code || undefined,
      renewalEventKey: verified.id ? String(verified.id) : cleanRef,
    });

    return {
      ok: settled.ok,
      status: settled.status,
      kind: payment.kind,
      targetId: payment.target_id,
      summary: getUserCreditSummary(userId),
    };
  }

  if (txStatus === 'failed' || txStatus === 'abandoned' || txStatus === 'reversed') {
    db.prepare(
      `UPDATE payment_transactions SET status = ?, failure_reason = ?, updated_at = ? WHERE id = ?`
    ).run(
      txStatus === 'abandoned' ? 'cancelled' : 'failed',
      String(verified.gateway_response || `Paystack checkout ${txStatus}`).slice(0, 200),
      new Date().toISOString(),
      payment.id
    );
    return {
      ok: false,
      status: txStatus,
      message: verified.gateway_response || 'Payment was not completed.',
      summary: getUserCreditSummary(userId),
    };
  }

  return {
    ok: false,
    status: txStatus || 'pending',
    message: 'Payment is still awaiting confirmation from Paystack.',
    summary: getUserCreditSummary(userId),
  };
}

export async function syncPaystackSubscriptionCancellation(
  userId: string,
  cancelAtPeriodEnd: boolean
): Promise<void> {
  const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
  if (!secretKey) return;

  const subRow = db
    .prepare(`SELECT gateway_subscription_ref FROM user_subscriptions WHERE user_id = ?`)
    .get(userId) as { gateway_subscription_ref: string | null } | undefined;

  const subCode = subRow?.gateway_subscription_ref?.trim();
  if (!subCode || !subCode.startsWith('SUB_')) return;

  try {
    let emailToken = getSetting(`paystack_sub_token:${subCode}`, '').trim();
    if (!emailToken) {
      const subInfo = await paystackApiRequest<{ email_token?: string }>(
        'GET',
        `/subscription/${encodeURIComponent(subCode)}`
      );
      emailToken = String(subInfo.email_token || '').trim();
      if (emailToken) {
        upsertSystemSetting(`paystack_sub_token:${subCode}`, emailToken);
      }
    }
    if (!emailToken) return;

    await paystackApiRequest('POST', cancelAtPeriodEnd ? '/subscription/disable' : '/subscription/enable', {
      code: subCode,
      token: emailToken,
    });
  } catch {
    // Non-blocking: local period-end scheduling still succeeds cleanly
  }
}

export interface NormalizedWebhookEvent {
  gatewayReference: string;
  eventType: 'payment_succeeded' | 'subscription_renewed' | 'payment_failed' | 'refunded' | 'subscription_cancelled';
  amountZar: number;
  amountProvided?: boolean;
  feeZar?: number;
  failureReason?: string;
  gatewaySubscriptionRef?: string;
  renewalEventKey?: string;
}

export function verifyWebhookSignature(params: {
  provider: PaymentGatewayId;
  rawBody: string;
  parsedBody: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
}): void {
  const genericSecret = process.env.PAYMENT_WEBHOOK_SECRET?.trim() || '';

  if (params.provider === 'paystack') {
    const secret = process.env.PAYSTACK_SECRET_KEY?.trim() || genericSecret;
    const sig = String(params.headers['x-paystack-signature'] || '');
    if (!secret || !sig) {
      throw new WebhookVerificationError('Missing Paystack webhook secret or signature.');
    }
    const expected = crypto.createHmac('sha512', secret).update(params.rawBody).digest('hex');
    if (!timingSafeHexEquals(sig, expected)) {
      throw new WebhookVerificationError('Invalid Paystack webhook signature.');
    }
    return;
  }

  if (params.provider === 'yoco') {
    const secret = process.env.YOCO_WEBHOOK_SECRET?.trim() || genericSecret;
    const sig = String(params.headers['webhook-signature'] || params.headers['x-yoco-signature'] || '');
    if (!secret || !sig) {
      throw new WebhookVerificationError('Missing Yoco webhook secret or signature.');
    }
    const cleanSig = sig.replace(/^v1,/, '');
    const expected = crypto.createHmac('sha256', secret).update(params.rawBody).digest('hex');
    if (!timingSafeHexEquals(cleanSig, expected)) {
      throw new WebhookVerificationError('Invalid Yoco webhook signature.');
    }
    return;
  }

  if (params.provider === 'payfast') {
    const passphrase = process.env.PAYFAST_PASSPHRASE?.trim() || genericSecret;
    const incomingSig = String(params.parsedBody.signature || params.headers['x-zapp-signature'] || '');
    if (!passphrase || !incomingSig) {
      throw new WebhookVerificationError('Missing PayFast passphrase or ITN signature.');
    }
    // Accept PayFast ITN raw form-order MD5, parsed-object MD5, or HMAC-SHA256 gateway signature
    const hmacSig = crypto.createHmac('sha256', passphrase).update(params.rawBody).digest('hex');
    const stringFields: Record<string, string> = {};
    for (const [k, v] of Object.entries(params.parsedBody)) {
      if (v !== undefined && v !== null) stringFields[k] = String(v);
    }
    const md5Sig = buildPayFastSignature(stringFields, passphrase);

    let rawOrderedMd5 = '';
    if (params.rawBody && !params.rawBody.trim().startsWith('{')) {
      const pairs = params.rawBody
        .split('&')
        .map((part) => {
          const idx = part.indexOf('=');
          if (idx === -1) return null;
          const k = decodeURIComponent(part.slice(0, idx).replace(/\+/g, ' '));
          const v = decodeURIComponent(part.slice(idx + 1).replace(/\+/g, ' '));
          return k !== 'signature' && v !== '' ? `${k}=${encodeURIComponent(v).replace(/%20/g, '+')}` : null;
        })
        .filter((x): x is string => Boolean(x));
      if (pairs.length > 0) {
        const rawParamStr = pairs.join('&');
        const finalStr = `${rawParamStr}&passphrase=${encodeURIComponent(passphrase).replace(/%20/g, '+')}`;
        rawOrderedMd5 = crypto.createHash('md5').update(finalStr).digest('hex');
      }
    }

    if (
      !timingSafeHexEquals(incomingSig, md5Sig) &&
      (!rawOrderedMd5 || !timingSafeHexEquals(incomingSig, rawOrderedMd5)) &&
      !timingSafeHexEquals(incomingSig, hmacSig)
    ) {
      throw new WebhookVerificationError('Invalid PayFast ITN signature.');
    }
    return;
  }

  if (params.provider === 'ozow') {
    const privateKey = process.env.OZOW_PRIVATE_KEY?.trim() || genericSecret;
    const sig = String(params.parsedBody.Hash || params.headers['x-ozow-signature'] || '');
    if (!privateKey || !sig) {
      throw new WebhookVerificationError('Missing Ozow private key or signature.');
    }
    const expected = crypto.createHmac('sha256', privateKey).update(params.rawBody).digest('hex');
    if (!timingSafeHexEquals(sig, expected)) {
      throw new WebhookVerificationError('Invalid Ozow signature.');
    }
    return;
  }

  throw new WebhookVerificationError('Unsupported payment provider.', 400);
}

export function normalizeWebhookPayload(
  provider: PaymentGatewayId,
  body: Record<string, unknown>
): NormalizedWebhookEvent {
  // Support canonical webhook test/gateway payload and provider-specific fields
  const dataObj = body.data as Record<string, unknown> | undefined;
  const payloadObj = body.payload as Record<string, unknown> | undefined;
  const subscriptionObj = dataObj?.subscription as Record<string, unknown> | undefined;

  const rawRef = String(
    body.gatewayReference ||
      body.m_payment_id ||
      body.TransactionReference ||
      dataObj?.transaction_reference ||
      dataObj?.reference ||
      body.reference ||
      ''
  ).trim();

  if (!rawRef) {
    throw new WebhookVerificationError('Webhook payload missing payment reference.', 400);
  }

  const rawStatus = String(
    body.eventType || body.payment_status || body.event || body.Status || ''
  ).toLowerCase();

  let eventType: NormalizedWebhookEvent['eventType'] = 'payment_succeeded';
  if (rawStatus.includes('renew')) {
    eventType = 'subscription_renewed';
  } else if (rawStatus.includes('refund') || rawStatus.includes('chargeback')) {
    eventType = 'refunded';
  } else if (rawStatus.includes('cancel') || rawStatus === 'subscription.disable' || rawStatus === 'subscription.not_renew') {
    eventType = 'subscription_cancelled';
  } else if (rawStatus.includes('fail') || rawStatus.includes('declined') || rawStatus.includes('error')) {
    eventType = 'payment_failed';
  } else if (rawStatus === 'complete' || rawStatus.includes('succ') || rawStatus === 'paid' || rawStatus === 'charge.success') {
    eventType = 'payment_succeeded';
  } else if (body.eventType) {
    throw new WebhookVerificationError(`Unsupported webhook event type: ${rawStatus}`, 400);
  }

  const explicitRawAmount =
    body.amountZar ??
    body.amount_gross ??
    body.Amount ??
    (dataObj?.amount !== undefined ? Number(dataObj.amount) / 100 : undefined) ??
    (payloadObj?.amount !== undefined ? Number(payloadObj.amount) / 100 : undefined);

  const amountProvided = explicitRawAmount !== undefined && explicitRawAmount !== null && explicitRawAmount !== '';
  const rawAmount = amountProvided ? Number(explicitRawAmount) : 0;
  const amountZar = Number.isFinite(rawAmount) ? rawAmount : 0;
  const rawFee = Number(
    body.feeZar ?? body.amount_fee ?? (dataObj?.fees !== undefined ? Number(dataObj.fees) / 100 : 0)
  );
  const feeZar = Number.isFinite(rawFee) ? Math.abs(rawFee) : 0;

  const explicitEventKey = String(
    body.pf_payment_id || body.eventId || body.id || body.gatewayEventId || dataObj?.id || ''
  )
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 48);

  return {
    gatewayReference: rawRef,
    eventType,
    amountZar,
    amountProvided,
    feeZar,
    failureReason: body.failureReason
      ? String(body.failureReason).slice(0, 200)
      : dataObj?.gateway_response
      ? String(dataObj.gateway_response).slice(0, 200)
      : undefined,
    gatewaySubscriptionRef: body.token
      ? String(body.token)
      : body.gatewaySubscriptionRef
      ? String(body.gatewaySubscriptionRef)
      : subscriptionObj?.subscription_code
      ? String(subscriptionObj.subscription_code)
      : dataObj?.subscription_code
      ? String(dataObj.subscription_code)
      : undefined,
    renewalEventKey:
      explicitEventKey ||
      crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 24),
  };
}

export function processPaystackLifecycleWebhook(
  body: Record<string, unknown>
): { handled: boolean; result?: { ok: boolean; duplicate?: boolean; status: string } } {
  const eventName = String(body.event || '').toLowerCase();
  const dataObj = (body.data && typeof body.data === 'object' ? body.data : {}) as Record<string, unknown>;
  const customerObj = (dataObj.customer && typeof dataObj.customer === 'object' ? dataObj.customer : {}) as Record<string, unknown>;
  const planObj = (dataObj.plan && typeof dataObj.plan === 'object' ? dataObj.plan : {}) as Record<string, unknown>;
  const subObj = (dataObj.subscription && typeof dataObj.subscription === 'object' ? dataObj.subscription : {}) as Record<string, unknown>;

  const customerEmail = String(customerObj.email || '').trim().toLowerCase();
  const subscriptionCode = String(dataObj.subscription_code || subObj.subscription_code || '').trim();
  const emailToken = String(dataObj.email_token || subObj.email_token || '').trim();
  const planCode = String(planObj.plan_code || '').trim();
  const nowIso = new Date().toISOString();

  const findUserId = (): string | null => {
    if (subscriptionCode) {
      const bySub = db
        .prepare(`SELECT user_id FROM user_subscriptions WHERE gateway_subscription_ref = ?`)
        .get(subscriptionCode) as { user_id: string } | undefined;
      if (bySub) return bySub.user_id;
    }
    if (customerEmail) {
      const byEmail = db
        .prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
        .get(customerEmail) as { id: string } | undefined;
      if (byEmail) return byEmail.id;
    }
    return null;
  };

  if (eventName === 'subscription.create') {
    const userId = findUserId();
    if (subscriptionCode && emailToken) {
      upsertSystemSetting(`paystack_sub_token:${subscriptionCode}`, emailToken);
    }
    if (userId && subscriptionCode) {
      ensureUserWalletAndSubscription(userId);
      db.prepare(`UPDATE user_subscriptions SET gateway_subscription_ref = ?, updated_at = ? WHERE user_id = ?`).run(
        subscriptionCode,
        nowIso,
        userId
      );
    }
    return { handled: true, result: { ok: true, status: 'subscription_linked' } };
  }

  if (eventName === 'subscription.disable' || eventName === 'subscription.not_renew') {
    const userId = findUserId();
    if (userId) {
      db.prepare(`UPDATE user_subscriptions SET cancel_at_period_end = 1, updated_at = ? WHERE user_id = ?`).run(
        nowIso,
        userId
      );
      return { handled: true, result: { ok: true, status: 'cancel_scheduled' } };
    }
    return { handled: true, result: { ok: true, status: 'ignored_unknown_subscriber' } };
  }

  if (eventName === 'invoice.payment_failed') {
    const userId = findUserId();
    if (userId) {
      const cfg = getBillingConfig();
      const graceUntil = new Date(Date.now() + cfg.gracePeriodDays * 24 * 60 * 60 * 1000).toISOString();
      const sub = db.prepare(`SELECT plan_id FROM user_subscriptions WHERE user_id = ?`).get(userId) as
        | { plan_id: string }
        | undefined;
      if (sub && sub.plan_id !== 'free') {
        db.prepare(
          `UPDATE user_subscriptions SET status = 'past_due', grace_until = ?, last_payment_status = 'failed', updated_at = ? WHERE user_id = ?`
        ).run(graceUntil, nowIso, userId);
        db.prepare(
          `INSERT INTO subscription_history (id, user_id, from_plan, to_plan, event_type, status, notes, created_at) VALUES (?, ?, ?, ?, 'payment_failed', 'past_due', ?, ?)`
        ).run(
          crypto.randomUUID(),
          userId,
          sub.plan_id,
          sub.plan_id,
          'Paystack subscription invoice payment failed; grace period active',
          nowIso
        );
      }
      return { handled: true, result: { ok: true, status: 'past_due' } };
    }
  }

  if (eventName === 'charge.success') {
    const ref = String(dataObj.reference || '').trim();
    if (ref) {
      const existing = db
        .prepare(`SELECT id FROM payment_transactions WHERE gateway_reference = ?`)
        .get(ref) as { id: string } | undefined;
      if (!existing && planCode) {
        // Automatic Paystack monthly subscription renewal creates a fresh Paystack reference
        const userId = findUserId();
        if (userId) {
          ensureUserWalletAndSubscription(userId);
          const currentSub = db.prepare(`SELECT plan_id FROM user_subscriptions WHERE user_id = ?`).get(userId) as
            | { plan_id: string }
            | undefined;
          const mappedPlan = resolvePlanIdFromPaystackPlanCode(planCode) || (currentSub?.plan_id as PlanTier | undefined);
          if (mappedPlan && mappedPlan !== 'free') {
            const plan = getPlanById(mappedPlan);
            const amountZar = Number(dataObj.amount || 0) / 100 || plan.monthly_price_zar;
            const cfg = getBillingConfig();
            const feeZar =
              dataObj.fees !== undefined && dataObj.fees !== null
                ? Number((Number(dataObj.fees) / 100).toFixed(2))
                : Number(((amountZar * cfg.paymentFeePercent) / 100 + cfg.paymentFeeFixedZar).toFixed(2));
            const renewalId = crypto.randomUUID();

            const settleTx = db.transaction(() => {
              db.prepare(`
                INSERT INTO payment_transactions (
                  id, user_id, kind, target_id, gateway, gateway_reference, amount_zar, fee_zar,
                  status, verified_at, metadata_json, created_at, updated_at
                ) VALUES (?, ?, 'renewal', ?, 'paystack', ?, ?, ?, 'paid', ?, ?, ?, ?)
              `).run(
                renewalId,
                userId,
                plan.id,
                ref,
                amountZar,
                feeZar,
                nowIso,
                JSON.stringify({ planCode, customerEmail }),
                nowIso,
                nowIso
              );

              activateVerifiedSubscription({
                userId,
                planId: plan.id,
                paymentId: renewalId,
                gatewaySubscriptionRef: subscriptionCode || undefined,
                reason: 'Verified PAYSTACK monthly subscription renewal',
              });
            });
            withSqliteBusyRetry(() => settleTx.immediate());
            return { handled: true, result: { ok: true, status: 'renewed' } };
          }
        }
      }
    }
  }

  return { handled: false };
}

export function processVerifiedPaymentEvent(
  provider: PaymentGatewayId,
  event: NormalizedWebhookEvent
): { ok: boolean; duplicate?: boolean; status: string } {
  const cfg = getBillingConfig();

  const tx = db.transaction(() => {
    const payment = db
      .prepare(`SELECT * FROM payment_transactions WHERE gateway_reference = ?`)
      .get(event.gatewayReference) as
      | {
          id: string;
          user_id: string;
          kind: 'subscription' | 'renewal' | 'topup';
          target_id: string;
          gateway: string;
          amount_zar: number;
          status: string;
        }
      | undefined;

    if (!payment) {
      throw new WebhookVerificationError('Payment transaction reference not found.', 404);
    }

    const nowIso = new Date().toISOString();

    if (event.eventType === 'payment_succeeded' || event.eventType === 'subscription_renewed') {
      // Idempotency guard: if already marked 'paid', ignore replay cleanly without double-allocating!
      if (payment.status === 'paid' && event.eventType === 'payment_succeeded') {
        return { ok: true, duplicate: true, status: 'already_paid' };
      }

      if ((event.amountProvided || event.amountZar > 0) && event.amountZar + 0.01 < payment.amount_zar) {
        db.prepare(`UPDATE payment_transactions SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?`).run(
          `Underpayment received (R${event.amountZar.toFixed(2)} < R${payment.amount_zar.toFixed(2)})`,
          nowIso,
          payment.id
        );
        return { ok: false, status: 'underpaid' };
      }

      const calculatedFee =
        event.feeZar && event.feeZar > 0
          ? event.feeZar
          : Number(((payment.amount_zar * cfg.paymentFeePercent) / 100 + cfg.paymentFeeFixedZar).toFixed(2));

      if (event.eventType === 'subscription_renewed' && payment.status === 'paid') {
        const eventSuffix = event.renewalEventKey || `${nowIso.slice(0, 10)}`;
        const renewalRef = `${event.gatewayReference}-REN-${eventSuffix}`;
        const existingRenewal = db
          .prepare(`SELECT id FROM payment_transactions WHERE gateway_reference = ?`)
          .get(renewalRef);
        if (existingRenewal) {
          return { ok: true, duplicate: true, status: 'already_renewed' };
        }
        const renewalId = crypto.randomUUID();
        db.prepare(`
          INSERT INTO payment_transactions (
            id, user_id, kind, target_id, gateway, gateway_reference, amount_zar, fee_zar,
            status, verified_at, created_at, updated_at
          ) VALUES (?, ?, 'renewal', ?, ?, ?, ?, ?, 'paid', ?, ?, ?)
        `).run(
          renewalId,
          payment.user_id,
          payment.target_id,
          provider,
          renewalRef,
          payment.amount_zar,
          calculatedFee,
          nowIso,
          nowIso,
          nowIso
        );

        activateVerifiedSubscription({
          userId: payment.user_id,
          planId: payment.target_id as PlanTier,
          paymentId: renewalId,
          gatewaySubscriptionRef: event.gatewaySubscriptionRef,
          reason: `Verified ${provider.toUpperCase()} monthly subscription renewal`,
        });
        return { ok: true, status: 'renewed' };
      }

      db.prepare(`
        UPDATE payment_transactions
        SET status = 'paid', fee_zar = ?, verified_at = ?, updated_at = ?
        WHERE id = ?
      `).run(calculatedFee, nowIso, nowIso, payment.id);

      if (payment.kind === 'topup') {
        const pkg = getTopupPackageById(payment.target_id);
        const credits = pkg?.credits || 350;
        const expiryDays = pkg?.expiry_days || cfg.topupExpiryDays;
        allocateVerifiedTopup({
          userId: payment.user_id,
          credits,
          expiryDays,
          paymentId: payment.id,
          packageName: pkg?.name || 'Credit Top-Up',
        });
      } else {
        activateVerifiedSubscription({
          userId: payment.user_id,
          planId: payment.target_id as PlanTier,
          paymentId: payment.id,
          gatewaySubscriptionRef: event.gatewaySubscriptionRef,
          reason: `Verified ${provider.toUpperCase()} payment (${payment.kind})`,
        });
      }

      return { ok: true, status: 'paid' };
    }

    if (event.eventType === 'payment_failed') {
      db.prepare(`
        UPDATE payment_transactions SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?
      `).run(event.failureReason || 'Payment declined or unsuccessful', nowIso, payment.id);

      if (payment.kind === 'subscription' || payment.kind === 'renewal') {
        const graceUntil = new Date(Date.now() + cfg.gracePeriodDays * 24 * 60 * 60 * 1000).toISOString();
        const sub = db.prepare(`SELECT plan_id, status FROM user_subscriptions WHERE user_id = ?`).get(payment.user_id) as
          | { plan_id: string; status: string }
          | undefined;
        if (sub && sub.plan_id !== 'free') {
          db.prepare(`
            UPDATE user_subscriptions SET status = 'past_due', grace_until = ?, last_payment_status = 'failed', updated_at = ? WHERE user_id = ?
          `).run(graceUntil, nowIso, payment.user_id);
          db.prepare(`
            INSERT INTO subscription_history (id, user_id, from_plan, to_plan, event_type, status, notes, created_at)
            VALUES (?, ?, ?, ?, 'payment_failed', 'past_due', ?, ?)
          `).run(
            crypto.randomUUID(),
            payment.user_id,
            sub.plan_id,
            sub.plan_id,
            event.failureReason || 'Gateway payment failed; grace period active',
            nowIso
          );
        }
      }

      return { ok: true, status: 'failed' };
    }

    if (event.eventType === 'refunded') {
      if (payment.status === 'refunded') {
        return { ok: true, duplicate: true, status: 'already_refunded' };
      }

      db.prepare(`
        UPDATE payment_transactions SET status = 'refunded', failure_reason = ?, updated_at = ? WHERE id = ?
      `).run(event.failureReason || 'Refund processed via gateway', nowIso, payment.id);

      if (payment.kind === 'topup') {
        const pkg = getTopupPackageById(payment.target_id);
        const wallet = db.prepare(`SELECT monthly_credits_remaining, topup_credits_remaining FROM credit_wallets WHERE user_id = ?`).get(payment.user_id) as
          | { monthly_credits_remaining: number; topup_credits_remaining: number }
          | undefined;
        if (wallet && pkg) {
          const clawback = Math.min(wallet.topup_credits_remaining, pkg.credits);
          if (clawback > 0) {
            const beforeTotal = wallet.monthly_credits_remaining + wallet.topup_credits_remaining;
            db.prepare(`UPDATE credit_wallets SET topup_credits_remaining = topup_credits_remaining - ?, updated_at = ? WHERE user_id = ?`).run(
              clawback,
              nowIso,
              payment.user_id
            );
            db.prepare(`
              INSERT INTO credit_ledger (
                id, user_id, transaction_type, bucket, amount, balance_before, balance_after,
                reason, user_visible_label, idempotency_key, status, created_at
              ) VALUES (?, ?, 'admin_adjustment', 'topup', ?, ?, ?, ?, ?, ?, 'completed', ?)
            `).run(
              crypto.randomUUID(),
              payment.user_id,
              -clawback,
              beforeTotal,
              beforeTotal - clawback,
              'Payment refunded: top-up credits reversed',
              'Top-up refund reversal',
              `refund_clawback:${payment.id}`,
              nowIso
            );
          }
        }
      } else {
        // Subscription refunded -> cancel back to free plan cleanly while keeping user data
        db.prepare(`UPDATE user_subscriptions SET status = 'cancelled', plan_id = 'free', last_payment_status = 'refunded', updated_at = ? WHERE user_id = ?`).run(
          nowIso,
          payment.user_id
        );
        db.prepare(`UPDATE users SET plan_tier = 'free' WHERE id = ?`).run(payment.user_id);
        db.prepare(`
          INSERT INTO subscription_history (id, user_id, from_plan, to_plan, event_type, status, notes, created_at)
          VALUES (?, ?, ?, 'free', 'refunded', 'cancelled', 'Subscription refunded via gateway', ?)
        `).run(crypto.randomUUID(), payment.user_id, payment.target_id, nowIso);
      }

      return { ok: true, status: 'refunded' };
    }

    if (event.eventType === 'subscription_cancelled') {
      db.prepare(`UPDATE user_subscriptions SET cancel_at_period_end = 1, updated_at = ? WHERE user_id = ?`).run(
        nowIso,
        payment.user_id
      );
      return { ok: true, status: 'cancel_scheduled' };
    }

    return { ok: true, status: payment.status };
  });

  return withSqliteBusyRetry(() => tx.immediate());
}
