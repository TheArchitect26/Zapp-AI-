import crypto from 'crypto';
import { db, withSqliteBusyRetry } from '../db.ts';
import { processAndStoreDocument } from '../documents.ts';
import { ChatRequestError, executeGenerateChatTurn } from '../services/chat-service.ts';
import {
  generateWhatsAppVoiceReply,
  transcribeWhatsAppAudio,
  type TranscribeAudioResult,
} from './audio.ts';
import { createWhatsAppClient, formatMarkdownForWhatsApp, type WhatsAppClient } from './client.ts';
import { getWhatsAppConfig, isWithin24HourWindow, normalizeWaId } from './config.ts';
import {
  redeemWhatsAppLinkCode,
  resolveOrCreateWhatsAppUser,
  setWhatsAppActiveConversation,
  setWhatsAppVoicePreference,
  touchWhatsAppInboundTimestamp,
  touchWhatsAppOutboundTimestamp,
  unlinkWhatsAppByWaId,
  WhatsAppLinkError,
} from './identity.ts';
import { redactWhatsAppSecrets } from './security.ts';

export interface ParsedWhatsAppInboundMessage {
  messageId: string;
  fromWaId: string;
  profileName: string;
  phoneDisplay: string;
  timestamp: string;
  type: 'text' | 'audio' | 'image' | 'document' | 'interactive' | 'button' | 'unsupported';
  textBody?: string;
  mediaId?: string;
  mediaMimeType?: string;
  filename?: string;
  caption?: string;
}

