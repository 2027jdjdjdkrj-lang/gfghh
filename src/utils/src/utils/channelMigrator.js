import { AttachmentBuilder, ChannelType, PermissionsBitField } from 'discord.js';
import { logger } from './logger.js';

// ==========================================
// إعدادات نقل الصور بين الرومات
// ==========================================

// الرول (وأي رول فوقه، والأدمن، ومالك السيرفر) اللي يقدر يستخدم الأمر
const REQUIRED_ROLE_ID = '1414751141706731691';

// كل الصور تنزل باسم وصورة هذا الحساب (عن طريق ويب هوك).
// اتركه فاضي '' لو تبي البوت يرسلها باسمه مع اسم صاحب الصورة تحتها
const IDENTITY_USER_ID = '1130639421167898736';

// الخط اللي ينزل بعد كل صورة (GIF). اتركه فاضي '' لو ما تبي خط
// تنبيه: ارفعه في روم ما راح تحذفه، لأن الرابط يموت لو انحذف الروم اللي رفعته فيه
const DIVIDER_LINE_GIF =
  'https://cdn.discordapp.com/attachments/1438625938630770851/1445174869645066381/g-1.gif?ex=6b27a93a&is=6b2657ba&hm=270e6085584e064d461578b9aee8f3e188a33c0218a40ff734242de0367fbae6&';

// ==========================================
// أزواج النقل الجاهزة (الاسم → من أي روم إلى أي روم)
//   نقل            → الزوج default
//   نقل رجال       → الزوج "رجال"  (شيل // وحط الايديات)
//   onlyAnimated: true  → ينقل المتحرك فقط (GIF وفيديو) ويتخطى الصور الثابتة
// الروم الهدف يقدر يكون روم عادي أو فورم/ميديا
// ==========================================
const PRESETS = {
  default: {
    source: '1438625938630770851',
    target: '1583880652128788722',
    onlyAnimated: true,
  },
  // رجال: { source: 'ايدي_روم_الرجال_القديم', target: 'ايدي_روم_الرجال_الجديد', onlyAnimated: false },
  // بنات: { source: 'ايدي_روم_البنات_القديم', target: 'ايدي_روم_البنات_الجديد', onlyAnimated: false },
};

const MOD = '<:moderator:1519524179396005908>';
const MAX_FILE_BYTES = 10 * 1024 * 1024; // أكبر ملف يرفعه البوت (10MB، الملفات الأكبر تتخطى)
const DELAY_MS = 900;                    // انتظار بين كل صورة والثانية (عشان حدود ديسكورد)
const CAPTION_TIMEZONE = 'Asia/Riyadh';

let running = false; // نقل واحد فقط في نفس الوقت

const sleep = ms => new Promise(r => setTimeout(r, ms));

const MEDIA_EXT = /\.(png|jpe?g|gif|webp|mp4|mov|webm)$/i;
const ANIMATED_EXT = /\.(gif|mp4|mov|webm)$/i;

function say(message, text) {
  return message.channel
    .send({ content: `${MOD} ${text}`, allowedMentions: { parse: [] } })
    .catch(() => null);
}

function hasRequiredRoleOrHigher(member, guild) {
  if (!member || !guild) return false;
  if (member.id === guild.ownerId || member.permissions.has(PermissionsBitField.Flags.Administrator)) {
    return true;
  }
  const requiredRole = guild.roles.cache.get(REQUIRED_ROLE_ID);
  if (!requiredRole) return member.roles.cache.has(REQUIRED_ROLE_ID);
  return member.roles.highest.position >= requiredRole.position;
}

// يجيب كل رسائل الروم من الأقدم للأحدث
async function fetchAllMessages(channel) {
  const all = [];
  let before;
  while (true) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (batch.size === 0) break;
    all.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  return all.reverse();
}

// يطلع كل الصور/الGIF من رسالة (مرفقات + روابط GIF مثل Tenor)
function extractItems(msg) {
  const items = [];

  for (const a of msg.attachments.values()) {
    const isMedia =
      a.contentType?.startsWith('image/') ||
      a.contentType?.startsWith('video/') ||
      MEDIA_EXT.test(a.name || '');
    if (isMedia) {
      const animated =
        a.contentType === 'image/gif' ||
        a.contentType?.startsWith('video/') ||
        ANIMATED_EXT.test(a.name || '');
      items.push({ type: 'file', url: a.url, name: a.name || 'file', size: a.size || 0, animated });
    }
  }

  if (items.length === 0) {
    const seen = new Set();
    for (const e of msg.embeds) {
      if (!['gifv', 'image', 'video'].includes(e.type) || !e.url || seen.has(e.url)) continue;
      seen.add(e.url);
      const animated = e.type === 'gifv' || e.type === 'video' || /\.gif(\?|$)/i.test(e.url);
      items.push({ type: 'link', url: e.url, animated });
    }
  }

  return items;
}

