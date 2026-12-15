import nodemailer from 'nodemailer';

export type EmailProviderType = 'resend' | 'postmark' | 'smtp' | 'none';

export interface EmailDeliveryStatus {
  configured: boolean;
  provider: EmailProviderType;
}

function cleanEnv(name: string): string {
  const v = process.env[name]?.trim() || '';
  if (!v || v.startsWith('MY_')) return '';
  return v;
}

export function getEmailDeliveryStatus(): EmailDeliveryStatus {
  if (cleanEnv('RESEND_API_KEY')) {
    return { configured: true, provider: 'resend' };
  }
  if (cleanEnv('POSTMARK_SERVER_TOKEN')) {
    return { configured: true, provider: 'postmark' };
  }
  if (cleanEnv('SMTP_HOST') && cleanEnv('SMTP_USER') && cleanEnv('SMTP_PASS')) {
    return { configured: true, provider: 'smtp' };
  }
  return { configured: false, provider: 'none' };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function sendPasswordResetEmail(params: {
  to: string;
  fullName: string;
  resetCode: string;
  resetUrl: string;
}): Promise<boolean> {
  const status = getEmailDeliveryStatus();
  if (!status.configured) return false;

  const from = cleanEnv('EMAIL_FROM') || 'Zapp AI <no-reply@zappops.co.za>';
  const subject = 'Reset your Zapp AI password';
  const safeName = escapeHtml(params.fullName || 'there');
  const safeCode = escapeHtml(params.resetCode);
  const safeUrl = escapeHtml(params.resetUrl);

  const text = [
    `Hi ${params.fullName || 'there'},`,
    '',
    'We received a request to reset your Zapp AI password.',
    '',
    `Open this link to choose a new password (expires in 15 minutes):`,
    params.resetUrl,
    '',
    `Or enter this one-time reset code manually: ${params.resetCode}`,
    '',
    'If you did not request a password reset, you can safely ignore this email.',
    '',
    '— Zapp AI by Musa Connect Yield (MCY)',
  ].join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #18181b;">
      <h2 style="margin: 0 0 12px; font-size: 20px; color: #09090b;">Reset your Zapp AI password</h2>
      <p style="margin: 0 0 16px; font-size: 14px; line-height: 1.6;">Hi ${safeName},</p>
      <p style="margin: 0 0 20px; font-size: 14px; line-height: 1.6;">
        Click the button below to set a new password for your Zapp AI account. This link expires in 15 minutes.
      </p>
      <p style="margin: 0 0 24px;">
        <a href="${safeUrl}" style="display: inline-block; background: #2563eb; color: #ffffff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-size: 14px; font-weight: 600;">
          Reset Password
        </a>
      </p>
      <p style="margin: 0 0 8px; font-size: 13px; color: #52525b;">
        Or enter this one-time reset code manually on the Reset Password screen:
      </p>
      <p style="margin: 0 0 20px; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 15px; font-weight: 600; background: #f4f4f5; padding: 10px 14px; border-radius: 6px; letter-spacing: 0.04em;">
        ${safeCode}
      </p>
      <p style="margin: 0; font-size: 12px; color: #71717a;">
        If you did not request this reset, you can safely ignore this message.
      </p>
    </div>
  `;

  if (status.provider === 'resend') {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cleanEnv('RESEND_API_KEY')}`,
      },
      body: JSON.stringify({ from, to: [params.to], subject, html, text }),
      redirect: 'error',
    });
    if (!res.ok) {
      throw new Error(`Resend email delivery failed (${res.status})`);
    }
    return true;
  }

  if (status.provider === 'postmark') {
    const res = await fetch('https://api.postmarkapp.com/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Postmark-Server-Token': cleanEnv('POSTMARK_SERVER_TOKEN'),
      },
      body: JSON.stringify({ From: from, To: params.to, Subject: subject, HtmlBody: html, TextBody: text }),
      redirect: 'error',
    });
    if (!res.ok) {
      throw new Error(`Postmark email delivery failed (${res.status})`);
    }
    return true;
  }

  const port = Number(cleanEnv('SMTP_PORT')) || 587;
  const transporter = nodemailer.createTransport({
    host: cleanEnv('SMTP_HOST'),
    port,
    secure: port === 465,
    auth: {
      user: cleanEnv('SMTP_USER'),
      pass: cleanEnv('SMTP_PASS'),
    },
  });

  await transporter.sendMail({ from, to: params.to, subject, text, html });
  return true;
}