export interface ParsedWhatsAppStatusEvent {
  messageId: string;
  recipientWaId: string;
  status: string;
  timestamp: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface ProcessInboundDeps {
  waClient?: WhatsAppClient;
  executeChatTurnFn?: typeof executeGenerateChatTurn;
  transcribeAudioFn?: typeof transcribeWhatsAppAudio;
  generateVoiceReplyFn?: typeof generateWhatsAppVoiceReply;
}

// Per-sender sequential promise queue so concurrent messages from the same WhatsApp number
// execute cleanly in arrival order while responding fast to Meta webhooks.
const perUserQueues = new Map<string, Promise<void>>();

export function enqueueWhatsAppTask(waId: string, task: () => Promise<void>): void {
  const prev = perUserQueues.get(waId) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(task)
    .finally(() => {
      if (perUserQueues.get(waId) === next) {
        perUserQueues.delete(waId);
      }
    });
  perUserQueues.set(waId, next);
}

export function parseWhatsAppWebhookPayload(payload: unknown): {
  messages: ParsedWhatsAppInboundMessage[];
  statuses: ParsedWhatsAppStatusEvent[];
} {
  const messages: ParsedWhatsAppInboundMessage[] = [];
  const statuses: ParsedWhatsAppStatusEvent[] = [];

  if (!payload || typeof payload !== 'object') {
    return { messages, statuses };
  }

  const root = payload as { object?: unknown; entry?: unknown };
  if (root.object !== 'whatsapp_business_account' || !Array.isArray(root.entry)) {
    return { messages, statuses };
  }

  for (const entry of root.entry) {
    if (!entry || typeof entry !== 'object') continue;
    const changes = (entry as { changes?: unknown }).changes;
    if (!Array.isArray(changes)) continue;

    for (const change of changes) {
      if (!change || typeof change !== 'object') continue;
      const value = (change as { value?: unknown }).value;
      if (!value || typeof value !== 'object') continue;

      const val = value as {
        metadata?: { display_phone_number?: string; phone_number_id?: string };
        contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>;
        messages?: Array<Record<string, unknown>>;
        statuses?: Array<Record<string, unknown>>;
      };

      const contactMap = new Map<string, string>();
      if (Array.isArray(val.contacts)) {
        for (const c of val.contacts) {
          const id = normalizeWaId(c.wa_id);
          if (id && c.profile?.name) {
            contactMap.set(id, String(c.profile.name).slice(0, 100));
          }
        }
      }

      if (Array.isArray(val.messages)) {
        for (const m of val.messages) {
          const messageId = typeof m.id === 'string' ? m.id.trim() : '';
          const fromWaId = normalizeWaId(typeof m.from === 'string' ? m.from : '');
          if (!messageId || !fromWaId) continue;

          const profileName = contactMap.get(fromWaId) || '';
          const phoneDisplay = typeof val.metadata?.display_phone_number === 'string'
            ? val.metadata.display_phone_number
            : '';
          const rawTs = Number(m.timestamp);
          const timestamp =
            Number.isFinite(rawTs) && rawTs > 0
              ? new Date(rawTs * 1000).toISOString()
              : new Date().toISOString();
          const msgType = typeof m.type === 'string' ? m.type : 'unsupported';

          if (msgType === 'text') {
            const textObj = m.text as { body?: unknown } | undefined;
            const body = typeof textObj?.body === 'string' ? textObj.body : '';
            messages.push({
              messageId,
              fromWaId,
              profileName,
              phoneDisplay,
              timestamp,
              type: 'text',
              textBody: body,
            });
          } else if (msgType === 'audio') {
            const audioObj = m.audio as { id?: unknown; mime_type?: unknown } | undefined;
            messages.push({
              messageId,
              fromWaId,
              profileName,
              phoneDisplay,
              timestamp,
              type: 'audio',
              mediaId: typeof audioObj?.id === 'string' ? audioObj.id : undefined,
              mediaMimeType: typeof audioObj?.mime_type === 'string' ? audioObj.mime_type : 'audio/ogg',
            });
          } else if (msgType === 'image') {
            const imgObj = m.image as { id?: unknown; mime_type?: unknown; caption?: unknown } | undefined;
            messages.push({
              messageId,
              fromWaId,
              profileName,
              phoneDisplay,
              timestamp,
              type: 'image',
              mediaId: typeof imgObj?.id === 'string' ? imgObj.id : undefined,
              mediaMimeType: typeof imgObj?.mime_type === 'string' ? imgObj.mime_type : 'image/jpeg',
              caption: typeof imgObj?.caption === 'string' ? imgObj.caption : undefined,
            });
          } else if (msgType === 'document') {
            const docObj = m.document as { id?: unknown; mime_type?: unknown; filename?: unknown; caption?: unknown } | undefined;
            messages.push({
              messageId,
              fromWaId,
              profileName,
              phoneDisplay,
              timestamp,
              type: 'document',
              mediaId: typeof docObj?.id === 'string' ? docObj.id : undefined,
              mediaMimeType: typeof docObj?.mime_type === 'string' ? docObj.mime_type : 'application/octet-stream',
              filename: typeof docObj?.filename === 'string' ? docObj.filename : 'document.pdf',
              caption: typeof docObj?.caption === 'string' ? docObj.caption : undefined,
            });
          } else if (msgType === 'interactive') {
            const inter = m.interactive as {
              button_reply?: { title?: string; id?: string };
              list_reply?: { title?: string; id?: string };
            } | undefined;
            const title = inter?.button_reply?.title || inter?.list_reply?.title || '';
            messages.push({
              messageId,
              fromWaId,
              profileName,
              phoneDisplay,
              timestamp,
              type: 'interactive',
              textBody: title,
            });
          } else if (msgType === 'button') {
            const btn = m.button as { text?: string } | undefined;
            messages.push({
              messageId,
              fromWaId,
              profileName,
              phoneDisplay,
              timestamp,
              type: 'button',
              textBody: btn?.text || '',
            });
          } else {
            messages.push({
              messageId,
              fromWaId,
              profileName,
              phoneDisplay,
              timestamp,
              type: 'unsupported',
            });
          }
        }
      }

      if (Array.isArray(val.statuses)) {
        for (const s of val.statuses) {
          const messageId = typeof s.id === 'string' ? s.id.trim() : '';
          const recipientWaId = normalizeWaId(typeof s.recipient_id === 'string' ? s.recipient_id : '') || '';
          const status = typeof s.status === 'string' ? s.status : '';
          if (!messageId || !status) continue;
          const errorsArr = Array.isArray(s.errors) ? (s.errors as Array<{ code?: unknown; title?: unknown; message?: unknown }>) : [];
          const firstErr = errorsArr[0];
          const rawTs = Number(s.timestamp);
          statuses.push({
            messageId,
            recipientWaId,
            status: status.slice(0, 32),
            timestamp: Number.isFinite(rawTs) && rawTs > 0 ? new Date(rawTs * 1000).toISOString() : new Date().toISOString(),
            errorCode: firstErr?.code !== undefined ? String(firstErr.code) : undefined,
            errorMessage: redactWhatsAppSecrets(firstErr?.message || firstErr?.title || ''),
          });
        }
      }
    }
  }

  return { messages, statuses };
}

export function applyWhatsAppStatusEvent(evt: ParsedWhatsAppStatusEvent): void {
  const now = new Date().toISOString();
  withSqliteBusyRetry(() => {
    db.prepare(`
      UPDATE whatsapp_messages
      SET delivery_status = ?,
          error_code = COALESCE(?, error_code),
          error_message = CASE WHEN ? != '' THEN ? ELSE error_message END,
          updated_at = ?
      WHERE wa_message_id = ?
    `).run(
      evt.status,
      evt.errorCode || null,
      evt.errorMessage || '',
      evt.errorMessage || '',
      now,
      evt.messageId
    );
  });
}

function tryRegisterInboundMessageOnce(msg: ParsedWhatsAppInboundMessage): boolean {
  const now = new Date().toISOString();
  const res = withSqliteBusyRetry(() =>
    db
      .prepare(`
        INSERT OR IGNORE INTO whatsapp_messages (
          id, wa_message_id, wa_id, direction, message_type, media_id, body_preview,
          delivery_status, created_at, updated_at
        ) VALUES (?, ?, ?, 'inbound', ?, ?, ?, 'received', ?, ?)
      `)
      .run(
        crypto.randomUUID(),
        msg.messageId,
        msg.fromWaId,
        msg.type,
        msg.mediaId || null,
        (msg.textBody || msg.caption || '').slice(0, 200),
        now,
        now
      )
  );

  return res.changes === 1;
}

function recordOutboundMessageLog(params: {
  waId: string;
  waMessageId?: string;
  messageType: 'text' | 'audio' | 'template';
  conversationId: string | null;
  bodyPreview: string;
  deliveryStatus: 'sent' | 'failed';
  errorCode?: string;
  errorMessage?: string;
  voiceUsed?: boolean;
}): void {
  const now = new Date().toISOString();
  withSqliteBusyRetry(() => {
    db.prepare(`
      INSERT OR IGNORE INTO whatsapp_messages (
        id, wa_message_id, wa_id, direction, message_type, conversation_id, body_preview,
        delivery_status, error_code, error_message, voice_used, created_at, updated_at
      ) VALUES (?, ?, ?, 'outbound', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      params.waMessageId || `out_${crypto.randomUUID()}`,
      params.waId,
      params.messageType,
      params.conversationId,
      params.bodyPreview.slice(0, 240),
      params.deliveryStatus,
      params.errorCode || null,
      params.errorMessage ? redactWhatsAppSecrets(params.errorMessage) : null,
      params.voiceUsed ? 1 : 0,
      now,
      now
    );
  });
}

async function sendTextAndLog(params: {
  client: WhatsAppClient;
  waId: string;
  text: string;
  replyToMessageId?: string;
  conversationId?: string | null;
  lastInboundAt?: string | null;
}): Promise<{ sent: boolean; messageIds: string[]; skippedReason?: string }> {
  // Enforce Meta 24-hour Customer Service Window policy for free-form text replies
  if (!isWithin24HourWindow(params.lastInboundAt)) {
    return {
      sent: false,
      messageIds: [],
      skippedReason: 'Outside Meta 24-hour customer service window; free-form message blocked (template required).',
    };
  }

  try {
    const res = await params.client.sendTextMessage({
      to: params.waId,
      text: params.text,
      replyToMessageId: params.replyToMessageId,
    });
    touchWhatsAppOutboundTimestamp(params.waId);
    for (const id of res.messageIds) {
      recordOutboundMessageLog({
        waId: params.waId,
        waMessageId: id,
        messageType: 'text',
        conversationId: params.conversationId || null,
        bodyPreview: params.text,
        deliveryStatus: 'sent',
      });
    }
    return { sent: true, messageIds: res.messageIds };
  } catch (err) {
    recordOutboundMessageLog({
      waId: params.waId,
      messageType: 'text',
      conversationId: params.conversationId || null,
      bodyPreview: params.text,
      deliveryStatus: 'failed',
      errorMessage: redactWhatsAppSecrets(err),
    });
    return { sent: false, messageIds: [], skippedReason: redactWhatsAppSecrets(err) };
  }
}

function buildHelpReply(isLinked: boolean, voiceOptIn: boolean, serverVoiceEnabled: boolean): string {
  const voiceStatus = !serverVoiceEnabled
    ? 'disabled by admin'
    : voiceOptIn
      ? 'ON'
      : 'OFF';
  return [
    '*Zapp AI by Musa Connect Yield (MCY)*',
    'Ask me anything — business ops, coding, SA compliance (CIPC, SARS, POPIA, BCEA), research, or everyday brainstorming.',
    '',
    '*Commands:*',
    '• `LINK <CODE>` — Connect your web Zapp AI account',
    '• `/unlink` — Disconnect your linked web account',
    '• `/new` — Start a fresh conversation',
    `• \`/voice on\` or \`/voice off\` — Toggle voice replies (currently: ${voiceStatus})`,
    '• `/help` — Show this menu',
    '',
    isLinked
      ? '_Account status: Linked to your Zapp AI profile._'
      : '_Account status: Standard WhatsApp session (link your web account anytime for synced history & plan benefits)._',
  ].join('\n');
}

export async function processIncomingWhatsAppMessage(
  msg: ParsedWhatsAppInboundMessage,
  deps?: ProcessInboundDeps
): Promise<{
  status: 'processed' | 'duplicate_ignored' | 'blocked' | 'disabled' | 'failed';
  conversationId?: string | null;
  replyText?: string;
  voiceReplySent?: boolean;
  transcript?: string;
}> {
  const cfg = getWhatsAppConfig();
  if (!cfg.enabled) {
    return { status: 'disabled' };
  }

  // Atomic idempotency check prevents duplicate Meta webhook deliveries from double-executing AI/billing
  const isNew = tryRegisterInboundMessageOnce(msg);
  if (!isNew) {
    return { status: 'duplicate_ignored' };
  }

  const client = deps?.waClient || createWhatsAppClient({ config: cfg });
  const executeChat = deps?.executeChatTurnFn || executeGenerateChatTurn;
  const transcribeFn = deps?.transcribeAudioFn || transcribeWhatsAppAudio;
  const voiceSynthFn = deps?.generateVoiceReplyFn || generateWhatsAppVoiceReply;

  const { waUser, effectiveUser, isLinked } = resolveOrCreateWhatsAppUser({
    waId: msg.fromWaId,
    profileName: msg.profileName,
    phoneDisplay: msg.phoneDisplay,
  });

  if (waUser.is_blocked) {
    withSqliteBusyRetry(() => {
      db.prepare(`UPDATE whatsapp_messages SET delivery_status = 'failed', error_code = 'USER_BLOCKED', updated_at = ? WHERE wa_message_id = ?`).run(
        new Date().toISOString(),
        msg.messageId
      );
    });
    return { status: 'blocked' };
  }

  const inboundIso = msg.timestamp || new Date().toISOString();
  touchWhatsAppInboundTimestamp(msg.fromWaId, inboundIso);

  // Best-effort read receipt; ignore errors so slow/mocked delivery does not block AI reply
  client.markMessageAsRead(msg.messageId).catch(() => {});

  const trimmedText = (msg.textBody || '').trim();

  const markInboundProcessed = () => {
    withSqliteBusyRetry(() => {
      db.prepare(`UPDATE whatsapp_messages SET delivery_status = 'processed', updated_at = ? WHERE wa_message_id = ?`).run(
        new Date().toISOString(),
        msg.messageId
      );
    });
  };

  // 1. Handle deterministic zero-cost WhatsApp control commands before calling any LLM
  if (trimmedText) {
    const linkMatch = trimmedText.match(/^\/?link\s+([a-zA-Z0-9-]{6,20})$/i);
    if (linkMatch) {
      try {
        const res = redeemWhatsAppLinkCode({
          waId: msg.fromWaId,
          rawCode: linkMatch[1],
          profileName: msg.profileName,
        });
        const reply = `Your WhatsApp chat is now securely linked to *${res.linkedUser.full_name}*'s Zapp AI account. A fresh conversation has started using your Zapp profile and plan.`;
        await sendTextAndLog({
          client,
          waId: msg.fromWaId,
          text: reply,
          replyToMessageId: msg.messageId,
          lastInboundAt: inboundIso,
        });
        markInboundProcessed();
        return { status: 'processed', replyText: reply };
      } catch (err) {
        const errMsg = err instanceof WhatsAppLinkError ? err.message : 'Unable to link your account right now.';
        await sendTextAndLog({
          client,
          waId: msg.fromWaId,
          text: errMsg,
          replyToMessageId: msg.messageId,
          lastInboundAt: inboundIso,
        });
        markInboundProcessed();
        return { status: 'processed', replyText: errMsg };
      }
    }

    if (/^\/unlink$/i.test(trimmedText)) {
      const removed = unlinkWhatsAppByWaId(msg.fromWaId);
      const reply = removed
        ? 'Your Zapp AI web account has been unlinked from this WhatsApp number. Future messages will run in an isolated standard WhatsApp session.'
        : 'This WhatsApp chat is not currently linked to a Zapp AI web account.';
      await sendTextAndLog({
        client,
        waId: msg.fromWaId,
        text: reply,
        replyToMessageId: msg.messageId,
        lastInboundAt: inboundIso,
      });
      markInboundProcessed();
      return { status: 'processed', replyText: reply };
    }

    if (/^\/new$/i.test(trimmedText)) {
      setWhatsAppActiveConversation(msg.fromWaId, null);
      const reply = 'Started a fresh Zapp AI conversation. How can I help you?';
      await sendTextAndLog({
        client,
        waId: msg.fromWaId,
        text: reply,
        replyToMessageId: msg.messageId,
        lastInboundAt: inboundIso,
      });
      markInboundProcessed();
      return { status: 'processed', conversationId: null, replyText: reply };
    }

    if (/^\/voice\s+(on|off)$/i.test(trimmedText)) {
      const wantOn = /^\/voice\s+on$/i.test(trimmedText);
      if (wantOn && !cfg.voiceRepliesEnabled) {
        const reply = 'Voice note replies are currently disabled by the server administrator to keep costs low. Text replies remain active.';
        await sendTextAndLog({
          client,
          waId: msg.fromWaId,
          text: reply,
          replyToMessageId: msg.messageId,
          lastInboundAt: inboundIso,
        });
        markInboundProcessed();
        return { status: 'processed', replyText: reply };
      }
      setWhatsAppVoicePreference(msg.fromWaId, wantOn);
      const reply = wantOn
        ? `Voice replies enabled (up to ${cfg.maxDailyVoiceReplies} ElevenLabs voice notes/day). Send a message or voice note anytime, or send /voice off to switch back to text only.`
        : 'Voice replies turned OFF. Zapp AI will reply with fast text messages.';
      await sendTextAndLog({
        client,
        waId: msg.fromWaId,
        text: reply,
        replyToMessageId: msg.messageId,
        lastInboundAt: inboundIso,
      });
      markInboundProcessed();
      return { status: 'processed', replyText: reply };
    }

    if (/^\/?(help|commands|menu)$/i.test(trimmedText)) {
      const reply = buildHelpReply(isLinked, Boolean(waUser.voice_replies_enabled), cfg.voiceRepliesEnabled);
      await sendTextAndLog({
        client,
        waId: msg.fromWaId,
        text: reply,
        replyToMessageId: msg.messageId,
        lastInboundAt: inboundIso,
      });
      markInboundProcessed();
      return { status: 'processed', replyText: reply };
    }
  }

  // 2. Resolve prompt input by incoming WhatsApp message type
  let userPrompt = trimmedText;
  let attachmentIds: string[] = [];
  let preset: 'zapp-fast' | 'zapp-vision' = 'zapp-fast';
  let transcriptResult: TranscribeAudioResult | undefined;

  if (msg.type === 'audio') {
    if (!msg.mediaId) {
      const reply = 'I received your audio message, but no audio file reference was attached. Please try sending it again.';
      await sendTextAndLog({ client, waId: msg.fromWaId, text: reply, replyToMessageId: msg.messageId, lastInboundAt: inboundIso });
      markInboundProcessed();
      return { status: 'processed', replyText: reply };
    }

    try {
      const downloaded = await client.downloadMedia(msg.mediaId, cfg.maxAudioBytes);
      transcriptResult = await transcribeFn({
        buffer: downloaded.buffer,
        mimeType: downloaded.mimeType || msg.mediaMimeType || 'audio/ogg',
        preferredLanguage: waUser.preferred_language,
      });
      userPrompt = transcriptResult.transcript;
      withSqliteBusyRetry(() => {
        db.prepare(`UPDATE whatsapp_messages SET transcript = ?, updated_at = ? WHERE wa_message_id = ?`).run(
          userPrompt.slice(0, 2000),
          new Date().toISOString(),
          msg.messageId
        );
      });
    } catch (err) {
      const errMsg = redactWhatsAppSecrets(err);
      withSqliteBusyRetry(() => {
        db.prepare(`UPDATE whatsapp_messages SET delivery_status = 'failed', error_message = ?, updated_at = ? WHERE wa_message_id = ?`).run(
          errMsg,
          new Date().toISOString(),
          msg.messageId
        );
      });
      const fallbackText =
        'I could not transcribe that voice note right now. Could you please send your question as a text message?';
      await sendTextAndLog({
        client,
        waId: msg.fromWaId,
        text: fallbackText,
        replyToMessageId: msg.messageId,
        lastInboundAt: inboundIso,
      });
      return { status: 'failed', replyText: fallbackText };
    }
  } else if (msg.type === 'image' || msg.type === 'document') {
    if (msg.mediaId) {
      try {
        const downloaded = await client.downloadMedia(msg.mediaId, 10 * 1024 * 1024);
        const defaultName =
          msg.filename || (msg.type === 'image' ? 'whatsapp-image.jpg' : 'whatsapp-document.pdf');
        const stored = await processAndStoreDocument({
          userId: effectiveUser.id,
          projectId: null,
          conversationId: waUser.active_conversation_id,
          originalName: defaultName,
          mimeType: downloaded.mimeType || msg.mediaMimeType || 'application/octet-stream',
          buffer: downloaded.buffer,
        });
        attachmentIds = [stored.id];
        if (effectiveUser.plan_tier !== 'free') {
          preset = 'zapp-vision';
        }
        userPrompt =
          msg.caption?.trim() ||
          (msg.type === 'image'
            ? 'Please inspect this image and explain or help with what you see.'
            : `Please review the attached file (${stored.filename}) and summarise key points.`);
      } catch (err) {
        const reply = `I couldn't process that ${msg.type} attachment (${redactWhatsAppSecrets(err)}). Send a PDF, DOCX, TXT, CSV, or PNG/JPG under 10MB, or describe your question in text.`;
        await sendTextAndLog({
          client,
          waId: msg.fromWaId,
          text: reply,
          replyToMessageId: msg.messageId,
          lastInboundAt: inboundIso,
        });
        markInboundProcessed();
        return { status: 'processed', replyText: reply };
      }
    }
  } else if (msg.type === 'unsupported' || !userPrompt) {
    const reply =
      'I currently support text messages, voice notes, images, and documents on WhatsApp. Send a text or voice note and I’ll help right away!';
    await sendTextAndLog({
      client,
      waId: msg.fromWaId,
      text: reply,
      replyToMessageId: msg.messageId,
      lastInboundAt: inboundIso,
    });
    markInboundProcessed();
    return { status: 'processed', replyText: reply };
  }

  // 3. Execute existing Zapp AI orchestration pipeline (unified identity, routing, failover, credits & memory)
  const shouldSynthesizeVoice =
    cfg.voiceRepliesEnabled && Boolean(waUser.voice_replies_enabled);

  try {
    const aiResult = await executeChat({
      user: effectiveUser,
      conversationId: waUser.active_conversation_id || undefined,
      message: userPrompt,
      preset,
      attachmentIds,
      voiceMode: shouldSynthesizeVoice,
    });

    const persistedConvId =
      aiResult.conversationId &&
      withSqliteBusyRetry(() =>
        db.prepare(`SELECT 1 FROM conversations WHERE id = ? AND user_id = ?`).get(aiResult.conversationId, effectiveUser.id)
      )
        ? aiResult.conversationId
        : null;

    if (persistedConvId && persistedConvId !== waUser.active_conversation_id) {
      setWhatsAppActiveConversation(msg.fromWaId, persistedConvId);
    }

    const whatsappFormatted = formatMarkdownForWhatsApp(aiResult.content);
    let voiceReplySent = false;

    // 4. Optional cost-controlled ElevenLabs audio reply with seamless text fallback
    if (shouldSynthesizeVoice) {
      const voiceOutcome = await voiceSynthFn({
        waId: msg.fromWaId,
        text: aiResult.content,
        userVoiceOptIn: Boolean(waUser.voice_replies_enabled),
      });

      if (voiceOutcome.ok && voiceOutcome.audioBuffer && voiceOutcome.mimeType && voiceOutcome.filename) {
        try {
          const uploaded = await client.uploadMedia({
            buffer: voiceOutcome.audioBuffer,
            mimeType: voiceOutcome.mimeType,
            filename: voiceOutcome.filename,
          });
          const audioSend = await client.sendAudioMessage({
            to: msg.fromWaId,
            mediaId: uploaded.id,
            replyToMessageId: msg.messageId,
          });
          touchWhatsAppOutboundTimestamp(msg.fromWaId);
          for (const outId of audioSend.messageIds) {
            recordOutboundMessageLog({
              waId: msg.fromWaId,
              waMessageId: outId,
              messageType: 'audio',
              conversationId: persistedConvId,
              bodyPreview: `[Voice reply] ${whatsappFormatted.slice(0, 180)}`,
              deliveryStatus: 'sent',
              voiceUsed: true,
            });
          }
          voiceReplySent = true;
        } catch (audioSendErr) {
          recordOutboundMessageLog({
            waId: msg.fromWaId,
            messageType: 'audio',
            conversationId: persistedConvId,
            bodyPreview: '[Voice upload/send failed, falling back to text]',
            deliveryStatus: 'failed',
            errorMessage: redactWhatsAppSecrets(audioSendErr),
            voiceUsed: false,
          });
        }
      }
    }

    // Always send text when voice was not sent OR when reply is longer than spoken audio cap
    if (!voiceReplySent || whatsappFormatted.length > cfg.voiceMaxChars) {
      await sendTextAndLog({
        client,
        waId: msg.fromWaId,
        text: whatsappFormatted,
        replyToMessageId: voiceReplySent ? undefined : msg.messageId,
        conversationId: persistedConvId,
        lastInboundAt: inboundIso,
      });
    }

    withSqliteBusyRetry(() => {
      db.prepare(`UPDATE whatsapp_messages SET conversation_id = ?, delivery_status = 'processed', updated_at = ? WHERE wa_message_id = ?`).run(
        persistedConvId,
        new Date().toISOString(),
        msg.messageId
      );
    });

    return {
      status: 'processed',
      conversationId: aiResult.conversationId,
      replyText: whatsappFormatted,
      voiceReplySent,
      transcript: transcriptResult?.transcript,
    };
  } catch (err) {
    const safeUserMsg =
      err instanceof ChatRequestError
        ? err.message
        : 'Zapp AI is temporarily busy right now. Please try again in a moment.';
    const errText = redactWhatsAppSecrets(err);

    withSqliteBusyRetry(() => {
      db.prepare(`UPDATE whatsapp_messages SET delivery_status = 'failed', error_message = ?, updated_at = ? WHERE wa_message_id = ?`).run(
        errText,
        new Date().toISOString(),
        msg.messageId
      );
    });

    await sendTextAndLog({
      client,
      waId: msg.fromWaId,
      text: safeUserMsg,
      replyToMessageId: msg.messageId,
      conversationId: waUser.active_conversation_id,
      lastInboundAt: inboundIso,
    });

    return {
      status: 'failed',
      conversationId: waUser.active_conversation_id,
      replyText: safeUserMsg,
    };
  }
}

export function dispatchWhatsAppWebhookPayload(
  payload: unknown,
  deps?: ProcessInboundDeps
): { acceptedMessages: number; updatedStatuses: number } {
  const { messages, statuses } = parseWhatsAppWebhookPayload(payload);

  for (const st of statuses) {
    applyWhatsAppStatusEvent(st);
  }

  for (const msg of messages) {
    enqueueWhatsAppTask(msg.fromWaId, async () => {
      await processIncomingWhatsAppMessage(msg, deps);
    });
  }

  return {
    acceptedMessages: messages.length,
    updatedStatuses: statuses.length,
  };
}