// اسم وصورة الحساب اللي تنزل باسمه الصور
async function resolveIdentity(guild) {
  if (!IDENTITY_USER_ID) return null;

  const member = await guild.members.fetch(IDENTITY_USER_ID).catch(() => null);
  const user = member?.user || (await guild.client.users.fetch(IDENTITY_USER_ID).catch(() => null));
  if (!user) return null;

  // ديسكورد يمنع كلمة discord و clyde في أسماء الويب هوك
  const rawName = member?.displayName || user.displayName || user.username;
  const name = rawName.replace(/discord|clyde/gi, '').trim().slice(0, 80) || 'Member';
  const avatar = (member || user).displayAvatarURL({ extension: 'png', size: 256 });

  return { name, avatar };
}

function captionFor(msg) {
  const name = msg.member?.displayName || msg.author?.username || 'Unknown';
  const date = msg.createdAt.toLocaleDateString('en-GB', { timeZone: CAPTION_TIMEZONE });
  return `-# 👤 ${name} • ${date}`;
}

const isForumChannel = ch =>
  ch.type === ChannelType.GuildForum || ch.type === ChannelType.GuildMedia;

async function repost(target, msg, item, withCaption, webhook, identity, label) {
  const forum = isForumChannel(target);

  // الطريقة 1: ويب هوك باسم وصورة الحساب المحدد (يشتغل مع الفورم كمان)
  if (webhook && identity) {
    const base = {
      username: identity.name,
      avatarURL: identity.avatar,
      allowedMentions: { parse: [] },
    };

    const payload = { ...base };
    if (item.type === 'file') {
      payload.files = [new AttachmentBuilder(item.url, { name: item.name })];
    } else {
      payload.content = item.url;
    }
    if (forum) payload.threadName = label;

    const sent = await webhook.send(payload);

    if (DIVIDER_LINE_GIF) {
      await webhook.send({
        ...base,
        content: DIVIDER_LINE_GIF,
        ...(forum ? { threadId: sent.channelId } : {}),
      });
    }
    return;
  }

  // الطريقة 2: البوت نفسه، ويكتب تحت الصورة اسم صاحبها وتاريخها
  const payload = { allowedMentions: { parse: [] } };
  const caption = withCaption ? captionFor(msg) : null;

  if (item.type === 'file') {
    payload.files = [new AttachmentBuilder(item.url, { name: item.name })];
    if (caption) payload.content = caption;
  } else {
    payload.content = caption ? `${caption}\n${item.url}` : item.url;
  }

  if (forum) {
    const thread = await target.threads.create({ name: label, message: payload });
    if (DIVIDER_LINE_GIF) await thread.send({ content: DIVIDER_LINE_GIF });
  } else {
    await target.send(payload);
    if (DIVIDER_LINE_GIF) await target.send({ content: DIVIDER_LINE_GIF });
  }
}

