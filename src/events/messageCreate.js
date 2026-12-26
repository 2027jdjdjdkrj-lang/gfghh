import crypto from 'node:crypto';
import { Events, PermissionsBitField } from 'discord.js';
import { logger } from '../utils/logger.js';

// مدة التايم أوت (مثال: 24 ساعة)
const TIMEOUT_MS = 24 * 60 * 60 * 1000;

// رتب مستثناة من الحماية (اختياري)
const BYPASS_ROLE_IDS = new Set([
  '1414751141706731691',
]);

// بصمات SHA-256 للصور المحظورة (أضف بصمة الصورة هنا بعد أول رصد أو بحسابها)
const BLOCKED_IMAGE_HASHES = new Set([
  // 'ضع_هنا_sha256_للصورة',
]);

// كلمات مفتاحية شائعة في صور الاحتيال (تُستخدم فقط إذا فعّلت OCR)
const SCAM_KEYWORDS = [
  'mrbeast',
  'activate code',
  'withdrawal success',
  'promo code',
  'cryptocurrency casino',
];

async function computeAttachmentHash(url) {
  const res = await fetch(url);
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export async function checkScamImage(message) {
  if (!message.guild || message.author.bot) return false;
  if (message.attachments.size === 0) return false;

  const member =
    message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
  if (!member) return false;

  // استثناء الإدارة والرتب المحددة
  if (
    member.id === message.guild.ownerId ||
    member.permissions.has(PermissionsBitField.Flags.Administrator) ||
    member.roles.cache.some((r) => BYPASS_ROLE_IDS.has(r.id))
  ) {
    return false;
  }

  let matched = false;

  for (const attachment of message.attachments.values()) {
    const isImage =
      attachment.contentType?.startsWith('image/') ||
      /\.(png|jpe?g|webp|gif)$/i.test(attachment.name || '');
    if (!isImage) continue;

    // 1) فحص البصمة (SHA-256)
    if (BLOCKED_IMAGE_HASHES.size > 0) {
      const hash = await computeAttachmentHash(attachment.url).catch(() => null);
      if (hash && BLOCKED_IMAGE_HASHES.has(hash)) {
        matched = true;
        break;
      }
    }

    // 2) OCR اختياري (يتطلب: npm i tesseract.js)
    // إذا لم تثبّته، اترك هذا الجزء معلّقاً
    try {
      const { createWorker } = await import('tesseract.js');
      const worker = await createWorker('eng');
      const { data } = await worker.recognize(attachment.url);
      await worker.terminate();

      const text = (data?.text || '').toLowerCase();
      if (SCAM_KEYWORDS.some((k) => text.includes(k))) {
        matched = true;
        break;
      }
    } catch {
      // تجاهل إذا لم تكن tesseract.js مثبتة
    }
  }

  if (!matched) return false;

  await message.delete().catch(() => {});

  if (member.moderatable) {
    await member
      .timeout(TIMEOUT_MS, 'إرسال صورة احتيال/سبام (Anti-Scam)')
      .catch(() => {});
  }

  const warn = await message.channel
    .send({
      content: `🚫 تم حذف رسالة <@${message.author.id}> وإعطاؤه تايم أوت بسبب إرسال صورة احتيال.`,
      allowedMentions: { users: [message.author.id] },
    })
    .catch(() => null);

  if (warn) {
    setTimeout(() => warn.delete().catch(() => {}), 6000);
  }

  logger.warn(`Anti-scam triggered for ${message.author.tag} (${message.author.id}) in ${message.guild.id}`);
  return true;
}

export default {
  name: Events.MessageCreate,
  async execute(message) {
    try {
      await checkScamImage(message);
    } catch (error) {
      logger.error('Error in antiScamImage:', error);
    }
  },
};