// ==========================================
// تنفيذ النقل
// ==========================================
async function migrateImages(message, sourceId, targetId, onlyAnimated) {
  if (running) {
    return say(message, '**فيه عملية نقل شغالة الحين، انتظر لين تخلص**');
  }
  if (sourceId === targetId) {
    return say(message, '**الروم المصدر والروم الهدف نفس الروم**');
  }

  const source = await message.guild.channels.fetch(sourceId).catch(() => null);
  const target = await message.guild.channels.fetch(targetId).catch(() => null);

  if (!source || !target) return say(message, '**ما لقيت واحد من الرومين، تأكد من الايديات**');
  if (!source.messages) return say(message, '**الروم المصدر لازم يكون روم كتابي (مو فويس ولا فورم)**');

  const targetOk = target.isTextBased?.() || isForumChannel(target);
  if (!targetOk) return say(message, '**الروم الهدف غير مدعوم**');

  running = true;
  let webhook = null;

  try {
    const status = await say(message, `**جاري قراءة رسائل <#${source.id}>...**`);

    // نجهز الويب هوك (روم عادي أو فورم/ميديا)
    let identity = null;
    let webhookNote = '';
    const canWebhook =
      [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(target.type) ||
      isForumChannel(target);

    if (IDENTITY_USER_ID && canWebhook) {
      identity = await resolveIdentity(message.guild);
      if (identity) {
        webhook = await target.createWebhook({ name: 'Image Migrator' }).catch(() => null);
        if (!webhook) {
          identity = null;
          webhookNote = '**ما قدرت أسوي ويب هوك (أحتاج صلاحية Manage Webhooks)، فالصور نزلت باسم البوت**\n';
        }
      } else {
        webhookNote = '**ما لقيت الحساب المحدد، فالصور نزلت باسم البوت**\n';
      }
    }

    const messages = await fetchAllMessages(source);
    const work = [];
    for (const msg of messages) {
      const items = extractItems(msg).filter(it => !onlyAnimated || it.animated);
      items.forEach((item, i) => work.push({ msg, item, first: i === 0 }));
    }

    if (work.length === 0) {
      await status
        ?.edit({
          content: `${MOD} **ما لقيت ${onlyAnimated ? 'أي GIF أو فيديو' : 'أي صور أو GIF'} في <#${source.id}>**`,
        })
        .catch(() => {});
      return true;
    }

    let done = 0;
    let skipped = 0;
    let failed = 0;

    for (const { msg, item, first } of work) {
      if (item.type === 'file' && item.size > MAX_FILE_BYTES) {
        skipped++;
        continue;
      }
      try {
        const label = `${source.name} #${done + 1}`.slice(0, 100);
        await repost(target, msg, item, first, webhook, identity, label);
        done++;
      } catch (error) {
        failed++;
        logger.error('Channel migrator: failed to repost an item:', error);
      }

      const count = done + skipped + failed;
      if (count % 20 === 0) {
        await status
          ?.edit({ content: `${MOD} **جاري النقل... ${count} / ${work.length}**` })
          .catch(() => {});
      }
      await sleep(DELAY_MS);
    }

    const summary =
      `${MOD} **تم النقل من <#${source.id}> إلى <#${target.id}>**\n` +
      `**تم نقل:** ${done} من ${work.length}${onlyAnimated ? ' (المتحرك فقط)' : ''}\n` +
      (skipped ? `**تخطيت (حجم أكبر من 10MB):** ${skipped}\n` : '') +
      (failed ? `**فشل:** ${failed}\n` : '') +
      webhookNote +
      `**الرسائل الأصلية ما انحذفت.**`;

    await status?.edit({ content: summary, allowedMentions: { parse: [] } }).catch(() => {});
    return true;
  } finally {
    if (webhook) await webhook.delete().catch(() => {});
    running = false;
  }
}

// ==========================================
// الأمر:
//   نقل                      → الزوج default
//   نقل رجال                 → زوج جاهز باسم "رجال" (من PRESETS)
//   نقل #القديم #الجديد      → رومات تحددها (أضف كلمة "متحرك" لو تبي المتحرك فقط)
// ==========================================
export async function handleMigrateCommand(message) {
  try {
    const parts = message.content.trim().split(/\s+/);
    if (parts[0] !== 'نقل') return false;

    if (!hasRequiredRoleOrHigher(message.member, message.guild)) {
      await say(message, `**❌ هذا الأمر لأصحاب رتبة <@&${REQUIRED_ROLE_ID}> وما فوقها فقط**`);
      return true;
    }

    const args = parts.slice(1);
    const ids = [...message.content.matchAll(/\d{17,20}/g)].map(m => m[0]);

    // 1) رومات محددة: نقل #القديم #الجديد
    if (ids.length >= 2) {
      const onlyAnimated = args.includes('متحرك');
      await migrateImages(message, ids[0], ids[1], onlyAnimated);
      return true;
    }

    // 2) زوج جاهز: نقل  /  نقل رجال
    const key = args.length === 0 ? 'default' : args[0];
    const preset = PRESETS[key];

    if (!preset) {
      const names = Object.keys(PRESETS).map(k => (k === 'default' ? '(بدون شي)' : k)).join(' ، ');
      await say(
        message,
        '**طريقة الاستخدام:**\n' +
        `الأزواج الجاهزة: ${names}\n` +
        'أو `نقل #القديم #الجديد` لرومات تحددها (وأضف `متحرك` لو تبي المتحرك فقط).',
      );
      return true;
    }

    await migrateImages(message, preset.source, preset.target, !!preset.onlyAnimated);
    return true;
  } catch (error) {
    logger.error('Error handling migrate command:', error);
    await say(message, '**صار خطأ وأنا أنقل الصور، غالباً صلاحيات البوت ناقصة**');
    return true;
  }
}
